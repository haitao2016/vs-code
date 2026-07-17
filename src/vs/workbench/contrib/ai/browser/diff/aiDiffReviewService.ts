/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ITextFileService } from '../../../../services/textfile/common/textfiles.js';

// [AI Editor] Multi-file Diff Review Service

export const IAIChangeReviewService = createDecorator<IAIChangeReviewService>('IAIChangeReviewService');

export interface IAIFileChange {
	readonly uri: URI;
	readonly originalContent: string;
	readonly modifiedContent: string;
	readonly languageId?: string;
	readonly label: string;
}

export interface IAIChangeReviewSession {
	readonly id: string;
	readonly changes: readonly IAIFileChange[];
	readonly onDidDispose: Event<void>;
	dispose(): void;
}

export interface IAIChangeReviewService {
	readonly _serviceBrand: undefined;

	/**
	 * Create a review session with the given file changes.
	 */
	createSession(changes: IAIFileChange[], token: CancellationToken): Promise<IAIChangeReviewSession>;

	/**
	 * Open the multi-file diff editor for a review session.
	 */
	openDiffEditor(sessionId: string): Promise<void>;

	/**
	 * Apply a single file change.
	 */
	applyChange(change: IAIFileChange): Promise<void>;

	/**
	 * Apply all changes in a session.
	 */
	applyAllChanges(session: IAIChangeReviewSession): Promise<void>;

	/**
	 * Reject (discard) a single file change.
	 */
	rejectChange(change: IAIFileChange): void;
}

export class AIChangeReviewService extends Disposable implements IAIChangeReviewService {
	declare readonly _serviceBrand: undefined;

	private readonly _sessions = new Map<string, AIChangeReviewSession>();
	private readonly _onDidCreateSession = this._register(new Emitter<IAIChangeReviewSession>());
	readonly onDidCreateSession = this._onDidCreateSession.event;

	constructor(
		@IEditorService private readonly _editorService: IEditorService,
		@ITextFileService private readonly _textFileService: ITextFileService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
	}

	async createSession(changes: IAIFileChange[], _token: CancellationToken): Promise<IAIChangeReviewSession> {
		const id = `ai-review-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
		const session = new AIChangeReviewSession(id, changes);
		this._sessions.set(id, session);
		this._onDidCreateSession.fire(session);
		this._logService.info(`[AI Editor] Created change review session ${id} with ${changes.length} changes`);
		return session;
	}

	async openDiffEditor(sessionId: string): Promise<void> {
		const session = this._sessions.get(sessionId);
		if (!session) {
			this._logService.warn(`[AI Editor] Review session ${sessionId} not found`);
			return;
		}

		// Open each change as a diff editor
		for (const change of session.changes) {
			await this._editorService.openEditor({
				resource: change.uri,
				options: {
					pinned: false,
				}
			});
		}
	}

	async applyChange(change: IAIFileChange): Promise<void> {
		try {
			const model = await this._textFileService.files.resolve(change.uri);
			if (model) {
				const textEditorModel = model.textEditorModel;
				if (textEditorModel) {
					textEditorModel.setValue(change.modifiedContent);
					await model.save();
					this._logService.info(`[AI Editor] Applied change to ${change.uri.toString()}`);
				}
			}
		} catch (err) {
			this._logService.error(`[AI Editor] Failed to apply change to ${change.uri.toString()}:`, err);
		}
	}

	async applyAllChanges(session: IAIChangeReviewSession): Promise<void> {
		for (const change of session.changes) {
			await this.applyChange(change);
		}
		this._logService.info(`[AI Editor] Applied all ${session.changes.length} changes in session ${session.id}`);
	}

	rejectChange(_change: IAIFileChange): void {
		// No-op: the change is simply not applied
	}

	override dispose(): void {
		this._sessions.clear();
		super.dispose();
	}
}

class AIChangeReviewSession implements IAIChangeReviewSession {
	private readonly _onDidDispose = new Emitter<void>();
	readonly onDidDispose = this._onDidDispose.event;

	constructor(
		public readonly id: string,
		public readonly changes: readonly IAIFileChange[],
	) { }

	dispose(): void {
		this._onDidDispose.fire();
		this._onDidDispose.dispose();
	}
}

registerSingleton(IAIChangeReviewService, AIChangeReviewService, InstantiationType.Delayed);
