/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { IFileService, IFileStat } from '../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../platform/log/common/log.js';

// [AI Editor] Folder context provider (@folder)

/**
 * An entry in a folder listing returned by the folder context provider.
 */
export interface IFolderFileEntry {
	/** File name (basename only). */
	readonly name: string;
	/** File size in bytes, when metadata is available. */
	readonly size?: number;
	/** True for directories, false for files. */
	readonly isDirectory: boolean;
	/** Resource URI of the entry. */
	readonly uri: URI;
}

/**
 * A tree node representing one level of a folder hierarchy.
 */
export interface IFolderTreeNode {
	/** Name of the file or folder. */
	readonly name: string;
	/** URI of the file or folder. */
	readonly uri: URI;
	/** True for directories. */
	readonly isDirectory: boolean;
	/** Size in bytes for files (when known). */
	readonly size?: number;
	/** Children for directory nodes, ordered by name. */
	readonly children?: IFolderTreeNode[];
}

/**
 * A resolved folder reference ready to be injected into an AI prompt.
 */
export interface IFolderReference {
	/** The folder URI. */
	readonly uri: URI;
	/** Flat file listing with sizes. */
	readonly files: IFolderFileEntry[];
	/** Indented tree representation of the folder, one node per line. */
	readonly tree: string;
	/** Total number of files in the folder (recursive). */
	readonly fileCount: number;
	/** Total size in bytes of all files in the folder (recursive). */
	readonly totalSize: number;
}

/**
 * Maximum depth of the folder tree rendered for the prompt. Deep trees are
 * truncated to avoid consuming the entire token budget with directory
 * listings.
 */
const MAX_TREE_DEPTH = 3;

/**
 * Maximum number of entries rendered in the tree. Once this limit is hit,
 * the provider adds a `… (N more entries)` placeholder.
 */
const MAX_TREE_ENTRIES = 200;

/**
 * Directories that are skipped when building the folder tree — they rarely
 * contain source the model needs to reason about and tend to be huge.
 */
const IGNORED_DIRS = new Set([
	'node_modules', '.git', '.svn', '.hg', 'dist', 'build', 'out',
	'.ai-index', '.vscode', '.idea', '__pycache__', '.next', '.nuxt',
	'target', 'bin', 'obj', '.cache', 'coverage',
]);

/**
 * The folder context provider powers the `@folder` reference in AI chat.
 *
 * When a user types `@src/vs/base`, the chat input resolves the path to a
 * workspace folder and the provider:
 *
 *  1. Lists the immediate children of the folder with their sizes.
 *  2. Builds a depth-limited tree representation suitable for inclusion in
 *     the prompt.
 *  3. Returns an {@link IFolderReference} that the context engine injects
 *     alongside the user's query.
 *
 * The provider reads through {@link IFileService} so it works identically
 * across local, remote, and virtual file systems.
 */
export class FolderContextProvider extends Disposable {

	constructor(
		@IFileService private readonly _fileService: IFileService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
	}

	/**
	 * Resolve a folder reference. Returns `undefined` when the URI does not
	 * point to an existing directory.
	 */
	async resolve(folderUri: URI, token: CancellationToken = CancellationToken.None): Promise<IFolderReference | undefined> {
		let stat: IFileStat;
		try {
			stat = await this._fileService.resolve(folderUri, { resolveMetadata: true });
		} catch (err) {
			this._logService.warn(`[FolderContextProvider] failed to resolve ${folderUri.toString()}`, err);
			return undefined;
		}
		if (token.isCancellationRequested) {
			return undefined;
		}
		if (!stat.isDirectory) {
			return undefined;
		}

		const files: IFolderFileEntry[] = [];
		this._collectEntries(stat, files, token);

		const tree = this._buildTree(stat, token);
		const { fileCount, totalSize } = this._computeStats(stat, token);

		return {
			uri: folderUri,
			files,
			tree,
			fileCount,
			totalSize,
		};
	}

	/**
	 * Resolve a folder by its path relative to a workspace folder. Returns
	 * `undefined` when the workspace has no folders or the path does not
	 * resolve to a directory.
	 */
	async resolveByPath(workspaceFolder: URI, relativePath: string, token: CancellationToken = CancellationToken.None): Promise<IFolderReference | undefined> {
		const cleanPath = relativePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
		const folderUri = cleanPath.length > 0 ? URI.joinPath(workspaceFolder, cleanPath) : workspaceFolder;
		return this.resolve(folderUri, token);
	}

	/**
	 * Collect the immediate children of `stat` into a flat file listing.
	 */
	private _collectEntries(stat: IFileStat, files: IFolderFileEntry[], token: CancellationToken): void {
		if (token.isCancellationRequested || !stat.children) {
			return;
		}
		for (const child of stat.children) {
			if (token.isCancellationRequested) {
				break;
			}
			files.push({
				name: child.name,
				size: 'size' in child ? (child as { size?: number }).size : undefined,
				isDirectory: child.isDirectory,
				uri: child.resource,
			});
		}
	}

	/**
	 * Build an indented tree string for the prompt, capped at
	 * {@link MAX_TREE_DEPTH} levels and {@link MAX_TREE_ENTRIES} nodes.
	 */
	private _buildTree(stat: IFileStat, token: CancellationToken): string {
		const lines: string[] = [];
		const root = this._toTreeNode(stat, token, 0);
		let entryCount = 0;
		this._renderTree(root, '', lines, { count: () => entryCount, increment: () => { entryCount++; } }, token);
		if (entryCount >= MAX_TREE_ENTRIES) {
			lines.push(`… (${entryCount - MAX_TREE_ENTRIES} more entries not shown)`);
		}
		return lines.join('\n');
	}

	private _toTreeNode(stat: IFileStat, token: CancellationToken, depth: number): IFolderTreeNode {
		const node: IFolderTreeNode = {
			name: stat.name || stat.resource.path,
			uri: stat.resource,
			isDirectory: stat.isDirectory,
			size: 'size' in stat ? (stat as { size?: number }).size : undefined,
		};
		if (!stat.isDirectory || !stat.children || depth >= MAX_TREE_DEPTH || token.isCancellationRequested) {
			return node;
		}
		const children: IFolderTreeNode[] = [];
		for (const child of stat.children) {
			if (token.isCancellationRequested) {
				break;
			}
			if (child.isDirectory && IGNORED_DIRS.has(child.name)) {
				continue;
			}
			children.push(this._toTreeNode(child, token, depth + 1));
		}
		children.sort((a, b) => {
			if (a.isDirectory !== b.isDirectory) {
				return a.isDirectory ? -1 : 1;
			}
			return a.name.localeCompare(b.name);
		});
		return { ...node, children };
	}

	private _renderTree(node: IFolderTreeNode, indent: string, lines: string[], counter: { count: () => number; increment: () => void }, token: CancellationToken): void {
		if (token.isCancellationRequested) {
			return;
		}
		if (counter.count() >= MAX_TREE_ENTRIES) {
			return;
		}
		counter.increment();
		const suffix = node.isDirectory ? '/' : (node.size !== undefined ? ` (${this._formatSize(node.size)})` : '');
		lines.push(`${indent}${node.name}${suffix}`);
		const childIndent = indent + '  ';
		if (node.children) {
			for (const child of node.children) {
				if (counter.count() >= MAX_TREE_ENTRIES) {
					lines.push(`${childIndent}… (truncated)`);
					break;
				}
				this._renderTree(child, childIndent, lines, counter, token);
			}
		}
	}

	/**
	 * Recursively count files and sum their sizes.
	 */
	private _computeStats(stat: IFileStat, token: CancellationToken): { fileCount: number; totalSize: number } {
		let fileCount = 0;
		let totalSize = 0;
		const walk = (node: IFileStat) => {
			if (token.isCancellationRequested) {
				return;
			}
			if (!node.isDirectory) {
				fileCount++;
				if ('size' in node) {
					totalSize += (node as { size?: number }).size ?? 0;
				}
				return;
			}
			if (node.children) {
				for (const child of node.children) {
					if (child.isDirectory && IGNORED_DIRS.has(child.name)) {
						continue;
					}
					walk(child);
				}
			}
		};
		walk(stat);
		return { fileCount, totalSize };
	}

	private _formatSize(bytes: number): string {
		if (bytes < 1024) {
			return `${bytes}B`;
		}
		if (bytes < 1024 * 1024) {
			return `${(bytes / 1024).toFixed(1)}KB`;
		}
		if (bytes < 1024 * 1024 * 1024) {
			return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
		}
		return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)}GB`;
	}
}
