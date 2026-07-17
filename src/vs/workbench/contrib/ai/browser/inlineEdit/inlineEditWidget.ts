// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { $, addStandardDisposableListener } from '../../../../../base/browser/dom.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { localize } from '../../../../../nls.js';
import { ContentWidgetPositionPreference, ICodeEditor, IContentWidget, IContentWidgetPosition } from '../../../../../editor/browser/editorBrowser.js';
import { Position } from '../../../../../editor/common/core/position.js';

// [AI Editor] Floating input widget for inline edits (Cmd+K).

export const INLINE_EDIT_WIDGET_ID = 'ai.inlineEdit.widget';

export interface IInlineEditWidget {
	readonly onSubmit: Event<string>;
	readonly onCancel: Event<void>;
	show(position: Position): void;
	hide(): void;
	focus(): void;
	setLoading(loading: boolean): void;
	clear(): void;
	getValue(): string;
}

/**
 * A content widget that floats near the current selection and lets the user
 * type a natural-language instruction describing how the selected code should
 * be edited. The widget owns its DOM (textarea + submit/cancel buttons and a
 * loading indicator) and is attached to a single editor via `addContentWidget`.
 */
export class InlineEditWidget extends Disposable implements IContentWidget, IInlineEditWidget {

	allowEditorOverflow = true;
	readonly suppressMouseDown = false;

	private readonly _domNode: HTMLElement;
	private readonly _textarea: HTMLTextAreaElement;
	private readonly _status: HTMLElement;
	private readonly _submitButton: HTMLButtonElement;
	private readonly _cancelButton: HTMLButtonElement;

	private _position: Position | null = null;
	private _visible = false;
	private _added = false;
	private _loading = false;

	private readonly _onSubmit = this._register(new Emitter<string>());
	readonly onSubmit: Event<string> = this._onSubmit.event;

	private readonly _onCancel = this._register(new Emitter<void>());
	readonly onCancel: Event<void> = this._onCancel.event;

	constructor(private readonly _editor: ICodeEditor) {
		super();

		this._domNode = $('.ai-inline-edit-widget');
		this._domNode.style.display = 'none';

		this._textarea = document.createElement('textarea');
		this._textarea.className = 'ai-inline-edit-input';
		this._textarea.placeholder = localize('ai.inlineEdit.placeholder', "Describe how to edit the selected code…");
		this._textarea.rows = 3;
		this._domNode.appendChild(this._textarea);

		const toolbar = document.createElement('div');
		toolbar.className = 'ai-inline-edit-toolbar';
		this._domNode.appendChild(toolbar);

		this._status = document.createElement('div');
		this._status.className = 'ai-completion-status';
		this._status.textContent = localize('ai.inlineEdit.loading', "AI is editing…");
		this._status.style.display = 'none';
		toolbar.appendChild(this._status);

		const actions = document.createElement('div');
		actions.className = 'ai-inline-edit-actions';
		toolbar.appendChild(actions);

		this._submitButton = document.createElement('button');
		this._submitButton.className = 'ai-inline-edit-submit';
		this._submitButton.textContent = localize('ai.inlineEdit.submit', "Submit");
		actions.appendChild(this._submitButton);

		this._cancelButton = document.createElement('button');
		this._cancelButton.className = 'ai-inline-edit-cancel';
		this._cancelButton.textContent = localize('ai.inlineEdit.cancel', "Cancel");
		actions.appendChild(this._cancelButton);

		this._register(addStandardDisposableListener(this._submitButton, 'click', () => this._submit()));
		this._register(addStandardDisposableListener(this._cancelButton, 'click', () => this._onCancel.fire()));
		this._register(addStandardDisposableListener(this._textarea, 'keydown', e => {
			if (e.equals(KeyCode.Enter)) {
				e.preventDefault();
				e.stopPropagation();
				this._submit();
			} else if (e.equals(KeyCode.Escape)) {
				e.preventDefault();
				e.stopPropagation();
				this._onCancel.fire();
			}
		}));
	}

	getId(): string {
		return INLINE_EDIT_WIDGET_ID;
	}

	getDomNode(): HTMLElement {
		return this._domNode;
	}

	getPosition(): IContentWidgetPosition | null {
		if (!this._visible || !this._position) {
			return null;
		}
		return {
			position: this._position,
			preference: [ContentWidgetPositionPreference.BELOW, ContentWidgetPositionPreference.ABOVE],
		};
	}

	show(position: Position): void {
		this._position = position;
		this._visible = true;
		this._domNode.style.display = '';
		this.clear();
		this.setLoading(false);
		if (!this._added) {
			this._editor.addContentWidget(this);
			this._added = true;
		}
		this._editor.layoutContentWidget(this);
		this.focus();
	}

	hide(): void {
		this._visible = false;
		this._domNode.style.display = 'none';
		this._position = null;
		if (this._added) {
			this._editor.removeContentWidget(this);
			this._added = false;
		}
		this.setLoading(false);
	}

	focus(): void {
		this._textarea.focus();
	}

	setLoading(loading: boolean): void {
		this._loading = loading;
		this._textarea.disabled = loading;
		this._submitButton.disabled = loading;
		this._status.style.display = loading ? '' : 'none';
	}

	clear(): void {
		this._textarea.value = '';
	}

	getValue(): string {
		return this._textarea.value;
	}

	isLoading(): boolean {
		return this._loading;
	}

	private _submit(): void {
		if (this._loading) {
			return;
		}
		const value = this.getValue().trim();
		if (!value) {
			return;
		}
		this._onSubmit.fire(value);
	}

	override dispose(): void {
		if (this._added) {
			this._editor.removeContentWidget(this);
			this._added = false;
		}
		super.dispose();
	}
}
