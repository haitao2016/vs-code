/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

// [AI Editor] Ollama local LLM provider

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { KNOWN_MODELS } from '../../common/llmConfiguration.js';
import { ILLMProvider, registerProviderFactory } from '../../common/llmProvider.js';
import { IChatChunk, IChatRequest, ICompletionChunk, ICompletionRequest, ILLMModel, ILLMProviderConfig, ILLMUsage } from '../../common/llmTypes.js';
import { llmFetchNdjson, llmRequest } from '../llmFetcher.js';

const DEFAULT_OLLAMA_BASE_URL = 'http://localhost:11434';

function toModels(): ILLMModel[] {
	return KNOWN_MODELS.ollama.map(m => ({
		id: m.id,
		name: m.name,
		provider: 'ollama',
		contextWindow: m.contextWindow,
		maxOutputTokens: m.maxOutputTokens,
		supportsStreaming: m.supportsStreaming,
		supportsToolCalls: m.supportsToolCalls,
		supportsVision: m.supportsVision,
	}));
}

export class OllamaProvider implements ILLMProvider {
	readonly id = 'ollama';
	readonly type = 'ollama' as const;
	readonly displayName = 'Ollama (Local)';
	readonly models: readonly ILLMModel[] = toModels();

	private readonly baseUrl: string;

	constructor(config: ILLMProviderConfig) {
		this.baseUrl = (config.baseUrl || DEFAULT_OLLAMA_BASE_URL).replace(/\/$/, '');
	}

	isConfigured(): boolean {
		return !!this.baseUrl;
	}

	async *chat(request: IChatRequest, token: CancellationToken): AsyncIterable<IChatChunk> {
		const messages = request.systemPrompt
			? [{ role: 'system' as const, content: request.systemPrompt }, ...request.messages]
			: request.messages;

		const payload: Record<string, unknown> = {
			model: request.model,
			messages: messages.map(m => ({ role: m.role, content: m.content })),
			stream: true,
		};
		const options: Record<string, unknown> = {};
		if (request.temperature !== undefined) { options.temperature = request.temperature; }
		if (request.maxTokens !== undefined) { options.num_predict = request.maxTokens; }
		if (Object.keys(options).length > 0) { payload.options = options; }

		const url = `${this.baseUrl}/api/chat`;

		for await (const line of llmFetchNdjson(url, undefined, JSON.stringify(payload), token)) {
			if (token.isCancellationRequested) { break; }
			if (!line) { continue; }

			let json: any;
			try {
				json = JSON.parse(line);
			} catch {
				continue;
			}

			const content = json.message?.content;
			if (typeof content === 'string' && content.length > 0) {
				yield { delta: content };
			}

			if (json.done) {
				yield {
					finishReason: 'stop',
					usage: toUsage(json),
				};
			}
		}
	}

	async *complete(request: ICompletionRequest, token: CancellationToken): AsyncIterable<ICompletionChunk> {
		const payload: Record<string, unknown> = {
			model: request.model,
			prompt: request.prompt,
			stream: true,
		};
		if (request.suffix !== undefined) { payload.suffix = request.suffix; }
		const options: Record<string, unknown> = {};
		if (request.temperature !== undefined) { options.temperature = request.temperature; }
		if (request.maxTokens !== undefined) { options.num_predict = request.maxTokens; }
		if (request.stop) { options.stop = request.stop; }
		if (Object.keys(options).length > 0) { payload.options = options; }

		const url = `${this.baseUrl}/api/generate`;

		for await (const line of llmFetchNdjson(url, undefined, JSON.stringify(payload), token)) {
			if (token.isCancellationRequested) { break; }
			if (!line) { continue; }

			let json: any;
			try {
				json = JSON.parse(line);
			} catch {
				continue;
			}

			const text = json.response;
			if (typeof text === 'string' && text.length > 0) {
				yield { text };
			}

			if (json.done) {
				yield {
					text: '',
					finishReason: 'stop',
					usage: toUsage(json),
				};
			}
		}
	}

	countTokens(text: string, _model: string): number {
		// Simple approximation: ~4 characters per token.
		return Math.ceil(text.length / 4);
	}

	async testConnection(token: CancellationToken): Promise<boolean> {
		try {
			const res = await llmRequest(`${this.baseUrl}/api/tags`, undefined, undefined, token, 10000, 'GET');
			return res.status >= 200 && res.status < 300;
		} catch {
			return false;
		}
	}
}

function toUsage(json: any): ILLMUsage | undefined {
	const promptTokens = json.prompt_eval_count;
	const completionTokens = json.eval_count;
	if (promptTokens === undefined && completionTokens === undefined) {
		return undefined;
	}
	const input = promptTokens ?? 0;
	const output = completionTokens ?? 0;
	return {
		promptTokens: input,
		completionTokens: output,
		totalTokens: input + output,
	};
}

registerProviderFactory({
	type: 'ollama',
	create: (config: ILLMProviderConfig) => new OllamaProvider(config),
});
