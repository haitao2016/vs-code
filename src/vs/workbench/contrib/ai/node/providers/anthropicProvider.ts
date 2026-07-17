/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

// [AI Editor] Anthropic LLM provider

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { KNOWN_MODELS } from '../../common/llmConfiguration.js';
import { ILLMProvider, registerProviderFactory } from '../../common/llmProvider.js';
import { IChatChunk, IChatRequest, ICompletionChunk, ICompletionRequest, ILLMModel, ILLMProviderConfig, ILLMUsage } from '../../common/llmTypes.js';
import { llmFetch, llmRequest } from '../llmFetcher.js';

const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 4096;

function toModels(): ILLMModel[] {
	return KNOWN_MODELS.anthropic.map(m => ({
		id: m.id,
		name: m.name,
		provider: 'anthropic',
		contextWindow: m.contextWindow,
		maxOutputTokens: m.maxOutputTokens,
		supportsStreaming: m.supportsStreaming,
		supportsToolCalls: m.supportsToolCalls,
		supportsVision: m.supportsVision,
		pricing: m.pricing,
	}));
}

export class AnthropicProvider implements ILLMProvider {
	readonly id = 'anthropic';
	readonly type = 'anthropic' as const;
	readonly displayName = 'Anthropic';
	readonly models: readonly ILLMModel[] = toModels();

	private readonly apiKey: string | undefined;
	private readonly baseUrl: string;

	constructor(config: ILLMProviderConfig) {
		this.apiKey = config.apiKey;
		this.baseUrl = (config.baseUrl || DEFAULT_ANTHROPIC_BASE_URL).replace(/\/$/, '');
	}

	isConfigured(): boolean {
		return !!this.apiKey;
	}

	private authHeaders(): Record<string, string> {
		return {
			'x-api-key': this.apiKey ?? '',
			'anthropic-version': ANTHROPIC_VERSION,
		};
	}

	async *chat(request: IChatRequest, token: CancellationToken): AsyncIterable<IChatChunk> {
		if (!this.isConfigured()) {
			throw new Error('Anthropic provider is not configured: missing API key');
		}

		const payload: Record<string, unknown> = {
			model: request.model,
			messages: request.messages.map(m => ({ role: m.role, content: m.content })),
			stream: true,
			max_tokens: request.maxTokens ?? DEFAULT_MAX_TOKENS,
		};
		if (request.systemPrompt) { payload.system = request.systemPrompt; }
		if (request.temperature !== undefined) { payload.temperature = request.temperature; }

		const url = `${this.baseUrl}/v1/messages`;

		let inputTokens = 0;
		let outputTokens = 0;

		for await (const line of llmFetch(url, this.authHeaders(), JSON.stringify(payload), token)) {
			if (token.isCancellationRequested) { break; }
			if (!line) { continue; }

			let json: any;
			try {
				json = JSON.parse(line);
			} catch {
				continue;
			}

			switch (json.type) {
				case 'message_start': {
					inputTokens = json.message?.usage?.input_tokens ?? 0;
					break;
				}
				case 'content_block_delta': {
					const text = json.delta?.text;
					if (typeof text === 'string' && text.length > 0) {
						yield { delta: text };
					}
					break;
				}
				case 'message_delta': {
					if (json.usage?.output_tokens !== undefined) {
						outputTokens = json.usage.output_tokens;
					}
					const stopReason = json.delta?.stop_reason;
					if (stopReason) {
						yield {
							finishReason: mapStopReason(stopReason),
							usage: buildUsage(inputTokens, outputTokens),
						};
					}
					break;
				}
				// message_stop, ping, content_block_start/stop: no payload to emit.
			}
		}
	}

	async *complete(request: ICompletionRequest, token: CancellationToken): AsyncIterable<ICompletionChunk> {
		if (!this.isConfigured()) {
			throw new Error('Anthropic provider is not configured: missing API key');
		}

		// Legacy /v1/complete endpoint natively supports prompt + suffix
		// (fill-in-the-middle) and streaming.
		const payload: Record<string, unknown> = {
			model: request.model,
			prompt: request.prompt,
			stream: true,
			max_tokens_to_sample: request.maxTokens ?? DEFAULT_MAX_TOKENS,
		};
		if (request.suffix !== undefined) { payload.suffix = request.suffix; }
		if (request.temperature !== undefined) { payload.temperature = request.temperature; }
		if (request.stop) { payload.stop_sequences = request.stop; }

		const url = `${this.baseUrl}/v1/complete`;

		for await (const line of llmFetch(url, this.authHeaders(), JSON.stringify(payload), token)) {
			if (token.isCancellationRequested) { break; }
			if (!line) { continue; }

			let json: any;
			try {
				json = JSON.parse(line);
			} catch {
				continue;
			}

			if (json.type === 'ping') {
				continue;
			}

			const text = json.completion ?? json.delta?.text ?? '';
			if (typeof text === 'string' && text.length > 0) {
				yield { text };
			}

			if (json.stop_reason) {
				yield {
					text: '',
					finishReason: json.stop_reason === 'max_tokens' ? 'length' : 'stop',
				};
			}
		}
	}

	countTokens(text: string, _model: string): number {
		// Simple approximation: ~4 characters per token.
		return Math.ceil(text.length / 4);
	}

	async testConnection(token: CancellationToken): Promise<boolean> {
		if (!this.isConfigured()) { return false; }
		try {
			// Anthropic exposes no "list models" endpoint, so validate
			// credentials with a minimal messages request.
			const payload = JSON.stringify({
				model: this.models[0]?.id ?? 'claude-3-5-haiku-20241022',
				max_tokens: 1,
				messages: [{ role: 'user', content: 'ping' }],
			});
			const res = await llmRequest(`${this.baseUrl}/v1/messages`, this.authHeaders(), payload, token, 30000, 'POST');
			return res.status >= 200 && res.status < 300;
		} catch {
			return false;
		}
	}
}

function mapStopReason(reason: string): 'stop' | 'length' | 'tool_calls' | 'content_filter' {
	switch (reason) {
		case 'max_tokens': return 'length';
		case 'tool_use': return 'tool_calls';
		case 'end_turn':
		case 'stop_sequence':
		default: return 'stop';
	}
}

function buildUsage(inputTokens: number, outputTokens: number): ILLMUsage {
	return {
		promptTokens: inputTokens,
		completionTokens: outputTokens,
		totalTokens: inputTokens + outputTokens,
	};
}

registerProviderFactory({
	type: 'anthropic',
	create: (config: ILLMProviderConfig) => new AnthropicProvider(config),
});
