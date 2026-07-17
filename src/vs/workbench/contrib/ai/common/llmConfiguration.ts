/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

// [AI Editor] LLM configuration constants

export const AI_CONFIG_SECTION = 'ai';

export const AI_PROVIDER_CONFIG = {
	// Provider selection
	provider: 'ai.provider',

	// OpenAI
	openaiApiKey: 'ai.openai.apiKey',
	openaiBaseUrl: 'ai.openai.baseUrl',
	openaiModel: 'ai.openai.model',

	// Anthropic
	anthropicApiKey: 'ai.anthropic.apiKey',
	anthropicBaseUrl: 'ai.anthropic.baseUrl',
	anthropicModel: 'ai.anthropic.model',

	// Ollama (local)
	ollamaBaseUrl: 'ai.ollama.baseUrl',
	ollamaModel: 'ai.ollama.model',

	// Custom (OpenAI-compatible)
	customApiKey: 'ai.custom.apiKey',
	customBaseUrl: 'ai.custom.baseUrl',
	customModel: 'ai.custom.model',

	// Chat settings
	chatTemperature: 'ai.chat.temperature',
	chatMaxTokens: 'ai.chat.maxTokens',
	chatSystemPrompt: 'ai.chat.systemPrompt',

	// Completion settings
	completionEnabled: 'ai.completion.enabled',
	completionTriggerDelay: 'ai.completion.triggerDelay',
	completionMaxTokens: 'ai.completion.maxTokens',
	completionTemperature: 'ai.completion.temperature',

	// Inline edit settings
	inlineEditEnabled: 'ai.inlineEdit.enabled',

	// Agent settings
	agentEnabled: 'ai.agent.enabled',
	agentAutoApproveReadOnly: 'ai.agent.autoApproveReadOnly',
	agentMaxIterations: 'ai.agent.maxIterations',
} as const;

export const DEFAULT_CONFIG_VALUES = {
	provider: 'openai' as const,
	openaiBaseUrl: 'https://api.openai.com/v1',
	openaiModel: 'gpt-4o',
	anthropicBaseUrl: 'https://api.anthropic.com',
	anthropicModel: 'claude-3-5-sonnet-20241022',
	ollamaBaseUrl: 'http://localhost:11434',
	ollamaModel: 'codellama',
	chatTemperature: 0.3,
	chatMaxTokens: 4096,
	chatSystemPrompt: 'You are an expert programming assistant. Provide clear, accurate, and concise code assistance.',
	completionEnabled: true,
	completionTriggerDelay: 300,
	completionMaxTokens: 128,
	completionTemperature: 0.2,
	inlineEditEnabled: true,
	agentEnabled: true,
	agentAutoApproveReadOnly: true,
	agentMaxIterations: 20,
} as const;

// Known model definitions
export const KNOWN_MODELS = {
	openai: [
		{ id: 'gpt-4o', name: 'GPT-4o', contextWindow: 128000, maxOutputTokens: 16384, supportsStreaming: true, supportsToolCalls: true, supportsVision: true, pricing: { inputPer1M: 2.5, outputPer1M: 10 } },
		{ id: 'gpt-4o-mini', name: 'GPT-4o Mini', contextWindow: 128000, maxOutputTokens: 16384, supportsStreaming: true, supportsToolCalls: true, supportsVision: true, pricing: { inputPer1M: 0.15, outputPer1M: 0.6 } },
		{ id: 'gpt-4-turbo', name: 'GPT-4 Turbo', contextWindow: 128000, maxOutputTokens: 4096, supportsStreaming: true, supportsToolCalls: true, supportsVision: true, pricing: { inputPer1M: 10, outputPer1M: 30 } },
		{ id: 'o1', name: 'o1', contextWindow: 200000, maxOutputTokens: 100000, supportsStreaming: false, supportsToolCalls: false, supportsVision: false, pricing: { inputPer1M: 15, outputPer1M: 60 } },
		{ id: 'o1-mini', name: 'o1 Mini', contextWindow: 128000, maxOutputTokens: 65536, supportsStreaming: false, supportsToolCalls: false, supportsVision: false, pricing: { inputPer1M: 3, outputPer1M: 12 } },
	],
	anthropic: [
		{ id: 'claude-3-5-sonnet-20241022', name: 'Claude 3.5 Sonnet', contextWindow: 200000, maxOutputTokens: 8192, supportsStreaming: true, supportsToolCalls: true, supportsVision: true, pricing: { inputPer1M: 3, outputPer1M: 15 } },
		{ id: 'claude-3-5-haiku-20241022', name: 'Claude 3.5 Haiku', contextWindow: 200000, maxOutputTokens: 8192, supportsStreaming: true, supportsToolCalls: true, supportsVision: true, pricing: { inputPer1M: 0.8, outputPer1M: 4 } },
		{ id: 'claude-3-opus-20240229', name: 'Claude 3 Opus', contextWindow: 200000, maxOutputTokens: 4096, supportsStreaming: true, supportsToolCalls: true, supportsVision: true, pricing: { inputPer1M: 15, outputPer1M: 75 } },
	],
	ollama: [
		{ id: 'codellama', name: 'Code Llama', contextWindow: 16384, maxOutputTokens: 2048, supportsStreaming: true, supportsToolCalls: false, supportsVision: false },
		{ id: 'llama3.1', name: 'Llama 3.1', contextWindow: 128000, maxOutputTokens: 4096, supportsStreaming: true, supportsToolCalls: false, supportsVision: false },
		{ id: 'qwen2.5-coder', name: 'Qwen 2.5 Coder', contextWindow: 32768, maxOutputTokens: 4096, supportsStreaming: true, supportsToolCalls: false, supportsVision: false },
		{ id: 'deepseek-coder-v2', name: 'DeepSeek Coder V2', contextWindow: 128000, maxOutputTokens: 4096, supportsStreaming: true, supportsToolCalls: false, supportsVision: false },
	],
} as const;
