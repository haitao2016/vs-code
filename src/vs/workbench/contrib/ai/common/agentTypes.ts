// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';

// [AI Editor] Agent types — the data model for the agent loop.

/**
 * The status of an agent task.
 */
export type AgentStatus =
	| 'idle'
	| 'planning'
	| 'executing'
	| 'waiting_approval'
	| 'completed'
	| 'cancelled'
	| 'error';

/**
 * The kind of step the agent performs in its reasoning loop.
 */
export type AgentStepType = 'think' | 'act' | 'observe';

/**
 * Permission level that governs whether the agent may invoke a tool
 * without asking the user first.
 */
export type ToolPermissionLevel = 'always_allow' | 'ask_first' | 'require_approval' | 'blocked';

/**
 * Result of a permission check for a tool invocation.
 */
export type PermissionResult = 'allow' | 'deny' | 'ask';

/**
 * A single step in the agent's think → act → observe cycle.
 */
export interface IAgentStep {
	readonly id: string;
	readonly type: AgentStepType;
	readonly content: string;
	readonly toolName?: string;
	readonly toolArgs?: Record<string, unknown>;
	readonly toolResult?: string;
	readonly timestamp: number;
}

/**
 * The final result of an agent task.
 */
export interface IAgentTaskResult {
	readonly success: boolean;
	readonly summary: string;
	readonly error?: string;
}

/**
 * An agent task — the full lifecycle of a single user instruction.
 */
export interface IAgentTask {
	readonly id: string;
	readonly instruction: string;
	status: AgentStatus;
	readonly steps: IAgentStep[];
	result?: IAgentTaskResult;
	readonly createdAt: number;
}

/**
 * Configuration for an agent session.
 */
export interface IAgentConfig {
	readonly maxIterations: number;
	readonly autoApproveReadOnly: boolean;
	readonly allowedTools: readonly string[];
	readonly blockedTools: readonly string[];
}

/**
 * Default agent configuration.
 */
export const DEFAULT_AGENT_CONFIG: IAgentConfig = {
	maxIterations: 20,
	autoApproveReadOnly: true,
	allowedTools: [],
	blockedTools: [],
};

/**
 * Description of a tool the agent can call. Combines the LLM-facing
 * function definition with the executable handler and permission level.
 */
export interface IAITool {
	readonly name: string;
	readonly description: string;
	readonly parameters: Record<string, unknown>;
	readonly permissionLevel: ToolPermissionLevel;
	readonly handler: (args: Record<string, unknown>, token: CancellationToken) => Promise<string>;
}

/**
 * Event fired when the agent produces a new step.
 */
export interface IAgentStepEvent {
	readonly taskId: string;
	readonly sessionId: string;
	readonly step: IAgentStep;
}

/**
 * Event fired when the agent status changes.
 */
export interface IAgentStatusEvent {
	readonly taskId: string;
	readonly sessionId: string;
	readonly status: AgentStatus;
}

/**
 * Event fired when the agent requires user approval before executing a tool.
 * The {@link resolve} callback must be invoked with the user's decision.
 */
export interface IAgentApprovalRequest {
	readonly taskId: string;
	readonly sessionId: string;
	readonly toolName: string;
	readonly args: Record<string, unknown>;
	readonly resolve: (result: PermissionResult) => void;
}
