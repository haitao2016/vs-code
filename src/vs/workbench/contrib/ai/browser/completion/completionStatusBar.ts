// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IStatusbarService, IStatusbarEntryAccessor, StatusbarAlignment, IStatusbarEntry } from '../../../../services/statusbar/browser/statusbar.js';

// [AI Editor] Inline completion status bar indicator

/**
 * Status bar entry identifier. Users can show/hide the entry via the
 * `statusBar` settings using this id.
 */
const STATUS_BAR_ID = 'ai.completion.status';

/**
 * The visible states of the AI completion indicator.
 */
export type CompletionStatus = 'ready' | 'thinking' | 'error' | 'disabled';

/**
 * Owns a single status bar entry that reflects the lifecycle of inline
 * completion requests: idle/ready, in-flight (thinking) or failed.
 */
export class CompletionStatusBar extends Disposable {

	private _accessor: IStatusbarEntryAccessor | undefined;
	private _status: CompletionStatus = 'ready';
	private _resetTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(@IStatusbarService private readonly _statusbarService: IStatusbarService) {
		super();
	}

	/**
	 * Lazily create the status bar entry on first show.
	 */
	private _ensureEntry(): void {
		if (this._accessor) {
			return;
		}
		this._accessor = this._statusbarService.addEntry(
			this._buildEntry(this._status),
			STATUS_BAR_ID,
			StatusbarAlignment.RIGHT,
			50,
		);
	}

	/**
	 * Update the entry to the given status. After `thinking`/`error` the entry
	 * automatically reverts to `ready` after a short delay so transient states
	 * do not linger.
	 */
	setStatus(status: CompletionStatus): void {
		this._status = status;
		if (this._resetTimer) {
			clearTimeout(this._resetTimer);
			this._resetTimer = undefined;
		}

		this._ensureEntry();
		this._accessor?.update(this._buildEntry(status));

		// Transient states revert to "ready" so the indicator does not get stuck.
		if (status === 'error') {
			this._resetTimer = setTimeout(() => this.setStatus('ready'), 4000);
		}
	}

	/**
	 * Show the "Ready" state.
	 */
	showReady(): void {
		this.setStatus('ready');
	}

	/**
	 * Show the "Thinking..." state while a request is in flight.
	 */
	showThinking(): void {
		this.setStatus('thinking');
	}

	/**
	 * Show the "Error" state after a failed request.
	 */
	showError(): void {
		this.setStatus('error');
	}

	/**
	 * Hide the entry entirely (e.g. when completions are disabled).
	 */
	hide(): void {
		if (this._resetTimer) {
			clearTimeout(this._resetTimer);
			this._resetTimer = undefined;
		}
		this._statusbarService.updateEntryVisibility(STATUS_BAR_ID, false);
	}

	/**
	 * Show the entry if it was previously hidden.
	 */
	show(): void {
		this._statusbarService.updateEntryVisibility(STATUS_BAR_ID, true);
	}

	/**
	 * Build the {@link IStatusbarEntry} for a given status.
	 */
	private _buildEntry(status: CompletionStatus): IStatusbarEntry {
		switch (status) {
			case 'thinking':
				return {
					name: localize('ai.completion.status.name', "AI Completion"),
					text: localize('ai.completion.status.thinking', "AI: Thinking..."),
					ariaLabel: localize('ai.completion.status.thinking.aria', "AI completion is generating a suggestion"),
					tooltip: localize('ai.completion.status.thinking.tooltip', "AI inline completion is generating a suggestion"),
					showProgress: 'loading',
				};
			case 'error':
				return {
					name: localize('ai.completion.status.name', "AI Completion"),
					text: localize('ai.completion.status.error', "AI: Error"),
					ariaLabel: localize('ai.completion.status.error.aria', "AI completion error"),
					tooltip: localize('ai.completion.status.error.tooltip', "The last AI inline completion request failed"),
				};
			case 'disabled':
				return {
					name: localize('ai.completion.status.name', "AI Completion"),
					text: localize('ai.completion.status.disabled', "AI: Disabled"),
					ariaLabel: localize('ai.completion.status.disabled.aria', "AI completion is disabled"),
					tooltip: localize('ai.completion.status.disabled.tooltip', "AI inline completions are disabled in settings"),
				};
			case 'ready':
			default:
				return {
					name: localize('ai.completion.status.name', "AI Completion"),
					text: localize('ai.completion.status.ready', "AI: Ready"),
					ariaLabel: localize('ai.completion.status.ready.aria', "AI completion ready"),
					tooltip: localize('ai.completion.status.ready.tooltip', "AI inline completions are ready"),
				};
		}
	}

	override dispose(): void {
		if (this._resetTimer) {
			clearTimeout(this._resetTimer);
			this._resetTimer = undefined;
		}
		this._accessor?.dispose();
		this._accessor = undefined;
		super.dispose();
	}
}
