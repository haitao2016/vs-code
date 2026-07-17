// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { ContextKeyExpr, IContextKeyService, IContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { LifecyclePhase } from '../../../../services/lifecycle/common/lifecycle.js';
import { IWorkbenchContribution, IWorkbenchContributionsRegistry, Extensions as WorkbenchExtensions } from '../../../../common/contributions.js';
import { Extensions as ViewExtensions, IViewsRegistry, ViewContentGroups } from '../../../../common/views.js';
import { ChatViewId } from '../../../chat/browser/chat.js';
import { ILLMService } from '../../common/llmService.js';

// [AI Editor] Replaces the default GitHub Copilot chat setup flow with our
// own. The chat provider (the agent registered in aiChatAgent.ts) does NOT
// require GitHub authentication — it talks directly to our ILLMService. This
// contribution owns the chat view welcome content: it shows a "configure
// your API key" prompt when the LLM service is not ready, and a ready-to-
// chat message once it is.

// Ensure the agent (our chat provider) is registered as a side effect.
import './aiChatAgent.js';

/** Context key reflecting whether the AI provider is configured and usable. */
const AI_CHAT_CONFIGURED_CTX = 'ai.chat.configured';

/**
 * Workbench contribution that drives the chat view welcome/setup experience
 * based on the configured state of our LLM service, instead of the GitHub
 * Copilot entitlement flow.
 */
class AIChatSetupContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.ai.chatSetup';

	private readonly _configured: IContextKey<boolean>;

	constructor(
		@ILLMService private readonly _llmService: ILLMService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();

		this._configured = contextKeyService.createKey<boolean>(AI_CHAT_CONFIGURED_CTX, false);

		this._registerViewsWelcomeContent();
		this._refreshConfiguredState();

		// React to provider/connection changes and refresh the welcome state.
		this._register(this._llmService.onDidChangeProvider(() => this._refreshConfiguredState()));
		this._register(this._llmService.onDidChangeConnectionState(() => this._refreshConfiguredState()));
	}

	private _refreshConfiguredState(): void {
		this._configured.set(this._llmService.isConfigured());
	}

	private _registerViewsWelcomeContent(): void {
		const viewsRegistry = Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry);

		// Shown when the provider is NOT configured — prompts the user to set
		// their API key via the AI settings command (no GitHub sign-in needed).
		viewsRegistry.registerViewWelcomeContent(ChatViewId, {
			content: localize(
				'ai.chat.welcome.notConfigured',
				"Welcome to AI Chat. To get started, [Configure AI Settings](command:{0}) and set your API key and provider.\n\nSupports OpenAI, Anthropic, Ollama, and custom OpenAI-compatible endpoints — no GitHub account required.",
				'ai.openSettings',
			),
			when: ContextKeyExpr.has(AI_CHAT_CONFIGURED_CTX).negate(),
			group: ViewContentGroups.Open,
			order: 1,
		});

		// Shown once the provider is configured and ready to chat.
		viewsRegistry.registerViewWelcomeContent(ChatViewId, {
			content: localize(
				'ai.chat.welcome.ready',
				"AI Chat is ready. Ask a question, paste code, or attach files with {0} to get started.",
				'`@file`',
			),
			when: ContextKeyExpr.has(AI_CHAT_CONFIGURED_CTX),
			group: ViewContentGroups.Open,
			order: 2,
		});
	}
}

Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench)
	.registerWorkbenchContribution(AIChatSetupContribution, LifecyclePhase.Restored);
