// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { InlineCompletion, InlineCompletionContext, InlineCompletions, InlineCompletionsProvider } from '../../../../../editor/common/languages.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { ILanguageFeaturesService } from '../../../../../editor/common/services/languageFeatures.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { Extensions as WorkbenchExtensions, IWorkbenchContributionsRegistry } from '../../../../common/contributions.js';
import { LifecyclePhase } from '../../../../services/lifecycle/common/lifecycle.js';
import { ILLMService } from '../../common/llmService.js';
import { ICompletionRequest } from '../../common/llmTypes.js';
import { AI_PROVIDER_CONFIG, DEFAULT_CONFIG_VALUES } from '../../common/llmConfiguration.js';
import { CompletionCache } from './completionCache.js';
import { CompletionContextBuilder } from './completionContext.js';
import { CompletionDebounce } from './completionDebounce.js';
import { CompletionStatusBar } from './completionStatusBar.js';

// [AI Editor] AI inline completion provider (Tab completion)

/**
 * Monaco inline completions provider backed by {@link ILLMService}.
 *
 * On each request it:
 *  1. Checks that completions are enabled and the LLM is configured.
 *  2. Builds a Fill-In-the-Middle (FIM) prompt from the editor state.
 *  3. Consults the response cache; on a hit the cached text is returned.
 *  4. Debounces the request so rapid keystrokes coalesce into one round-trip.
 *  5. Streams the completion via `ILLMService.complete`, honouring cancellation.
 *  6. Caches the result and returns it as an {@link InlineCompletion} item.
 *
 * The provider registers itself with {@link ILanguageFeaturesService} on
 * construction and exposes its lifecycle through the status bar.
 */
export class AIInlineCompletionProvider extends Disposable implements InlineCompletionsProvider<InlineCompletions> {

	private readonly _contextBuilder: CompletionContextBuilder;
	private readonly _cache: CompletionCache;
	private readonly _debounce: CompletionDebounce;
	private readonly _statusBar: CompletionStatusBar;

	constructor(
		@ILanguageFeaturesService languageFeaturesService: ILanguageFeaturesService,
		@ILLMService private readonly _llmService: ILLMService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();

		this._contextBuilder = new CompletionContextBuilder();
		this._cache = this._register(new CompletionCache());
		this._debounce = this._register(instantiationService.createInstance(CompletionDebounce));
		this._statusBar = this._register(instantiationService.createInstance(CompletionStatusBar));

		// Register as a global inline completions provider.
		this._register(languageFeaturesService.inlineCompletionsProvider.register('*', this));

		// Reflect the enabled state in the status bar on startup and on change.
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AI_PROVIDER_CONFIG.completionEnabled)) {
				this._updateVisibility();
			}
		}));
		this._updateVisibility();
	}

	/**
	 * Show or hide the status bar entry based on whether completions are enabled.
	 */
	private _updateVisibility(): void {
		if (this._isEnabled()) {
			this._statusBar.show();
			this._statusBar.showReady();
		} else {
			this._statusBar.hide();
		}
	}

	private _isEnabled(): boolean {
		return this._configurationService.getValue<boolean>(AI_PROVIDER_CONFIG.completionEnabled) ?? DEFAULT_CONFIG_VALUES.completionEnabled;
	}

	private _maxTokens(): number {
		const value = this._configurationService.getValue<number>(AI_PROVIDER_CONFIG.completionMaxTokens);
		return typeof value === 'number' && value > 0 ? value : DEFAULT_CONFIG_VALUES.completionMaxTokens;
	}

	private _temperature(): number {
		const value = this._configurationService.getValue<number>(AI_PROVIDER_CONFIG.completionTemperature);
		return typeof value === 'number' ? value : DEFAULT_CONFIG_VALUES.completionTemperature;
	}

	async provideInlineCompletions(
		model: ITextModel,
		position: Position,
		context: InlineCompletionContext,
		token: CancellationToken,
	): Promise<InlineCompletions | undefined> {
		// Bail out early when the feature is disabled or the consumer is not
		// interested in inline completions.
		if (!this._isEnabled()) {
			return undefined;
		}
		if (!context.includeInlineCompletions) {
			return undefined;
		}
		if (!this._llmService.isConfigured()) {
			return undefined;
		}

		const activeModel = this._llmService.getActiveModel();
		if (!activeModel) {
			return undefined;
		}

		// Build the FIM context (prefix / suffix / language / file path).
		const completionContext = this._contextBuilder.buildContext(model, position);

		// Avoid trivial requests at the start of an empty document.
		if (!completionContext.prefix && !completionContext.suffix) {
			return undefined;
		}

		// Serve from the cache when available.
		const cacheKey = CompletionCache.key(completionContext.prefix, completionContext.suffix, activeModel);
		const cached = this._cache.get(cacheKey);
		if (cached !== undefined) {
			return this._toResult(cached, position);
		}

		// Debounce: coalesce rapid edits into a single request. If superseded or
		// cancelled, surface that as "no result" rather than an error.
		try {
			await this._debounce.delay(token);
		} catch (err) {
			if (err instanceof CancellationError) {
				return undefined;
			}
			throw err;
		}
		if (token.isCancellationRequested) {
			return undefined;
		}

		const fim = this._contextBuilder.buildFimPrompt(completionContext, this._llmService.getActiveProviderType());

		const request: ICompletionRequest = {
			model: activeModel,
			prompt: fim.prompt,
			suffix: fim.suffix,
			temperature: this._temperature(),
			maxTokens: this._maxTokens(),
			stream: true,
			stop: ['\n\n\n', '```'],
		};

		this._statusBar.showThinking();
		try {
			const text = await this._collectCompletion(request, token);
			const cleaned = this._sanitize(text);
			if (!cleaned) {
				return undefined;
			}

			// Cache for subsequent identical requests.
			this._cache.set(cacheKey, cleaned);

			this._statusBar.showReady();
			return this._toResult(cleaned, position);
		} catch (err) {
			if (err instanceof CancellationError) {
				// Cancellation is expected during fast typing — stay quiet.
				this._statusBar.showReady();
				return undefined;
			}
			this._logService.error('[AIInlineCompletionProvider] completion failed', err);
			this._statusBar.showError();
			return undefined;
		}
	}

	/**
	 * Consume the streaming completion response until the model stops or the
	 * token is cancelled, returning the concatenated text.
	 */
	private async _collectCompletion(request: ICompletionRequest, token: CancellationToken): Promise<string> {
		let result = '';
		for await (const chunk of this._llmService.complete(request, token)) {
			if (token.isCancellationRequested) {
				break;
			}
			if (chunk.text) {
				result += chunk.text;
			}
			if (chunk.finishReason === 'stop' || chunk.finishReason === 'length') {
				break;
			}
		}
		return result;
	}

	/**
	 * Clean up the raw model output: strip code fences, trim trailing
	 * whitespace and drop a leading newline so the suggestion aligns with the
	 * cursor. Returns the empty string for unusable output.
	 */
	private _sanitize(text: string): string {
		let value = text;

		// Strip a wrapping code fence if the model emitted one despite FIM.
		const fenceMatch = /^```[^\n]*\n([\s\S]*?)\n?```$/m.exec(value);
		if (fenceMatch) {
			value = fenceMatch[1];
		}

		// Drop a leading newline so the suggestion continues on the cursor line.
		value = value.replace(/^\n+/, '');
		// Trim trailing whitespace but preserve internal indentation.
		value = value.replace(/\s+$/, '');

		return value;
	}

	/**
	 * Wrap a completion string into the {@link InlineCompletions} result shape,
	 * inserting at the cursor position.
	 */
	private _toResult(text: string, position: Position): InlineCompletions {
		const item: InlineCompletion = {
			insertText: text,
			range: new Range(position.lineNumber, position.column, position.lineNumber, position.column),
			completeBracketPairs: true,
		};
		return {
			items: [item],
			suppressSuggestions: true,
		};
	}

	disposeInlineCompletions(): void {
		// Nothing to release — results hold no external resources.
	}

	// Monaco identifies providers via this optional displayName.
	readonly displayName = 'AI Inline Completions';
}

// --- Workbench registration --------------------------------------------------

class AICompletionContribution extends Disposable {
	static readonly ID = 'workbench.contrib.ai.completion';

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._register(instantiationService.createInstance(AIInlineCompletionProvider));
	}
}

Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench)
	.registerWorkbenchContribution(AICompletionContribution, LifecyclePhase.Restored);
