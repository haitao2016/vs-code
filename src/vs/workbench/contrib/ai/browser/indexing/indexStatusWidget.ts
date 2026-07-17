/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IStatusbarService, IStatusbarEntryAccessor, StatusbarAlignment, IStatusbarEntry } from '../../../../services/statusbar/browser/statusbar.js';

// [AI Editor] Indexing status bar widget

/**
 * Status bar entry identifier. Users can show/hide the entry via the
 * `statusBar` settings using this id.
 */
const INDEX_STATUS_BAR_ID = 'ai.indexing.status';

/**
 * Lifecycle states of the indexing indicator.
 *
 * - `idle`     : nothing indexed yet, or indexing paused/stopped.
 * - `indexing` : a background indexing pass is running.
 * - `ready`    : indexing finished and the index is queryable.
 * - `error`    : the last indexing pass failed.
 */
export type IndexStatus = 'idle' | 'indexing' | 'ready' | 'error';

/**
 * Owns the single status bar entry that reflects the state of the AI code
 * index. The {@link IndexManager} drives this widget via {@link setStatus}.
 *
 * The widget mirrors the conventions of {@link CompletionStatusBar}: the
 * entry is created lazily on first show and transient states (`error`)
 * automatically revert to a stable state after a short delay.
 */
export class IndexStatusWidget extends Disposable {

	private _accessor: IStatusbarEntryAccessor | undefined;
	private _status: IndexStatus = 'idle';
	private _progress: number = 0; // 0..1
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
			this._buildEntry(this._status, this._progress),
			INDEX_STATUS_BAR_ID,
			StatusbarAlignment.RIGHT,
			49,
		);
	}

	/**
	 * Update the entry to the given status, optionally with a progress value
	 * (0..1) used by the `indexing` state.
	 */
	setStatus(status: IndexStatus, progress?: number): void {
		this._status = status;
		if (typeof progress === 'number') {
			this._progress = Math.max(0, Math.min(1, progress));
		} else if (status !== 'indexing') {
			this._progress = 0;
		}

		if (this._resetTimer) {
			clearTimeout(this._resetTimer);
			this._resetTimer = undefined;
		}

		this._ensureEntry();
		this._accessor?.update(this._buildEntry(this._status, this._progress));

		// Transient error state reverts to the last stable state.
		if (status === 'error') {
			this._resetTimer = setTimeout(() => {
				this.setStatus(this._progress > 0 && this._progress < 1 ? 'indexing' : 'ready');
			}, 5000);
		}
	}

	/**
	 * Show the `idle` state (no indexing in progress).
	 */
	showIdle(): void {
		this.setStatus('idle');
	}

	/**
	 * Show the `indexing` state with an optional progress percentage.
	 */
	showIndexing(progress?: number): void {
		this.setStatus('indexing', progress);
	}

	/**
	 * Show the `ready` state (index built and queryable).
	 */
	showReady(): void {
		this.setStatus('ready');
	}

	/**
	 * Show the `error` state (last indexing pass failed).
	 */
	showError(): void {
		this.setStatus('error');
	}

	/**
	 * Hide the entry entirely (e.g. when indexing is disabled in settings).
	 */
	hide(): void {
		if (this._resetTimer) {
			clearTimeout(this._resetTimer);
			this._resetTimer = undefined;
		}
		this._statusbarService.updateEntryVisibility(INDEX_STATUS_BAR_ID, false);
	}

	/**
	 * Show the entry if it was previously hidden.
	 */
	show(): void {
		this._statusbarService.updateEntryVisibility(INDEX_STATUS_BAR_ID, true);
	}

	/**
	 * Build the {@link IStatusbarEntry} for a given status / progress pair.
	 */
	private _buildEntry(status: IndexStatus, progress: number): IStatusbarEntry {
		const name = localize('ai.indexing.status.name', "AI Index");
		const percent = Math.round(progress * 100);
		switch (status) {
			case 'indexing':
				return {
					name,
					text: percent > 0
						? localize('ai.indexing.status.indexing.progress', "AI Index: {0}%", percent)
						: localize('ai.indexing.status.indexing', "AI Index: Indexing..."),
					ariaLabel: localize('ai.indexing.status.indexing.aria', "AI code index is being built"),
					tooltip: localize('ai.indexing.status.indexing.tooltip', "AI is indexing the workspace for semantic search"),
					showProgress: 'loading',
				};
			case 'ready':
				return {
					name,
					text: localize('ai.indexing.status.ready', "AI Index: Ready"),
					ariaLabel: localize('ai.indexing.status.ready.aria', "AI code index ready"),
					tooltip: localize('ai.indexing.status.ready.tooltip', "AI code index is ready for semantic search"),
				};
			case 'error':
				return {
					name,
					text: localize('ai.indexing.status.error', "AI Index: Error"),
					ariaLabel: localize('ai.indexing.status.error.aria', "AI code index error"),
					tooltip: localize('ai.indexing.status.error.tooltip', "The last AI indexing pass failed"),
				};
			case 'idle':
			default:
				return {
					name,
					text: localize('ai.indexing.status.idle', "AI Index: Idle"),
					ariaLabel: localize('ai.indexing.status.idle.aria', "AI code index idle"),
					tooltip: localize('ai.indexing.status.idle.tooltip', "AI code index is not running"),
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
