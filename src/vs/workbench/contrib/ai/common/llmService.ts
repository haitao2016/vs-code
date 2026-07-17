/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IChatChunk, IChatRequest, ICompletionChunk, ICompletionRequest, ILLMConnectionState, ILLMModel, LLMProviderType } from './llmTypes.js';

// [AI Editor] LLM Service interface

export const ILLMService = createDecorator<ILLMService>('ILLMService');

export interface ILLMService {
	readonly _serviceBrand: undefined;

	/**
	 * Fired when the active provider or model changes.
	 */
	readonly onDidChangeProvider: Event<void>;

	/**
	 * Fired when connection state changes.
	 */
	readonly onDidChangeConnectionState: Event<ILLMConnectionState>;

	/**
	 * Get the current active provider type.
	 */
	getActiveProviderType(): LLMProviderType;

	/**
	 * Set the active provider type.
	 */
	setActiveProviderType(type: LLMProviderType): void;

	/**
	 * Get the current active model.
	 */
	getActiveModel(): string;

	/**
	 * Set the active model.
	 */
	setActiveModel(model: string): void;

	/**
	 * Get all available models for the current provider.
	 */
	getModels(): readonly ILLMModel[];

	/**
	 * Get all available models across all providers.
	 */
	getAllModels(): readonly ILLMModel[];

	/**
	 * Send a chat request using the active or specified model.
	 */
	chat(request: IChatRequest, token: CancellationToken): AsyncIterable<IChatChunk>;

	/**
	 * Send a completion request.
	 */
	complete(request: ICompletionRequest, token: CancellationToken): AsyncIterable<ICompletionChunk>;

	/**
	 * Count tokens for the given text.
	 */
	countTokens(text: string, model?: string): number;

	/**
	 * Test connection to the active provider.
	 */
	testConnection(token: CancellationToken): Promise<boolean>;

	/**
	 * Get the current connection state.
	 */
	getConnectionState(): ILLMConnectionState;

	/**
	 * Whether the LLM service is configured and ready.
	 */
	isConfigured(): boolean;
}
