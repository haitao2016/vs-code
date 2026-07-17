/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

// [AI Editor] Code chunker

/**
 * The structural kind of a {@link ICodeChunk}. Mirrors the syntactic
 * constructs the chunker is able to identify through its regex heuristics.
 */
export type CodeChunkType = 'function' | 'class' | 'method' | 'block' | 'top';

/**
 * A self-contained slice of source code produced by the chunker. Each chunk
 * is intended to be embedded as a single semantic unit so that semantic
 * search can return precise line ranges back to the caller.
 */
export interface ICodeChunk {
	/** 1-based starting line of the chunk within the original file. */
	readonly startLine: number;
	/** 1-based ending line (inclusive) of the chunk within the original file. */
	readonly endLine: number;
	/** The chunk text, including any overlap with neighbouring chunks. */
	readonly text: string;
	/** Language identifier (e.g. `typescript`, `python`). */
	readonly language: string;
	/** Structural kind of the chunk, when detectable. */
	readonly type: CodeChunkType;
	/** Optional symbol name extracted from the chunk header. */
	readonly name?: string;
}

/**
 * Options that control chunking behaviour.
 */
export interface IChunkerOptions {
	/**
	 * Approximate maximum size of a chunk measured in characters. The chunker
	 * treats ~4 characters as 1 token, so the default 2000 chars ≈ 500 tokens.
	 */
	readonly maxChars?: number;
	/**
	 * Number of characters of overlap between adjacent chunks. Overlap helps
	 * keep semantic context intact when a symbol straddles a chunk boundary.
	 */
	readonly overlap?: number;
	/**
	 * Language identifier used to drive language-aware splitting. Falls back
	 * to brace/indentation based heuristics when unknown.
	 */
	readonly language?: string;
}

export const DEFAULT_CHUNKER_OPTIONS: Required<IChunkerOptions> = {
	maxChars: 2000,
	overlap: 100,
	language: 'unknown',
};

/**
 * Language identifiers normalised to a canonical name used by the chunker's
 * regex tables. Unknown extensions fall back to the generic splitter.
 */
const LANGUAGE_ALIASES: Record<string, string> = {
	ts: 'typescript',
	tsx: 'typescript',
	mts: 'typescript',
	cts: 'typescript',
	js: 'javascript',
	mjs: 'javascript',
	cjs: 'javascript',
	jsx: 'javascript',
	py: 'python',
	pyi: 'python',
	go: 'go',
	rs: 'rust',
	java: 'java',
	kt: 'kotlin',
	rb: 'ruby',
	cs: 'csharp',
	c: 'c',
	h: 'c',
	cpp: 'cpp',
	cc: 'cpp',
	cxx: 'cpp',
	hpp: 'cpp',
	swift: 'swift',
	php: 'php',
	scala: 'scala',
	clj: 'clojure',
	lua: 'lua',
	dart: 'dart',
};

/**
 * Resolve a language identifier from a file path or language hint. Accepts
 * either an explicit language id or a file extension (with or without dot).
 */
export function resolveLanguage(input: string): string {
	const trimmed = input.trim().toLowerCase();
	if (!trimmed) {
		return 'unknown';
	}
	if (LANGUAGE_ALIASES[trimmed]) {
		return LANGUAGE_ALIASES[trimmed];
	}
	const withoutDot = trimmed.startsWith('.') ? trimmed.slice(1) : trimmed;
	return LANGUAGE_ALIASES[withoutDot] ?? 'unknown';
}

interface ILanguagePattern {
	/** Matches the opening line of a top-level construct (function/class). */
	readonly declaration: RegExp;
	/** Whether the language uses braces for blocks. */
	readonly braces: boolean;
	/** Comment prefix used to skip over comment-only lines. */
	readonly comment: RegExp;
}

const LANGUAGE_PATTERNS: Record<string, ILanguagePattern> = {
	typescript: {
		declaration: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|class|interface|type|enum|const|let|var)\s+([A-Za-z_$][\w$]*)/m,
		braces: true,
		comment: /^\s*(?:\/\/|\/\*|\*)/,
	},
	javascript: {
		declaration: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|class|interface|type|enum|const|let|var)\s+([A-Za-z_$][\w$]*)/m,
		braces: true,
		comment: /^\s*(?:\/\/|\/\*|\*)/,
	},
	java: {
		declaration: /^\s*(?:public|private|protected|static|final|abstract|\s)*(?:class|interface|enum|void|int|long|double|float|boolean|String|[A-Z][A-Za-z0-9_]*)\s+([A-Za-z_][\w]*)\s*(?:\(|\{|extends|implements)/m,
		braces: true,
		comment: /^\s*(?:\/\/|\/\*|\*)/,
	},
	csharp: {
		declaration: /^\s*(?:public|private|protected|internal|static|readonly|abstract|sealed|async|virtual|\s)*(?:class|interface|enum|struct|void|int|long|double|float|bool|string|var|[A-Z][A-Za-z0-9_]*)\s+([A-Za-z_][\w]*)\s*(?:\(|\{|:)/m,
		braces: true,
		comment: /^\s*(?:\/\/|\/\*|\*)/,
	},
	c: {
		declaration: /^\s*(?:static\s+|inline\s+|extern\s+)*(?:void|int|long|short|char|float|double|unsigned|struct|enum|size_t|bool)\s+\*?\s*([A-Za-z_][\w]*)\s*\(/m,
		braces: true,
		comment: /^\s*(?:\/\/|\/\*|\*)/,
	},
	cpp: {
		declaration: /^\s*(?:static\s+|inline\s+|extern\s+|virtual\s+|constexpr\s+)*(?:void|int|long|short|char|float|double|unsigned|struct|class|enum|size_t|bool|auto|std::\w+)\s+\*?\s*([A-Za-z_][\w]*)\s*(?:\(|{|:)/m,
		braces: true,
		comment: /^\s*(?:\/\/|\/\*|\*)/,
	},
	go: {
		declaration: /^\s*func\s+(?:\([^)]*\)\s+)?([A-Za-z_][\w]*)\s*\(/m,
		braces: true,
		comment: /^\s*(?:\/\/|\/\*)/,
	},
	rust: {
		declaration: /^\s*(?:pub\s+)?(?:async\s+)?(?:unsafe\s+)?(?:fn|struct|enum|trait|impl|const|static|macro_rules!)\s+([A-Za-z_][\w!]*)/m,
		braces: true,
		comment: /^\s*(?:\/\/|\/\*|\*)/,
	},
	python: {
		declaration: /^\s*(?:async\s+)?(?:def|class)\s+([A-Za-z_][\w]*)/m,
		braces: false,
		comment: /^\s*#/,
	},
	ruby: {
		declaration: /^\s*(?:def|class|module)\s+([A-Za-z_][\w]*)/m,
		braces: false,
		comment: /^\s*#/,
	},
	swift: {
		declaration: /^\s*(?:public|private|fileprivate|internal|open|static|final|\s)*(?:func|class|struct|enum|protocol|extension|actor)\s+([A-Za-z_][\w]*)/m,
		braces: true,
		comment: /^\s*(?:\/\/|\/\*|\*)/,
	},
	php: {
		declaration: /^\s*(?:public|private|protected|static|final|abstract|\s)*(?:function|class|interface|trait|enum)\s+([A-Za-z_][\w]*)/m,
		braces: true,
		comment: /^\s*(?:\/\/|\/\*|#)/,
	},
	kotlin: {
		declaration: /^\s*(?:public|private|protected|internal|open|final|abstract|suspend|\s)*(?:fun|class|interface|object|enum\s+class)\s+([A-Za-z_][\w]*)/m,
		braces: true,
		comment: /^\s*(?:\/\/|\/\*)/,
	},
	scala: {
		declaration: /^\s*(?:private|protected|override|final|abstract|implicit|\s)*(?:def|class|trait|object|case\s+class|case\s+object)\s+([A-Za-z_][\w]*)/m,
		braces: true,
		comment: /^\s*(?:\/\/|\/\*)/,
	},
	clojure: {
		declaration: /^\s*\(defn-?\s+(?:\^\S+\s+)*([A-Za-z_][\w\-?!*]*)/m,
		braces: false,
		comment: /^\s*;/,
	},
	lua: {
		declaration: /^\s*(?:local\s+)?function\s+([A-Za-z_][\w.]*)/m,
		braces: false,
		comment: /^\s*--/,
	},
	dart: {
		declaration: /^\s*(?:static\s+|async\s+)*(?:void|int|double|bool|String|var|final|const|class|enum|mixin|extension)\s+([A-Za-z_][\w]*)\s*(?:\(|\{|<)/m,
		braces: true,
		comment: /^\s*(?:\/\/|\/\*)/,
	},
};

function getLanguagePattern(language: string): ILanguagePattern | undefined {
	return LANGUAGE_PATTERNS[language];
}

/**
 * Locate the end of a brace-delimited block starting at the line containing
 * `startIndex` (1-based line number). Returns the 1-based index of the last
 * line of the block (inclusive).
 */
function findBraceBlockEnd(lines: string[], startLineIndex: number): number {
	let depth = 0;
	let seenOpen = false;
	for (let i = startLineIndex; i < lines.length; i++) {
		const line = lines[i];
		for (const ch of line) {
			if (ch === '{') {
				depth++;
				seenOpen = true;
			} else if (ch === '}') {
				depth--;
				if (seenOpen && depth === 0) {
					return i;
				}
			}
		}
		// Once we have entered a block and balanced it, stop.
		if (seenOpen && depth <= 0) {
			return i;
		}
	}
	return lines.length - 1;
}

/**
 * Locate the end of an indentation-delimited block (Python, Ruby, …) starting
 * at `startLineIndex`. The block ends on the first line whose indentation is
 * less than or equal to the declaration line (excluding blank/comment lines).
 */
function findIndentBlockEnd(lines: string[], startLineIndex: number, commentRe: RegExp): number {
	const declLine = lines[startLineIndex];
	const declIndent = declLine.length - declLine.trimStart().length;
	for (let i = startLineIndex + 1; i < lines.length; i++) {
		const line = lines[i];
		if (line.trim().length === 0 || commentRe.test(line)) {
			continue;
		}
		const indent = line.length - line.trimStart().length;
		if (indent <= declIndent) {
			return i - 1;
		}
	}
	return lines.length - 1;
}

interface IDeclarationMatch {
	readonly lineIndex: number;
	readonly name: string;
	readonly type: CodeChunkType;
}

/**
 * Scan the source for declaration headers using the language pattern.
 */
function findDeclarations(lines: string[], pattern: ILanguagePattern): IDeclarationMatch[] {
	const matches: IDeclarationMatch[] = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (pattern.comment.test(line)) {
			continue;
		}
		const m = pattern.declaration.exec(line);
		if (!m) {
			continue;
		}
		const name = m[1] ?? '';
		let type: CodeChunkType = 'function';
		if (/\bclass\b/.test(line)) {
			type = 'class';
		} else if (/\b(def|function|func|fn)\b/.test(line)) {
			type = /class\b/.test(line) ? 'method' : 'function';
		} else if (/\b(struct|enum|trait|interface|protocol|object|mixin|extension|impl)\b/.test(line)) {
			type = 'class';
		}
		matches.push({ lineIndex: i, name, type });
	}
	return matches;
}

/**
 * Split a chunk's text further if it exceeds the configured maximum size,
 * using a sliding-window with overlap so semantic continuity is preserved.
 */
function splitOversized(text: string, startLine: number, maxChars: number, overlap: number): Array<{ text: string; startLine: number; endLine: number }> {
	const totalLines = text.split('\n');
	const result: Array<{ text: string; startLine: number; endLine: number }> = [];
	let cursor = 0;
	while (cursor < totalLines.length) {
		let chunkLines: string[] = [];
		let charCount = 0;
		let i = cursor;
		for (; i < totalLines.length; i++) {
			const next = totalLines[i];
			if (charCount + next.length + 1 > maxChars && chunkLines.length > 0) {
				break;
			}
			chunkLines.push(next);
			charCount += next.length + 1;
		}
		const sliceText = chunkLines.join('\n');
		result.push({
			text: sliceText,
			startLine: startLine + cursor,
			endLine: startLine + i - 1,
		});
		if (i >= totalLines.length) {
			break;
		}
		// Compute overlap in lines (~ overlap chars).
		const overlapLines = Math.max(1, Math.ceil(overlap / 40));
		cursor = Math.max(i - overlapLines, cursor + 1);
	}
	return result;
}

/**
 * The code chunker splits a source file into semantic chunks that can be
 * embedded individually. It uses lightweight regex heuristics per language to
 * locate top-level declarations, then falls back to a size-based sliding
 * window for files whose structure cannot be parsed.
 *
 * The chunker is intentionally dependency-free: it runs in both the browser
 * and node sides of the workbench and produces stable output that can be
 * persisted alongside embeddings.
 */
export class CodeChunker {
	private readonly _maxChars: number;
	private readonly _overlap: number;
	private readonly _language: string;

	constructor(options: IChunkerOptions = {}) {
		const merged = { ...DEFAULT_CHUNKER_OPTIONS, ...options };
		this._maxChars = Math.max(256, merged.maxChars);
		this._overlap = Math.min(Math.max(0, merged.overlap), this._maxChars / 2);
		this._language = merged.language;
	}

	/**
	 * Split `source` into chunks. The returned chunks are ordered by their
	 * position in the file and never overlap in their primary line range
	 * (overlap is achieved only via the textual content of oversized splits).
	 */
	chunk(source: string): ICodeChunk[] {
		const language = resolveLanguage(this._language);
		const lines = source.split(/\r\n|\r|\n/);
		if (lines.length === 0) {
			return [];
		}

		const pattern = getLanguagePattern(language);
		if (!pattern) {
			return this._chunkGeneric(lines, language);
		}

		const declarations = findDeclarations(lines, pattern);
		if (declarations.length === 0) {
			return this._chunkGeneric(lines, language);
		}

		const chunks: ICodeChunk[] = [];
		// Capture any leading header / imports above the first declaration.
		const firstDeclLine = declarations[0].lineIndex;
		if (firstDeclLine > 0) {
			const headerText = lines.slice(0, firstDeclLine).join('\n');
			if (headerText.trim().length > 0) {
				this._pushChunk(chunks, headerText, 1, firstDeclLine, language, 'top');
			}
		}

		for (let i = 0; i < declarations.length; i++) {
			const decl = declarations[i];
			const nextDeclLine = i + 1 < declarations.length ? declarations[i + 1].lineIndex : lines.length;
			let endLine: number;
			if (pattern.braces) {
				endLine = Math.min(findBraceBlockEnd(lines, decl.lineIndex), nextDeclLine - 1);
			} else {
				endLine = Math.min(findIndentBlockEnd(lines, decl.lineIndex, pattern.comment), nextDeclLine - 1);
			}
			if (endLine < decl.lineIndex) {
				endLine = decl.lineIndex;
			}
			const text = lines.slice(decl.lineIndex, endLine + 1).join('\n');
			this._pushChunk(chunks, text, decl.lineIndex + 1, endLine + 1, language, decl.type, decl.name);
		}

		return chunks;
	}

	private _chunkGeneric(lines: string[], language: string): ICodeChunk[] {
		const chunks: ICodeChunk[] = [];
		let cursor = 0;
		while (cursor < lines.length) {
			let charCount = 0;
			let end = cursor;
			for (; end < lines.length; end++) {
				const next = lines[end];
				if (charCount + next.length + 1 > this._maxChars && end > cursor) {
					break;
				}
				charCount += next.length + 1;
			}
			const text = lines.slice(cursor, end).join('\n');
			this._pushChunk(chunks, text, cursor + 1, end, language, 'block');
			if (end >= lines.length) {
				break;
			}
			// Sliding-window overlap in lines.
			const overlapLines = Math.max(1, Math.ceil(this._overlap / 40));
			cursor = Math.max(end - overlapLines, end);
			if (cursor <= end - 1) {
				cursor = end;
			}
		}
		return chunks;
	}

	private _pushChunk(chunks: ICodeChunk[], text: string, startLine: number, endLine: number, language: string, type: CodeChunkType, name?: string): void {
		if (text.trim().length === 0) {
			return;
		}
		if (text.length <= this._maxChars) {
			chunks.push({ text, startLine, endLine, language, type, name });
			return;
		}
		// Oversized chunks are split with a sliding window while preserving
		// the structural metadata of the original construct.
		const slices = splitOversized(text, startLine, this._maxChars, this._overlap);
		for (const slice of slices) {
			if (slice.text.trim().length === 0) {
				continue;
			}
			chunks.push({
				text: slice.text,
				startLine: slice.startLine + 1,
				endLine: slice.endLine + 1,
				language,
				type,
				name,
			});
		}
	}
}

/**
 * Convenience helper: chunk a source string with the given options in a
 * single call, without instantiating a {@link CodeChunker} explicitly.
 */
export function chunkCode(source: string, options: IChunkerOptions = {}): ICodeChunk[] {
	return new CodeChunker(options).chunk(source);
}
