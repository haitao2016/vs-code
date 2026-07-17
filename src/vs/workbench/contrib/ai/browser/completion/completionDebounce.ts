// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { AI_PROVIDER_CONFIG, DEFAULT_CONFIG_VALUES } from '../../common/llmConfiguration.js';

// [AI Editor] Inline completion request debounce

/**
 * Debounces inline completion requests so that rapid keystrokes only trigger a
 * single LLM round-trip once the user pauses for the configured delay.
 *
 * Each call to {@link delay} cancels any previously pending request: the prior
 * promise rejects with a {@link CancellationError} and its linked
 * `CancellationTokenSource` is disposed. The external cancellation token passed
 * by the editor is honoured as well — if it fires the wait is aborted.
 */
export class CompletionDebounce extends Disposable {

	/** The currently pending inner cancellation source, if any. */
	private _pending: CancellationTokenSource | undefined;

	constructor(@IConfigurationService private readonly _configurationService: IConfigurationService) {
		super();
	}

	/**
	 * Read the configured debounce delay from `ai.completion.triggerDelay`.
	 */
	private _getDelay(): number {
		const configured = this._configurationService.getValue<number>(AI_PROVIDER_CONFIG.completionTriggerDelay);
		if (typeof configured === 'number' && configured >= 0) {
			return configured;
		}
		return DEFAULT_CONFIG_VALUES.completionTriggerDelay;
	}

	/**
	 * Wait for the configured debounce delay before resolving. Calling this
	 * again before the delay elapses cancels (and rejects) the previous wait.
	 *
	 * Resolves once the delay has elapsed. Rejects with a {@link CancellationError}
	 * if superseded by a newer request or if `externalToken` is cancelled.
	 */
	delay(externalToken: CancellationToken): Promise<void> {
		// A newer request supersedes any previously pending debounce.
		this._cancelPending();

		const cts = new CancellationTokenSource();
		this._pending = cts;

		// If the editor cancels (e.g. the user kept typing or moved the cursor),
		// propagate that to our inner token so the wait is aborted. The listener
		// is disposed in `cleanup()` below — it is intentionally NOT registered
		// on the store so that short-lived requests don't accumulate.
		const onExternalCancel = externalToken.onCancellationRequested(() => cts.cancel());

		return new Promise<void>((resolve, reject) => {
			let settled = false;

			const timer = setTimeout(() => {
				if (settled) {
					return;
				}
				settled = true;
				cleanup();
				if (cts.token.isCancellationRequested) {
					reject(new CancellationError());
				} else {
					resolve();
				}
			}, this._getDelay());

			const onInternalCancel = cts.token.onCancellationRequested(() => {
				if (settled) {
					return;
				}
				settled = true;
				cleanup();
				reject(new CancellationError());
			});

			const cleanup = (): void => {
				clearTimeout(timer);
				onInternalCancel.dispose();
				onExternalCancel.dispose();
				// Clear the pending record if it still belongs to this request.
				if (this._pending === cts) {
					this._pending = undefined;
				}
				cts.dispose();
			};
		});
	}

	/**
	 * Cancel and dispose the currently pending debounce, rejecting its promise
	 * via the linked cancellation token.
	 */
	private _cancelPending(): void {
		const pending = this._pending;
		if (!pending) {
			return;
		}
		this._pending = undefined;
		// Cancelling triggers the rejection listener attached in `delay`.
		pending.cancel();
		pending.dispose();
	}

	override dispose(): void {
		this._cancelPending();
		super.dispose();
	}
}
