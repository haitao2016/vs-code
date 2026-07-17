/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { EmbeddingVector, IEmbeddingEntry } from '../common/embeddingProvider.js';

// [AI Editor] In-memory vector store

export const IVectorStore = createDecorator<IVectorStore>('AIVectorStore');

/**
 * A search hit returned by {@link IVectorStore.search}.
 */
export interface IVectorSearchResult {
	readonly entry: IEmbeddingEntry;
	readonly score: number;
}

/**
 * Serialised form of the vector store persisted to disk. Keeping the schema
 * explicit makes it straightforward to migrate across versions.
 */
interface IVectorStoreSnapshot {
	readonly version: number;
	readonly model: string;
	readonly entries: IEmbeddingEntry[];
}

const SNAPSHOT_VERSION = 1;

/**
 * Compute the cosine similarity between two vectors. Returns 0 when either
 * vector has zero magnitude (e.g. all-zero embeddings).
 */
export function cosineSimilarity(a: EmbeddingVector, b: EmbeddingVector): number {
	const len = Math.min(a.length, b.length);
	if (len === 0) {
		return 0;
	}
	let dot = 0;
	let normA = 0;
	let normB = 0;
	for (let i = 0; i < len; i++) {
		const av = a[i];
		const bv = b[i];
		dot += av * bv;
		normA += av * av;
		normB += bv * bv;
	}
	const denom = Math.sqrt(normA) * Math.sqrt(normB);
	if (denom === 0) {
		return 0;
	}
	return dot / denom;
}

/**
 * Build a stable identifier for an embedding entry. The id encodes the file
 * path and line range so that re-indexing the same chunk replaces the
 * previous entry rather than duplicating it.
 */
export function buildEntryId(filePath: string, startLine: number, endLine: number): string {
	return `${filePath}::${startLine}-${endLine}`;
}

/**
 * In-memory vector store backed by a flat array of embeddings.
 *
 * The store is intentionally dependency-light: it keeps every embedding in
 * memory and performs a brute-force cosine-similarity scan on every query.
 * This is adequate for typical workspace sizes (tens of thousands of chunks)
 * and avoids pulling in an external vector DB. The store can persist its
 * contents to a JSON file under workspace storage so that embeddings survive
 * across restarts; the index manager triggers persistence after each batch.
 *
 * The store lives on the node side because persistence goes through the
 * node file system, but the search/indexing math itself is portable.
 */
export interface IVectorStore {
	readonly _serviceBrand: undefined;

	/**
	 * Number of entries currently stored.
	 */
	readonly size: number;

	/**
	 * Add (or replace, by id) a batch of embedding entries.
	 */
	add(items: IEmbeddingEntry[]): void;

	/**
	 * Return the top-`k` entries most similar to `query`, sorted by descending
	 * similarity score. The `query` vector must come from the same model used
	 * to produce the stored embeddings.
	 */
	search(query: EmbeddingVector, k: number, token?: CancellationToken): IVectorSearchResult[];

	/**
	 * Remove every entry whose file path matches `filePath`.
	 */
	remove(filePath: string): number;

	/**
	 * Remove every entry, leaving the store empty.
	 */
	clear(): void;

	/**
	 * Persist the current contents to a JSON file under workspace storage.
	 */
	persist(token?: CancellationToken): Promise<void>;

	/**
	 * Restore the contents from the on-disk snapshot, replacing any in-memory
	 * entries. Returns the number of entries restored.
	 */
	restore(token?: CancellationToken): Promise<number>;

	/**
	 * The model id recorded against the persisted snapshot. Useful to detect
	 * when the embedding model changed and a full reindex is required.
	 */
	readonly model: string | undefined;

	/**
	 * Set the model id used for persistence validation.
	 */
	setModel(model: string): void;
}

/**
 * Implementation of {@link IVectorStore}.
 */
export class VectorStore extends Disposable implements IVectorStore {
	declare readonly _serviceBrand: undefined;

	private _entries: IEmbeddingEntry[] = [];
	private _byId: Map<string, number> = new Map();
	private _byPath: Map<string, number[]> = new Map();
	private _model: string | undefined;

	constructor(
		@IFileService private readonly _fileService: IFileService,
		@ILogService private readonly _logService: ILogService,
		@IEnvironmentService private readonly _environmentService: IEnvironmentService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
	) {
		super();
	}

	get size(): number {
		return this._entries.length;
	}

	get model(): string | undefined {
		return this._model;
	}

	setModel(model: string): void {
		if (this._model && this._model !== model) {
			// Embeddings from a different model are not comparable — drop them.
			this._logService.info(`[VectorStore] model changed from "${this._model}" to "${model}", clearing ${this._entries.length} entries`);
			this.clear();
		}
		this._model = model;
	}

	add(items: IEmbeddingEntry[]): void {
		if (items.length === 0) {
			return;
		}
		for (const item of items) {
			const existingIndex = this._byId.get(item.id);
			if (existingIndex !== undefined) {
				this._entries[existingIndex] = item;
				continue;
			}
			const index = this._entries.length;
			this._entries.push(item);
			this._byId.set(item.id, index);
			const bucket = this._byPath.get(item.filePath);
			if (bucket) {
				bucket.push(index);
			} else {
				this._byPath.set(item.filePath, [index]);
			}
		}
	}

	search(query: EmbeddingVector, k: number, token?: CancellationToken): IVectorSearchResult[] {
		if (this._entries.length === 0 || k <= 0) {
			return [];
		}
		const results: IVectorSearchResult[] = [];
		for (let i = 0; i < this._entries.length; i++) {
			if (token?.isCancellationRequested) {
				return [];
			}
			const entry = this._entries[i];
			const score = cosineSimilarity(query, entry.embedding);
			results.push({ entry, score });
		}
		results.sort((a, b) => b.score - a.score);
		return results.slice(0, Math.min(k, results.length));
	}

	remove(filePath: string): number {
		const indices = this._byPath.get(filePath);
		if (!indices || indices.length === 0) {
			return 0;
		}
		const removed = indices.length;
		const indexSet = new Set(indices);
		const remaining = this._entries.filter((_, idx) => !indexSet.has(idx));
		this._rebuild(remaining);
		return removed;
	}

	clear(): void {
		this._entries = [];
		this._byId.clear();
		this._byPath.clear();
	}

	async persist(token?: CancellationToken): Promise<void> {
		if (token?.isCancellationRequested) {
			return;
		}
		const snapshot: IVectorStoreSnapshot = {
			version: SNAPSHOT_VERSION,
			model: this._model ?? '',
			entries: this._entries,
		};
		const uri = this._snapshotUri();
		if (!uri) {
			return;
		}
		try {
			const content = JSON.stringify(snapshot);
			await this._fileService.writeFile(uri, VSBuffer.wrap(new TextEncoder().encode(content)));
			this._logService.trace(`[VectorStore] persisted ${this._entries.length} entries to ${uri.toString()}`);
		} catch (err) {
			this._logService.error('[VectorStore] failed to persist snapshot', err);
		}
	}

	async restore(token?: CancellationToken): Promise<number> {
		if (token?.isCancellationRequested) {
			return 0;
		}
		const uri = this._snapshotUri();
		if (!uri) {
			return 0;
		}
		try {
			const exists = await this._fileService.exists(uri);
			if (!exists) {
				return 0;
			}
			const content = await this._fileService.readFile(uri);
			const text = new TextDecoder().decode(content.value.buffer);
			const parsed = JSON.parse(text) as IVectorStoreSnapshot;
			if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.entries)) {
				return 0;
			}
			this._rebuild(parsed.entries);
			this._model = parsed.model || undefined;
			this._logService.info(`[VectorStore] restored ${this._entries.length} entries from ${uri.toString()}`);
			return this._entries.length;
		} catch (err) {
			this._logService.error('[VectorStore] failed to restore snapshot', err);
			return 0;
		}
	}

	private _rebuild(entries: IEmbeddingEntry[]): void {
		this._entries = [];
		this._byId.clear();
		this._byPath.clear();
		for (const entry of entries) {
			const index = this._entries.length;
			this._entries.push(entry);
			this._byId.set(entry.id, index);
			const bucket = this._byPath.get(entry.filePath);
			if (bucket) {
				bucket.push(index);
			} else {
				this._byPath.set(entry.filePath, [index]);
			}
		}
	}

	private _snapshotUri(): URI | undefined {
		const workspace = this._workspaceContextService.getWorkspace();
		const folder = workspace.folders[0];
		const base = folder?.uri ?? this._environmentService.userRoamingDataHome;
		if (!base) {
			return undefined;
		}
		return URI.joinPath(base, '.ai-index', 'vector-store.json');
	}
}

registerSingleton(IVectorStore, VectorStore, InstantiationType.Delayed);
