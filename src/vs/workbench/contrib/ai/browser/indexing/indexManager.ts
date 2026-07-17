/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { URI } from '../../../../../base/common/uri.js';
import { extname } from '../../../../../base/common/path.js';
import { IFileService, IFileStat } from '../../../../../platform/files/common/files.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IWorkspaceContextService, IWorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IStatusbarService } from '../../../../services/statusbar/browser/statusbar.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { CodeChunker, ICodeChunk } from '../../common/codeChunker.js';
import { EMBEDDING_PROVIDER_FACTORIES } from '../../common/embeddingProvider.js';
import { IEmbeddingEntry, IEmbeddingProvider } from '../../common/embeddingProvider.js';
import { ILLMProviderConfig, LLMProviderType } from '../../common/llmTypes.js';
import { AI_PROVIDER_CONFIG } from '../../common/llmConfiguration.js';
import { IVectorStore, IVectorSearchResult } from '../../node/vectorStore.js';
import { IndexStatusWidget } from './indexStatusWidget.js';

// [AI Editor] Index manager service

export const IIndexManager = createDecorator<IIndexManager>('AIIndexManager');

/**
 * High-level state of the indexing pipeline.
 */
export type IndexState = 'stopped' | 'idle' | 'indexing' | 'paused' | 'error';

/**
 * Progress information reported by the index manager during an indexing pass.
 */
export interface IIndexProgress {
	/** 0..1 fraction of files processed in the current pass. */
	readonly fraction: number;
	/** Number of files processed so far. */
	readonly processed: number;
	/** Total number of files queued for the current pass. */
	readonly total: number;
	/** Number of chunks added/updated in the current pass. */
	readonly chunks: number;
}

/**
 * A semantic search result returned by {@link IIndexManager.search}.
 */
export interface ISemanticSearchResult {
	readonly filePath: string;
	readonly startLine: number;
	readonly endLine: number;
	readonly text: string;
	readonly language: string;
	readonly score: number;
}

/**
 * The index manager owns the semantic code index lifecycle:
 *
 *  - It walks the workspace for source files, splits them with the
 *    {@link CodeChunker}, generates embeddings via an
 *    {@link IEmbeddingProvider}, and stores them in the {@link IVectorStore}.
 *  - It watches the file system for changes and incrementally re-indexes
 *    affected files.
 *  - It exposes a `search` API that the context engine consumes to retrieve
 *    semantically relevant code snippets.
 *  - It reports progress through the {@link IndexStatusWidget} on the status
 *    bar so the user always knows what the AI is doing.
 *
 * Indexing runs in the background: the manager processes files in small
 * batches and yields to the event loop between batches so that the UI never
 * blocks on indexing work.
 */
export interface IIndexManager {
	readonly _serviceBrand: undefined;

	/**
	 * Fired when the indexing state changes (started, paused, stopped, …).
	 */
	readonly onDidChangeState: Event<IndexState>;

	/**
	 * Fired while indexing, reporting incremental progress.
	 */
	readonly onDidChangeProgress: Event<IIndexProgress>;

	/**
	 * Current state of the index manager.
	 */
	readonly state: IndexState;

	/**
	 * Whether the index is ready to answer queries.
	 */
	isReady(): boolean;

	/**
	 * Start (or resume) background indexing of the workspace.
	 */
	start(): Promise<void>;

	/**
	 * Pause the current indexing pass. Already-indexed entries remain queryable.
	 */
	pause(): void;

	/**
	 * Stop indexing and clear the in-memory index. The on-disk snapshot is
	 * preserved so a subsequent `start()` can restore it.
	 */
	stop(): void;

	/**
	 * Drop the entire index and rebuild it from scratch.
	 */
	reindex(): Promise<void>;

	/**
	 * Run a semantic search against the index. Returns the top-`k` most
	 * similar chunks to `query`. Returns an empty array when the index is
	 * empty or not ready.
	 */
	search(query: string, k: number, token?: CancellationToken): Promise<ISemanticSearchResult[]>;

	/**
	 * Number of chunks currently indexed.
	 */
	readonly indexSize: number;
}

/**
 * File extensions that the index manager considers to be source code. Files
 * with other extensions are silently ignored by the walker.
 */
const INDEXED_EXTENSIONS = new Set([
	'.ts', '.tsx', '.mts', '.cts',
	'.js', '.jsx', '.mjs', '.cjs',
	'.py', '.pyi',
	'.go', '.rs', '.java', '.kt', '.scala', '.clj',
	'.rb', '.php', '.swift', '.dart',
	'.c', '.h', '.cpp', '.cc', '.cxx', '.hpp',
	'.cs', '.lua', '.json', '.yaml', '.yml', '.md',
]);

/**
 * Directories that are never traversed by the index walker.
 */
const IGNORED_DIR_PATTERNS = new Set([
	'node_modules', '.git', '.svn', '.hg', 'dist', 'build', 'out',
	'.ai-index', '.vscode', '.idea', '__pycache__', '.next', '.nuxt',
	'target', 'bin', 'obj', '.cache', 'coverage',
]);

const INDEXING_BATCH_SIZE = 8;
const INDEXING_BATCH_DELAY_MS = 16; // yield to the UI between batches
const DEFAULT_EMBEDDING_MODEL = 'text-embedding-3-small';

/**
 * Implementation of {@link IIndexManager}.
 */
export class IndexManager extends Disposable implements IIndexManager {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeState = this._register(new Emitter<IndexState>());
	readonly onDidChangeState: Event<IndexState> = this._onDidChangeState.event;

	private readonly _onDidChangeProgress = this._register(new Emitter<IIndexProgress>());
	readonly onDidChangeProgress: Event<IIndexProgress> = this._onDidChangeProgress.event;

	private _state: IndexState = 'stopped';
	private _indexingTokenSource: CancellationTokenSource | undefined;
	private _embeddingProvider: IEmbeddingProvider | undefined;
	private _statusWidget: IndexStatusWidget;
	private _fileWatcher: IDisposable | undefined;
	private _pendingChanges: Set<string> = new Set();
	private _incrementalScheduler: RunOnceScheduler;

	constructor(
		@IFileService private readonly _fileService: IFileService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@ILogService private readonly _logService: ILogService,
		@IStatusbarService private readonly _statusbarService: IStatusbarService,
		@IVectorStore private readonly _vectorStore: IVectorStore,
	) {
		super();

		this._statusWidget = this._register(new IndexStatusWidget(this._statusbarService));

		// Coalesce bursts of file change events into a single re-indexing pass
		// to avoid thrashing the embedding API.
		this._incrementalScheduler = this._register(new RunOnceScheduler(() => this._processIncremental(), 1000));
	}

	get state(): IndexState {
		return this._state;
	}

	get indexSize(): number {
		return this._vectorStore.size;
	}

	isReady(): boolean {
		return (this._state === 'idle' || this._state === 'indexing' || this._state === 'paused')
			&& this._vectorStore.size > 0;
	}

	private setState(state: IndexState): void {
		if (this._state === state) {
			return;
		}
		this._state = state;
		this._onDidChangeState.fire(state);
		this._syncStatusWidget();
	}

	private _syncStatusWidget(): void {
		switch (this._state) {
			case 'indexing':
				this._statusWidget.showIndexing(0);
				break;
			case 'idle':
				this._statusWidget.showReady();
				break;
			case 'error':
				this._statusWidget.showError();
				break;
			case 'stopped':
				this._statusWidget.showIdle();
				break;
			case 'paused':
				this._statusWidget.showIdle();
				break;
		}
	}

	/**
	 * Resolve (and cache) an embedding provider instance from the configured
	 * provider type and credentials. Mirrors the lazy resolution strategy of
	 * the LLM service.
	 */
	private async _getEmbeddingProvider(): Promise<IEmbeddingProvider | undefined> {
		if (this._embeddingProvider) {
			return this._embeddingProvider;
		}
		const providerType = this._configurationService.getValue<LLMProviderType>(AI_PROVIDER_CONFIG.provider) ?? 'openai';
		const factory = EMBEDDING_PROVIDER_FACTORIES.get(providerType);
		if (!factory) {
			this._logService.trace(`[IndexManager] no embedding factory for provider "${providerType}"`);
			return undefined;
		}
		const config: ILLMProviderConfig = {
			type: providerType,
			apiKey: this._configurationService.getValue<string>(`ai.${providerType}.apiKey`) || undefined,
			baseUrl: this._configurationService.getValue<string>(`ai.${providerType}.baseUrl`) || undefined,
			defaultModel: DEFAULT_EMBEDDING_MODEL,
		};
		this._embeddingProvider = factory.create(config);
		return this._embeddingProvider;
	}

	async start(): Promise<void> {
		if (this._state === 'indexing') {
			return;
		}

		// Restore any previously persisted index.
		if (this._vectorStore.size === 0) {
			const restored = await this._vectorStore.restore();
			if (restored > 0) {
				this._logService.info(`[IndexManager] restored ${restored} entries from disk`);
			}
		}

		// Begin watching file changes for incremental updates.
		this._registerFileWatcher();

		if (this._vectorStore.size === 0) {
			// No restored index — kick off a full pass.
			await this._runFullIndex();
		} else {
			this.setState('idle');
		}
	}

	pause(): void {
		if (this._state !== 'indexing') {
			return;
		}
		this._indexingTokenSource?.cancel();
		this._indexingTokenSource = undefined;
		this.setState('paused');
		this._logService.info('[IndexManager] indexing paused');
	}

	stop(): void {
		this._indexingTokenSource?.cancel();
		this._indexingTokenSource = undefined;
		if (this._fileWatcher) {
			this._fileWatcher.dispose();
			this._fileWatcher = undefined;
		}
		this._vectorStore.clear();
		this.setState('stopped');
		this._logService.info('[IndexManager] indexing stopped');
	}

	async reindex(): Promise<void> {
		this._indexingTokenSource?.cancel();
		this._vectorStore.clear();
		await this._runFullIndex();
	}

	private _registerFileWatcher(): void {
		if (this._fileWatcher) {
			return;
		}
		const workspace = this._workspaceContextService.getWorkspace();
		const disposables: IDisposable[] = [];
		for (const folder of workspace.folders) {
			// Watch the whole folder; the index manager filters by extension.
			try {
				const watcher = this._fileService.watch(folder.uri, { recursive: true, excludes: [...IGNORED_DIR_PATTERNS].map(d => `**/${d}/**`) });
				disposables.push(watcher);
			} catch (err) {
				this._logService.warn(`[IndexManager] failed to watch folder ${folder.uri.toString()}`, err);
			}
		}
		const changeListener = this._fileService.onDidFilesChange(e => {
			this._handleFileChanges(e);
		});
		disposables.push(changeListener);
		this._fileWatcher = toDisposable(() => {
			for (const d of disposables) {
				d.dispose();
			}
		});
		this._register(this._fileWatcher);
	}

	private _handleFileChanges(e: { readonly rawAdded: readonly URI[]; readonly rawUpdated: readonly URI[]; readonly rawDeleted: readonly URI[] }): void {
		const collect = (uris: readonly URI[]) => {
			for (const uri of uris) {
				if (!this._isIndexable(uri)) {
					continue;
				}
				this._pendingChanges.add(uri.toString());
			}
		};
		collect(e.rawAdded);
		collect(e.rawUpdated);
		// Deleted files: remove their entries immediately, no embedding needed.
		for (const uri of e.rawDeleted) {
			if (!this._isIndexable(uri)) {
				continue;
			}
			this._vectorStore.remove(uri.toString());
			this._pendingChanges.delete(uri.toString());
		}
		if (this._pendingChanges.size > 0 && this._state !== 'stopped') {
			this._incrementalScheduler.schedule();
		}
	}

	private async _processIncremental(): Promise<void> {
		if (this._pendingChanges.size === 0 || this._state === 'stopped') {
			return;
		}
		const pending = Array.from(this._pendingChanges);
		this._pendingChanges.clear();
		this.setState('indexing');

		const tokenSource = new CancellationTokenSource();
		this._indexingTokenSource = tokenSource;
		try {
			for (let i = 0; i < pending.length; i += INDEXING_BATCH_SIZE) {
				if (tokenSource.token.isCancellationRequested) {
					return;
				}
				const batch = pending.slice(i, i + INDEXING_BATCH_SIZE);
				await this._indexFiles(batch, tokenSource.token);
				this._onDidChangeProgress.fire({
					fraction: Math.min(1, (i + batch.length) / pending.length),
					processed: i + batch.length,
					total: pending.length,
					chunks: this._vectorStore.size,
				});
				await this._yield();
			}
			await this._vectorStore.persist(tokenSource.token);
			this.setState('idle');
		} catch (err) {
			this._logService.error('[IndexManager] incremental indexing failed', err);
			this.setState('error');
		} finally {
			this._indexingTokenSource = undefined;
		}
	}

	private async _runFullIndex(): Promise<void> {
		this.setState('indexing');
		const tokenSource = new CancellationTokenSource();
		this._indexingTokenSource = tokenSource;
		const token = tokenSource.token;

		try {
			const files = await this._collectSourceFiles(token);
			if (files.length === 0) {
				this.setState('idle');
				return;
			}
			this._logService.info(`[IndexManager] starting full index of ${files.length} files`);

			for (let i = 0; i < files.length; i += INDEXING_BATCH_SIZE) {
				if (token.isCancellationRequested) {
					this._logService.info('[IndexManager] indexing cancelled');
					return;
				}
				const batch = files.slice(i, i + INDEXING_BATCH_SIZE);
				await this._indexFiles(batch, token);
				this._onDidChangeProgress.fire({
					fraction: (i + batch.length) / files.length,
					processed: i + batch.length,
					total: files.length,
					chunks: this._vectorStore.size,
				});
				this._statusWidget.showIndexing((i + batch.length) / files.length);
				await this._yield();
			}
			await this._vectorStore.persist(token);
			this._logService.info(`[IndexManager] full index complete: ${this._vectorStore.size} chunks`);
			this.setState('idle');
		} catch (err) {
			this._logService.error('[IndexManager] full indexing failed', err);
			this.setState('error');
		} finally {
			this._indexingTokenSource = undefined;
		}
	}

	/**
	 * Walk the workspace folders and collect every source file URI.
	 */
	private async _collectSourceFiles(token: CancellationToken): Promise<string[]> {
		const workspace = this._workspaceContextService.getWorkspace();
		const results: string[] = [];
		for (const folder of workspace.folders) {
			if (token.isCancellationRequested) {
				return results;
			}
			await this._walkFolder(folder, results, token);
		}
		return results;
	}

	private async _walkFolder(folder: IWorkspaceFolder, results: string[], token: CancellationToken): Promise<void> {
		let stat: IFileStat;
		try {
			stat = await this._fileService.resolve(folder.uri, { resolveTo: [folder.uri] });
		} catch (err) {
			this._logService.warn(`[IndexManager] failed to resolve folder ${folder.uri.toString()}`, err);
			return;
		}
		this._collectFromStat(stat, results, token);
	}

	private _collectFromStat(stat: IFileStat, results: string[], token: CancellationToken): void {
		if (token.isCancellationRequested) {
			return;
		}
		if (stat.isDirectory) {
			if (stat.children) {
				for (const child of stat.children) {
					if (child.isDirectory && IGNORED_DIR_PATTERNS.has(child.name)) {
						continue;
					}
					this._collectFromStat(child, results, token);
				}
			}
			return;
		}
		if (this._isIndexable(stat.resource)) {
			results.push(stat.resource.toString());
		}
	}

	private _isIndexable(uri: URI): boolean {
		const ext = extname(uri.path).toLowerCase();
		return INDEXED_EXTENSIONS.has(ext);
	}

	/**
	 * Index a batch of files: read, chunk, embed, and store.
	 */
	private async _indexFiles(fileUris: string[], token: CancellationToken): Promise<void> {
		const provider = await this._getEmbeddingProvider();
		if (!provider) {
			this._logService.trace('[IndexManager] no embedding provider available, skipping batch');
			return;
		}

		// Read all files in the batch in parallel.
		const readResults = await Promise.all(fileUris.map(async uriString => {
			try {
				const uri = URI.parse(uriString);
				const content = await this._fileService.readFile(uri);
			const text = new TextDecoder().decode(content.value.buffer);
				return { uriString, text, uri };
			} catch (err) {
				this._logService.warn(`[IndexManager] failed to read ${uriString}`, err);
				return undefined;
			}
		}));

		// Chunk each file and collect all chunks to embed.
		const allChunks: Array<{ uriString: string; chunk: ICodeChunk }> = [];
		for (const result of readResults) {
			if (!result) {
				continue;
			}
			const language = extname(result.uri.path).slice(1).toLowerCase();
			const chunker = new CodeChunker({ maxChars: 2000, overlap: 100, language });
			const chunks = chunker.chunk(result.text);
			for (const chunk of chunks) {
				allChunks.push({ uriString: result.uriString, chunk });
			}
		}

		if (allChunks.length === 0) {
			return;
		}

		// Embed in batches to respect API limits.
		const entries: IEmbeddingEntry[] = [];
		for (let i = 0; i < allChunks.length; i += INDEXING_BATCH_SIZE) {
			if (token.isCancellationRequested) {
				return;
			}
			const slice = allChunks.slice(i, i + INDEXING_BATCH_SIZE);
			const texts = slice.map(s => s.chunk.text);
			let embeddings: number[][];
			try {
				embeddings = await provider.embedBatch(texts, DEFAULT_EMBEDDING_MODEL, token);
			} catch (err) {
				this._logService.warn('[IndexManager] embedding batch failed, falling back to per-text embedding', err);
				embeddings = [];
				for (const text of texts) {
					if (token.isCancellationRequested) {
						return;
					}
					try {
						embeddings.push(await provider.embed(text, DEFAULT_EMBEDDING_MODEL, token));
					} catch {
						embeddings.push([]);
					}
				}
			}
			for (let j = 0; j < slice.length; j++) {
				const { uriString, chunk } = slice[j];
				const embedding = embeddings[j] ?? [];
				if (embedding.length === 0) {
					continue;
				}
				entries.push({
					id: `${uriString}::${chunk.startLine}-${chunk.endLine}`,
					filePath: uriString,
					startLine: chunk.startLine,
					endLine: chunk.endLine,
					text: chunk.text,
					language: chunk.language,
					embedding,
				});
			}
		}

		this._vectorStore.setModel(DEFAULT_EMBEDDING_MODEL);
		this._vectorStore.add(entries);
	}

	async search(query: string, k: number, token?: CancellationToken): Promise<ISemanticSearchResult[]> {
		if (!this.isReady()) {
			return [];
		}
		const provider = await this._getEmbeddingProvider();
		if (!provider) {
			return [];
		}
		let queryEmbedding: number[];
		try {
			queryEmbedding = await provider.embed(query, DEFAULT_EMBEDDING_MODEL, token ?? CancellationToken.None);
		} catch (err) {
			this._logService.warn('[IndexManager] failed to embed query', err);
			return [];
		}
		const hits: IVectorSearchResult[] = this._vectorStore.search(queryEmbedding, k, token);
		return hits.map(hit => ({
			filePath: hit.entry.filePath,
			startLine: hit.entry.startLine,
			endLine: hit.entry.endLine,
			text: hit.entry.text,
			language: hit.entry.language,
			score: hit.score,
		}));
	}

	/**
	 * Yield to the event loop so that UI interactions are not blocked by
	 * indexing work.
	 */
	private _yield(): Promise<void> {
		return new Promise(resolve => setTimeout(resolve, INDEXING_BATCH_DELAY_MS));
	}

	override dispose(): void {
		this._indexingTokenSource?.cancel();
		super.dispose();
	}
}

registerSingleton(IIndexManager, IndexManager, InstantiationType.Delayed);
