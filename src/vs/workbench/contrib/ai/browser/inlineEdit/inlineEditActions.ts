// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { EditorContextKeys } from '../../../../../editor/common/editorContextKeys.js';
import { IInlineEditService, InlineEditVisibleContext } from './inlineEditService.js';

// [AI Editor] Inline edit command and keybinding registration.

/**
 * Cmd+K / Ctrl+K — open the inline edit input for the active editor's current
 * selection (or current line when nothing is selected).
 */
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'ai.inlineEdit.start',
			title: localize2('ai.inlineEdit.start', "AI: Edit Selection with AI"),
			category: localize2('ai.category', "AI"),
			f1: true,
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyCode.KeyK,
				weight: KeybindingWeight.EditorContrib,
				when: ContextKeyExpr.and(EditorContextKeys.editorTextFocus, InlineEditVisibleContext.negate()),
			},
		});
	}

	run(accessor: ServicesAccessor): void {
		const editorService = accessor.get(ICodeEditorService);
		const inlineEditService = accessor.get(IInlineEditService);
		const editor = editorService.getActiveCodeEditor();
		if (editor) {
			inlineEditService.startEdit(editor);
		}
	}
});

/**
 * Accept the proposed AI edit and write it to the document.
 */
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'ai.inlineEdit.accept',
			title: localize2('ai.inlineEdit.accept', "AI: Accept Edit"),
			category: localize2('ai.category', "AI"),
			f1: true,
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyCode.Enter,
				weight: KeybindingWeight.EditorContrib,
				when: InlineEditVisibleContext,
			},
		});
	}

	run(accessor: ServicesAccessor): void {
		const editorService = accessor.get(ICodeEditorService);
		const inlineEditService = accessor.get(IInlineEditService);
		const editor = editorService.getActiveCodeEditor();
		if (editor) {
			inlineEditService.acceptEdit(editor);
		}
	}
});

/**
 * Reject the proposed AI edit and discard the diff.
 */
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'ai.inlineEdit.reject',
			title: localize2('ai.inlineEdit.reject', "AI: Reject Edit"),
			category: localize2('ai.category', "AI"),
			f1: true,
			keybinding: {
				primary: KeyCode.Escape,
				weight: KeybindingWeight.EditorContrib,
				when: InlineEditVisibleContext,
			},
		});
	}

	run(accessor: ServicesAccessor): void {
		const editorService = accessor.get(ICodeEditorService);
		const inlineEditService = accessor.get(IInlineEditService);
		const editor = editorService.getActiveCodeEditor();
		if (editor) {
			inlineEditService.rejectEdit(editor);
		}
	}
});
