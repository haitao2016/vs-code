// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { nullExtensionDescription } from '../../../../services/extensions/common/extensions.js';
import { LifecyclePhase } from '../../../../services/lifecycle/common/lifecycle.js';
import { IWorkbenchContribution, IWorkbenchContributionsRegistry, Extensions as WorkbenchExtensions } from '../../../../common/contributions.js';
import { ChatAgentLocation, ChatModeKind } from '../../../chat/common/constants.js';
import { IChatProgress } from '../../../chat/common/chatService/chatService.js';
import {
	IChatAgentData,
	IChatAgentHistoryEntry,
	IChatAgentImplementation,
	IChatAgentRequest,
	IChatAgentResult,
	IChatAgentService,
} from '../../../chat/common/participants/chatAgents.js';
import { IChatRequestVariableEntry } from '../../../chat/common/attachments/chatVariableEntries.js';
import { ILLMService } from '../../common/llmService.js';
import { IChatRequest as ILLMChatRequest, IChatChunk, ILLMMessage } from '../../common/llmTypes.js';
import { AI_PROVIDER_CONFIG, DEFAULT_CONFIG_VALUES } from '../../common/llmConfiguration.js';

// [AI Editor] Chat agent that bridges the VS Code Chat framework with our
// custom ILLMService. It is registered as the default core chat agent
// (id "aicode.built-in") so that requests typed into the chat view are
// routed to our LLM service instead of GitHub Copilot.

/** Agent id configured in product.json. */
const AI_CHAT_AGENT_ID = 'aicode.built-in';
/** Agent name (used as the @-mention prefix). */
const AI_CHAT_AGENT_NAME = 'aicode';

/** Maximum number of characters of an attached file to inline into the prompt. */
const MAX_FILE_CONTEXT_CHARS = 10_000;

/**
 * Extract a URI from a chat variable entry when possible (file attachments,
 * location-style attachments, etc.).
 */
function variableEntryToUri(entry: IChatRequestVariableEntry): URI | undefined {
	const value = entry.value as unknown;
	if (URI.isUri(value)) {
		return value;
	}
	if (value && typeof value === 'object' && 'uri' in value) {
		const candidate = (value as { uri: unknown }).uri;
		if (URI.isUri(candidate)) {
			return candidate;
		}
	}
	return undefined;
}

/**
 * Convert a stringifiable variable value to text. Falls back to the entry's
 * model description when the value is not directly printable.
 */
function variableValueToText(entry: IChatRequestVariableEntry): string {
	const value = entry.value as unknown;
	if (typeof value === 'string') {
		return value;
	}
	if (value && typeof value === 'object' && 'text' in value && typeof (value as { text: unknown }).text === 'string') {
		return (value as { text: string }).text;
	}
	return entry.modelDescription ?? '';
}

/**
 * Convert VS Code chat variable entries (the @file / selection / etc.
 * attachment system) into LLM messages that prepend context to the request.
 *
 * File attachments are read from disk (text files only) and inlined up to
 * a sensible limit. Non-file attachments are rendered as best-effort text.
 */
async function variableEntriesToContextMessages(
	entries: readonly IChatRequestVariableEntry[],
	fileService: IFileService,
	token: CancellationToken,
): Promise<ILLMMessage[]> {
	const messages: ILLMMessage[] = [];

	for (const entry of entries) {
		if (token.isCancellationRequested) {
			break;
		}

		const uri = variableEntryToUri(entry);
		if (uri) {
			// Try to read the attachment as a text file.
			let fileText: string | undefined;
			try {
				const content = await fileService.readFile(uri, undefined, token);
				const text = content.value.toString();
				fileText = text.length > MAX_FILE_CONTEXT_CHARS
					? text.slice(0, MAX_FILE_CONTEXT_CHARS) + '\n…[truncated]'
					: text;
			} catch {
				// Binary file, too large, or unreadable — fall back to metadata.
				fileText = undefined;
			}

			const label = entry.fullName ?? entry.name ?? uri.fsPath;
			const body = fileText ?? entry.modelDescription ?? uri.toString();
			messages.push({
				role: 'user',
				content: `Attached file: ${label}\n\n\`\`\`\n${body}\n\`\`\``,
				name: entry.name,
			});
			continue;
		}

		const text = variableValueToText(entry);
		if (text) {
			messages.push({
				role: 'user',
				content: `Attached context: ${entry.name}\n\n${text}`,
				name: entry.name,
			});
		}
	}

	return messages;
}

/**
 * Best-effort conversion of chat history into LLM messages so the model has
 * conversational context. Response content is reduced to its markdown text.
 */
function historyToMessages(history: IChatAgentHistoryEntry[]): ILLMMessage[] {
	const messages: ILLMMessage[] = [];
	for (const entry of history) {
		messages.push({ role: 'user', content: entry.request.message });

		const responseParts: string[] = [];
		for (const part of entry.response) {
			// IChatProgressHistoryResponseContent variants expose a `content`
			// field that is an IMarkdownString for markdown responses.
			const candidate = part as unknown as { content?: { value?: string } | string };
			if (!candidate?.content) {
				continue;
			}
			if (typeof candidate.content === 'string') {
				responseParts.push(candidate.content);
			} else if (typeof candidate.content.value === 'string') {
				responseParts.push(candidate.content.value);
			}
		}
		if (responseParts.length > 0) {
			messages.push({ role: 'assistant', content: responseParts.join('\n') });
		}
	}
	return messages;
}

/**
 * Agent implementation that forwards VS Code chat requests to ILLMService and
 * streams the response back into the chat widget.
 */
class AIChatAgentImplementation implements IChatAgentImplementation {

	constructor(
		@ILLMService private readonly _llmService: ILLMService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IFileService private readonly _fileService: IFileService,
	) { }

	async invoke(
		request: IChatAgentRequest,
		progress: (parts: IChatProgress[]) => void,
		history: IChatAgentHistoryEntry[],
		token: CancellationToken,
	): Promise<IChatAgentResult> {
		// Not configured — surface an actionable message instead of failing.
		if (!this._llmService.isConfigured()) {
			progress([{
				kind: 'markdownContent',
				content: new MarkdownString(localize(
					'ai.chat.notConfigured',
					"The AI provider is not configured. Use the **[Configure AI Settings](command:ai.openSettings)** command to set your API key and provider, then try again.",
				)),
			}]);
			return {
				errorDetails: {
					message: localize('ai.chat.notConfigured.error', 'AI provider is not configured.'),
					isExpectedError: true,
				},
			};
		}

		// Signal that we're working before the first token arrives.
		progress([{
			kind: 'progressMessage',
			content: new MarkdownString(localize('ai.chat.thinking', 'Thinking…')),
			shimmer: true,
		}]);

		// Build the LLM request from the VS Code chat request.
		const systemPrompt = this._configurationService.getValue<string>(AI_PROVIDER_CONFIG.chatSystemPrompt)
			|| DEFAULT_CONFIG_VALUES.chatSystemPrompt;
		const temperature = this._configurationService.getValue<number>(AI_PROVIDER_CONFIG.chatTemperature);
		const maxTokens = this._configurationService.getValue<number>(AI_PROVIDER_CONFIG.chatMaxTokens);

		const messages: ILLMMessage[] = [];
		// Prior turns for conversational context.
		messages.push(...historyToMessages(history));
		// Attached context (@file, selections, etc.) — injected before the prompt.
		messages.push(...await variableEntriesToContextMessages(request.variables.variables, this._fileService, token));
		// The user's actual message.
		messages.push({ role: 'user', content: request.message });

		const llmRequest: ILLMChatRequest = {
			model: this._llmService.getActiveModel(),
			messages,
			temperature,
			maxTokens,
			stream: true,
			systemPrompt,
		};

		let receivedAny = false;
		try {
			const stream = this._llmService.chat(llmRequest, token);
			for await (const chunk of stream as AsyncIterable<IChatChunk>) {
				if (token.isCancellationRequested) {
					break;
				}
				const delta = chunk.delta;
				if (delta) {
					receivedAny = true;
					progress([{
						kind: 'markdownContent',
						content: new MarkdownString(delta),
					}]);
				}
				if (chunk.usage) {
					progress([{
						kind: 'progressMessage',
						content: new MarkdownString(localize(
							'ai.chat.usage',
							'Tokens: {0} in / {1} out',
							chunk.usage.promptTokens,
							chunk.usage.completionTokens,
						)),
					}]);
				}
			}
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			progress([{
				kind: 'markdownContent',
				content: new MarkdownString(localize(
					'ai.chat.error',
					"⚠️ The AI request failed: {0}",
					message,
				)),
			}]);
			return {
				errorDetails: {
					message,
					isExpectedError: false,
				},
			};
		}

		if (!receivedAny && !token.isCancellationRequested) {
			progress([{
				kind: 'markdownContent',
				content: new MarkdownString(localize(
					'ai.chat.empty',
					'The model returned an empty response.',
				)),
			}]);
		}

		return {};
	}
}

/**
 * Workbench contribution that registers our AI chat agent with the VS Code
 * chat framework. Registered as a default core agent so it acts as the
 * primary chat handler.
 */
class AIChatAgentContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.ai.chatAgent';

	constructor(
		@IChatAgentService chatAgentService: IChatAgentService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();

		const agentData: IChatAgentData = {
			id: AI_CHAT_AGENT_ID,
			name: AI_CHAT_AGENT_NAME,
			fullName: localize('ai.chat.agent.fullName', 'AI Code'),
			description: localize('ai.chat.agent.description', 'Chat with your AI provider (OpenAI, Anthropic, Ollama, or a custom endpoint).'),
			isDefault: true,
			isCore: true,
			when: undefined,
			modes: [ChatModeKind.Ask, ChatModeKind.Edit, ChatModeKind.Agent],
			slashCommands: [],
			disambiguation: [],
			locations: [ChatAgentLocation.Chat, ChatAgentLocation.EditorInline],
			metadata: {
				themeIcon: Codicon.sparkle,
				sampleRequest: localize('ai.chat.agent.sampleRequest', 'Explain how this code works'),
				helpTextPrefix: localize('ai.chat.agent.helpText', 'Ask anything — requests are routed to your configured AI provider.'),
			},
			extensionId: nullExtensionDescription.identifier,
			extensionVersion: undefined,
			extensionDisplayName: nullExtensionDescription.name,
			extensionPublisherId: nullExtensionDescription.publisher,
		};

		this._register(chatAgentService.registerAgent(AI_CHAT_AGENT_ID, agentData));
		this._register(chatAgentService.registerAgentImplementation(
			AI_CHAT_AGENT_ID,
			instantiationService.createInstance(AIChatAgentImplementation),
		));
		chatAgentService.updateAgent(AI_CHAT_AGENT_ID, { themeIcon: Codicon.sparkle });
	}
}

Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench)
	.registerWorkbenchContribution(AIChatAgentContribution, LifecyclePhase.Restored);

// Re-export the agent id for callers (e.g. the setup contribution).
export { AI_CHAT_AGENT_ID, AI_CHAT_AGENT_NAME };
