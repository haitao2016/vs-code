// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IMarkerService, MarkerSeverity } from '../../../../../platform/markers/common/markers.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { ISearchService } from '../../../../services/search/common/search.js';
import { IFileQuery, ITextQuery, isFileMatch, QueryType } from '../../../../services/search/common/search.js';
import { IAITool } from '../../common/agentTypes.js';

// [AI Editor] Built-in agent tools backed by VS Code services.
//
// Each tool returns a stringified result that the agent loop feeds back to
// the LLM as a `tool` role message. Tool descriptions are written so an LLM
// understands the available capabilities and how to call them.

/** Maximum characters returned by a single tool before truncation. */
const MAX_TOOL_OUTPUT = 20000;

export class BuiltinTools extends Disposable {
	declare readonly _serviceBrand: undefined;

	constructor(
		@IFileService private readonly _fileService: IFileService,
		@ITerminalService private readonly _terminalService: ITerminalService,
		@ISearchService private readonly _searchService: ISearchService,
		@IMarkerService private readonly _markerService: IMarkerService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
	}

	/**
	 * Returns the full set of built-in tools. The registry registers each
	 * of these at construction time.
	 */
	getTools(): IAITool[] {
		return [
			this._readFileTool(),
			this._writeFileTool(),
			this._listDirTool(),
			this._searchFilesTool(),
			this._searchInFilesTool(),
			this._runCommandTool(),
			this._gitStatusTool(),
			this._getErrorsTool(),
		];
	}

	// --- readFile -------------------------------------------------------------

	private _readFileTool(): IAITool {
		return {
			name: 'readFile',
			description: 'Read the full text contents of a file at the given absolute or workspace-relative path.',
			parameters: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Absolute or workspace-relative file path.' },
				},
				required: ['path'],
			},
			permissionLevel: 'always_allow',
			handler: async (args, token) => {
				const path = String(args.path ?? '');
				const uri = await this._resolvePath(path);
				if (!uri) { return 'Error: could not resolve path (no workspace folder?).'; }
				if (token.isCancellationRequested) { return 'Cancelled.'; }
				try {
					const content = await this._fileService.readFile(uri);
					return this._truncate(content.value.toString());
				} catch (err) {
					this._logService.error('[BuiltinTools.readFile]', err);
					return `Error reading file "${path}": ${this._toMessage(err)}`;
				}
			},
		};
	}

	// --- writeFile ------------------------------------------------------------

	private _writeFileTool(): IAITool {
		return {
			name: 'writeFile',
			description: 'Write text content to a file, creating it if it does not exist and overwriting it if it does.',
			parameters: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Absolute or workspace-relative file path.' },
					content: { type: 'string', description: 'The full text content to write.' },
				},
				required: ['path', 'content'],
			},
			permissionLevel: 'require_approval',
			handler: async (args, token) => {
				const path = String(args.path ?? '');
				const content = String(args.content ?? '');
				const uri = await this._resolvePath(path);
				if (!uri) { return 'Error: could not resolve path (no workspace folder?).'; }
				if (token.isCancellationRequested) { return 'Cancelled.'; }
				try {
					await this._fileService.writeFile(uri, VSBuffer.fromString(content));
					return `Wrote ${content.length} characters to ${path}.`;
				} catch (err) {
					this._logService.error('[BuiltinTools.writeFile]', err);
					return `Error writing file "${path}": ${this._toMessage(err)}`;
				}
			},
		};
	}

	// --- listDir --------------------------------------------------------------

	private _listDirTool(): IAITool {
		return {
			name: 'listDir',
			description: 'List the immediate children of a directory (files and sub-directories).',
			parameters: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Absolute or workspace-relative directory path. Defaults to the workspace root if omitted.' },
				},
				required: [],
			},
			permissionLevel: 'always_allow',
			handler: async (args, token) => {
				const path = String(args.path ?? '');
				const uri = await this._resolvePath(path) ?? this._workspaceRoot();
				if (!uri) { return 'Error: no workspace folder available.'; }
				if (token.isCancellationRequested) { return 'Cancelled.'; }
				try {
					const stat = await this._fileService.resolve(uri);
					if (!stat.isDirectory || !stat.children) {
						return `${path || uri.fsPath} is not a directory.`;
					}
					const lines = stat.children.map(child => child.isDirectory ? `${child.name}/` : child.name);
					lines.sort();
					return this._truncate(lines.join('\n'));
				} catch (err) {
					this._logService.error('[BuiltinTools.listDir]', err);
					return `Error listing directory "${path}": ${this._toMessage(err)}`;
				}
			},
		};
	}

	// --- searchFiles ----------------------------------------------------------

	private _searchFilesTool(): IAITool {
		return {
			name: 'searchFiles',
			description: 'Find files by glob pattern (e.g. "**/*.ts"). Returns matching file paths in the workspace.',
			parameters: {
				type: 'object',
				properties: {
					pattern: { type: 'string', description: 'Glob file pattern, e.g. "**/*.ts".' },
				},
				required: ['pattern'],
			},
			permissionLevel: 'always_allow',
			handler: async (args, token) => {
				const pattern = String(args.pattern ?? '');
				const folders = this._workspaceContextService.getWorkspace().folders;
				if (folders.length === 0) { return 'No workspace folder open.'; }
				const query: IFileQuery = {
					type: QueryType.File,
					folderQueries: folders.map(f => ({ folder: f.uri })),
					filePattern: pattern,
					maxResults: 100,
					shouldGlobMatchFilePattern: true,
				};
				try {
					const result = await this._searchService.fileSearch(query, token);
					const paths = result.results.filter(isFileMatch).map(m => m.resource.toString());
					return paths.length ? this._truncate(paths.join('\n')) : 'No files matched the pattern.';
				} catch (err) {
					this._logService.error('[BuiltinTools.searchFiles]', err);
					return `Error searching files: ${this._toMessage(err)}`;
				}
			},
		};
	}

	// --- searchInFiles --------------------------------------------------------

	private _searchInFilesTool(): IAITool {
		return {
			name: 'searchInFiles',
			description: 'Search for a text pattern inside file contents across the workspace. Returns matching lines with their file locations.',
			parameters: {
				type: 'object',
				properties: {
					query: { type: 'string', description: 'The text to search for (literal, not regex).' },
				},
				required: ['query'],
			},
			permissionLevel: 'always_allow',
			handler: async (args, token) => {
				const queryText = String(args.query ?? '');
				const folders = this._workspaceContextService.getWorkspace().folders;
				if (folders.length === 0) { return 'No workspace folder open.'; }
				const query: ITextQuery = {
					type: QueryType.Text,
					folderQueries: folders.map(f => ({ folder: f.uri })),
					contentPattern: {
						pattern: queryText,
						isRegExp: false,
						isCaseSensitive: false,
						wordSeparators: ' ',
					},
					maxResults: 100,
				};
				try {
					const result = await this._searchService.textSearch(query, token);
					const lines: string[] = [];
					for (const fileMatch of result.results.filter(isFileMatch)) {
						const filePath = fileMatch.resource.fsPath;
						for (const r of fileMatch.results ?? []) {
							const preview = (r as { previewText?: string }).previewText;
							if (preview !== undefined) {
								lines.push(`${filePath}: ${preview}`);
							}
						}
					}
					return lines.length ? this._truncate(lines.join('\n')) : 'No matches found.';
				} catch (err) {
					this._logService.error('[BuiltinTools.searchInFiles]', err);
					return `Error searching in files: ${this._toMessage(err)}`;
				}
			},
		};
	}

	// --- runCommand ----------------------------------------------------------

	private _runCommandTool(): IAITool {
		return {
			name: 'runCommand',
			description: 'Run a shell command in the integrated terminal and report that it was dispatched. Use for build, test, and git commands.',
			parameters: {
				type: 'object',
				properties: {
					command: { type: 'string', description: 'The shell command to execute.' },
				},
				required: ['command'],
			},
			permissionLevel: 'require_approval',
			handler: async (args, token) => {
				const command = String(args.command ?? '');
				if (!command) { return 'Error: no command provided.'; }
				if (token.isCancellationRequested) { return 'Cancelled.'; }
				try {
					const instance = this._terminalService.activeInstance
						?? await this._terminalService.createTerminal();
					if (!instance) { return 'Error: failed to create terminal.'; }
					await instance.sendText(command, true);
					// NOTE: capturing command output requires listening to the terminal
					// command-detection capability; here we confirm dispatch only.
					return `Command dispatched in terminal: ${command}`;
				} catch (err) {
					this._logService.error('[BuiltinTools.runCommand]', err);
					return `Error running command "${command}": ${this._toMessage(err)}`;
				}
			},
		};
	}

	// --- gitStatus -----------------------------------------------------------

	private _gitStatusTool(): IAITool {
		return {
			name: 'gitStatus',
			description: 'Get the current git status of the workspace by running "git status --porcelain" in the terminal.',
			parameters: {
				type: 'object',
				properties: {},
				required: [],
			},
			permissionLevel: 'ask_first',
			handler: async (args, token) => {
				if (token.isCancellationRequested) { return 'Cancelled.'; }
				try {
					const instance = this._terminalService.activeInstance
						?? await this._terminalService.createTerminal();
					if (!instance) { return 'Error: failed to create terminal.'; }
					await instance.sendText('git status --porcelain', true);
					return 'Ran "git status --porcelain" in the terminal. See the terminal for the result.';
				} catch (err) {
					this._logService.error('[BuiltinTools.gitStatus]', err);
					return `Error running git status: ${this._toMessage(err)}`;
				}
			},
		};
	}

	// --- getErrors -----------------------------------------------------------

	private _getErrorsTool(): IAITool {
		return {
			name: 'getErrors',
			description: 'Get the current diagnostics (errors and warnings) from the editor across all files.',
			parameters: {
				type: 'object',
				properties: {
					severity: {
						type: 'string',
						enum: ['error', 'warning', 'all'],
						description: 'Which severity of diagnostics to return. Defaults to "error".',
					},
				},
				required: [],
			},
			permissionLevel: 'always_allow',
			handler: async (args, token) => {
				const severity = String(args.severity ?? 'error');
				let mask = MarkerSeverity.Error;
				if (severity === 'warning') { mask = MarkerSeverity.Warning; }
				else if (severity === 'all') { mask = MarkerSeverity.Error | MarkerSeverity.Warning | MarkerSeverity.Info; }
				if (token.isCancellationRequested) { return 'Cancelled.'; }
				try {
					const markers = this._markerService.read({ severities: mask, take: 100 });
					if (markers.length === 0) { return 'No diagnostics found.'; }
					const lines = markers.map(m => {
						const file = m.resource.fsPath;
						return `${file}:${m.startLineNumber}:${m.startColumn} - ${m.message}`;
					});
					return this._truncate(lines.join('\n'));
				} catch (err) {
					this._logService.error('[BuiltinTools.getErrors]', err);
					return `Error reading diagnostics: ${this._toMessage(err)}`;
				}
			},
		};
	}

	// --- helpers --------------------------------------------------------------

	private async _resolvePath(path: string): Promise<URI | undefined> {
		if (!path) { return undefined; }
		// Absolute path? (Windows drive, leading slash, or file: URI)
		if (/^([a-zA-Z]:[\\/]|[\\/]|file:)/.test(path)) {
			return URI.file(path);
		}
		const folders = this._workspaceContextService.getWorkspace().folders;
		if (folders.length === 0) { return undefined; }
		return URI.joinPath(folders[0].uri, path);
	}

	private _workspaceRoot(): URI | undefined {
		const folders = this._workspaceContextService.getWorkspace().folders;
		return folders.length > 0 ? folders[0].uri : undefined;
	}

	private _truncate(text: string): string {
		if (text.length <= MAX_TOOL_OUTPUT) { return text; }
		return text.slice(0, MAX_TOOL_OUTPUT) + `\n... (truncated, ${text.length - MAX_TOOL_OUTPUT} more characters)`;
	}

	private _toMessage(err: unknown): string {
		return err instanceof Error ? err.message : String(err);
	}
}
