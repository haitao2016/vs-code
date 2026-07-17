// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IChatChunk, IChatRequest, ICompletionChunk, ICompletionRequest, ILLMConnectionState, ILLMProviderConfig, ILLMModel, LLMProviderType } from '../common/llmTypes.js';
import { ILLMProvider, PROVIDER_FACTORIES } from '../common/llmProvider.js';
import { ILLMService } from '../common/llmService.js';
import { AI_PROVIDER_CONFIG, DEFAULT_CONFIG_VALUES, KNOWN_MODELS } from '../common/llmConfiguration.js';

// Lazy-loaded node-side provider registrations. The node providers use Node.js
// modules (https, fs, etc.) so they are imported via a side-effect module that
// registers all factories with `registerProviderFactory`.
let providerFactoriesRegistered = false;
async function ensureProviderFactoriesRegistered(): Promise<void> {
	if (providerFactoriesRegistered) {
		return;
	}
	providerFactoriesRegistered = true;
	try {
		// Dynamic import of the node-side registrations. The module is expected
		// to call `registerProviderFactory` for each provider type it supports.
		// Using a string literal so the bundler can statically analyze it.
		await import('../node/providers/index.js');
	} catch (err) {
		// Providers may not be available in this environment (e.g. browser-only).
		// The service will fall back to known model metadata only.
		providerFactoriesRegistered = false;
		throw err;
	}
}

const STORAGE_KEY_ACTIVE_PROVIDER = 'ai.activeProviderType';
const STORAGE_KEY_ACTIVE_MODEL = 'ai.activeModel';

/**
 * Known models keyed by provider type. Used as a fallback when a real provider
 * instance cannot be created (e.g. missing API key in the current session).
 */
function knownModelsFor(type: LLMProviderType): ILLMModel[] {
	const list = (KNOWN_MODELS as Record<string, readonly Omit<ILLMModel, 'provider'>[] | undefined>)[type];
	if (!list) {
		return [];
	}
	return list.map(m => ({ ...m, provider: type }));
}

/**
 * LLM Service implementation.
 *
 * - Reads provider configuration from `IConfigurationService`.
 * - Persists the user-selected active model in `IStorageService`.
 * - Creates provider instances on-demand via the registered factories.
 * - Exposes the `ILLMService` surface used by chat / inline edit / agents.
 */
export class LLMService extends Disposable implements ILLMService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeProvider = this._register(new Emitter<void>());
	readonly onDidChangeProvider: Event<void> = this._onDidChangeProvider.event;

	private readonly _onDidChangeConnectionState = this._register(new Emitter<ILLMConnectionState>());
	readonly onDidChangeConnectionState: Event<ILLMConnectionState> = this._onDidChangeConnectionState.event;

	private _activeProviderType: LLMProviderType;
	private _activeModel: string;
	private _provider: ILLMProvider | undefined;
	private _connectionState: ILLMConnectionState;

	constructor(
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IStorageService private readonly _storageService: IStorageService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();

		// Resolve the active provider / model from storage, falling back to the
		// configuration defaults.
		this._activeProviderType = this._readActiveProviderType();
		this._activeModel = this._readActiveModel();

		this._connectionState = {
			provider: this._activeProviderType,
			status: 'disconnected',
		};

		// React to configuration changes that affect the active provider.
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AI_PROVIDER_CONFIG.provider) ||
				e.affectsConfiguration(`ai.${this._activeProviderType}`)) {
				this._logService.trace('[LLMService] configuration changed, resetting provider instance');
				this._provider = undefined;
				this._refreshConnectionState();
				this._onDidChangeProvider.fire();
			}
		}));
	}

	private _readActiveProviderType(): LLMProviderType {
		const stored = this._storageService.get(STORAGE_KEY_ACTIVE_PROVIDER, StorageScope.APPLICATION);
		if (stored === 'openai' || stored === 'anthropic' || stored === 'ollama' || stored === 'custom') {
			return stored;
		}
		return this._configurationService.getValue<LLMProviderType>(AI_PROVIDER_CONFIG.provider) ?? DEFAULT_CONFIG_VALUES.provider;
	}

	private _readActiveModel(): string {
		const stored = this._storageService.get(STORAGE_KEY_ACTIVE_MODEL, StorageScope.APPLICATION);
		if (stored) {
			return stored;
		}
		const fromConfig = this._configurationService.getValue<string>(this._providerModelKey(this._activeProviderType));
		if (fromConfig) {
			return fromConfig;
		}
		const fallback = knownModelsFor(this._activeProviderType)[0]?.id;
		return fallback ?? 'gpt-4o';
	}

	private _providerApiKeyKey(type: LLMProviderType): string {
		return `ai.${type}.apiKey`;
	}

	private _providerBaseUrlKey(type: LLMProviderType): string {
		return `ai.${type}.baseUrl`;
	}

	private _providerModelKey(type: LLMProviderType): string {
		switch (type) {
			case 'openai': return AI_PROVIDER_CONFIG.openaiModel;
			case 'anthropic': return AI_PROVIDER_CONFIG.anthropicModel;
			case 'ollama': return AI_PROVIDER_CONFIG.ollamaModel;
			case 'custom': return AI_PROVIDER_CONFIG.customModel;
		}
	}

	private _buildProviderConfig(type: LLMProviderType): ILLMProviderConfig {
		const apiKey = this._configurationService.getValue<string>(this._providerApiKeyKey(type)) || undefined;
		const baseUrl = this._configurationService.getValue<string>(this._providerBaseUrlKey(type)) || undefined;
		const defaultModel = this._configurationService.getValue<string>(this._providerModelKey(type)) || undefined;
		return { type, apiKey, baseUrl, defaultModel };
	}

	private async _getOrCreateProvider(): Promise<ILLMProvider | undefined> {
		if (this._provider) {
			return this._provider;
		}
		try {
			await ensureProviderFactoriesRegistered();
		} catch (err) {
			this._logService.error('[LLMService] failed to register provider factories', err);
			return undefined;
		}
		const factory = PROVIDER_FACTORIES.get(this._activeProviderType);
		if (!factory) {
			this._logService.trace(`[LLMService] no factory registered for provider "${this._activeProviderType}"`);
			return undefined;
		}
		const config = this._buildProviderConfig(this._activeProviderType);
		this._provider = factory.create(config);
		return this._provider;
	}

	private _refreshConnectionState(): void {
		const provider = this._provider;
		this._connectionState = {
			provider: this._activeProviderType,
			status: provider?.isConfigured() ? 'connected' : 'disconnected',
			models: provider ? provider.models : knownModelsFor(this._activeProviderType),
		};
		this._onDidChangeConnectionState.fire(this._connectionState);
	}

	getActiveProviderType(): LLMProviderType {
		return this._activeProviderType;
	}

	setActiveProviderType(type: LLMProviderType): void {
		if (type === this._activeProviderType) {
			return;
		}
		this._activeProviderType = type;
		this._storageService.store(STORAGE_KEY_ACTIVE_PROVIDER, type, StorageScope.APPLICATION, StorageTarget.USER);

		// Reset cached provider instance — a different provider type needs a new instance.
		this._provider = undefined;

		// Pick a sensible active model for the new provider.
		const fromConfig = this._configurationService.getValue<string>(this._providerModelKey(type));
		const firstKnown = knownModelsFor(type)[0]?.id;
		this._activeModel = fromConfig || firstKnown || this._activeModel;
		this._storageService.store(STORAGE_KEY_ACTIVE_MODEL, this._activeModel, StorageScope.APPLICATION, StorageTarget.USER);

		this._refreshConnectionState();
		this._onDidChangeProvider.fire();
	}

	getActiveModel(): string {
		return this._activeModel;
	}

	setActiveModel(model: string): void {
		if (model === this._activeModel) {
			return;
		}
		this._activeModel = model;
		this._storageService.store(STORAGE_KEY_ACTIVE_MODEL, model, StorageScope.APPLICATION, StorageTarget.USER);
		this._onDidChangeProvider.fire();
	}

	getModels(): readonly ILLMModel[] {
		if (this._provider) {
			return this._provider.models;
		}
		return knownModelsFor(this._activeProviderType);
	}

	getAllModels(): readonly ILLMModel[] {
		const all: ILLMModel[] = [];
		const types: LLMProviderType[] = ['openai', 'anthropic', 'ollama', 'custom'];
		for (const type of types) {
			const provider = this._activeProviderType === type ? this._provider : undefined;
			const models = provider ? provider.models : knownModelsFor(type);
			all.push(...models);
		}
		return all;
	}

	async *chat(request: IChatRequest, token: CancellationToken): AsyncIterable<IChatChunk> {
		const provider = await this._getOrCreateProvider();
		if (!provider) {
			throw new Error(`LLM provider "${this._activeProviderType}" is not available. Configure it in Settings.`);
		}
		yield* provider.chat({ ...request, model: request.model || this._activeModel }, token);
	}

	async *complete(request: ICompletionRequest, token: CancellationToken): AsyncIterable<ICompletionChunk> {
		const provider = await this._getOrCreateProvider();
		if (!provider) {
			throw new Error(`LLM provider "${this._activeProviderType}" is not available. Configure it in Settings.`);
		}
		yield* provider.complete({ ...request, model: request.model || this._activeModel }, token);
	}

	countTokens(text: string, model?: string): number {
		if (this._provider) {
			return this._provider.countTokens(text, model ?? this._activeModel);
		}
		// Rough heuristic fallback: ~4 chars per token.
		return Math.ceil(text.length / 4);
	}

	async testConnection(token: CancellationToken): Promise<boolean> {
		const provider = await this._getOrCreateProvider();
		if (!provider) {
			this._connectionState = { ...this._connectionState, status: 'error', error: 'No provider available' };
			this._onDidChangeConnectionState.fire(this._connectionState);
			return false;
		}
		this._connectionState = { ...this._connectionState, status: 'checking' };
		this._onDidChangeConnectionState.fire(this._connectionState);
		try {
			const ok = await provider.testConnection(token);
			this._connectionState = {
				provider: this._activeProviderType,
				status: ok ? 'connected' : 'error',
				error: ok ? undefined : 'Connection test failed',
				models: provider.models,
			};
		} catch (err) {
			this._connectionState = {
				provider: this._activeProviderType,
				status: 'error',
				error: err instanceof Error ? err.message : String(err),
				models: provider.models,
			};
		}
		this._onDidChangeConnectionState.fire(this._connectionState);
		return this._connectionState.status === 'connected';
	}

	getConnectionState(): ILLMConnectionState {
		return this._connectionState;
	}

	isConfigured(): boolean {
		const config = this._buildProviderConfig(this._activeProviderType);
		if (this._activeProviderType === 'ollama') {
			// Ollama does not require an API key — a base URL is sufficient.
			return !!config.baseUrl;
		}
		return !!config.apiKey;
	}
}

registerSingleton(ILLMService, LLMService, InstantiationType.Delayed);
