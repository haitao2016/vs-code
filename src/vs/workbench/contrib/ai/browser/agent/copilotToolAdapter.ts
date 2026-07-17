// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { Extensions as WorkbenchExtensions, IWorkbenchContributionsRegistry } from '../../../../common/contributions.js';
import { LifecyclePhase } from '../../../../services/lifecycle/common/lifecycle.js';
import { IAITool, ToolPermissionLevel } from '../../common/agentTypes.js';
import { IAIToolRegistry } from './toolRegistry.js';

// [AI Editor] Copilot tool adapter.
//
// The GitHub Copilot extension ships a rich set of agent tools (read_file,
// insert_edit_into_file, apply_patch, ...) implemented as
// `vscode.LanguageModelTool` instances and registered at runtime when the
// extension activates. The workbench AI agent speaks a different tool contract
// (`IAITool`), so this module bridges the two: it republishes the Copilot tool
// catalogue — name, description, JSON-schema parameters and permission level —
// into the `IAIToolRegistry` so the agent can discover and request them.
//
// Because extension code cannot be imported from the workbench layer, the tool
// schemas are declared statically here, mirroring the definitions the Copilot
// extension registers (see `extensions/copilot/src/extension/tools/node/`).
// The handler for each adapted tool wraps the Copilot calling convention
// (`LanguageModelToolInvocationOptions<T>` → `LanguageModelToolResult`) into
// our `handler(args, token) => Promise<string>` shape and dispatches the call
// through a runtime-registered handler, which the Copilot extension (or a host
// bridge) populates when it activates.

/** Logical kind of a Copilot tool, used to derive its permission level. */
type CopilotToolKind = 'read' | 'write' | 'command';

/** Static description of a Copilot tool, mirroring its extension definition. */
interface ICopilotToolSpec {
	readonly name: string;
	readonly description: string;
	readonly parameters: Record<string, unknown>;
	readonly kind: CopilotToolKind;
}

const READ: ToolPermissionLevel = 'always_allow';
const WRITE: ToolPermissionLevel = 'ask_first';
const COMMAND: ToolPermissionLevel = 'require_approval';

function permissionForKind(kind: CopilotToolKind): ToolPermissionLevel {
	switch (kind) {
		case 'read': return READ;
		case 'write': return WRITE;
		case 'command': return COMMAND;
	}
}

// --- Tool catalogue ---------------------------------------------------------
//
// Each entry mirrors the `inputSchema`/description the Copilot extension
// registers for the corresponding tool. Parameter names and types match the
// Copilot tool input interfaces so the LLM can call them identically.

const COPILOT_TOOL_SPECS: readonly ICopilotToolSpec[] = [
	{
		name: 'readFile',
		description: 'Read the contents of a file. Line numbers are 1-indexed. This tool will truncate its output at 2000 lines and may be called repeatedly with offset and limit parameters to read larger files in chunks. Binary files use offset/limit as byte offsets.',
		kind: 'read',
		parameters: {
			type: 'object',
			required: ['filePath'],
			properties: {
				filePath: { type: 'string', description: 'The absolute path of the file to read.' },
				offset: { type: 'number', description: 'Optional: the 1-based line number to start reading from. Only use this if the file is too large to read at once.' },
				limit: { type: 'number', description: 'Optional: the maximum number of lines to read. Use together with `offset` for large files.' },
			},
		},
	},
	{
		name: 'insertEdit',
		description: 'Edit an existing file by replacing a section of code. Provide the file path, an explanation of the change, and the new code that should replace the existing code.',
		kind: 'write',
		parameters: {
			type: 'object',
			required: ['filePath', 'explanation', 'code'],
			properties: {
				filePath: { type: 'string', description: 'The absolute path of the file to edit.' },
				explanation: { type: 'string', description: 'A short explanation of the change being made.' },
				code: { type: 'string', description: 'The new code that replaces the existing code at the location.' },
			},
		},
	},
	{
		name: 'createFile',
		description: 'Create a new file with the given content. Fails if the file already exists — use an edit tool to modify existing files.',
		kind: 'write',
		parameters: {
			type: 'object',
			required: ['filePath', 'content'],
			properties: {
				filePath: { type: 'string', description: 'The absolute path of the file to create.' },
				content: { type: 'string', description: 'The full text content of the new file.' },
			},
		},
	},
	{
		name: 'applyPatch',
		description: 'Apply a diff patch to one or more files using the apply_patch format (*** Begin Patch ... *** End Patch). Supports adding, updating, moving and deleting files within a single patch. File references must be absolute.',
		kind: 'write',
		parameters: {
			type: 'object',
			required: ['input', 'explanation'],
			properties: {
				input: { type: 'string', description: 'The patch text in apply_patch format, enclosed between *** Begin Patch and *** End Patch.' },
				explanation: { type: 'string', description: 'A short explanation of the change being made.' },
			},
		},
	},
	{
		name: 'listDir',
		description: 'List the immediate children (files and sub-directories) of a directory.',
		kind: 'read',
		parameters: {
			type: 'object',
			required: ['path'],
			properties: {
				path: { type: 'string', description: 'The absolute path of the directory to list.' },
			},
		},
	},
	{
		name: 'findFiles',
		description: 'Find files by glob pattern (e.g. "**/*.ts"). Returns matching file paths in the workspace.',
		kind: 'read',
		parameters: {
			type: 'object',
			required: ['query'],
			properties: {
				query: { type: 'string', description: 'Glob pattern to match files, e.g. "**/*.ts".' },
				maxResults: { type: 'number', description: 'Optional: the maximum number of results to return. Defaults to 20.' },
			},
		},
	},
	{
		name: 'findTextInFiles',
		description: 'Search for a text pattern (literal or regular expression) inside file contents across the workspace. Returns matching lines with their file locations.',
		kind: 'read',
		parameters: {
			type: 'object',
			required: ['query'],
			properties: {
				query: { type: 'string', description: 'The text or regular expression to search for.' },
				isRegexp: { type: 'boolean', description: 'Optional: whether the query is a regular expression. Defaults to true.' },
				includePattern: { type: 'string', description: 'Optional: glob pattern of files to include in the search.' },
				maxResults: { type: 'number', description: 'Optional: the maximum number of results to return.' },
				includeIgnoredFiles: { type: 'boolean', description: 'Optional: include files that would normally be ignored by .gitignore and exclude settings.' },
			},
		},
	},
	{
		name: 'searchWorkspaceSymbols',
		description: 'Search for workspace symbols (functions, classes, variables, etc.) by name. Returns matching symbols with their locations.',
		kind: 'read',
		parameters: {
			type: 'object',
			required: ['symbolName'],
			properties: {
				symbolName: { type: 'string', description: 'The symbol name (or fragment) to search for.' },
			},
		},
	},
	{
		name: 'getErrors',
		description: 'Get linting/diagnostic errors and warnings from the editor. When no file paths are provided, returns all current diagnostics in the workspace.',
		kind: 'read',
		parameters: {
			type: 'object',
			required: [],
			properties: {
				filePaths: {
					type: 'array',
					items: { type: 'string' },
					description: 'Optional: array of absolute file paths to check. If omitted, all files with diagnostics are checked.',
				},
				ranges: {
					type: 'array',
					items: {
						type: 'array',
						items: { type: 'number' },
						minItems: 4,
						maxItems: 4,
					},
					description: 'Optional: sparse array of ranges [startLine, startColumn, endLine, endColumn] corresponding to filePaths. Ignored when filePaths is absent.',
				},
			},
		},
	},
	{
		name: 'runCommand',
		description: 'Run a shell command in the integrated terminal and report that it was dispatched. Use for build, test, and git commands.',
		kind: 'command',
		parameters: {
			type: 'object',
			required: ['command'],
			properties: {
				command: { type: 'string', description: 'The shell command to execute.' },
			},
		},
	},
	{
		name: 'gitStatus',
		description: 'Get the current git status — the changed files (and their diffs) in the active git repository or the repository at the given path.',
		kind: 'read',
		parameters: {
			type: 'object',
			required: [],
			properties: {
				repositoryPath: { type: 'string', description: 'Optional: absolute path of the git repository. Defaults to the active repository.' },
				sourceControlState: {
					type: 'array',
					items: { type: 'string', enum: ['unstaged', 'staged', 'merge-conflicts'] },
					description: 'Optional: which source control states to include. If omitted, all changes are returned.',
				},
			},
		},
	},
	{
		name: 'manageTodoList',
		description: 'Manage a structured todo list to track progress and plan tasks. Provide the complete array of todo items — both existing and new. At most one item may be in-progress at a time.',
		kind: 'read',
		parameters: {
			type: 'object',
			required: ['todoList'],
			properties: {
				todoList: {
					type: 'array',
					description: 'Complete array of all todo items. Must include ALL items — both existing and new.',
					items: {
						type: 'object',
						required: ['id', 'title', 'status'],
						properties: {
							id: { type: 'number', description: 'Unique identifier for the todo. Use sequential numbers starting from 1.' },
							title: { type: 'string', description: 'Concise action-oriented todo label (3-7 words).' },
							status: { type: 'string', enum: ['not-started', 'in-progress', 'completed'], description: 'not-started | in-progress (max 1) | completed.' },
						},
					},
				},
			},
		},
	},
	{
		name: 'createDirectory',
		description: 'Create a new directory at the given path, including any necessary parent directories.',
		kind: 'write',
		parameters: {
			type: 'object',
			required: ['dirPath'],
			properties: {
				dirPath: { type: 'string', description: 'The absolute path of the directory to create.' },
			},
		},
	},
	{
		name: 'multiReplaceString',
		description: 'Apply multiple string replacements across one or more files in a single operation. Each replacement specifies a file path, the exact old string to match, and the new string to replace it with. Prefer this over repeated single replacements.',
		kind: 'write',
		parameters: {
			type: 'object',
			required: ['explanation', 'replacements'],
			properties: {
				explanation: { type: 'string', description: 'A short explanation of the changes being made.' },
				replacements: {
					type: 'array',
					description: 'Array of replacement operations applied sequentially.',
					items: {
						type: 'object',
						required: ['filePath', 'oldString', 'newString'],
						properties: {
							filePath: { type: 'string', description: 'The absolute path of the file to edit.' },
							oldString: { type: 'string', description: 'The exact text to match in the file.' },
							newString: { type: 'string', description: 'The text to replace the matched text with.' },
						},
					},
				},
			},
		},
	},
	{
		name: 'readProjectStructure',
		description: 'Read the structure of the workspace — a tree view of the folders and files in the project. Useful for getting an overview before exploring specific files.',
		kind: 'read',
		parameters: {
			type: 'object',
			required: [],
			properties: {},
		},
	},
	{
		name: 'getNotebookCellOutput',
		description: 'Read the output of a Jupyter notebook cell. Use this after running a cell to inspect its execution output (text or images).',
		kind: 'read',
		parameters: {
			type: 'object',
			required: ['filePath', 'cellId'],
			properties: {
				filePath: { type: 'string', description: 'The absolute path of the notebook file.' },
				cellId: { type: 'string', description: 'The identifier of the cell whose output should be read.' },
			},
		},
	},
];

// --- Runtime dispatch seam --------------------------------------------------

/**
 * Runtime invocation handler for an adapted Copilot tool. The Copilot
 * extension (or a host bridge) populates this map by tool name when it
 * activates, enabling live execution. Until a handler is registered, calls
 * return a placeholder so the agent can still discover and plan around the
 * tool.
 */
type CopilotInvokeHandler = (input: Record<string, unknown>, token: CancellationToken) => Promise<string>;

const copilotHandlers = new Map<string, CopilotInvokeHandler>();

/**
 * Register the real invocation handler for a Copilot tool, enabling live
 * execution. Called by the Copilot extension or a host bridge when it
 * activates.
 */
export function registerCopilotToolHandler(name: string, handler: CopilotInvokeHandler): void {
	copilotHandlers.set(name, handler);
}

/** Best-effort JSON serialization of tool arguments for diagnostics. */
function safeStringify(value: unknown): string {
	try {
		const json = JSON.stringify(value);
		return json !== undefined ? json : String(value);
	} catch {
		return String(value);
	}
}

/**
 * Creates an {@link IAITool} handler that adapts our calling convention
 * (`(args, token) => Promise<string>`) to the Copilot tool calling convention
 * (`LanguageModelToolInvocationOptions<T>` input → stringified result). The
 * wrapper honours cancellation, dispatches through the runtime-registered
 * handler if present, and always returns a string.
 */
function createAdaptedHandler(spec: ICopilotToolSpec): IAITool['handler'] {
	return async (args: Record<string, unknown>, token: CancellationToken): Promise<string> => {
		if (token.isCancellationRequested) {
			return 'Cancelled.';
		}
		const handler = copilotHandlers.get(spec.name);
		if (handler) {
			try {
				// Adapt the convention: our flat `args` become the Copilot
				// tool's `input` object. The handler is responsible for
				// returning a string result.
				return await handler(args, token);
			} catch (err) {
				return `Error invoking Copilot tool "${spec.name}": ${err instanceof Error ? err.message : String(err)}`;
			}
		}
		return `Copilot tool "${spec.name}" is registered but not yet available (extension not activated). Args: ${safeStringify(args)}`;
	};
}

/**
 * Register all adapted Copilot tools with the given {@link IAIToolRegistry}.
 * Tools are registered with the permission level derived from their kind:
 * read tools = `always_allow`, write tools = `ask_first`, command tools =
 * `require_approval`. A tool with the same name as an existing registration
 * overwrites it.
 */
export function registerCopilotTools(registry: IAIToolRegistry): void {
	for (const spec of COPILOT_TOOL_SPECS) {
		const tool: IAITool = {
			name: spec.name,
			description: spec.description,
			parameters: spec.parameters,
			permissionLevel: permissionForKind(spec.kind),
			handler: createAdaptedHandler(spec),
		};
		registry.registerTool(tool);
	}
}

// --- Workbench contribution -------------------------------------------------

/**
 * Workbench contribution that registers the adapted Copilot tool catalogue
 * with the {@link IAIToolRegistry} once the workbench has restored. Importing
 * this module (e.g. via `ai.contribution.ts`) registers the contribution as a
 * side effect.
 */
class CopilotToolAdapterContribution extends Disposable {
	static readonly ID = 'workbench.contrib.ai.copilotToolAdapter';

	constructor(
		@IAIToolRegistry registry: IAIToolRegistry,
	) {
		super();
		registerCopilotTools(registry);
	}
}

Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench)
	.registerWorkbenchContribution(CopilotToolAdapterContribution, LifecyclePhase.Restored);
