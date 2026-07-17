// [AI Editor]
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) AI Code. All rights reserved.
 *  Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { ILLMModel } from '../common/llmTypes.js';
import { ILLMService } from '../common/llmService.js';

// [AI Editor] Model picker

/**
 * QuickInput-based model picker. Shows every model known to the LLM service
 * across all providers, with the owning provider shown as the item description
 * and a checkmark on the currently active model.
 */
export class ModelPicker extends Disposable {

	constructor(
		@ILLMService private readonly _llmService: ILLMService,
		@IQuickInputService private readonly _quickInputService: IQuickInputService,
	) {
		super();
	}

	/**
	 * Shows the model picker and resolves to the selected model id, or
	 * `undefined` if the user dismissed the picker without choosing.
	 */
	async showModelPicker(): Promise<string | undefined> {
		const activeModel = this._llmService.getActiveModel();
		const models = this._llmService.getAllModels();

		// The check icon is rendered inline in the label via the `$(icon-id)`
		// codicon syntax that VS Code's QuickPick supports.
		const checkPrefix = `$(${Codicon.check.id}) `;

		const items: IModelQuickPickItem[] = models.map(model => {
			const isActive = model.id === activeModel;
			return {
				id: model.id,
				label: isActive ? `${checkPrefix}${model.name || model.id}` : (model.name || model.id),
				description: model.provider,
				detail: this._formatDetail(model),
				model,
				picked: isActive,
			};
		});

		// Sort by provider then by name for stable, predictable ordering.
		items.sort((a, b) => {
			const providerCmp = a.model.provider.localeCompare(b.model.provider);
			if (providerCmp !== 0) {
				return providerCmp;
			}
			return a.label.localeCompare(b.label);
		});

		const disposables = this._register(new DisposableStore());
		const picker = disposables.add(this._quickInputService.createQuickPick<IModelQuickPickItem>());
		picker.title = localize('ai.modelPicker.title', "Select Model");
		picker.placeholder = localize('ai.modelPicker.placeholder', "Choose a model for AI features");
		picker.canSelectMany = false;
		picker.matchOnDescription = true;
		picker.matchOnDetail = true;
		picker.items = items;

		// Pre-select the currently active model so it is highlighted and
		// appears as the default choice when the user presses Enter.
		const activeIdx = items.findIndex(i => i.id === activeModel);
		if (activeIdx >= 0) {
			picker.activeItems = [items[activeIdx]];
		}

		return new Promise<string | undefined>(resolve => {
			disposables.add(picker.onDidAccept(() => {
				const pick = picker.selectedItems[0];
				const selected = pick?.id;
				if (selected && selected !== activeModel) {
					this._llmService.setActiveModel(selected);
				}
				picker.hide();
				resolve(selected);
			}));

			disposables.add(picker.onDidHide(() => {
				disposables.dispose();
				resolve(undefined);
			}));

			picker.show();
		});
	}

	private _formatDetail(model: ILLMModel): string {
		const parts: string[] = [];
		parts.push(`${(model.contextWindow / 1000).toFixed(0)}k context`);
		if (model.supportsToolCalls) {
			parts.push(localize('ai.modelPicker.toolCalls', "tool calls"));
		}
		if (model.supportsVision) {
			parts.push(localize('ai.modelPicker.vision', "vision"));
		}
		if (model.pricing) {
			parts.push(`$${model.pricing.inputPer1M}/$${model.pricing.outputPer1M} per 1M`);
		}
		return parts.join(' • ');
	}
}

interface IModelQuickPickItem extends IQuickPickItem {
	readonly id: string;
	readonly model: ILLMModel;
}
