// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { ILLMService } from '../../common/llmService.js';
import { IChatRequest, ILLMMessage, ILLMToolCall, ILLMToolDefinition } from '../../common/llmTypes.js';
import { IAgentConfig, IAgentStep, PermissionResult } from '../../common/agentTypes.js';
import { IAIToolRegistry } from './toolRegistry.js';
import { IAgentPermissionService } from './permissionService.js';

// [AI Editor] Agent execution loop — the core Think → Act → Observe cycle.
//
// The loop is an async generator: it yields an {@link IAgentStep} for each
// reasoning step, tool call, and observation as they happen, so the agent
// service can surface progress to the UI in real time.

/** Callback used to request user approval before running a tool. */
export type ApprovalCallback = (toolName: string, args: Record<string, unknown>) => Promise<PermissionResult>;

export class AgentLoop {
	private _stepCounter = 0;

	constructor(
		private readonly _llmService: ILLMService,
		private readonly _registry: IAIToolRegistry,
		private readonly _permissionService: IAgentPermissionService,
		private readonly _instruction: string,
		private readonly _config: IAgentConfig,
		private readonly _sessionId: string,
		private readonly _approvalCallback: ApprovalCallback,
		private readonly _logService: ILogService,
	) { }

	/**
	 * Run the agent loop, yielding steps as they occur. The loop ends when:
	 *  - the LLM responds with no tool calls (final answer), or
	 *  - the maximum number of iterations is reached, or
	 *  - the cancellation token is cancelled, or
	 *  - an unrecoverable error occurs.
	 */
	async *run(token: CancellationToken): AsyncGenerator<IAgentStep> {
		const tools = this._buildToolDefinitions();
		const systemPrompt = this._buildSystemPrompt(tools);

		type AssistantMessage = ILLMMessage & { tool_calls?: unknown[] };
		const messages: AssistantMessage[] = [
			{ role: 'system', content: systemPrompt },
			{ role: 'user', content: this._instruction },
		];

		for (let iteration = 0; iteration < this._config.maxIterations; iteration++) {
			if (token.isCancellationRequested) {
				yield this._step('observe', 'Agent cancelled by user.');
				return;
			}

			// THINK — ask the LLM what to do next, streaming the response.
			let text = '';
			const toolCalls: ILLMToolCall[] = [];
			try {
				const request: IChatRequest = {
					model: this._llmService.getActiveModel(),
					messages,
					tools: tools.length > 0 ? tools : undefined,
					temperature: 0.2,
				};
				for await (const chunk of this._llmService.chat(request, token)) {
					if (chunk.delta) {
						text += chunk.delta;
					}
					if (chunk.toolCalls) {
						toolCalls.push(...chunk.toolCalls);
					}
				}
			} catch (err) {
				this._logService.error('[AgentLoop] LLM call failed', err);
				yield this._step('observe', `Error calling the model: ${this._toMessage(err)}`);
				return;
			}

			yield this._step('think', text || '(the model produced no reasoning)');
			const assistantMessage: AssistantMessage = { role: 'assistant', content: text };
			if (toolCalls.length > 0) {
				assistantMessage.tool_calls = toolCalls.map(tc => ({
					id: tc.id,
					type: 'function',
					function: tc.function,
				}));
			}
			messages.push(assistantMessage);

			// No tool calls means the assistant produced a final answer.
			if (toolCalls.length === 0) {
				return;
			}

			// ACT + OBSERVE — execute each requested tool call in order.
			for (const call of toolCalls) {
				if (token.isCancellationRequested) {
					yield this._step('observe', 'Agent cancelled by user.');
					return;
				}

				const toolName = call.function.name;
				const args = this._parseArgs(call.function.arguments);

				yield this._step('act', `Call tool: ${toolName}`, toolName, args);

				const tool = this._registry.getTool(toolName);
				if (!tool) {
					const msg = `Tool "${toolName}" is not available.`;
					yield this._step('observe', msg, toolName, args, msg);
					this._pushToolMessage(messages, call, toolName, msg);
					continue;
				}

				// Permission gate.
				const permission = this._permissionService.checkPermission(toolName, args, this._sessionId);
				if (permission === 'deny') {
					const msg = `Permission denied for tool "${toolName}".`;
					yield this._step('observe', msg, toolName, args, msg);
					this._pushToolMessage(messages, call, toolName, msg);
					continue;
				}
				if (permission === 'ask') {
					const decision = await this._approvalCallback(toolName, args);
					if (decision !== 'allow') {
						const msg = `User denied tool "${toolName}".`;
						yield this._step('observe', msg, toolName, args, msg);
						this._pushToolMessage(messages, call, toolName, msg);
						continue;
					}
				}

				// Execute.
				try {
					const result = await tool.handler(args, token);
					yield this._step('observe', result, toolName, args, result);
					this._pushToolMessage(messages, call, toolName, result);
				} catch (err) {
					const msg = `Tool "${toolName}" failed: ${this._toMessage(err)}`;
					this._logService.error(`[AgentLoop] tool "${toolName}" failed`, err);
					yield this._step('observe', msg, toolName, args, msg);
					this._pushToolMessage(messages, call, toolName, msg);
				}
			}
		}

		yield this._step('observe', `Reached the maximum number of iterations (${this._config.maxIterations}). Stopping.`);
	}

	// --- helpers --------------------------------------------------------------

	private _buildToolDefinitions(): ILLMToolDefinition[] {
		return this._registry.getToolsForAgent(this._config).map(tool => ({
			type: 'function',
			function: {
				name: tool.name,
				description: tool.description,
				parameters: tool.parameters,
			},
		}));
	}

	private _buildSystemPrompt(tools: ILLMToolDefinition[]): string {
		const toolList = tools
			.map(t => `- ${t.function.name}: ${t.function.description}`)
			.join('\n');
		return [
			'You are an autonomous coding agent operating inside VS Code.',
			'Use the available tools to accomplish the user\'s task.',
			'Reason step by step: decide which tool to call, call it, observe the result, and repeat until done.',
			'When the task is complete, respond with a concise final summary and make no further tool calls.',
			'If a tool returns an error, diagnose it and try an alternative approach.',
			'',
			'Available tools:',
			toolList || '(no tools available)',
		].join('\n');
	}

	private _parseArgs(raw: string): Record<string, unknown> {
		if (!raw) {
			return {};
		}
		try {
			return JSON.parse(raw) as Record<string, unknown>;
		} catch {
			return { _raw: raw };
		}
	}

	private _pushToolMessage(
		messages: (ILLMMessage & { tool_calls?: unknown[] })[],
		call: ILLMToolCall,
		toolName: string,
		content: string
	): void {
		messages.push({ role: 'tool', content, toolCallId: call.id, name: toolName });
	}

	private _step(
		type: IAgentStep['type'],
		content: string,
		toolName?: string,
		toolArgs?: Record<string, unknown>,
		toolResult?: string,
	): IAgentStep {
		return {
			id: `${this._sessionId}-${this._stepCounter++}`,
			type,
			content,
			toolName,
			toolArgs,
			toolResult,
			timestamp: Date.now(),
		};
	}

	private _toMessage(err: unknown): string {
		return err instanceof Error ? err.message : String(err);
	}
}
