/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';

// [AI Editor] Context engine

export const IContextEngine = createDecorator<IContextEngine>('AIContextEngine');

/**
 * A single labelled piece of context contributed to an AI request.
 *
 * Context sources are ordered by priority: the engine packs as many
 * high-priority pieces as possible into the token budget before admitting
 * lower-priority ones. Each source carries enough metadata for the chat UI
 * to render a chip / breadcrumb describing where the snippet came from.
 */
export interface IAIContextSource {
	/** Stable identifier of the source (e.g. `activeFile`, `selection`, `semantic`). */
	readonly kind: AIContextSourceKind;
	/** Human-readable label, e.g. `src/vs/base/node/file.ts`. */
	readonly label: string;
	/** The content to inject into the prompt. */
	readonly text: string;
	/** Priority (higher wins). Used by the budget allocator. */
	readonly priority: number;
	/** Optional origin URI for navigation. */
	readonly uri?: URI;
	/** Optional line range within the file. */
	readonly startLine?: number;
	readonly endLine?: number;
}

export type AIContextSourceKind =
	| 'system'
	| 'workspace'
	| 'activeFile'
	| 'selection'
	| 'semantic'
	| 'reference'
	| 'history';

/**
 * A fully-built context payload ready to be handed to an LLM provider.
 */
export interface IAIContext {
	/** The system prompt constructed from workspace info and instructions. */
	readonly systemPrompt: string;
	/** Ordered list of context sources that fit within the token budget. */
	readonly sources: IAIContextSource[];
	/** Total number of tokens estimated across all included sources. */
	readonly tokenCount: number;
	/** The token budget that was available for this request. */
	readonly budget: number;
	/** Sources that were dropped because they did not fit the budget. */
	readonly dropped: IAIContextSource[];
}

/**
 * Options that control how the context engine assembles a prompt.
 */
export interface IContextBuildOptions {
	/** The natural-language query from the user. */
	readonly query: string;
	/** Optional active file URI and contents. */
	readonly activeFile?: { readonly uri: URI; readonly text: string; readonly language?: string };
	/** Optional active text selection. */
	readonly selection?: { readonly text: string; readonly startLine: number; readonly endLine: number };
	/** Additional explicit references (e.g. from @-mentions). */
	readonly references?: IAIContextSource[];
	/** Override the token budget for this request. */
	readonly tokenBudget?: number;
	/** Maximum number of semantic search hits to include. */
	readonly maxSemanticResults?: number;
}

/**
 * Default token budget reserved for context (leaves room for the response).
 */
const DEFAULT_CONTEXT_TOKEN_BUDGET = 16000;

/**
 * Rough estimate of tokens per character. Used by the budget allocator when
 * a precise tokenizer is not available.
 */
const CHARS_PER_TOKEN = 4;

/**
 * Priority tiers. Higher numbers are admitted into the budget first.
 */
const PRIORITY = {
	system: 1000,
	selection: 900,
	activeFile: 800,
	reference: 700,
	semantic: 500,
	history: 300,
	workspace: 200,
} as const;

/**
 * The context engine assembles the context payload that accompanies an AI
 * request. It pulls from multiple sources — the active file, the current
 * selection, semantic search results over the workspace index, explicit
 * @-references, and workspace metadata — and packs them into a token budget
 * so the model always receives the most relevant context first.
 *
 * The engine is intentionally agnostic of the embedding/LLM provider: it
 * consumes search results from {@link IIndexManager} and produces a plain
 * {@link IAIContext} that the chat service renders into messages.
 */
export interface IContextEngine {
	readonly _serviceBrand: undefined;

	/**
	 * Fired whenever the set of available context sources changes (e.g. the
	 * active editor changed, the index became ready, …).
	 */
	readonly onDidChangeContext: Event<void>;

	/**
	 * Build the context for an AI request from the given options.
	 */
	buildContext(options: IContextBuildOptions, token?: CancellationToken): Promise<IAIContext>;

	/**
	 * Estimate the token count for a piece of text using the engine's
	 * configured heuristic.
	 */
	estimateTokens(text: string): number;
}

/**
 * A function that can contribute context sources for a build. Registered
 * via {@link registerContextSourceProvider}.
 */
export interface IContextSourceProvider {
	readonly id: string;
	contribute(options: IContextBuildOptions, token: CancellationToken): Promise<IAIContextSource[]>;
}

/**
 * Implementation of {@link IContextEngine}.
 */
export class ContextEngine extends Disposable implements IContextEngine {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeContext = this._register(new Emitter<void>());
	readonly onDidChangeContext: Event<void> = this._onDidChangeContext.event;

	private readonly _sourceProviders: IContextSourceProvider[] = [];

	constructor(
		@ILogService private readonly _logService: ILogService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
	) {
		super();
	}

	/**
	 * Register an external context source provider. Providers are consulted in
	 * registration order and may contribute zero or more sources per build.
	 */
	registerContextSourceProvider(provider: IContextSourceProvider): void {
		this._sourceProviders.push(provider);
	}

	estimateTokens(text: string): number {
		if (text.length === 0) {
			return 0;
		}
		return Math.ceil(text.length / CHARS_PER_TOKEN);
	}

	async buildContext(options: IContextBuildOptions, token?: CancellationToken): Promise<IAIContext> {
		const ct = token ?? CancellationToken.None;
		const budget = options.tokenBudget ?? this._resolveBudget();
		const sources: IAIContextSource[] = [];

		// 1. System / workspace context (always included, highest priority).
		const workspaceSource = this._buildWorkspaceSource();
		if (workspaceSource) {
			sources.push(workspaceSource);
		}

		// 2. Active file context.
		if (options.activeFile) {
			const trimmed = this._trimFile(options.activeFile.text, budget);
			sources.push({
				kind: 'activeFile',
				label: this._shortLabel(options.activeFile.uri),
				text: trimmed,
				priority: PRIORITY.activeFile,
				uri: options.activeFile.uri,
			});
		}

		// 3. Active selection.
		if (options.selection && options.selection.text.trim().length > 0) {
			sources.push({
				kind: 'selection',
				label: options.activeFile ? this._shortLabel(options.activeFile.uri) : 'Selection',
				text: options.selection.text,
				priority: PRIORITY.selection,
				uri: options.activeFile?.uri,
				startLine: options.selection.startLine,
				endLine: options.selection.endLine,
			});
		}

		// 4. Explicit references (from @-mentions).
		if (options.references) {
			for (const ref of options.references) {
				sources.push({ ...ref, priority: PRIORITY.reference });
			}
		}

		// 5. Semantic search results — injected lazily by external providers
		//    (the index manager registers a provider that turns the query
		//    into ISemanticSearchResult[]). We also allow ad-hoc providers.
		if (this._sourceProviders.length > 0) {
			for (const provider of this._sourceProviders) {
				if (ct.isCancellationRequested) {
					break;
				}
				try {
					const contributed = await provider.contribute(options, ct);
					for (const source of contributed) {
						sources.push(source);
					}
				} catch (err) {
					this._logService.warn(`[ContextEngine] provider "${provider.id}" failed`, err);
				}
			}
		}

		// 6. Allocate the budget — pack highest-priority sources first.
		const { included, dropped, totalTokens } = this._allocateBudget(sources, budget);

		const systemPrompt = this._buildSystemPrompt(workspaceSource?.text);

		return {
			systemPrompt,
			sources: included,
			tokenCount: totalTokens,
			budget,
			dropped,
		};
	}

	private _resolveBudget(): number {
		const configured = this._configurationService.getValue<number>('ai.context.tokenBudget');
		return typeof configured === 'number' && configured > 0 ? configured : DEFAULT_CONTEXT_TOKEN_BUDGET;
	}

	private _buildWorkspaceSource(): IAIContextSource | undefined {
		const workspace = this._workspaceContextService.getWorkspace();
		if (workspace.folders.length === 0) {
			return undefined;
		}
		const folderNames = workspace.folders.map(f => f.name).join(', ');
		const text = `Workspace: ${workspace.configuration ? workspace.configuration.toString() : folderNames}\nFolders: ${folderNames}`;
		return {
			kind: 'workspace',
			label: 'Workspace',
			text,
			priority: PRIORITY.workspace,
		};
	}

	private _buildSystemPrompt(workspaceText?: string): string {
		const base = 'You are an expert programming assistant embedded in VS Code. Use the provided context to give accurate, concise answers.';
		if (workspaceText) {
			return `${base}\n\n${workspaceText}`;
		}
		return base;
	}

	private _trimFile(text: string, budget: number): string {
		const maxChars = budget * CHARS_PER_TOKEN * 0.5; // reserve half the budget for the file
		if (text.length <= maxChars) {
			return text;
		}
		// Keep the beginning of the file — imports and top-level declarations
		// are usually the most informative for short queries.
		return text.slice(0, maxChars) + '\n… (truncated)';
	}

	/**
	 * Greedy budget allocator: sorts sources by descending priority and admits
	 * each one until the token budget is exhausted. Sources that would overflow
	 * the budget are reported in `dropped`.
	 */
	private _allocateBudget(sources: IAIContextSource[], budget: number): { included: IAIContextSource[]; dropped: IAIContextSource[]; totalTokens: number } {
		const sorted = [...sources].sort((a, b) => b.priority - a.priority);
		const included: IAIContextSource[] = [];
		const dropped: IAIContextSource[] = [];
		let totalTokens = 0;
		for (const source of sorted) {
			const tokens = this.estimateTokens(source.text);
			if (totalTokens + tokens <= budget) {
				included.push(source);
				totalTokens += tokens;
			} else {
				dropped.push(source);
			}
		}
		// Re-sort included by priority for stable presentation.
		included.sort((a, b) => b.priority - a.priority);
		return { included, dropped, totalTokens };
	}

	private _shortLabel(uri: URI): string {
		const path = uri.path;
		const segments = path.split('/');
		if (segments.length <= 2) {
			return path;
		}
		return segments.slice(-2).join('/');
	}
}

registerSingleton(IContextEngine, ContextEngine, InstantiationType.Delayed);
