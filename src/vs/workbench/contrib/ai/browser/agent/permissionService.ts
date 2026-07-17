// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { PermissionResult } from '../../common/agentTypes.js';
import { IAIToolRegistry } from './toolRegistry.js';

// [AI Editor] Agent permission service — gates tool execution behind the
// user's approval, with dangerous-command and protected-path detection.

export const IAgentPermissionService = createDecorator<IAgentPermissionService>('IAgentPermissionService');

export interface IAgentPermissionService {
	readonly _serviceBrand: undefined;

	/**
	 * Check whether the agent may invoke a tool with the given parameters.
	 * Returns 'allow' to proceed, 'deny' to block, or 'ask' when the user must
	 * be consulted first. Does not itself show any UI.
	 */
	checkPermission(toolName: string, params: Record<string, unknown>, sessionId?: string): PermissionResult;

	/**
	 * Prompt the user to approve a tool invocation. Resolves to 'allow' or
	 * 'deny', recording a per-session override if the user chooses "always".
	 */
	requestApproval(toolName: string, params: Record<string, unknown>, sessionId?: string): Promise<PermissionResult>;

	/**
	 * Record a per-session override so subsequent calls to {@link checkPermission}
	 * for the same tool auto-approve.
	 */
	setSessionOverride(sessionId: string, toolName: string): void;

	/**
	 * Clear all per-session overrides for the given session.
	 */
	clearSession(sessionId: string): void;
}

/**
 * Shell command patterns that are considered dangerous and require approval.
 */
const DANGEROUS_COMMAND_PATTERNS: readonly RegExp[] = [
	/\brm\s+-[a-z]*r[a-z]*f/i,			// rm -rf
	/\brmdir\s+\/s/i,					// rmdir /s (Windows)
	/\bdel\s+\/[a-z]*f/i,				// del /f (Windows)
	/\bformat\s+/i,					// format
	/\bmkfs\b/i,						// mkfs
	/\bdd\s+if=/i,						// dd if=
	/\bshutdown\b/i,					// shutdown
	/\breboot\b/i,					// reboot
	/\bhalt\b/i,						// halt
	/\bpoweroff\b/i,					// poweroff
	/\bchmod\s+-R\s+777\s+\//i,		// chmod -R 777 /
	/:\(\)\s*\{\s*:\|:&\s*\};:/,		// fork bomb
	/>\s*\/dev\/sd[a-z]/i,			// write to block device
	/\bgit\s+push\s+(-f|--force)/i,	// force push
];

/**
 * File path patterns that are considered protected (sensitive) and require
 * approval before writing.
 */
const PROTECTED_PATH_PATTERNS: readonly RegExp[] = [
	/\.env\b/i,
	/credentials?/i,
	/secrets?/i,
	/\.pem\b/i,
	/\.key\b/i,
	/id_rsa/i,
	/id_ed25519/i,
	/\.npmrc\b/i,
	/\.pypirc\b/i,
	/\.netrc\b/i,
	/\.aws\b/i,
	/\.ssh\b/i,
];

export class AgentPermissionService extends Disposable implements IAgentPermissionService {
	declare readonly _serviceBrand: undefined;

	private readonly _sessionOverrides = new Map<string, Set<string>>();

	constructor(
		@IAIToolRegistry private readonly _registry: IAIToolRegistry,
		@IQuickInputService private readonly _quickInputService: IQuickInputService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
	}

	checkPermission(toolName: string, params: Record<string, unknown>, sessionId?: string): PermissionResult {
		const tool = this._registry.getTool(toolName);
		if (!tool) {
			return 'deny';
		}

		// Per-session override always wins.
		if (sessionId && this._sessionOverrides.get(sessionId)?.has(toolName)) {
			return 'allow';
		}

		// Dangerous parameters force an approval prompt regardless of level.
		if (this._isDangerous(toolName, params)) {
			return 'ask';
		}
		if (this._isProtectedPath(toolName, params)) {
			return 'ask';
		}

		switch (tool.permissionLevel) {
			case 'always_allow':
				return 'allow';
			case 'ask_first':
				return 'ask';
			case 'require_approval':
				return 'ask';
			case 'blocked':
				return 'deny';
			default:
				return 'allow';
		}
	}

	async requestApproval(toolName: string, params: Record<string, unknown>, sessionId?: string): Promise<PermissionResult> {
		const detail = this._formatParams(params);
		try {
			const pick = await this._quickInputService.pick(
				[
					{ label: '$(check) Allow once', type: 'item', id: 'allow' },
					{ label: '$(check-all) Allow always this session', type: 'item', id: 'always' },
					{ label: '$(close) Deny', type: 'item', id: 'deny' },
				],
				{
					title: `Agent wants to run: ${toolName}`,
					placeHolder: detail,
					canPickMany: false,
				}
			);
			if (!pick) {
				return 'deny';
			}
			if (pick.id === 'always' && sessionId) {
				this.setSessionOverride(sessionId, toolName);
				return 'allow';
			}
			return pick.id === 'deny' ? 'deny' : 'allow';
		} catch (err) {
			this._logService.error('[AgentPermissionService] approval prompt failed', err);
			return 'deny';
		}
	}

	setSessionOverride(sessionId: string, toolName: string): void {
		let set = this._sessionOverrides.get(sessionId);
		if (!set) {
			set = new Set();
			this._sessionOverrides.set(sessionId, set);
		}
		set.add(toolName);
	}

	clearSession(sessionId: string): void {
		this._sessionOverrides.delete(sessionId);
	}

	// --- detection -----------------------------------------------------------

	private _isDangerous(toolName: string, params: Record<string, unknown>): boolean {
		if (toolName === 'runCommand') {
			const command = String(params.command ?? '').toLowerCase();
			return DANGEROUS_COMMAND_PATTERNS.some(p => p.test(command));
		}
		return false;
	}

	private _isProtectedPath(toolName: string, params: Record<string, unknown>): boolean {
		if (toolName === 'writeFile') {
			const path = String(params.path ?? '').toLowerCase();
			return PROTECTED_PATH_PATTERNS.some(p => p.test(path));
		}
		return false;
	}

	private _formatParams(params: Record<string, unknown>): string {
		try {
			const json = JSON.stringify(params, null, 2);
			return json.length > 500 ? json.slice(0, 500) + '...' : json;
		} catch {
			return String(params);
		}
	}
}

registerSingleton(IAgentPermissionService, AgentPermissionService, InstantiationType.Delayed);
