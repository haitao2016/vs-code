// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { Extensions as WorkbenchExtensions, IWorkbenchContributionsRegistry } from '../../../common/contributions.js';
import { Extensions as ViewExtensions, IViewsRegistry, ViewContentGroups } from '../../../common/views.js';
import { LifecyclePhase } from '../../../services/lifecycle/common/lifecycle.js';
import { IPreferencesService } from '../../../services/preferences/common/preferences.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ILLMService } from '../common/llmService.js';
import { LLMProviderType } from '../common/llmTypes.js';
import { AI_PROVIDER_CONFIG, AI_CONFIG_SECTION, DEFAULT_CONFIG_VALUES } from '../common/llmConfiguration.js';
import { ModelPicker } from './modelPicker.js';

// [AI Editor] AI contribution entry point

// Side-effect imports: ensure the LLM service and API key manager singletons
// are registered with the instantiation service when this contribution loads.
import './llmService.js';
import './apiKeyManager.js';
// Register the AI inline completion (Tab completion) provider with Monaco.
import './completion/aiCompletionProvider.js';
// Register the AI inline edit (Cmd+K) actions and service.
import './inlineEdit/inlineEditActions.js';
import './inlineEdit/inlineEditService.js';
// Register the AI diff review service.
import './diff/aiDiffReviewService.js';
// Register the AI indexing system (semantic code index).
import './indexing/indexManager.js';
import './indexing/indexStatusWidget.js';
// Register the AI context engine.
import '../common/contextEngine.js';
// Register the AI agent system.
import './agent/agentContribution.js';
import './agent/agentService.js';
import './agent/toolRegistry.js';
import './agent/builtinTools.js';
import './agent/permissionService.js';
import './agent/copilotToolAdapter.js';
// Register the AI chat agent & setup that bridge the VS Code Chat framework
// with our ILLMService (replaces the default GitHub Copilot chat flow).
import './chat/aiChatAgent.js';
import './chat/aiChatSetup.js';

// --- View IDs ---------------------------------------------------------------

/**
 * The view id of the AI chat sidebar view. Real chat views are registered by
 * the chat contribution; this constant mirrors the convention so view welcome
 * content can be registered up-front.
 */
const AI_CHAT_VIEW_ID = 'workbench.panel.ai.chat.view';

// --- Workbench contribution -------------------------------------------------

/**
 * Top-level contribution that wires the AI chat sidebar welcome content and
 * reacts to global configuration changes.
 */
class AIContribution extends Disposable {
	static readonly ID = 'workbench.contrib.ai';

	constructor() {
		super();
		this._registerViewsWelcomeContent();
	}

	private _registerViewsWelcomeContent(): void {
		const viewsRegistry = Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry);

		viewsRegistry.registerViewWelcomeContent(AI_CHAT_VIEW_ID, {
			content: localize(
				'ai.welcome.selectModel',
				"[Select a Model](command:{0}) to start chatting with AI.",
				'ai.selectModel'
			),
			when: ContextKeyExpr.true(),
			group: ViewContentGroups.Open,
			order: 1,
		});

		viewsRegistry.registerViewWelcomeContent(AI_CHAT_VIEW_ID, {
			content: localize(
				'ai.welcome.openSettings',
				"[Configure AI Settings](command:{0}) to set your API key and provider.",
				'ai.openSettings'
			),
			when: ContextKeyExpr.true(),
			group: ViewContentGroups.Open,
			order: 2,
		});
	}
}

Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench)
	.registerWorkbenchContribution(AIContribution, LifecyclePhase.Restored);

// --- Configuration ----------------------------------------------------------

const aiConfigurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);

aiConfigurationRegistry.registerConfiguration({
	id: AI_CONFIG_SECTION,
	title: localize('ai.configuration.title', "AI"),
	type: 'object',
	properties: {
		[AI_PROVIDER_CONFIG.provider]: {
			type: 'string',
			enum: ['openai', 'anthropic', 'ollama', 'custom'],
			enumDescriptions: [
				localize('ai.provider.openai', "OpenAI (GPT-4o, o1, ...)"),
				localize('ai.provider.anthropic', "Anthropic (Claude)"),
				localize('ai.provider.ollama', "Ollama (local models)"),
				localize('ai.provider.custom', "Custom OpenAI-compatible endpoint"),
			],
			description: localize('ai.provider', "The LLM provider to use for AI features."),
			default: DEFAULT_CONFIG_VALUES.provider,
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.openaiApiKey]: {
			type: 'string',
			description: localize('ai.openai.apiKey', "OpenAI API key. Stored in plaintext in settings — prefer the API key manager when available."),
			default: '',
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.openaiBaseUrl]: {
			type: 'string',
			description: localize('ai.openai.baseUrl', "OpenAI API base URL. Override to use a proxy or compatible endpoint."),
			default: DEFAULT_CONFIG_VALUES.openaiBaseUrl,
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.openaiModel]: {
			type: 'string',
			description: localize('ai.openai.model', "Default OpenAI model id."),
			default: DEFAULT_CONFIG_VALUES.openaiModel,
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.anthropicApiKey]: {
			type: 'string',
			description: localize('ai.anthropic.apiKey', "Anthropic API key. Stored in plaintext in settings — prefer the API key manager when available."),
			default: '',
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.anthropicBaseUrl]: {
			type: 'string',
			description: localize('ai.anthropic.baseUrl', "Anthropic API base URL."),
			default: DEFAULT_CONFIG_VALUES.anthropicBaseUrl,
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.anthropicModel]: {
			type: 'string',
			description: localize('ai.anthropic.model', "Default Anthropic model id."),
			default: DEFAULT_CONFIG_VALUES.anthropicModel,
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.ollamaBaseUrl]: {
			type: 'string',
			description: localize('ai.ollama.baseUrl', "Ollama server base URL. Defaults to the local Ollama instance."),
			default: DEFAULT_CONFIG_VALUES.ollamaBaseUrl,
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.ollamaModel]: {
			type: 'string',
			description: localize('ai.ollama.model', "Default Ollama model id."),
			default: DEFAULT_CONFIG_VALUES.ollamaModel,
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.customApiKey]: {
			type: 'string',
			description: localize('ai.custom.apiKey', "API key for the custom OpenAI-compatible endpoint."),
			default: '',
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.customBaseUrl]: {
			type: 'string',
			description: localize('ai.custom.baseUrl', "Base URL for the custom OpenAI-compatible endpoint."),
			default: '',
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.customModel]: {
			type: 'string',
			description: localize('ai.custom.model', "Default model id for the custom endpoint."),
			default: '',
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.chatTemperature]: {
			type: 'number',
			minimum: 0,
			maximum: 2,
			description: localize('ai.chat.temperature', "Sampling temperature for chat completions. Higher values produce more creative output."),
			default: DEFAULT_CONFIG_VALUES.chatTemperature,
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.chatMaxTokens]: {
			type: 'number',
			minimum: 1,
			description: localize('ai.chat.maxTokens', "Maximum number of tokens to generate per chat response."),
			default: DEFAULT_CONFIG_VALUES.chatMaxTokens,
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.chatSystemPrompt]: {
			type: 'string',
			description: localize('ai.chat.systemPrompt', "System prompt prepended to every chat request."),
			default: DEFAULT_CONFIG_VALUES.chatSystemPrompt,
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.completionEnabled]: {
			type: 'boolean',
			description: localize('ai.completion.enabled', "Enable inline code completions."),
			default: DEFAULT_CONFIG_VALUES.completionEnabled,
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.completionTriggerDelay]: {
			type: 'number',
			minimum: 0,
			description: localize('ai.completion.triggerDelay', "Delay in milliseconds before triggering an inline completion after the user stops typing."),
			default: DEFAULT_CONFIG_VALUES.completionTriggerDelay,
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.completionMaxTokens]: {
			type: 'number',
			minimum: 1,
			description: localize('ai.completion.maxTokens', "Maximum tokens to generate per inline completion."),
			default: DEFAULT_CONFIG_VALUES.completionMaxTokens,
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.completionTemperature]: {
			type: 'number',
			minimum: 0,
			maximum: 2,
			description: localize('ai.completion.temperature', "Sampling temperature for inline completions."),
			default: DEFAULT_CONFIG_VALUES.completionTemperature,
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.inlineEditEnabled]: {
			type: 'boolean',
			description: localize('ai.inlineEdit.enabled', "Enable inline edit (Ctrl+I / Cmd+I) features."),
			default: DEFAULT_CONFIG_VALUES.inlineEditEnabled,
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.agentEnabled]: {
			type: 'boolean',
			description: localize('ai.agent.enabled', "Enable the agent mode in the chat sidebar."),
			default: DEFAULT_CONFIG_VALUES.agentEnabled,
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.agentAutoApproveReadOnly]: {
			type: 'boolean',
			description: localize('ai.agent.autoApproveReadOnly', "Automatically approve read-only agent actions (e.g. reading files)."),
			default: DEFAULT_CONFIG_VALUES.agentAutoApproveReadOnly,
			scope: ConfigurationScope.APPLICATION,
		},
		[AI_PROVIDER_CONFIG.agentMaxIterations]: {
			type: 'number',
			minimum: 1,
			description: localize('ai.agent.maxIterations', "Maximum number of iterations an agent can run in a single turn."),
			default: DEFAULT_CONFIG_VALUES.agentMaxIterations,
			scope: ConfigurationScope.APPLICATION,
		},
	},
});

// --- Commands ---------------------------------------------------------------

/**
 * Helper accessor for command handlers. We use an instantiation service to
 * create the model picker on demand, so we don't have to register it as a
 * singleton.
 */
function getModelPicker(accessor: ServicesAccessor): ModelPicker {
	return accessor.get(IInstantiationService).createInstance(ModelPicker);
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'ai.selectModel',
			title: localize2('ai.selectModel', "AI: Select Model"),
			category: localize2('ai.category', "AI"),
			f1: true,
			icon: Codicon.hubot,
			menu: {
				id: MenuId.CommandPalette,
				when: ContextKeyExpr.true(),
			},
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const picker = getModelPicker(accessor);
		await picker.showModelPicker();
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'ai.testConnection',
			title: localize2('ai.testConnection', "AI: Test Connection"),
			category: localize2('ai.category', "AI"),
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const llmService = accessor.get(ILLMService);
		const notificationService = accessor.get(INotificationService);
		const dialogService = accessor.get(IDialogService);

		const providerType: LLMProviderType = llmService.getActiveProviderType();
		if (!llmService.isConfigured()) {
			await dialogService.warn(
				localize('ai.testConnection.notConfigured.title', "Not configured"),
				localize('ai.testConnection.notConfigured.message', "The {0} provider is not configured. Set the API key or base URL first.", providerType),
			);
			return;
		}

		const ok = await llmService.testConnection(CancellationToken.None);
		if (ok) {
			notificationService.info(
				localize('ai.testConnection.success', "Successfully connected to {0}.", providerType)
			);
		} else {
			const state = llmService.getConnectionState();
			notificationService.error(
				localize('ai.testConnection.failure', "Failed to connect to {0}: {1}", providerType, state.error ?? 'unknown error')
			);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'ai.openSettings',
			title: localize2('ai.openSettings', "AI: Open Settings"),
			category: localize2('ai.category', "AI"),
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const preferencesService = accessor.get(IPreferencesService);
		await preferencesService.openSettings({
			query: AI_CONFIG_SECTION,
		});
	}
});
