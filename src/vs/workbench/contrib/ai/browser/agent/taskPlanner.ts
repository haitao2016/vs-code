// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IChatRequest, ILLMMessage } from '../../common/llmTypes.js';
import { ILLMService } from '../../common/llmService.js';

// [AI Editor] Task planner — uses the LLM to break a complex instruction
// into an ordered list of sub-tasks before the agent loop runs.
//
// Planning is optional: simple instructions can skip planning entirely and
// let the agent loop figure out the steps on the fly. Use {@link isComplex}
// to decide whether planning is worthwhile.

const PLANNER_SYSTEM_PROMPT =
	'You are a task planning assistant. Given a user instruction and optional ' +
	'context, break the work down into a small ordered list of concrete, ' +
	'actionable sub-tasks. Respond with ONLY a JSON array of short strings ' +
	'(no markdown, no commentary). Example: ["Read package.json","Add the field","Run the tests"].';

/** Heuristics that indicate a multi-step instruction worth planning. */
const COMPLEX_INDICATORS: readonly RegExp[] = [
	/\bthen\b/i,
	/\bafter that\b/i,
	/\bnext\b/i,
	/\bfinally\b/i,
	/\band then\b/i,
	/\bstep by step\b/i,
	/\bmultiple\b/i,
	/\brefactor\b/i,
	/\bimplement\b/i,
];

export class TaskPlanner extends Disposable {
	declare readonly _serviceBrand: undefined;

	constructor(
		@ILLMService private readonly _llmService: ILLMService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
	}

	/**
	 * Whether an instruction looks complex enough to warrant planning.
	 */
	isComplex(instruction: string): boolean {
		const trimmed = instruction.trim();
		if (trimmed.length < 40) {
			return false;
		}
		// Multiple sentences or explicit sequencing words imply complexity.
		const sentenceCount = (trimmed.match(/[.!?]/g) ?? []).length;
		if (sentenceCount >= 2) {
			return true;
		}
		return COMPLEX_INDICATORS.some(p => p.test(trimmed));
	}

	/**
	 * Plan a task by asking the LLM to decompose it into sub-tasks.
	 * Returns an empty list for simple instructions or when planning fails,
	 * so callers can fall back to running the agent loop directly.
	 */
	async planTask(instruction: string, context?: string, token: CancellationToken = CancellationToken.None): Promise<string[]> {
		if (!this.isComplex(instruction)) {
			return [];
		}

		const userContent = context
			? `Context:\n${context}\n\nInstruction:\n${instruction}`
			: `Instruction:\n${instruction}`;

		const messages: ILLMMessage[] = [
			{ role: 'system', content: PLANNER_SYSTEM_PROMPT },
			{ role: 'user', content: userContent },
		];

		let raw = '';
		try {
			const request: IChatRequest = {
				model: this._llmService.getActiveModel(),
				messages,
				temperature: 0,
				maxTokens: 512,
			};
			for await (const chunk of this._llmService.chat(request, token)) {
				if (chunk.delta) {
					raw += chunk.delta;
				}
			}
		} catch (err) {
			this._logService.error('[TaskPlanner] planning failed', err);
			return [];
		}

		return this._parsePlan(raw);
	}

	/**
	 * Extract a JSON string array from the LLM response, tolerating markdown
	 * fences and surrounding prose.
	 */
	private _parsePlan(raw: string): string[] {
		let text = raw.trim();
		// Strip markdown code fences if present.
		const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
		if (fenceMatch) {
			text = fenceMatch[1].trim();
		}
		// Find the first JSON array in the response.
		const start = text.indexOf('[');
		const end = text.lastIndexOf(']');
		if (start === -1 || end === -1 || end <= start) {
			return [];
		}
		try {
			const parsed = JSON.parse(text.slice(start, end + 1));
			if (!Array.isArray(parsed)) {
				return [];
			}
			return parsed
				.map(item => typeof item === 'string' ? item.trim() : String(item))
				.filter(item => item.length > 0);
		} catch (err) {
			this._logService.trace('[TaskPlanner] could not parse plan', err);
			return [];
		}
	}
}
