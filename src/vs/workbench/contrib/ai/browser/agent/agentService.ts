// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { ILLMService } from '../../common/llmService.js';
import { AI_PROVIDER_CONFIG, DEFAULT_CONFIG_VALUES } from '../../common/llmConfiguration.js';
import {
	DEFAULT_AGENT_CONFIG,
	IAgentApprovalRequest,
	IAgentConfig,
	IAgentStatusEvent,
	IAgentStepEvent,
	IAgentTask,
	PermissionResult,
} from '../../common/agentTypes.js';
import { AgentLoop } from './agentLoop.js';
import { IAIToolRegistry } from './toolRegistry.js';
import { IAgentPermissionService } from './permissionService.js';

// [AI Editor] Agent service — manages agent sessions and orchestrates the
// agent loop, firing events for each step, status change, and approval
// request.

export const IAgentService = createDecorator<IAgentService>('IAgentService');

export interface IAgentService {
	readonly _serviceBrand: undefined;

	/** Fired when the agent produces a new step. */
	readonly onDidStep: Event<IAgentStepEvent>;

	/** Fired when the status of an agent task changes. */
	readonly onDidChangeStatus: Event<IAgentStatusEvent>;

	/** Fired when the agent needs user approval before running a tool. */
	readonly onRequireApproval: Event<IAgentApprovalRequest>;

	/**
	 * Create and start a new agent session for the given instruction.
	 * Returns the session/task id.
	 */
	createSession(instruction: string, config?: Partial<IAgentConfig>): string;

	/**
	 * Cancel a running agent session.
	 */
	cancelSession(id: string): void;

	/**
	 * Get the most recently created active session, if any.
	 */
	getActiveSession(): IAgentTask | undefined;

	/**
	 * Get a session by id.
	 */
	getSession(id: string): IAgentTask | undefined;

	/**
	 * Approve a pending approval request for the given session.
	 */
	approveCurrent(sessionId: string): void;

	/**
	 * Reject a pending approval request for the given session.
	 */
	rejectCurrent(sessionId: string): void;
}

export class AgentService extends Disposable implements IAgentService {
	declare readonly _serviceBrand: undefined;

	private readonly _sessions = new Map<string, IAgentTask>();
	private readonly _tokenSources = new Map<string, CancellationTokenSource>();
	private readonly _pendingApprovals = new Map<string, (result: PermissionResult) => void>();
	private _activeId: string | undefined;

	private readonly _onDidStep = this._register(new Emitter<IAgentStepEvent>());
	readonly onDidStep: Event<IAgentStepEvent> = this._onDidStep.event;

	private readonly _onDidChangeStatus = this._register(new Emitter<IAgentStatusEvent>());
	readonly onDidChangeStatus: Event<IAgentStatusEvent> = this._onDidChangeStatus.event;

	private readonly _onRequireApproval = this._register(new Emitter<IAgentApprovalRequest>());
	readonly onRequireApproval: Event<IAgentApprovalRequest> = this._onRequireApproval.event;

	constructor(
		@ILLMService private readonly _llmService: ILLMService,
		@IAIToolRegistry private readonly _toolRegistry: IAIToolRegistry,
		@IAgentPermissionService private readonly _permissionService: IAgentPermissionService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
	}

	createSession(instruction: string, config?: Partial<IAgentConfig>): string {
		const id = generateUuid();
		const merged = this._mergeConfig(config);
		const task: IAgentTask = {
			id,
			instruction,
			status: 'idle',
			steps: [],
			createdAt: Date.now(),
		};
		this._sessions.set(id, task);
		this._activeId = id;

		this._setStatus(task, 'planning');
		// Fire-and-forget — the run notifies progress via events.
		this._runSession(task, merged).then(undefined, err => {
			this._logService.error(`[AgentService] session ${id} failed unexpectedly`, err);
		});
		return id;
	}

	cancelSession(id: string): void {
		const tokenSource = this._tokenSources.get(id);
		if (tokenSource) {
			tokenSource.cancel();
		}
		// Resolve any pending approval as denied so the loop can unwind.
		const pending = this._pendingApprovals.get(id);
		if (pending) {
			pending('deny');
		}
	}

	getActiveSession(): IAgentTask | undefined {
		if (this._activeId) {
			return this._sessions.get(this._activeId);
		}
		return undefined;
	}

	getSession(id: string): IAgentTask | undefined {
		return this._sessions.get(id);
	}

	approveCurrent(sessionId: string): void {
		const resolve = this._pendingApprovals.get(sessionId);
		if (resolve) {
			resolve('allow');
		}
	}

	rejectCurrent(sessionId: string): void {
		const resolve = this._pendingApprovals.get(sessionId);
		if (resolve) {
			resolve('deny');
		}
	}

	// --- session lifecycle ----------------------------------------------------

	private async _runSession(task: IAgentTask, config: IAgentConfig): Promise<void> {
		const tokenSource = new CancellationTokenSource();
		this._tokenSources.set(task.id, tokenSource);

		const approvalCallback = (toolName: string, args: Record<string, unknown>) =>
			this._requestApproval(task.id, toolName, args);

		const loop = new AgentLoop(
			this._llmService,
			this._toolRegistry,
			this._permissionService,
			task.instruction,
			config,
			task.id,
			approvalCallback,
			this._logService,
		);

		let lastThink = '';
		try {
			this._setStatus(task, 'executing');
			for await (const step of loop.run(tokenSource.token)) {
				task.steps.push(step);
				if (step.type === 'think') {
					lastThink = step.content;
				}
				this._onDidStep.fire({ taskId: task.id, sessionId: task.id, step });
			}

			if (tokenSource.token.isCancellationRequested) {
				this._setStatus(task, 'cancelled');
				task.result = { success: false, summary: 'Task cancelled.', error: 'cancelled' };
			} else {
				this._setStatus(task, 'completed');
				task.result = { success: true, summary: lastThink || 'Task completed.' };
			}
		} catch (err) {
			if (tokenSource.token.isCancellationRequested) {
				this._setStatus(task, 'cancelled');
				task.result = { success: false, summary: 'Task cancelled.', error: 'cancelled' };
			} else {
				this._logService.error(`[AgentService] session ${task.id} errored`, err);
				this._setStatus(task, 'error');
				task.result = { success: false, summary: 'Task failed.', error: this._toMessage(err) };
			}
		} finally {
			this._tokenSources.delete(task.id);
			this._pendingApprovals.delete(task.id);
			this._permissionService.clearSession(task.id);
			tokenSource.dispose();
		}
	}

	private _requestApproval(sessionId: string, toolName: string, args: Record<string, unknown>): Promise<PermissionResult> {
		return new Promise<PermissionResult>(resolve => {
			let settled = false;
			const wrappedResolve = (result: PermissionResult) => {
				if (settled) {
					return;
				}
				settled = true;
				this._pendingApprovals.delete(sessionId);
				resolve(result);
			};
			this._pendingApprovals.set(sessionId, wrappedResolve);
			this._setStatus(this._sessions.get(sessionId), 'waiting_approval');
			this._onRequireApproval.fire({ taskId: sessionId, sessionId, toolName, args, resolve: wrappedResolve });
		});
	}

	private _setStatus(task: IAgentTask | undefined, status: IAgentTask['status']): void {
		if (!task) {
			return;
		}
		task.status = status;
		this._onDidChangeStatus.fire({ taskId: task.id, sessionId: task.id, status });
	}

	private _mergeConfig(config?: Partial<IAgentConfig>): IAgentConfig {
		const fromSettings = this._readConfigFromSettings();
		return {
			maxIterations: config?.maxIterations ?? fromSettings.maxIterations,
			autoApproveReadOnly: config?.autoApproveReadOnly ?? fromSettings.autoApproveReadOnly,
			allowedTools: config?.allowedTools ?? fromSettings.allowedTools,
			blockedTools: config?.blockedTools ?? fromSettings.blockedTools,
		};
	}

	private _readConfigFromSettings(): IAgentConfig {
		return {
			maxIterations: this._configurationService.getValue<number>(AI_PROVIDER_CONFIG.agentMaxIterations) || DEFAULT_CONFIG_VALUES.agentMaxIterations,
			autoApproveReadOnly: this._configurationService.getValue<boolean>(AI_PROVIDER_CONFIG.agentAutoApproveReadOnly) ?? DEFAULT_AGENT_CONFIG.autoApproveReadOnly,
			allowedTools: DEFAULT_AGENT_CONFIG.allowedTools,
			blockedTools: DEFAULT_AGENT_CONFIG.blockedTools,
		};
	}

	private _toMessage(err: unknown): string {
		return err instanceof Error ? err.message : String(err);
	}

	override dispose(): void {
		for (const [, source] of this._tokenSources) {
			source.cancel();
			source.dispose();
		}
		this._tokenSources.clear();
		super.dispose();
	}
}

registerSingleton(IAgentService, AgentService, InstantiationType.Delayed);
