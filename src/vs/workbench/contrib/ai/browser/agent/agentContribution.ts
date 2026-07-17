// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { Extensions as WorkbenchExtensions, IWorkbenchContributionsRegistry } from '../../../../common/contributions.js';
import { LifecyclePhase } from '../../../../services/lifecycle/common/lifecycle.js';
import { IAgentApprovalRequest, PermissionResult } from '../../common/agentTypes.js';

// [AI Editor] Agent contribution — wires up the agent mode commands,
// configuration, and the approval-prompt listener.

// Side-effect imports: ensure all agent services are registered with the
// instantiation service when this contribution loads.
import './builtinTools.js';
import './toolRegistry.js';
import './permissionService.js';
import './taskPlanner.js';
import './agentLoop.js';
import './agentService.js';
import { IAgentService } from './agentService.js';
import { IAgentPermissionService } from './permissionService.js';

// --- Configuration ----------------------------------------------------------

const aiConfigurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);

aiConfigurationRegistry.registerConfiguration({
	id: 'ai.agent',
	title: localize('ai.agent.configuration.title', "AI Agent"),
	type: 'object',
	properties: {
		'ai.agent.confirmDestructiveActions': {
			type: 'boolean',
			description: localize('ai.agent.confirmDestructiveActions', "Always ask for confirmation before the agent performs destructive actions (e.g. rm -rf, force push)."),
			default: true,
			scope: ConfigurationScope.APPLICATION,
		},
		'ai.agent.verboseSteps': {
			type: 'boolean',
			description: localize('ai.agent.verboseSteps', "Show every think/act/observe step in the agent progress output."),
			default: false,
			scope: ConfigurationScope.APPLICATION,
		},
	},
});

// --- Workbench contribution (approval listener) ----------------------------

/**
 * Listens for agent approval requests and routes them through the permission
 * service's interactive prompt, then resolves the request.
 */
class AgentApprovalContribution extends Disposable {
	static readonly ID = 'workbench.contrib.ai.agentApproval';

	constructor(
		@IAgentService agentService: IAgentService,
		@IAgentPermissionService permissionService: IAgentPermissionService,
	) {
		super();
		this._register(agentService.onRequireApproval(async (request: IAgentApprovalRequest) => {
			const result: PermissionResult = await permissionService.requestApproval(
				request.toolName,
				request.args,
				request.sessionId,
			);
			request.resolve(result);
		}));
	}
}

Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench)
	.registerWorkbenchContribution(AgentApprovalContribution, LifecyclePhase.Restored);

// --- Commands ---------------------------------------------------------------

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'ai.agent.toggleMode',
			title: localize2('ai.agent.toggleMode', "AI: Toggle Agent Mode"),
			category: localize2('ai.category', "AI"),
			f1: true,
			icon: Codicon.robot,
			menu: {
				id: MenuId.CommandPalette,
				when: ContextKeyExpr.true(),
			},
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const configurationService = accessor.get(IConfigurationService);
		const enabled = configurationService.getValue<boolean>('ai.agent.enabled');
		await configurationService.updateValue('ai.agent.enabled', !enabled);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'ai.agent.start',
			title: localize2('ai.agent.start', "AI: Start Agent Task"),
			category: localize2('ai.category', "AI"),
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const agentService = accessor.get(IAgentService);
		const quickInputService = accessor.get(IQuickInputService);
		const notificationService = accessor.get(INotificationService);

		const instruction = await quickInputService.input({
			prompt: localize('ai.agent.start.prompt', "Describe the task for the agent"),
			placeHolder: localize('ai.agent.start.placeholder', "e.g. Add a hello-world function to src/utils.ts and run the tests"),
		});

		if (!instruction) {
			return;
		}

		const id = agentService.createSession(instruction);
		notificationService.info(localize('ai.agent.start.started', "Agent task started (session {0}).", id.slice(0, 8)));
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'ai.agent.cancel',
			title: localize2('ai.agent.cancel', "AI: Cancel Agent Task"),
			category: localize2('ai.category', "AI"),
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const agentService = accessor.get(IAgentService);
		const notificationService = accessor.get(INotificationService);
		const active = agentService.getActiveSession();
		if (!active) {
			notificationService.info(localize('ai.agent.cancel.none', "No active agent task to cancel."));
			return;
		}
		agentService.cancelSession(active.id);
		notificationService.info(localize('ai.agent.cancel.done', "Agent task cancelled."));
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'ai.agent.approve',
			title: localize2('ai.agent.approve', "AI: Approve Agent Action"),
			category: localize2('ai.category', "AI"),
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const agentService = accessor.get(IAgentService);
		const active = agentService.getActiveSession();
		if (active) {
			agentService.approveCurrent(active.id);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'ai.agent.reject',
			title: localize2('ai.agent.reject', "AI: Reject Agent Action"),
			category: localize2('ai.category', "AI"),
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const agentService = accessor.get(IAgentService);
		const active = agentService.getActiveSession();
		if (active) {
			agentService.rejectCurrent(active.id);
		}
	}
});
