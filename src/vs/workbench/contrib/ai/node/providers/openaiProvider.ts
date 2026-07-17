/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

// [AI Editor] OpenAI LLM provider

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { KNOWN_MODELS } from '../../common/llmConfiguration.js';
import { ILLMProvider, registerProviderFactory } from '../../common/llmProvider.js';
import { IChatChunk, IChatRequest, ICompletionChunk, ICompletionRequest, ILLMModel, ILLMProviderConfig, ILLMToolCall, ILLMUsage } from '../../common/llmTypes.js';
import { llmFetch, llmRequest } from '../llmFetcher.js';

const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';

function toModels(): ILLMModel[] {
	return KNOWN_MODELS.openai.map(m => ({
		id: m.id,
		name: m.name,
		provider: 'openai',
		contextWindow: m.contextWindow,
		maxOutputTokens: m.maxOutputTokens,
		supportsStreaming: m.supportsStreaming,
		supportsToolCalls: m.supportsToolCalls,
		supportsVision: m.supportsVision,
		pricing: m.pricing,
	}));
}

export class OpenAIProvider implements ILLMProvider {
	readonly id = 'openai';
	readonly type = 'openai' as const;
	readonly displayName = 'OpenAI';
	readonly models: readonly ILLMModel[] = toModels();

	private readonly apiKey: string | undefined;
	private readonly baseUrl: string;

	constructor(config: ILLMProviderConfig) {
		this.apiKey = config.apiKey;
		this.baseUrl = (config.baseUrl || DEFAULT_OPENAI_BASE_URL).replace(/\/$/, '');
	}

	isConfigured(): boolean {
		return !!this.apiKey;
	}

	private authHeaders(): Record<string, string> {
		return { 'Authorization': `Bearer ${this.apiKey ?? ''}` };
	}

	async *chat(request: IChatRequest, token: CancellationToken): AsyncIterable<IChatChunk> {
		if (!this.isConfigured()) {
			throw new Error('OpenAI provider is not configured: missing API key');
		}

		const baseMessages = request.systemPrompt
			? [{ role: 'system' as const, content: request.systemPrompt }, ...request.messages]
			: request.messages;
		const messages = baseMessages.map(m => {
			const msg: Record<string, unknown> = { role: m.role, content: m.content };
			if (m.name) { msg.name = m.name; }
			if (m.toolCallId) { msg.tool_call_id = m.toolCallId; }
			return msg;
		});

		const payload: Record<string, unknown> = {
			model: request.model,
			messages,
			stream: true,
		};
		if (request.temperature !== undefined) { payload.temperature = request.temperature; }
		if (request.maxTokens !== undefined) { payload.max_tokens = request.maxTokens; }
		if (request.tools && request.tools.length > 0) { payload.tools = request.tools; }

		const url = `${this.baseUrl}/chat/completions`;

		for await (const line of llmFetch(url, this.authHeaders(), JSON.stringify(payload), token)) {
			if (token.isCancellationRequested) { break; }
			if (!line || line === '[DONE]') { continue; }

			let json: any;
			try {
				json = JSON.parse(line);
			} catch {
				continue;
			}

			const choice = json.choices?.[0];
			if (!choice) {
				if (json.usage) {
					yield { usage: toUsage(json.usage) };
				}
				continue;
			}

			const delta = choice.delta?.content;
			const toolCalls = choice.delta?.tool_calls;
			yield {
				delta: typeof delta === 'string' ? delta : undefined,
				role: choice.delta?.role,
				toolCalls: Array.isArray(toolCalls) ? toToolCalls(toolCalls) : undefined,
				finishReason: choice.finish_reason ?? undefined,
				usage: json.usage ? toUsage(json.usage) : undefined,
			};
		}
	}

	async *complete(request: ICompletionRequest, token: CancellationToken): AsyncIterable<ICompletionChunk> {
		if (!this.isConfigured()) {
			throw new Error('OpenAI provider is not configured: missing API key');
		}

		const payload: Record<string, unknown> = {
			model: request.model,
			prompt: request.prompt,
			stream: true,
		};
		if (request.suffix !== undefined) { payload.suffix = request.suffix; }
		if (request.temperature !== undefined) { payload.temperature = request.temperature; }
		if (request.maxTokens !== undefined) { payload.max_tokens = request.maxTokens; }
		if (request.stop) { payload.stop = request.stop; }

		const url = `${this.baseUrl}/completions`;

		for await (const line of llmFetch(url, this.authHeaders(), JSON.stringify(payload), token)) {
			if (token.isCancellationRequested) { break; }
			if (!line || line === '[DONE]') { continue; }

			let json: any;
			try {
				json = JSON.parse(line);
			} catch {
				continue;
			}

			const choice = json.choices?.[0];
			if (!choice) {
				if (json.usage) {
					yield { text: '', usage: toUsage(json.usage) };
				}
				continue;
			}

			yield {
				text: choice.text ?? '',
				finishReason: choice.finish_reason === 'length' ? 'length' : (choice.finish_reason ? 'stop' : undefined),
				usage: json.usage ? toUsage(json.usage) : undefined,
			};
		}
	}

	countTokens(text: string, _model: string): number {
		// Simple approximation: ~4 characters per token.
		return Math.ceil(text.length / 4);
	}

	async testConnection(token: CancellationToken): Promise<boolean> {
		if (!this.isConfigured()) { return false; }
		try {
			const res = await llmRequest(`${this.baseUrl}/models`, this.authHeaders(), undefined, token, 30000, 'GET');
			return res.status >= 200 && res.status < 300;
		} catch {
			return false;
		}
	}
}

function toUsage(u: any): ILLMUsage {
	return {
		promptTokens: u.prompt_tokens ?? 0,
		completionTokens: u.completion_tokens ?? 0,
		totalTokens: u.total_tokens ?? 0,
	};
}

function toToolCalls(calls: any[]): ILLMToolCall[] {
	return calls.map(c => ({
		id: c.id ?? '',
		type: 'function',
		function: {
			name: c.function?.name ?? '',
			arguments: c.function?.arguments ?? '',
		},
	}));
}

registerProviderFactory({
	type: 'openai',
	create: (config: ILLMProviderConfig) => new OpenAIProvider(config),
});
