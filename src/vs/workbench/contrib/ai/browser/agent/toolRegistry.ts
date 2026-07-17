// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator, IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IAITool } from '../../common/agentTypes.js';
import { BuiltinTools } from './builtinTools.js';

// [AI Editor] AI tool registry — the catalog of tools the agent can call.

export const IAIToolRegistry = createDecorator<IAIToolRegistry>('IAIToolRegistry');

export interface IAIToolRegistry {
	readonly _serviceBrand: undefined;

	readonly onDidRegisterTool: Event<IAITool>;
	readonly onDidUnregisterTool: Event<string>;

	/**
	 * Register a tool that the agent can invoke. Overwrites a tool with the
	 * same name.
	 */
	registerTool(tool: IAITool): void;

	/**
	 * Remove a previously registered tool.
	 */
	unregisterTool(name: string): void;

	/**
	 * Get all registered tools.
	 */
	getTools(): readonly IAITool[];

	/**
	 * Look up a single tool by name.
	 */
	getTool(name: string): IAITool | undefined;

	/**
	 * Get the tools available to an agent given its configuration, honouring
	 * the allowed/blocked lists and tool permission levels.
	 */
	getToolsForAgent(config: { allowedTools: readonly string[]; blockedTools: readonly string[] }): readonly IAITool[];
}

export class AIToolRegistry extends Disposable implements IAIToolRegistry {
	declare readonly _serviceBrand: undefined;

	private readonly _tools = new Map<string, IAITool>();

	private readonly _onDidRegisterTool = this._register(new Emitter<IAITool>());
	readonly onDidRegisterTool: Event<IAITool> = this._onDidRegisterTool.event;

	private readonly _onDidUnregisterTool = this._register(new Emitter<string>());
	readonly onDidUnregisterTool: Event<string> = this._onDidUnregisterTool.event;

	constructor(
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._registerBuiltinTools();
	}

	private _registerBuiltinTools(): void {
		try {
			const builtins = this._instantiationService.createInstance(BuiltinTools);
			this._register(builtins);
			for (const tool of builtins.getTools()) {
				this.registerTool(tool);
			}
		} catch (err) {
			this._logService.error('[AIToolRegistry] failed to register built-in tools', err);
		}
	}

	registerTool(tool: IAITool): void {
		if (this._tools.has(tool.name)) {
			this._logService.trace(`[AIToolRegistry] overwriting tool "${tool.name}"`);
		}
		this._tools.set(tool.name, tool);
		this._onDidRegisterTool.fire(tool);
	}

	unregisterTool(name: string): void {
		if (this._tools.delete(name)) {
			this._onDidUnregisterTool.fire(name);
		}
	}

	getTools(): readonly IAITool[] {
		return Array.from(this._tools.values());
	}

	getTool(name: string): IAITool | undefined {
		return this._tools.get(name);
	}

	getToolsForAgent(config: { allowedTools: readonly string[]; blockedTools: readonly string[] }): readonly IAITool[] {
		const blocked = new Set(config.blockedTools);
		const allowAll = config.allowedTools.length === 0;
		const allowed = new Set(config.allowedTools);
		return this.getTools().filter(tool => {
			if (blocked.has(tool.name)) { return false; }
			if (tool.permissionLevel === 'blocked') { return false; }
			if (!allowAll && !allowed.has(tool.name)) { return false; }
			return true;
		});
	}
}

registerSingleton(IAIToolRegistry, AIToolRegistry, InstantiationType.Delayed);
