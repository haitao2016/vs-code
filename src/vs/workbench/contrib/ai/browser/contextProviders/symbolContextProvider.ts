/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { IRange } from '../../../../../editor/common/core/range.js';
import { getWorkspaceSymbols, IWorkspaceSymbol, WorkspaceSymbolItem } from '../../../search/common/search.js';
import { ILogService } from '../../../../../platform/log/common/log.js';

// [AI Editor] Symbol context provider (@symbol)

/**
 * A candidate returned by {@link SymbolContextProvider.findSymbols} for a
 * given `@symbol` mention.
 */
export interface ISymbolCandidate {
	/** Display name of the symbol, e.g. `IFilterService.isEnabled`. */
	readonly name: string;
	/** Containing symbol (class / module / namespace), when available. */
	readonly containerName?: string;
	/** Numeric `SymbolKind` (function, class, interface, …). */
	readonly kind: number;
	/** Location of the symbol definition. */
	readonly uri: URI;
	readonly range: IRange;
}

/**
 * A resolved symbol reference ready to be injected into an AI prompt.
 */
export interface ISymbolReference {
	readonly candidate: ISymbolCandidate;
	/** Source text at the symbol definition. */
	readonly text: string;
	/** Optional documentation extracted from comments preceding the symbol. */
	readonly documentation?: string;
}

/**
 * Maximum number of symbols returned per query. Keeps the @-mention picker
 * responsive even on very large workspaces.
 */
const MAX_SYMBOL_CANDIDATES = 25;

/**
 * Maximum number of lines of definition text captured per symbol.
 */
const MAX_DEFINITION_LINES = 60;

/**
 * The symbol context provider powers the `@symbol` reference in AI chat.
 *
 * When a user types `@someFunction`, the chat input calls
 * {@link SymbolContextProvider.findSymbols} to populate the autocomplete
 * list. Once a candidate is selected, {@link SymbolContextProvider.resolve}
 * reads the definition text (and preceding doc comment) from the file and
 * packages it as an {@link ISymbolReference} that the context engine
 * injects into the prompt.
 *
 * Symbol search delegates to the existing
 * {@link getWorkspaceSymbols} infrastructure so that every language
 * extension contributing a `WorkspaceSymbolProvider` is automatically
 * supported.
 */
export class SymbolContextProvider extends Disposable {

	constructor(
		@ITextModelService private readonly _textModelService: ITextModelService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
	}

	/**
	 * Find symbols matching `query` across the workspace. Returns at most
	 * {@link MAX_SYMBOL_CANDIDATES} candidates ordered by name.
	 */
	async findSymbols(query: string, token: CancellationToken = CancellationToken.None): Promise<ISymbolCandidate[]> {
		const trimmed = query.trim();
		if (trimmed.length === 0) {
			return [];
		}
		try {
			const items = await getWorkspaceSymbols(trimmed, token);
			const candidates: ISymbolCandidate[] = [];
			for (const item of items) {
				if (token.isCancellationRequested) {
					break;
				}
				if (candidates.length >= MAX_SYMBOL_CANDIDATES) {
					break;
				}
				candidates.push(this._toCandidate(item));
			}
			return candidates;
		} catch (err) {
			this._logService.warn('[SymbolContextProvider] symbol search failed', err);
			return [];
		}
	}

	/**
	 * Resolve a selected candidate to its definition text, including any
	 * preceding documentation comment. Returns `undefined` when the file
	 * cannot be opened.
	 */
	async resolve(candidate: ISymbolCandidate, token: CancellationToken = CancellationToken.None): Promise<ISymbolReference | undefined> {
		let reference;
		try {
			reference = await this._textModelService.createModelReference(candidate.uri);
		} catch (err) {
			this._logService.warn(`[SymbolContextProvider] failed to open ${candidate.uri.toString()}`, err);
			return undefined;
		}
		try {
			if (token.isCancellationRequested) {
				return undefined;
			}
			const model = reference.object.textEditorModel;
			if (!model) {
				return undefined;
			}
			const { text, documentation } = this._extractDefinition(model, candidate.range);
			return {
				candidate,
				text,
				documentation: documentation || undefined,
			};
		} finally {
			reference.dispose();
		}
	}

	/**
	 * Resolve a symbol by name when the caller does not already have a
	 * candidate. Convenience wrapper around {@link findSymbols} +
	 * {@link resolve}.
	 */
	async resolveByName(name: string, token: CancellationToken = CancellationToken.None): Promise<ISymbolReference | undefined> {
		const candidates = await this.findSymbols(name, token);
		if (candidates.length === 0) {
			return undefined;
		}
		// Prefer exact name matches, then fall back to the first candidate.
		const exact = candidates.find(c => c.name === name || `${c.containerName}.${c.name}` === name);
		return this.resolve(exact ?? candidates[0], token);
	}

	private _toCandidate(item: WorkspaceSymbolItem): ISymbolCandidate {
		const symbol: IWorkspaceSymbol = item.symbol;
		return {
			name: symbol.name,
			containerName: symbol.containerName,
			kind: symbol.kind,
			uri: symbol.location.uri,
			range: symbol.location.range,
		};
	}

	/**
	 * Extract the definition text starting at `range`, extending downwards to
	 * capture the full body of the symbol. Also walks upwards to capture any
	 * immediately preceding documentation comment.
	 */
	private _extractDefinition(model: { getLineContent(lineNumber: number): string; getLineCount(): number }, range: IRange): { text: string; documentation: string } {
		const startLine = range.startLineNumber;
		const endLine = Math.min(range.endLineNumber, startLine + MAX_DEFINITION_LINES - 1);

		const lines: string[] = [];
		for (let i = startLine; i <= endLine && i <= model.getLineCount(); i++) {
			lines.push(model.getLineContent(i));
		}
		const text = lines.join('\n');

		// Walk upwards from the definition line to capture a preceding doc
		// comment (/** … */, /// …, or # … block immediately above).
		const docLines: string[] = [];
		for (let i = startLine - 1; i >= 1; i--) {
			const line = model.getLineContent(i).trim();
			if (line.length === 0) {
				if (docLines.length > 0) {
					break;
				}
				continue;
			}
			const isDoc = line.startsWith('/**') || line.startsWith('*') || line.startsWith('///') || line.startsWith('/*') || line.startsWith('#') || line.startsWith('//');
			if (!isDoc) {
				break;
			}
			docLines.unshift(model.getLineContent(i));
			// Stop at the opening of a block comment.
			if (line.startsWith('/**') || line.startsWith('/*')) {
				break;
			}
		}
		const documentation = docLines.length > 0 ? docLines.join('\n') : '';

		return { text, documentation };
	}
}
