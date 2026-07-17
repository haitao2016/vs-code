// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { ITextModel } from '../../../../../editor/common/model.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { LLMProviderType } from '../../common/llmTypes.js';

// [AI Editor] Inline completion context / FIM prompt builder

/**
 * Maximum number of characters of prefix/suffix sent to the model. Keeping
 * these bounded avoids blowing past small context windows (e.g. local Ollama
 * models) while still giving the model enough surrounding code to be useful.
 */
const MAX_PREFIX_CHARS = 4000;
const MAX_SUFFIX_CHARS = 2000;

/**
 * Snapshot of the editor state around the cursor, used to build a Fill-In-the-
 * Middle (FIM) completion prompt.
 */
export interface ICompletionContext {
	/** Text before the cursor (bounded to {@link MAX_PREFIX_CHARS}). */
	readonly prefix: string;
	/** Text after the cursor (bounded to {@link MAX_SUFFIX_CHARS}). */
	readonly suffix: string;
	/** The language id of the document, e.g. `typescript`. */
	readonly languageId: string;
	/** The file path (fsPath) of the document, when available. */
	readonly filePath: string;
}

/**
 * The prompt payload to send to {@link ILLMService.complete}. For providers
 * that support a native `suffix` parameter (OpenAI-compatible completions) the
 * prefix is sent as `prompt` and the suffix separately. For providers that
 * expect FIM tokens baked into the prompt (Ollama/CodeLlama) the full FIM
 * template is placed in `prompt` and `suffix` is left empty.
 */
export interface IFimPrompt {
	readonly prompt: string;
	readonly suffix: string | undefined;
}

/**
 * Builds completion context and FIM (Fill-In-the-Middle) prompts from the
 * current editor state.
 */
export class CompletionContextBuilder {

	/**
	 * Extract the prefix/suffix and document metadata around `position`.
	 */
	buildContext(model: ITextModel, position: Position): ICompletionContext {
		const offset = model.getOffsetAt(position);
		const fullText = model.getValue();

		let prefix = fullText.substring(0, offset);
		let suffix = fullText.substring(offset);

		// Keep only the most recent prefix and the earliest suffix so we stay
		// within typical model context windows.
		if (prefix.length > MAX_PREFIX_CHARS) {
			prefix = prefix.slice(prefix.length - MAX_PREFIX_CHARS);
		}
		if (suffix.length > MAX_SUFFIX_CHARS) {
			suffix = suffix.slice(0, MAX_SUFFIX_CHARS);
		}

		return {
			prefix,
			suffix,
			languageId: model.getLanguageId(),
			filePath: model.uri.fsPath,
		};
	}

	/**
	 * Construct a FIM prompt for the given context, tailored to the provider.
	 *
	 * - OpenAI / Anthropic / custom: rely on the native `suffix` field of the
	 *   completions API. `prompt` carries the prefix, `suffix` the suffix.
	 * - Ollama: CodeLlama-style FIM tokens (`<PRE>`, `<SUF>`, `<MID>`) are
	 *   baked into `prompt`; `suffix` is left `undefined`.
	 */
	buildFimPrompt(context: ICompletionContext, providerType: LLMProviderType): IFimPrompt {
		switch (providerType) {
			case 'ollama':
				return this._buildOllamaFimPrompt(context);
			case 'openai':
			case 'anthropic':
			case 'custom':
			default:
				return this._buildOpenAiFimPrompt(context);
		}
	}

	/**
	 * OpenAI-compatible FIM: pass prefix/suffix separately so the API can place
	 * the suffix correctly. A small language/path hint is prepended to the
	 * prefix to bias the model toward the file's language.
	 */
	private _buildOpenAiFimPrompt(context: ICompletionContext): IFimPrompt {
		const hint = this._languageHint(context);
		return {
			prompt: hint + context.prefix,
			suffix: context.suffix,
		};
	}

	/**
	 * Ollama (CodeLlama) FIM template. The model expects the special tokens
	 * `<PRE>`, `<SUF>` and `<MID>` inline, so the suffix is folded into the
	 * prompt and the native `suffix` parameter is unused.
	 */
	private _buildOllamaFimPrompt(context: ICompletionContext): IFimPrompt {
		const hint = this._languageHint(context);
		return {
			prompt: `<PRE> ${hint}${context.prefix} <SUF>${context.suffix} <MID>`,
			suffix: undefined,
		};
	}

	/**
	 * A compact, comment-style hint describing the language and file path. Kept
	 * on a single line so it does not shift line numbers in the prefix.
	 */
	private _languageHint(context: ICompletionContext): string {
		const path = context.filePath || 'untitled';
		const lang = context.languageId || 'plaintext';
		return `// language: ${lang} | file: ${path}\n`;
	}
}
