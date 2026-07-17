// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { Selection } from '../../../../../editor/common/core/selection.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ILLMService } from '../../common/llmService.js';
import { IChatRequest, ILLMMessage } from '../../common/llmTypes.js';
import { AI_PROVIDER_CONFIG } from '../../common/llmConfiguration.js';
import { InlineEditDiff } from './inlineEditDiff.js';
import { InlineEditWidget } from './inlineEditWidget.js';

// [AI Editor] Inline edit service — owns the lifecycle of a Cmd+K edit:
// show input → submit → AI generates → show diff → accept / reject.

export const IInlineEditService = createDecorator<IInlineEditService>('IInlineEditService');

/**
 * Bound to true while an inline edit session (input, loading, or diff review)
 * is active in any editor. Used to gate the Accept/Reject keybindings.
 */
export const InlineEditVisibleContext = new RawContextKey<boolean>('ai.inlineEdit.visible', false);

export enum InlineEditState {
	Idle,
	Input,
	Loading,
	Diff,
}

export interface IInlineEditService {
	readonly _serviceBrand: undefined;

	startEdit(editor: ICodeEditor): void;
	acceptEdit(editor: ICodeEditor): void;
	rejectEdit(editor: ICodeEditor): void;
	isEditing(editor: ICodeEditor): boolean;
}

interface IInlineEditSession {
	readonly editor: ICodeEditor;
	readonly widget: InlineEditWidget;
	readonly diff: InlineEditDiff;
	readonly disposables: DisposableStore;
	selection: Selection;
	originalRange: Range;
	originalText: string;
	newText: string | null;
	state: InlineEditState;
	tokenSource: CancellationTokenSource;
}

const EDIT_SYSTEM_PROMPT =
	'You are a code editing assistant. Rewrite the provided code to satisfy the ' +
	'user instruction. Return ONLY the resulting code — no explanations, no markdown ' +
	'fences, no commentary.';

export class InlineEditService extends Disposable implements IInlineEditService {
	declare readonly _serviceBrand: undefined;

	private readonly _sessions = new Map<ICodeEditor, IInlineEditSession>();
	private readonly _visibleKey: ReturnType<RawContextKey<boolean>['bindTo']>;

	constructor(
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ILLMService private readonly _llmService: ILLMService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		this._visibleKey = InlineEditVisibleContext.bindTo(contextKeyService);
	}

	startEdit(editor: ICodeEditor): void {
		const existing = this._sessions.get(editor);
		if (existing) {
			existing.widget.focus();
			return;
		}

		const model = editor.getModel();
		if (!model) {
			return;
		}

		const selection = editor.getSelection() ?? new Selection(1, 1, 1, 1);
		let originalRange: Range;
		let originalText: string;
		if (selection.isEmpty()) {
			const pos = selection.getStartPosition();
			originalRange = new Range(pos.lineNumber, 1, pos.lineNumber, model.getLineMaxColumn(pos.lineNumber));
			originalText = model.getValueInRange(originalRange);
		} else {
			originalRange = new Range(selection.startLineNumber, selection.startColumn, selection.endLineNumber, selection.endColumn);
			originalText = model.getValueInRange(originalRange);
		}

		const disposables = new DisposableStore();
		const widget = this._instantiationService.createInstance(InlineEditWidget, editor);
		const diff = this._instantiationService.createInstance(InlineEditDiff);
		disposables.add(widget);
		disposables.add(diff);

		const tokenSource = new CancellationTokenSource();
		disposables.add(toDisposable(() => tokenSource.dispose()));

		const session: IInlineEditSession = {
			editor,
			widget,
			diff,
			disposables,
			selection,
			originalRange,
			originalText,
			newText: null,
			state: InlineEditState.Input,
			tokenSource,
		};

		disposables.add(widget.onSubmit(instruction => this._runEdit(session, instruction)));
		disposables.add(widget.onCancel(() => this.rejectEdit(editor)));
		disposables.add(editor.onDidDispose(() => this._endSession(editor)));

		this._sessions.set(editor, session);
		this._updateVisibleKey();

		widget.show(selection.getStartPosition());
	}

	acceptEdit(editor: ICodeEditor): void {
		const session = this._sessions.get(editor);
		if (!session || session.state !== InlineEditState.Diff || session.newText === null) {
			return;
		}
		const newText: string = session.newText;
		const originalRange: Range = session.originalRange;

		const model = editor.getModel();
		if (!model) {
			this._endSession(editor);
			return;
		}

		editor.pushUndoStop();
		editor.executeEdits('ai.inlineEdit', [{
			range: originalRange,
			text: newText,
			forceMoveMarkers: true,
		}]);
		editor.pushUndoStop();

		this._endSession(editor);
	}

	rejectEdit(editor: ICodeEditor): void {
		const session = this._sessions.get(editor);
		if (!session) {
			return;
		}
		session.tokenSource.cancel();
		session.diff.clearDiff(editor);
		session.widget.hide();
		this._endSession(editor);
	}

	isEditing(editor: ICodeEditor): boolean {
		return this._sessions.has(editor);
	}

	private async _runEdit(session: IInlineEditSession, instruction: string): Promise<void> {
		const { editor, widget } = session;

		if (!this._llmService.isConfigured()) {
			this._notificationService.warn(localize('ai.inlineEdit.notConfigured', "AI is not configured. Set an API key before using inline edit."));
			return;
		}

		session.state = InlineEditState.Loading;
		widget.setLoading(true);

		// Capture the token once: accessing `session.tokenSource.token` after a
		// reject-dispose would yield a fresh, non-cancelled token.
		const token = session.tokenSource.token;
		try {
			const newText = await this._requestEdit(session.originalText, instruction, token);
			if (token.isCancellationRequested) {
				return;
			}

			session.newText = newText;
			session.state = InlineEditState.Diff;
			widget.setLoading(false);
			widget.hide();
			session.diff.showDiff(editor, session.originalRange, newText);
		} catch (err) {
			if (token.isCancellationRequested) {
				return;
			}
			session.state = InlineEditState.Input;
			widget.setLoading(false);
			widget.focus();
			this._notificationService.error(
				localize('ai.inlineEdit.error', "Inline edit failed: {0}", err instanceof Error ? err.message : String(err))
			);
		}
	}

	private async _requestEdit(originalText: string, instruction: string, token: CancellationToken): Promise<string> {
		const model = this._llmService.getActiveModel();
		const temperature = this._configurationService.getValue<number>(AI_PROVIDER_CONFIG.chatTemperature);
		const maxTokens = this._configurationService.getValue<number>(AI_PROVIDER_CONFIG.chatMaxTokens);

		const userContent =
			`Instruction:\n${instruction}\n\n` +
			`Code:\n\`\`\`\n${originalText}\n\`\`\`\n\n` +
			`Return only the edited code.`;

		const messages: ILLMMessage[] = [
			{ role: 'user', content: userContent },
		];

		const request: IChatRequest = {
			model,
			messages,
			systemPrompt: EDIT_SYSTEM_PROMPT,
			temperature,
			maxTokens,
			stream: true,
		};

		let result = '';
		for await (const chunk of this._llmService.chat(request, token)) {
			if (chunk.delta) {
				result += chunk.delta;
			}
			if (token.isCancellationRequested) {
				break;
			}
		}

		return InlineEditService._stripFences(result);
	}

	private static _stripFences(text: string): string {
		const trimmed = text.trim();
		const match = /^```[\w-]*\r?\n([\s\S]*?)\r?\n```$/m.exec(trimmed);
		return match ? match[1] : trimmed;
	}

	private _endSession(editor: ICodeEditor): void {
		const session = this._sessions.get(editor);
		if (!session) {
			return;
		}
		session.diff.clearDiff(editor);
		session.widget.hide();
		session.disposables.dispose();
		this._sessions.delete(editor);
		this._updateVisibleKey();
	}

	private _updateVisibleKey(): void {
		this._visibleKey.set(this._sessions.size > 0);
	}

	override dispose(): void {
		for (const editor of [...this._sessions.keys()]) {
			this._endSession(editor);
		}
		super.dispose();
	}
}

registerSingleton(IInlineEditService, InlineEditService, InstantiationType.Delayed);
