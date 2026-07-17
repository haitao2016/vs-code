/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IChatChunk, IChatRequest, ICompletionChunk, ICompletionRequest, ILLMModel, ILLMProviderConfig, LLMProviderType } from './llmTypes.js';

// [AI Editor] LLM Provider interface

export interface ILLMProvider {
	readonly id: string;
	readonly type: LLMProviderType;
	readonly displayName: string;
	readonly models: readonly ILLMModel[];

	/**
	 * Send a chat completion request and stream back chunks.
	 */
	chat(request: IChatRequest, token: CancellationToken): AsyncIterable<IChatChunk>;

	/**
	 * Send a text completion request and stream back chunks.
	 */
	complete(request: ICompletionRequest, token: CancellationToken): AsyncIterable<ICompletionChunk>;

	/**
	 * Count tokens for the given text and model.
	 */
	countTokens(text: string, model: string): number;

	/**
	 * Test the connection to the provider.
	 */
	testConnection(token: CancellationToken): Promise<boolean>;

	/**
	 * Whether this provider is configured and ready to use.
	 */
	isConfigured(): boolean;
}

export interface ILLMProviderFactory {
	readonly type: LLMProviderType;
	create(config: ILLMProviderConfig): ILLMProvider;
}

export const PROVIDER_FACTORIES: Map<LLMProviderType, ILLMProviderFactory> = new Map();

export function registerProviderFactory(factory: ILLMProviderFactory): void {
	PROVIDER_FACTORIES.set(factory.type, factory);
}
