/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

// [AI Editor] LLM HTTP fetcher with SSE / NDJSON streaming support

import type * as http from 'http';
import { CancellationToken } from '../../../../base/common/cancellation.js';

export interface ILLMResponse {
	readonly status: number;
	readonly body: string;
}

/**
 * Minimal structural view of the `http`/`https` module surface that this
 * module relies on. Both Node built-ins satisfy it; the union of their
 * types is not directly callable, so we narrow through this interface.
 */
type HttpModule = {
	request(options: http.RequestOptions, callback?: (res: http.IncomingMessage) => void): http.ClientRequest;
};

function hasHeader(headers: Record<string, string>, name: string): boolean {
	const lower = name.toLowerCase();
	return Object.keys(headers).some(h => h.toLowerCase() === lower);
}

function buildRequestOptions(
	parsed: URL,
	method: string,
	headers: Record<string, string> | undefined,
	body: string | undefined
): http.RequestOptions {
	const requestHeaders: Record<string, string> = { ...(headers ?? {}) };
	if (body !== undefined) {
		if (!hasHeader(requestHeaders, 'content-type')) {
			requestHeaders['Content-Type'] = 'application/json';
		}
		if (!hasHeader(requestHeaders, 'content-length')) {
			requestHeaders['Content-Length'] = Buffer.byteLength(body).toString();
		}
	}
	return {
		method,
		hostname: parsed.hostname,
		port: parsed.port ? Number(parsed.port) : undefined,
		path: parsed.pathname + parsed.search,
		headers: requestHeaders,
	};
}

async function resolveTransport(parsed: URL): Promise<HttpModule> {
	const mod = parsed.protocol === 'https:' ? await import('https') : await import('http');
	return mod as unknown as HttpModule;
}

/**
 * Stream a POST request and yield parsed SSE data payloads.
 *
 * Each yielded string is the joined `data:` payload of a single SSE event
 * (the `data: ` prefix and per-line trailing newlines are stripped). Comment
 * lines, `event:`/`id:`/`retry:` fields, and keep-alive events yield nothing.
 *
 * The iteration ends gracefully (without throwing) when `token` is cancelled.
 * Network or HTTP errors are thrown out of the async iterator.
 */
export async function* llmFetch(
	url: string,
	headers: Record<string, string> | undefined,
	body: string | undefined,
	token: CancellationToken,
	timeoutMs: number = 120000
): AsyncIterable<string> {
	let currentData: string[] = [];
	for await (const line of streamLines(url, 'POST', headers, body, token, timeoutMs)) {
		if (line === '') {
			// Blank line: end of the current SSE event.
			if (currentData.length > 0) {
				yield currentData.join('\n');
				currentData = [];
			}
			continue;
		}
		if (line.startsWith(':')) {
			continue; // comment / keep-alive
		}
		const colon = line.indexOf(':');
		const field = colon === -1 ? line : line.slice(0, colon);
		let value = colon === -1 ? '' : line.slice(colon + 1);
		if (value.startsWith(' ')) {
			value = value.slice(1);
		}
		if (field === 'data') {
			currentData.push(value);
		}
		// Other fields (event, id, retry) are ignored.
	}
	// Flush a trailing event that was not terminated by a blank line.
	if (currentData.length > 0) {
		yield currentData.join('\n');
	}
}

/**
 * Stream a POST request and yield raw, non-empty NDJSON lines (one JSON
 * object per line). Used by providers such as Ollama that do not use SSE.
 */
export async function* llmFetchNdjson(
	url: string,
	headers: Record<string, string> | undefined,
	body: string | undefined,
	token: CancellationToken,
	timeoutMs: number = 120000
): AsyncIterable<string> {
	for await (const line of streamLines(url, 'POST', headers, body, token, timeoutMs)) {
		if (line === '') {
			continue;
		}
		yield line;
	}
}

/**
 * Perform a one-shot HTTP request and resolve with the full response body.
 * Used for non-streaming calls such as connection tests. Rejects on network
 * errors, timeouts, or cancellation.
 */
export async function llmRequest(
	url: string,
	headers: Record<string, string> | undefined,
	body: string | undefined,
	token: CancellationToken,
	timeoutMs: number = 30000,
	method: string = 'POST'
): Promise<ILLMResponse> {
	const parsed = new URL(url);
	const transport = await resolveTransport(parsed);
	const options = buildRequestOptions(parsed, method, headers, body);

	return new Promise<ILLMResponse>((resolve, reject) => {
		let settled = false;
		let cancelListener: { dispose(): void } | undefined;

		const finish = (action: () => void): void => {
			if (settled) {
				return;
			}
			settled = true;
			cancelListener?.dispose();
			action();
		};

		const req = transport.request(options, (res: http.IncomingMessage) => {
			let responseBody = '';
			res.setEncoding('utf8');
			res.on('data', (chunk: string) => { responseBody += chunk; });
			res.on('end', () => {
				finish(() => resolve({ status: res.statusCode ?? 0, body: responseBody }));
			});
			res.on('error', (err: Error) => finish(() => reject(err)));
		});

		req.on('error', (err: Error) => finish(() => reject(err)));

		req.setTimeout(timeoutMs, () => {
			finish(() => reject(new Error(`Request timed out after ${timeoutMs}ms`)));
			req.destroy();
		});

		cancelListener = token.onCancellationRequested(() => {
			finish(() => reject(new Error('Cancelled')));
			req.destroy();
		});

		if (body !== undefined) {
			req.write(body);
		}
		req.end();
	});
}

/**
 * Core streaming routine: issues an HTTP request and yields complete text
 * lines from the response body (newline characters stripped, `\r\n`
 * normalised). Bridges Node's push-based streams to a pull-based async
 * iterator via a small promise queue.
 */
async function* streamLines(
	url: string,
	method: string,
	headers: Record<string, string> | undefined,
	body: string | undefined,
	token: CancellationToken,
	timeoutMs: number
): AsyncIterable<string> {
	const parsed = new URL(url);
	const transport = await resolveTransport(parsed);
	const options = buildRequestOptions(parsed, method, headers, body);

	type QueueItem = { kind: 'value'; value: string } | { kind: 'done' } | { kind: 'error'; error: unknown };
	const queue: QueueItem[] = [];
	const waiters: Array<{ resolve: (r: IteratorResult<string>) => void; reject: (e: unknown) => void }> = [];
	let settled = false;

	const enqueue = (item: QueueItem): void => {
		if (settled) {
			return;
		}
		const waiter = waiters.shift();
		if (waiter) {
			if (item.kind === 'value') {
				waiter.resolve({ value: item.value, done: false });
			} else if (item.kind === 'done') {
				settled = true;
				waiter.resolve({ value: undefined, done: true });
			} else {
				settled = true;
				waiter.reject(item.error);
			}
		} else {
			if (item.kind !== 'value') {
				settled = true;
			}
			queue.push(item);
		}
	};

	const nextPromise = (): Promise<IteratorResult<string>> => {
		const item = queue.shift();
		if (item) {
			if (item.kind === 'value') {
				return Promise.resolve({ value: item.value, done: false });
			} else if (item.kind === 'done') {
				return Promise.resolve({ value: undefined, done: true });
			}
			return Promise.reject(item.error);
		}
		return new Promise<IteratorResult<string>>((resolve, reject) => waiters.push({ resolve, reject }));
	};

	const req = transport.request(options, (res: http.IncomingMessage) => {
		if (res.statusCode !== undefined && (res.statusCode < 200 || res.statusCode >= 300)) {
			let errBody = '';
			res.setEncoding('utf8');
			res.on('data', (c: string) => { errBody += c; });
			res.on('end', () => {
				enqueue({ kind: 'error', error: new Error(`HTTP ${res.statusCode}: ${errBody}`) });
			});
			return;
		}

		let buffer = '';
		res.setEncoding('utf8');
		res.on('data', (chunk: string) => {
			buffer += chunk;
			let nl = buffer.indexOf('\n');
			while (nl !== -1) {
				const line = buffer.slice(0, nl).replace(/\r$/, '');
				buffer = buffer.slice(nl + 1);
				enqueue({ kind: 'value', value: line });
				nl = buffer.indexOf('\n');
			}
		});
		res.on('end', () => {
			if (buffer.length > 0) {
				enqueue({ kind: 'value', value: buffer.replace(/\r$/, '') });
				buffer = '';
			}
			enqueue({ kind: 'done' });
		});
		res.on('error', (err: Error) => enqueue({ kind: 'error', error: err }));
	});

	req.on('error', (err: Error) => enqueue({ kind: 'error', error: err }));

	req.setTimeout(timeoutMs, () => {
		req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
	});

	const cancelListener = token.onCancellationRequested(() => {
		enqueue({ kind: 'done' });
		req.destroy();
	});

	if (body !== undefined) {
		req.write(body);
	}
	req.end();

	try {
		while (true) {
			if (token.isCancellationRequested) {
				break;
			}
			const result = await nextPromise();
			if (result.done) {
				break;
			}
			yield result.value;
		}
	} finally {
		cancelListener.dispose();
		req.destroy();
	}
}
