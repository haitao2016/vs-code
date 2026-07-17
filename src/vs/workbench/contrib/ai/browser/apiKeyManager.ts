// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';

// [AI Editor] API Key manager

export const IApiKeyManager = createDecorator<IApiKeyManager>('IApiKeyManager');

/**
 * Provider identifiers supported by the API key manager.
 */
export type ApiKeyProvider = 'openai' | 'anthropic' | 'custom';

/**
 * Securely stores and retrieves API keys for the configured LLM providers.
 * Keys are persisted via VS Code's `ISecretStorageService` so they are
 * encrypted at rest (when encryption is available) and never written to
 * plain-text settings.
 */
export interface IApiKeyManager {
	readonly _serviceBrand: undefined;

	/** Persist the given API key for the provider. */
	storeApiKey(provider: ApiKeyProvider, key: string): Promise<void>;

	/** Retrieve the API key for the provider, if one is stored. */
	getApiKey(provider: ApiKeyProvider): Promise<string | undefined>;

	/** Delete the stored API key for the provider. */
	deleteApiKey(provider: ApiKeyProvider): Promise<void>;

	/** Whether an API key is currently stored for the provider. */
	hasApiKey(provider: ApiKeyProvider): Promise<boolean>;
}

const SECRET_KEY_PREFIX = 'ai.apiKey.';

function secretKeyFor(provider: ApiKeyProvider): string {
	return `${SECRET_KEY_PREFIX}${provider}`;
}

export class ApiKeyManager extends Disposable implements IApiKeyManager {
	declare readonly _serviceBrand: undefined;

	constructor(
		@ISecretStorageService private readonly _secretStorageService: ISecretStorageService,
	) {
		super();
	}

	async storeApiKey(provider: ApiKeyProvider, key: string): Promise<void> {
		const trimmed = key.trim();
		if (!trimmed) {
			await this.deleteApiKey(provider);
			return;
		}
		await this._secretStorageService.set(secretKeyFor(provider), trimmed);
	}

	async getApiKey(provider: ApiKeyProvider): Promise<string | undefined> {
		return this._secretStorageService.get(secretKeyFor(provider));
	}

	async deleteApiKey(provider: ApiKeyProvider): Promise<void> {
		await this._secretStorageService.delete(secretKeyFor(provider));
	}

	async hasApiKey(provider: ApiKeyProvider): Promise<boolean> {
		const key = await this.getApiKey(provider);
		return !!key;
	}
}

registerSingleton(IApiKeyManager, ApiKeyManager, InstantiationType.Delayed);
