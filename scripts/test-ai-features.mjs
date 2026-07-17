/**
 * AI Code Editor — Integration Test Script
 *
 * This script validates the AI module structure and configuration.
 * Run it after compiling the project to verify all modules are properly wired.
 *
 * Usage:
 *   node scripts/test-ai-features.mjs
 *
 * What it checks:
 *   1. All AI module files exist
 *   2. product.json branding is correct
 *   3. Configuration defaults are valid
 *   4. Import chain is complete (no missing modules)
 */

import { readFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');
let passed = 0;
let failed = 0;

function check(name, condition, detail = '') {
	if (condition) {
		console.log(`  ✓ ${name}`);
		passed++;
	} else {
		console.log(`  ✗ ${name} ${detail}`);
		failed++;
	}
}

function checkFile(path) {
	const exists = existsSync(join(root, path));
	check(path, exists);
	return exists;
}

console.log('=== AI Code Editor Integration Test ===\n');

// 1. Check product.json branding
console.log('1. Product Branding:');
const product = JSON.parse(readFileSync(join(root, 'product.json'), 'utf8'));
check('Product name', product.nameLong === 'AI Code Editor', `(got: ${product.nameLong})`);
check('Application name', product.applicationName === 'ai-code', `(got: ${product.applicationName})`);
check('Data folder', product.dataFolderName === '.ai-code', `(got: ${product.dataFolderName})`);
check('URL protocol', product.urlProtocol === 'ai-code', `(got: ${product.urlProtocol})`);
check('Copilot removed from trustedAuth', !product.trustedExtensionAuthAccess || Object.keys(product.trustedExtensionAuthAccess).length === 0);
check('Default chat agent is aicode', product.defaultChatAgent?.extensionId === 'aicode.built-in', `(got: ${product.defaultChatAgent?.extensionId})`);

// 2. Check all AI module files exist
console.log('\n2. AI Module Files:');

const moduleFiles = [
	// Common
	'src/vs/workbench/contrib/ai/common/llmTypes.ts',
	'src/vs/workbench/contrib/ai/common/llmConfiguration.ts',
	'src/vs/workbench/contrib/ai/common/llmProvider.ts',
	'src/vs/workbench/contrib/ai/common/llmService.ts',
	'src/vs/workbench/contrib/ai/common/embeddingProvider.ts',
	'src/vs/workbench/contrib/ai/common/codeChunker.ts',
	'src/vs/workbench/contrib/ai/common/contextEngine.ts',
	'src/vs/workbench/contrib/ai/common/agentTypes.ts',

	// Browser - Core
	'src/vs/workbench/contrib/ai/browser/ai.contribution.ts',
	'src/vs/workbench/contrib/ai/browser/llmService.ts',
	'src/vs/workbench/contrib/ai/browser/apiKeyManager.ts',
	'src/vs/workbench/contrib/ai/browser/modelPicker.ts',
	'src/vs/workbench/contrib/ai/browser/media/ai.css',

	// Browser - Completion
	'src/vs/workbench/contrib/ai/browser/completion/aiCompletionProvider.ts',
	'src/vs/workbench/contrib/ai/browser/completion/completionContext.ts',
	'src/vs/workbench/contrib/ai/browser/completion/completionDebounce.ts',
	'src/vs/workbench/contrib/ai/browser/completion/completionCache.ts',
	'src/vs/workbench/contrib/ai/browser/completion/completionStatusBar.ts',

	// Browser - Inline Edit
	'src/vs/workbench/contrib/ai/browser/inlineEdit/inlineEditWidget.ts',
	'src/vs/workbench/contrib/ai/browser/inlineEdit/inlineEditService.ts',
	'src/vs/workbench/contrib/ai/browser/inlineEdit/inlineEditActions.ts',
	'src/vs/workbench/contrib/ai/browser/inlineEdit/inlineEditDiff.ts',

	// Browser - Diff
	'src/vs/workbench/contrib/ai/browser/diff/aiDiffReviewService.ts',

	// Browser - Indexing
	'src/vs/workbench/contrib/ai/browser/indexing/indexManager.ts',
	'src/vs/workbench/contrib/ai/browser/indexing/indexStatusWidget.ts',

	// Browser - Context Providers
	'src/vs/workbench/contrib/ai/browser/contextProviders/symbolContextProvider.ts',
	'src/vs/workbench/contrib/ai/browser/contextProviders/folderContextProvider.ts',

	// Browser - Chat
	'src/vs/workbench/contrib/ai/browser/chat/aiChatAgent.ts',
	'src/vs/workbench/contrib/ai/browser/chat/aiChatSetup.ts',

	// Browser - Agent
	'src/vs/workbench/contrib/ai/browser/agent/agentService.ts',
	'src/vs/workbench/contrib/ai/browser/agent/agentLoop.ts',
	'src/vs/workbench/contrib/ai/browser/agent/taskPlanner.ts',
	'src/vs/workbench/contrib/ai/browser/agent/toolRegistry.ts',
	'src/vs/workbench/contrib/ai/browser/agent/builtinTools.ts',
	'src/vs/workbench/contrib/ai/browser/agent/permissionService.ts',
	'src/vs/workbench/contrib/ai/browser/agent/agentContribution.ts',
	'src/vs/workbench/contrib/ai/browser/agent/copilotToolAdapter.ts',

	// Node
	'src/vs/workbench/contrib/ai/node/llmFetcher.ts',
	'src/vs/workbench/contrib/ai/node/vectorStore.ts',
	'src/vs/workbench/contrib/ai/node/providers/openaiProvider.ts',
	'src/vs/workbench/contrib/ai/node/providers/anthropicProvider.ts',
	'src/vs/workbench/contrib/ai/node/providers/ollamaProvider.ts',
	'src/vs/workbench/contrib/ai/node/providers/index.ts',
];

for (const file of moduleFiles) {
	checkFile(file);
}

// 3. Check contribution imports
console.log('\n3. Contribution Imports:');
const contrib = readFileSync(join(root, 'src/vs/workbench/contrib/ai/browser/ai.contribution.ts'), 'utf8');
const expectedImports = [
	'./llmService.js',
	'./apiKeyManager.js',
	'./completion/aiCompletionProvider.js',
	'./inlineEdit/inlineEditActions.js',
	'./inlineEdit/inlineEditService.js',
	'./diff/aiDiffReviewService.js',
	'./indexing/indexManager.js',
	'./indexing/indexStatusWidget.js',
	'../common/contextEngine.js',
	'./agent/agentContribution.js',
	'./agent/agentService.js',
	'./agent/toolRegistry.js',
	'./agent/builtinTools.js',
	'./agent/permissionService.js',
	'./agent/copilotToolAdapter.js',
	'./chat/aiChatAgent.js',
	'./chat/aiChatSetup.js',
];
for (const imp of expectedImports) {
	check(`import ${imp}`, contrib.includes(imp));
}

// 4. Check CSS classes
console.log('\n4. CSS Styles:');
const css = readFileSync(join(root, 'src/vs/workbench/contrib/ai/browser/media/ai.css'), 'utf8');
const expectedClasses = [
	'.ai-model-picker',
	'.ai-status-indicator',
	'.ai-inline-edit-widget',
	'.ai-completion-status',
	'.ai-diff-review-overlay',
	'.ai-agent-mode-indicator',
	'.ai-indexing-progress',
	'.ai-chat-welcome',
];
for (const cls of expectedClasses) {
	check(`CSS ${cls}`, css.includes(cls));
}

// 5. Check registerSingleton calls
console.log('\n5. Service Registrations:');
const serviceFiles = {
	'src/vs/workbench/contrib/ai/browser/llmService.ts': 'ILLMService',
	'src/vs/workbench/contrib/ai/browser/apiKeyManager.ts': 'IApiKeyManager',
	'src/vs/workbench/contrib/ai/browser/diff/aiDiffReviewService.ts': 'IAIChangeReviewService',
	'src/vs/workbench/contrib/ai/browser/agent/agentService.ts': 'IAgentService',
	'src/vs/workbench/contrib/ai/browser/agent/toolRegistry.ts': 'IAIToolRegistry',
	'src/vs/workbench/contrib/ai/browser/agent/permissionService.ts': 'IAgentPermissionService',
};
for (const [file, serviceName] of Object.entries(serviceFiles)) {
	const content = readFileSync(join(root, file), 'utf8');
	check(`${serviceName} registerSingleton`, content.includes('registerSingleton'));
}

// 6. Check known models
console.log('\n6. Model Configuration:');
const config = readFileSync(join(root, 'src/vs/workbench/contrib/ai/common/llmConfiguration.ts'), 'utf8');
check('OpenAI models defined', config.includes('gpt-4o'));
check('Anthropic models defined', config.includes('claude-3-5-sonnet'));
check('Ollama models defined', config.includes('codellama'));
check('Default provider is openai', config.includes("provider: 'openai'"));

// Summary
console.log('\n=== Summary ===');
console.log(`Passed: ${passed}`);
console.log(`Failed: ${failed}`);
console.log(`Total: ${passed + failed}`);
if (failed === 0) {
	console.log('\n✅ All checks passed! AI Code Editor is ready for testing.');
} else {
	console.log(`\n❌ ${failed} check(s) failed. Please fix before testing.`);
}
process.exit(failed > 0 ? 1 : 0);
