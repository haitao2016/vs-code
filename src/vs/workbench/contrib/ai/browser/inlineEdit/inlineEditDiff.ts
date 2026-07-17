// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { IModelDeltaDecoration, ITextModel } from '../../../../../editor/common/model.js';

// [AI Editor] Inline diff visualization for proposed AI edits.
//
// The diff is rendered purely with Monaco decorations so the document text is
// not modified while the user is reviewing the change:
//  - Removed lines are highlighted in red (whole-line decoration).
//  - Added lines are rendered as injected text (green) attached to the line
//    they would follow.
//
// The CSS classes `ai-inline-edit-diff-added` / `ai-inline-edit-diff-removed`
// are expected to be defined in `browser/media/ai.css`.

interface IDiffOp {
	readonly type: 'equal' | 'add' | 'del';
	readonly line?: string;
}

export class InlineEditDiff extends Disposable {

	private _decorations: string[] = [];

	/**
	 * Show a line-level diff between the text currently in `originalRange` and
	 * `newText` without modifying the document.
	 */
	showDiff(editor: ICodeEditor, originalRange: Range, newText: string): void {
		const model = editor.getModel();
		if (!model) {
			return;
		}
		this.clearDiff(editor);

		const originalText = model.getValueInRange(originalRange);
		const originalLines = originalText.length === 0 ? [] : originalText.split(/\r\n|\r|\n/);
		const newLines = newText.length === 0 ? [] : newText.split(/\r\n|\r|\n/);

		const ops = InlineEditDiff._diffLines(originalLines, newLines);
		const decorations: IModelDeltaDecoration[] = [];

		const startLine = originalRange.startLineNumber;
		let consumed = 0;
		let pendingAdds: string[] = [];
		let lastConsumedLine = -1;

		const flushAdds = (attachAfterLine: number) => {
			if (pendingAdds.length === 0) {
				return;
			}
			const content = pendingAdds.map(l => ' + ' + l).join('  ');
			if (attachAfterLine >= startLine) {
				decorations.push({
					range: new Range(attachAfterLine, Number.MAX_SAFE_INTEGER, attachAfterLine, Number.MAX_SAFE_INTEGER),
					options: {
						description: 'ai-inline-edit-diff-added',
						after: { content, inlineClassName: 'ai-inline-edit-diff-added' },
					},
				});
			} else {
				decorations.push({
					range: new Range(startLine, 1, startLine, 1),
					options: {
						description: 'ai-inline-edit-diff-added',
						before: { content, inlineClassName: 'ai-inline-edit-diff-added' },
					},
				});
			}
			pendingAdds = [];
		};

		for (const op of ops) {
			if (op.type === 'add') {
				pendingAdds.push(op.line!);
				continue;
			}
			// 'equal' or 'del' — both consume one original line.
			const cur = startLine + consumed;
			flushAdds(lastConsumedLine);
			if (op.type === 'del') {
				decorations.push({
					range: new Range(cur, 1, cur, 1),
					options: {
						description: 'ai-inline-edit-diff-removed',
						isWholeLine: true,
						className: 'ai-inline-edit-diff-removed',
					},
				});
			}
			consumed++;
			lastConsumedLine = cur;
		}
		flushAdds(lastConsumedLine);

		this._decorations = model.deltaDecorations([], decorations);
	}

	/**
	 * Remove any previously applied diff decorations from the editor.
	 */
	clearDiff(editor: ICodeEditor): void {
		const model: ITextModel | null = editor.getModel();
		if (model) {
			this._decorations = model.deltaDecorations(this._decorations, []);
		} else {
			this._decorations = [];
		}
	}

	override dispose(): void {
		this._decorations = [];
		super.dispose();
	}

	/**
	 * Compute a line-level diff between `a` (original) and `b` (new) using a
	 * classic LCS dynamic program. Returns a flat list of operations.
	 */
	private static _diffLines(a: string[], b: string[]): IDiffOp[] {
		const n = a.length;
		const m = b.length;

		// dp[i][j] = length of LCS of a[i..] and b[j..]
		const dp: number[][] = new Array(n + 1);
		for (let i = 0; i <= n; i++) {
			dp[i] = new Array(m + 1).fill(0);
		}
		for (let i = n - 1; i >= 0; i--) {
			for (let j = m - 1; j >= 0; j--) {
				dp[i][j] = a[i] === b[j]
					? dp[i + 1][j + 1] + 1
					: Math.max(dp[i + 1][j], dp[i][j + 1]);
			}
		}

		const ops: IDiffOp[] = [];
		let i = 0;
		let j = 0;
		while (i < n && j < m) {
			if (a[i] === b[j]) {
				ops.push({ type: 'equal' });
				i++;
				j++;
			} else if (dp[i + 1][j] >= dp[i][j + 1]) {
				ops.push({ type: 'del' });
				i++;
			} else {
				ops.push({ type: 'add', line: b[j] });
				j++;
			}
		}
		while (i < n) {
			ops.push({ type: 'del' });
			i++;
		}
		while (j < m) {
			ops.push({ type: 'add', line: b[j] });
			j++;
		}
		return ops;
	}
}
