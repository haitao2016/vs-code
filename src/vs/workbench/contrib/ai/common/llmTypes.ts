/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

// [AI Editor] LLM Provider types

export type LLMRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ILLMMessage {
	readonly role: LLMRole;
	readonly content: string;
	readonly name?: string;
	readonly toolCallId?: string;
}

export interface ILLMModel {
	readonly id: string;
	readonly name: string;
	readonly provider: string;
	readonly contextWindow: number;
	readonly maxOutputTokens: number;
	readonly supportsStreaming: boolean;
	readonly supportsToolCalls: boolean;
	readonly supportsVision: boolean;
	readonly pricing?: {
		readonly inputPer1M: number;
		readonly outputPer1M: number;
	};
}

export type LLMProviderType = 'openai' | 'anthropic' | 'ollama' | 'custom';

export interface ILLMProviderConfig {
	readonly type: LLMProviderType;
	readonly apiKey?: string;
	readonly baseUrl?: string;
	readonly defaultModel?: string;
}

export interface IChatRequest {
	readonly model: string;
	readonly messages: ILLMMessage[];
	readonly temperature?: number;
	readonly maxTokens?: number;
	readonly stream?: boolean;
	readonly tools?: ILLMToolDefinition[];
	readonly systemPrompt?: string;
}

export interface ICompletionRequest {
	readonly model: string;
	readonly prompt: string;
	readonly suffix?: string;
	readonly temperature?: number;
	readonly maxTokens?: number;
	readonly stream?: boolean;
	readonly stop?: string[];
}

export interface ILLMToolDefinition {
	readonly type: 'function';
	readonly function: {
		readonly name: string;
		readonly description: string;
		readonly parameters: Record<string, unknown>;
	};
}

export interface IChatChunk {
	readonly delta?: string;
	readonly role?: LLMRole;
	readonly toolCalls?: ILLMToolCall[];
	readonly finishReason?: 'stop' | 'length' | 'tool_calls' | 'content_filter';
	readonly usage?: ILLMUsage;
}

export interface ICompletionChunk {
	readonly text: string;
	readonly finishReason?: 'stop' | 'length';
	readonly usage?: ILLMUsage;
}

export interface ILLMToolCall {
	readonly id: string;
	readonly type: 'function';
	readonly function: {
		readonly name: string;
		readonly arguments: string;
	};
}

export interface ILLMUsage {
	readonly promptTokens: number;
	readonly completionTokens: number;
	readonly totalTokens: number;
}

export interface ILLMError {
	readonly type: 'authentication' | 'rate_limit' | 'network' | 'invalid_request' | 'server' | 'unknown';
	readonly message: string;
	readonly statusCode?: number;
	readonly retryable: boolean;
}

export type LLMConnectionStatus = 'connected' | 'disconnected' | 'error' | 'checking';

export interface ILLMConnectionState {
	readonly provider: LLMProviderType;
	readonly status: LLMConnectionStatus;
	readonly error?: string;
	readonly models?: readonly ILLMModel[];
}

export const ILLM_SERVICE_STATE_CHANGED = 'llm:serviceStateChanged';
