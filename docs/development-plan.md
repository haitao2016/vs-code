# AI 代码编辑器开发计划

> 基于 VS Code (Code-OSS) Fork 定制开发，打造类似 Cursor 的 AI 原生代码编辑器

---

## 目录

- [1. 项目概述](#1-项目概述)
- [2. 现有基础设施分析](#2-现有基础设施分析)
- [3. 技术架构设计](#3-技术架构设计)
- [4. 分阶段开发计划](#4-分阶段开发计划)
  - [阶段 1：基础架构 + AI Chat 侧边栏](#阶段-1基础架构--ai-chat-侧边栏)
  - [阶段 2：内联编辑体验](#阶段-2内联编辑体验)
  - [阶段 3：代码库语义理解](#阶段-3代码库语义理解)
  - [阶段 4：Agent 模式](#阶段-4agent-模式)
- [5. 里程碑与交付物](#5-里程碑与交付物)
- [6. 技术风险与应对](#6-技术风险与应对)
- [7. 开发规范](#7-开发规范)

---

## 1. 项目概述

### 1.1 目标

基于 Code-OSS (v1.130.0) 源码进行 Fork 定制，开发一款 AI 原生代码编辑器，具备以下核心能力：

| 功能 | 说明 |
|------|------|
| AI Chat 侧边栏 | 对话式 AI 助手，支持代码上下文引用 |
| Inline 代码补全 (Tab) | 实时预测代码，Tab 键接受 |
| Agent 模式 | AI 自主读取文件、修改代码、运行命令 |
| 代码库语义索引 | 全项目向量索引，AI 理解全局上下文 |
| 内联编辑 (Cmd+K) | 选中代码 → 自然语言指令 → AI 修改 |
| 多文件 Diff 预览 | AI 修改后审查变更，接受/拒绝 |

### 1.2 技术路径

- **基础**: Fork Code-OSS 仓库，深度定制核心代码
- **语言**: TypeScript（编辑器主体）、Rust（CLI 工具）
- **运行时**: Electron（桌面端）
- **构建**: Gulp + esbuild
- **AI 模型**: 支持 OpenAI / Anthropic Claude / 本地模型（通过统一 Provider 接口）

---

## 2. 现有基础设施分析

Code-OSS 仓库已包含大量可复用的 AI 基础设施：

### 2.1 Chat 框架
- **位置**: `src/vs/workbench/contrib/chat/`
- **核心模块**:
  - `chat.ts` — Chat 核心接口定义
  - `widget/` — Chat UI 组件（消息列表、输入框、代码块渲染）
  - `chatEditing/` — AI 编辑会话（diff、checkpoint、代码修改应用）
  - `actions/` — Chat 动作系统（代码块操作、上下文引用）
  - `attachments/` — 上下文附件系统（文件、截图、变量引用）
  - `agentSessions/` — Agent 会话管理
  - `tools/` — 工具调用系统
  - `voiceClient/` — 语音输入支持

### 2.2 Copilot 扩展
- **位置**: `extensions/copilot/`
- **核心模块**:
  - `src/extension/tools/node/` — 40+ 已实现的 AI 工具（文件读写、搜索、终端、Git 等）
  - `src/platform/` — 平台服务（chat、editing、git、mcp、otel）
  - `src/util/` — 工具库（tokenizer、diff、fileSystem、markdown）
  - `chat-lib/` — Chat 核心库

### 2.3 MCP (Model Context Protocol)
- **位置**: `src/vs/workbench/contrib/mcp/`
- **核心**: `mcpService.ts` — MCP 服务器管理、自动启动、集合发现
- **能力**: 支持外部工具服务器接入，可扩展 AI 的工具能力

### 2.4 Sessions 系统
- **位置**: `src/vs/sessions/`
- **核心模块**:
  - `contrib/changes/` — 变更管理、多文件 Diff 编辑器
  - `contrib/chat/` — 会话内 Chat 集成
  - `contrib/providers/agentHost/` — Agent Host 系统
  - `browser/parts/` — 完整的 UI 布局系统（侧边栏、面板、编辑器区）

### 2.5 品牌定制入口
- **位置**: `product.json`
- **可定制项**: 产品名称、应用 ID、图标路径、URL 协议、数据文件夹名等

---

## 3. 技术架构设计

### 3.1 整体架构

```
┌─────────────────────────────────────────────────────────┐
│                    Electron Shell                        │
├─────────────────────────────────────────────────────────┤
│  ┌─────────────┐  ┌──────────────┐  ┌────────────────┐ │
│  │  Editor Core │  │  AI Services  │  │  Workbench UI  │ │
│  │  (Monaco)    │  │              │  │                │ │
│  │              │  │  ┌──────────┐│  │  ┌───────────┐ │ │
│  │  - 代码编辑  │  │  │LLM Provider││  │  │Chat 侧边栏│ │ │
│  │  - 语法高亮  │  │  │  抽象层   ││  │  │           │ │ │
│  │  - Diff 视图 │  │  └──────────┘│  │  └───────────┘ │ │
│  │              │  │              │  │                │ │
│  │              │  │  ┌──────────┐│  │  ┌───────────┐ │ │
│  │              │  │  │Context    ││  │  │Inline Edit│ │ │
│  │              │  │  │Engine     ││  │  │  (Cmd+K)  │ │ │
│  │              │  │  └──────────┘│  │  └───────────┘ │ │
│  │              │  │              │  │                │ │
│  │              │  │  ┌──────────┐│  │  ┌───────────┐ │ │
│  │              │  │  │Semantic   ││  │  │Agent Mode │ │ │
│  │              │  │  │Index      ││  │  │  Panel    │ │ │
│  │              │  │  └──────────┘│  │  └───────────┘ │ │
│  │              │  │              │  │                │ │
│  │              │  │  ┌──────────┐│  │  ┌───────────┐ │ │
│  │              │  │  │Tool       ││  │  │Diff Review│ │ │
│  │              │  │  │Registry   ││  │  │  Panel    │ │ │
│  │              │  │  └──────────┘│  │  └───────────┘ │ │
│  └─────────────┘  └──────────────┘  └────────────────┘ │
├─────────────────────────────────────────────────────────┤
│              Extension Host (Copilot 改造)               │
├─────────────────────────────────────────────────────────┤
│              Native Services (文件/终端/Git)              │
└─────────────────────────────────────────────────────────┘
```

### 3.2 LLM Provider 抽象层

新增统一的 LLM Provider 接口，替代默认的 GitHub Copilot 绑定：

```
src/vs/workbench/contrib/ai/
├── common/
│   ├── llmProvider.ts          # LLM Provider 接口定义
│   ├── llmTypes.ts             # 请求/响应/流式类型
│   ├── llmConfiguration.ts     # 配置 schema (API Key, 模型, 温度)
│   └── llmService.ts           # Provider 注册与路由
├── browser/
│   ├── llmProviderRegistry.ts  # Provider 注册中心
│   ├── modelPicker.ts          # 模型选择器 UI
│   └── apiKeyManager.ts        # API Key 安全存储
├── node/
│   ├── providers/
│   │   ├── openaiProvider.ts   # OpenAI 实现
│   │   ├── anthropicProvider.ts# Claude 实现
│   │   ├── ollamaProvider.ts   # 本地 Ollama 实现
│   │   └── customProvider.ts   # 自定义 OpenAI 兼容 API
│   └── llmFetcher.ts           # HTTP 请求层 (SSE 流式)
└── browser/media/
    └── ai.css                  # AI 功能样式
```

### 3.3 上下文引擎

负责为 AI 提供精准的代码上下文：

```
src/vs/workbench/contrib/ai/common/
├── contextEngine.ts            # 上下文构建引擎
├── contextProviders/
│   ├── activeFileContext.ts    # 当前打开的文件
│   ├── selectionContext.ts     # 选中的代码
│   ├── workspaceContext.ts     # 工作区信息
│   ├── semanticContext.ts      # 语义检索结果 (阶段3)
│   └── gitContext.ts           # Git 状态
├── tokenCounter.ts             # Token 计数器
└── contextOptimizer.ts         # 上下文裁剪优化
```

---

## 4. 分阶段开发计划

### 阶段 1：基础架构 + AI Chat 侧边栏

**目标**: 打好 AI 基础架构，实现可用的 AI 对话面板

#### 1.1 品牌定制

| 任务 | 涉及文件 | 说明 |
|------|----------|------|
| 修改产品名称和标识 | `product.json` | nameShort, nameLong, applicationName 等 |
| 替换应用图标 | `resources/darwin/code.icns`, `resources/win32/code.ico`, `resources/linux/code.png` | 各平台图标 |
| 修改 URL 协议 | `product.json` → `urlProtocol` | 自定义协议名 |
| 修改数据文件夹名 | `product.json` → `dataFolderName` | 避免与 VS Code 冲突 |
| 自定义启动画面 | `src/vs/workbench/browser/parts/splash/` | 品牌启动动画 |
| 修改窗口标题 | `src/vs/code/electron-main/app.ts` | 标题栏品牌名 |
| 替换内置主题 | `src/vs/workbench/contrib/themes/` | 自定义暗色/亮色主题 |

#### 1.2 LLM Provider 抽象层

| 任务 | 涉及文件 | 说明 |
|------|----------|------|
| 定义 Provider 接口 | 新增 `src/vs/workbench/contrib/ai/common/llmProvider.ts` | 统一的 chat/completion 接口 |
| 实现 OpenAI Provider | 新增 `src/vs/workbench/contrib/ai/node/providers/openaiProvider.ts` | 支持 GPT-4o 等模型 |
| 实现 Anthropic Provider | 新增 `src/vs/workbench/contrib/ai/node/providers/anthropicProvider.ts` | 支持 Claude 3.5 Sonnet 等 |
| 实现 Ollama Provider | 新增 `src/vs/workbench/contrib/ai/node/providers/ollamaProvider.ts` | 支持本地模型 |
| 流式响应处理 | 新增 `src/vs/workbench/contrib/ai/node/llmFetcher.ts` | SSE 流式解析 |
| API Key 安全存储 | 新增 `src/vs/workbench/contrib/ai/browser/apiKeyManager.ts` | 利用 SecretStorage |
| Provider 注册中心 | 新增 `src/vs/workbench/contrib/ai/browser/llmProviderRegistry.ts` | 动态注册与切换 |
| 配置 Schema | 新增 `src/vs/workbench/contrib/ai/common/llmConfiguration.ts` | settings.json 配置项 |

**关键接口设计**:

```typescript
interface ILLMProvider {
  readonly id: string;
  readonly name: string;
  readonly models: ILLMModel[];

  chat(request: IChatRequest, token: CancellationToken): AsyncIterable<IChatChunk>;
  complete(request: ICompletionRequest, token: CancellationToken): AsyncIterable<ICompletionChunk>;
  countTokens(text: string, model: string): number;
}
```

#### 1.3 移除 GitHub Copilot 强绑定

| 任务 | 涉及文件 | 说明 |
|------|----------|------|
| 移除默认 Chat Agent 配置 | `product.json` → `defaultChatAgent` | 替换为自有 Agent |
| 移除 Copilot 认证依赖 | `product.json` → `trustedExtensionAuthAccess` | 清理 GitHub 认证 |
| 修改 Chat Setup 流程 | `src/vs/workbench/contrib/chat/browser/chatSetup/` | 替换为自有 LLM 配置引导 |
| 修改 Chat Participant | `src/vs/workbench/contrib/chat/browser/chatParticipant.contribution.ts` | 注册自有 AI Agent |

#### 1.4 AI Chat 侧边栏定制

| 任务 | 涉及文件 | 说明 |
|------|----------|------|
| 定制 Chat Widget | `src/vs/workbench/contrib/chat/browser/widget/` | UI 风格定制 |
| 定制 Chat 输入框 | `src/vs/workbench/contrib/chat/browser/widget/input/chatInputPart.ts` | 添加模型选择器、上下文按钮 |
| 实现代码上下文引用 | `src/vs/workbench/contrib/chat/browser/attachments/` | @文件 引用 |
| 定制代码块渲染 | `src/vs/workbench/contrib/chat/browser/widget/chatContentParts/codeBlockPart.ts` | 添加"插入到编辑器"按钮 |
| 模型选择器 UI | 新增 `src/vs/workbench/contrib/ai/browser/modelPicker.ts` | 下拉选择模型 |
| Chat 空状态定制 | `src/vs/workbench/contrib/chat/browser/viewsWelcome/` | 品牌 Welcome 页 |

#### 1.5 Settings 配置系统

| 任务 | 涉及文件 | 说明 |
|------|----------|------|
| AI 配置面板 | 新增 `src/vs/workbench/contrib/ai/browser/aiSettings.contribution.ts` | settings.json 配置项 |
| 模型管理 UI | 新增 `src/vs/workbench/contrib/ai/browser/modelManagement.ts` | 模型列表、默认模型 |
| 连接测试 | 新增 `src/vs/workbench/contrib/ai/browser/connectionTest.ts` | API Key 验证 |

**配置项示例**:

```json
{
  "ai.provider": "openai",
  "ai.openai.apiKey": "",
  "ai.openai.baseUrl": "https://api.openai.com/v1",
  "ai.openai.model": "gpt-4o",
  "ai.anthropic.apiKey": "",
  "ai.anthropic.model": "claude-3-5-sonnet-20241022",
  "ai.ollama.baseUrl": "http://localhost:11434",
  "ai.ollama.model": "codellama",
  "ai.chat.temperature": 0.3,
  "ai.chat.maxTokens": 4096,
  "ai.completion.enabled": true,
  "ai.completion.triggerDelay": 300
}
```

**阶段 1 验收标准**:
- [ ] 应用以新品牌名启动，图标和主题已替换
- [ ] 可在 Settings 中配置 OpenAI / Claude / Ollama API Key
- [ ] Chat 侧边栏可以与配置的 LLM 对话
- [ ] 支持 @文件 引用代码上下文
- [ ] AI 返回的代码可以一键插入编辑器
- [ ] 支持流式输出

---

### 阶段 2：内联编辑体验

**目标**: 让 AI 直接在编辑器中工作，实现 Tab 补全和 Cmd+K 内联编辑

#### 2.1 Inline 代码补全 (Tab 补全)

| 任务 | 涉及文件 | 说明 |
|------|----------|------|
| 补全 Provider 注册 | 新增 `src/vs/workbench/contrib/ai/browser/completion/aiCompletionProvider.ts` | 实现 InlineCompletionItemProvider |
| 上下文构建 | 新增 `src/vs/workbench/contrib/ai/browser/completion/completionContext.ts` | 当前文件、光标位置、前后文 |
| 补全请求去抖 | 新增 `src/vs/workbench/contrib/ai/browser/completion/completionDebounce.ts` | 防止频繁请求 |
| 补全缓存 | 新增 `src/vs/workbench/contrib/ai/browser/completion/completionCache.ts` | 缓存相同上下文的结果 |
| Ghost Text 渲染 | `src/vs/editor/browser/widget/` | 利用 Monaco 内置 ghost text |
| Tab 接受 / Esc 拒绝 | `src/vs/editor/contrib/inlineCompletions/` | 键盘交互 |
| 多行补全支持 | `src/vs/editor/contrib/inlineCompletions/` | 支持函数级补全 |
| 补全状态栏指示器 | 新增 `src/vs/workbench/contrib/ai/browser/completion/completionStatusBar.ts` | 显示补全状态 |

**补全架构**:

```typescript
class AICompletionProvider implements InlineCompletionItemProvider {
  async provideInlineCompletions(
    model: ITextModel,
    position: Position,
    context: InlineCompletionContext,
    token: CancellationToken
  ): Promise<InlineCompletionResult> {
    // 1. 构建上下文（前后文、文件信息）
    // 2. 调用 LLM Completion API
    // 3. 解析返回的补全文本
    // 4. 返回 InlineCompletionItem
  }
}
```

**利用现有基础设施**:
- `extensions/copilot/src/platform/editing/` — 已有补全编辑逻辑
- `extensions/copilot/src/util/common/tokenizer.ts` — Token 计数
- `src/vs/editor/contrib/inlineCompletions/` — Monaco 内联补全框架

#### 2.2 内联编辑 (Cmd+K)

| 任务 | 涉及文件 | 说明 |
|------|----------|------|
| 内联编辑输入框 | 新增 `src/vs/workbench/contrib/ai/browser/inlineEdit/inlineEditWidget.ts` | 编辑器内浮动输入框 |
| 快捷键注册 | 新增 `src/vs/workbench/contrib/ai/browser/inlineEdit/inlineEditActions.ts` | Cmd+K / Ctrl+K |
| 选区上下文提取 | 新增 `src/vs/workbench/contrib/ai/browser/inlineEdit/selectionContext.ts` | 提取选中代码 |
| AI 编辑请求 | 新增 `src/vs/workbench/contrib/ai/browser/inlineEdit/inlineEditService.ts` | 调用 LLM 修改代码 |
| Diff 预览渲染 | 新增 `src/vs/workbench/contrib/ai/browser/inlineEdit/inlineEditDiff.ts` | 编辑器内 inline diff |
| 接受/拒绝交互 | 新增 `src/vs/workbench/contrib/ai/browser/inlineEdit/inlineEditActions.ts` | Accept/Reject 按钮 |
| 多光标支持 | 新增 `src/vs/workbench/contrib/ai/browser/inlineEdit/multiCursorSupport.ts` | 多选区编辑 |

**利用现有基础设施**:
- `src/vs/workbench/contrib/chat/browser/chatEditing/` — 已有编辑会话、diff、checkpoint 系统
- `src/vs/workbench/contrib/chat/browser/chatEditing/chatEditingEditorOverlay.ts` — 编辑器覆盖层
- `extensions/copilot/src/extension/tools/node/insertEditTool.tsx` — 已有编辑工具

#### 2.3 多文件 Diff 预览与接受/拒绝

| 任务 | 涉及文件 | 说明 |
|------|----------|------|
| 变更集管理 | `src/vs/sessions/contrib/changes/browser/sessionChangesService.ts` | 利用现有变更服务 |
| 多文件 Diff 视图 | `src/vs/sessions/contrib/changes/browser/changesView.ts` | 利用现有 Diff 视图 |
| 变更摘要 Widget | `src/vs/sessions/contrib/changes/browser/changesSummaryWidget.ts` | 利用现有摘要组件 |
| 逐文件接受/拒绝 | `src/vs/sessions/contrib/changes/browser/changesViewActions.ts` | 扩展现有动作 |
| Checkpoint 回滚 | `src/vs/workbench/contrib/chat/browser/chatEditing/chatEditingCheckpointTimeline.ts` | 利用现有 checkpoint |

**利用现有基础设施**:
- `src/vs/sessions/contrib/changes/` — 完整的变更管理系统
- `src/vs/workbench/contrib/chat/browser/chatEditing/` — Chat 编辑会话
- `src/vs/sessions/contrib/changes/browser/changesMultiDiffSourceResolver.ts` — 多 Diff 源解析

**阶段 2 验收标准**:
- [ ] 输入代码时自动出现 Tab 补全建议
- [ ] Tab 接受补全，Esc 拒绝
- [ ] Cmd+K 唤起内联编辑输入框
- [ ] 输入指令后 AI 修改选中代码，显示 inline diff
- [ ] 可以接受或拒绝每次修改
- [ ] AI 修改多文件时显示 Diff 面板，可逐文件审查

---

### 阶段 3：代码库语义理解

**目标**: 让 AI 理解整个项目，提供精准的全局上下文

#### 3.1 代码索引系统

| 任务 | 涉及文件 | 说明 |
|------|----------|------|
| Embedding Provider 接口 | 新增 `src/vs/workbench/contrib/ai/common/embeddingProvider.ts` | 统一 embedding 接口 |
| OpenAI Embedding 实现 | 新增 `src/vs/workbench/contrib/ai/node/providers/openaiEmbedding.ts` | text-embedding-3-small |
| 本地 Embedding 实现 | 新增 `src/vs/workbench/contrib/ai/node/providers/localEmbedding.ts` | 本地模型 (如 ONNX) |
| 代码分块器 | 新增 `src/vs/workbench/contrib/ai/common/codeChunker.ts` | 按函数/类/块切分 |
| 向量存储 | 新增 `src/vs/workbench/contrib/ai/node/vectorStore.ts` | 本地 SQLite + 向量索引 |
| 索引管理器 | 新增 `src/vs/workbench/contrib/ai/browser/indexing/indexManager.ts` | 增量索引、全量重建 |
| 文件监听与增量更新 | 新增 `src/vs/workbench/contrib/ai/browser/indexing/fileWatcher.ts` | 文件变更时更新索引 |
| 索引状态 UI | 新增 `src/vs/workbench/contrib/ai/browser/indexing/indexStatusWidget.ts` | 状态栏索引进度 |

**索引架构**:

```
Workspace Files
      │
      ▼
  Code Chunker ──→ 按函数/类/块切分
      │
      ▼
  Embedding Provider ──→ 生成向量
      │
      ▼
  Vector Store (SQLite) ──→ 存储向量 + 元数据
      │
      ▼
  Semantic Search ──→ 查询相关代码块
```

**利用现有基础设施**:
- `extensions/copilot/src/extension/tools/node/codebaseTool.tsx` — 已有代码库搜索工具
- `extensions/copilot/src/extension/tools/node/githubRepoSemanticSearchTool.tsx` — 语义搜索参考
- `extensions/copilot/src/platform/chunking/common/chunk.ts` — 已有代码分块逻辑
- `extensions/copilot/src/extension/tools/node/findFilesTool.tsx` — 文件查找
- `extensions/copilot/src/extension/tools/node/findTextInFilesTool.tsx` — 文本搜索

#### 3.2 上下文构建引擎

| 任务 | 涉及文件 | 说明 |
|------|----------|------|
| 上下文引擎核心 | 新增 `src/vs/workbench/contrib/ai/common/contextEngine.ts` | 统一上下文构建入口 |
| 语义检索 Provider | 新增 `src/vs/workbench/contrib/ai/browser/contextProviders/semanticContext.ts` | 向量检索相关代码 |
| 上下文优先级排序 | 新增 `src/vs/workbench/contrib/ai/common/contextOptimizer.ts` | Token 预算分配 |
| 上下文 Token 计数 | `extensions/copilot/src/util/common/tokenizer.ts` | 复用现有 tokenizer |
| 自动上下文注入 | `src/vs/workbench/contrib/ai/browser/contextProviders/` | Chat 时自动注入相关文件 |

#### 3.3 @引用系统增强

| 任务 | 涉及文件 | 说明 |
|------|----------|------|
| @文件 引用 | `src/vs/workbench/contrib/chat/browser/attachments/chatDynamicVariables.ts` | 利用现有附件系统 |
| @符号 引用 | 新增 `src/vs/workbench/contrib/ai/browser/contextProviders/symbolContext.ts` | 引用函数/类定义 |
| @文件夹 引用 | 新增 `src/vs/workbench/contrib/ai/browser/contextProviders/folderContext.ts` | 引用整个目录 |
| @Git 引用 | 新增 `src/vs/workbench/contrib/ai/browser/contextProviders/gitContext.ts` | 引用 Git diff/commit |
| @Web 引用 | 新增 `src/vs/workbench/contrib/ai/browser/contextProviders/webContext.ts` | 搜索网络内容 |
| 引用补全 | `src/vs/workbench/contrib/chat/browser/attachments/chatAttachmentWidgetRegistry.ts` | 输入 @ 时弹出补全 |

**阶段 3 验收标准**:
- [ ] 打开项目时可自动建立语义索引
- [ ] 文件修改时增量更新索引
- [ ] Chat 中输入 @ 可引用文件、符号、文件夹
- [ ] AI 对话时自动注入语义相关的代码上下文
- [ ] 索引状态在状态栏可见
- [ ] 支持手动重建索引

---

### 阶段 4：Agent 模式

**目标**: AI 可以自主完成任务（读取文件、修改代码、运行命令）

#### 4.1 Agent 核心系统

| 任务 | 涉及文件 | 说明 |
|------|----------|------|
| Agent 核心接口 | 新增 `src/vs/workbench/contrib/ai/browser/agent/agentService.ts` | Agent 生命周期管理 |
| Agent 会话管理 | `src/vs/workbench/contrib/chat/browser/agentSessions/agentSessionsService.ts` | 利用现有会话系统 |
| Agent Host 集成 | `src/vs/sessions/contrib/providers/agentHost/` | 利用现有 AgentHost |
| 任务规划 | 新增 `src/vs/workbench/contrib/ai/browser/agent/taskPlanner.ts` | AI 拆解任务步骤 |
| 执行循环 | 新增 `src/vs/workbench/contrib/ai/browser/agent/agentLoop.ts` | 思考→行动→观察循环 |
| 权限审批系统 | `src/vs/workbench/contrib/chat/browser/agentSessions/agentSessionApprovalModel.ts` | 利用现有审批模型 |
| Agent 状态展示 | `src/vs/workbench/contrib/chat/browser/agentSessions/agentSessionsViewer.ts` | 利用现有查看器 |

**Agent 执行循环**:

```
用户指令
    │
    ▼
┌─────────────┐
│  Task Planner │ ──→ 拆解为子任务
└─────────────┘
    │
    ▼
┌─────────────────────────────────┐
│        Agent Loop               │
│  ┌─────────────────────────┐    │
│  │  Think (LLM 推理)       │    │
│  └─────────────────────────┘    │
│  ┌─────────────────────────┐    │
│  │  Act (调用工具)          │    │ ←── 用户审批
│  └─────────────────────────┘    │
│  ┌─────────────────────────┐    │
│  │  Observe (观察结果)      │    │
│  └─────────────────────────┘    │
│  ┌─────────────────────────┐    │
│  │  Done? ── No → Think    │    │
│  └─────────────────────────┘    │
└─────────────────────────────────┘
    │
    ▼
  任务完成 / 交付 diff
```

#### 4.2 工具调用系统

| 任务 | 涉及文件 | 说明 |
|------|----------|------|
| 工具注册中心 | `src/vs/workbench/contrib/chat/browser/tools/languageModelToolsService.ts` | 利用现有工具服务 |
| 文件读取工具 | `extensions/copilot/src/extension/tools/node/readFileTool.tsx` | 复用现有工具 |
| 文件编辑工具 | `extensions/copilot/src/extension/tools/node/insertEditTool.tsx` | 复用现有工具 |
| 文件搜索工具 | `extensions/copilot/src/extension/tools/node/findFilesTool.tsx` | 复用现有工具 |
| 文本搜索工具 | `extensions/copilot/src/extension/tools/node/findTextInFilesTool.tsx` | 复用现有工具 |
| 终端执行工具 | `extensions/copilot/src/extension/tools/node/vscodeCmdTool.tsx` | 复用现有工具 |
| Git 操作工具 | `extensions/copilot/src/extension/tools/node/scmChangesTool.ts` | 复用现有工具 |
| 语义搜索工具 | 新增 `src/vs/workbench/contrib/ai/browser/agent/tools/semanticSearchTool.ts` | 阶段3 的语义检索 |
| 错误诊断工具 | `extensions/copilot/src/extension/tools/node/getErrorsTool.tsx` | 复用现有工具 |
| 目录列表工具 | `extensions/copilot/src/extension/tools/node/listDirTool.tsx` | 复用现有工具 |
| 创建文件工具 | `extensions/copilot/src/extension/tools/node/createFileTool.tsx` | 复用现有工具 |
| Todo 管理工具 | `extensions/copilot/src/extension/tools/node/manageTodoListTool.tsx` | 复用现有工具 |

**利用现有基础设施**:
- `extensions/copilot/src/extension/tools/node/allTools.ts` — 已注册 40+ 工具
- `extensions/copilot/src/extension/tools/node/toolUtils.tsx` — 工具工具函数
- `src/vs/workbench/contrib/chat/browser/tools/` — 工具确认与风险评估服务

#### 4.3 权限与安全系统

| 任务 | 涉及文件 | 说明 |
|------|----------|------|
| 工具权限配置 | 新增 `src/vs/workbench/contrib/ai/browser/agent/permissionConfig.ts` | 每个工具的权限级别 |
| 自动批准规则 | 新增 `src/vs/workbench/contrib/ai/browser/agent/autoApproveRules.ts` | 安全操作自动批准 |
| 敏感操作审批 | `src/vs/workbench/contrib/chat/browser/agentSessions/agentSessionApprovalModel.ts` | 利用现有审批模型 |
| 终端命令审查 | 新增 `src/vs/workbench/contrib/ai/browser/agent/terminalCommandReview.ts` | 危险命令检测 |
| 文件写入保护 | 新增 `src/vs/workbench/contrib/ai/browser/agent/fileWriteGuard.ts` | 保护关键文件 |

**权限级别**:

| 级别 | 工具示例 | 行为 |
|------|----------|------|
| Always Allow | readFile, listDir, findFiles | 自动执行 |
| Ask First | insertEdit, createFile, applyPatch | 每次询问 |
| Require Approval | vscodeCmd (终端), scmChanges | 必须用户确认 |
| Blocked | 删除文件、rm -rf | 禁止执行 |

#### 4.4 Agent UI

| 任务 | 涉及文件 | 说明 |
|------|----------|------|
| Agent 模式切换 | `src/vs/sessions/contrib/providers/agentHost/browser/agentHostModePicker.ts` | 利用现有模式选择器 |
| 任务进度展示 | `src/vs/workbench/contrib/chat/browser/agentSessions/agentSessionsControl.ts` | 利用现有控制组件 |
| 工具调用日志 | `src/vs/workbench/contrib/chat/browser/agentSessions/agentSessionsViewer.ts` | 利用现有查看器 |
| 子任务展示 | `src/vs/workbench/contrib/chat/browser/agentSessions/agentSessionsModel.ts` | 利用现有模型 |
| Diff 交付 | `src/vs/sessions/contrib/changes/browser/sessionChangesEditor.ts` | 利用现有变更编辑器 |
| Agent Chat 输入 | `src/vs/sessions/contrib/chat/browser/sessionChatInputToolbar.ts` | 利用现有输入工具栏 |

**阶段 4 验收标准**:
- [ ] 可以切换到 Agent 模式
- [ ] AI 可以自主读取文件、搜索代码
- [ ] AI 可以修改代码并展示 diff
- [ ] AI 可以运行终端命令（需用户审批）
- [ ] 敏感操作需要用户确认
- [ ] Agent 执行过程可视化展示
- [ ] 可以中途取消 Agent 执行
- [ ] 完成后可以审查所有变更

---

## 5. 里程碑与交付物

| 里程碑 | 交付物 | 对应阶段 |
|--------|--------|----------|
| M1: 品牌定制完成 | 新品牌应用，可独立运行 | 阶段 1.1 |
| M2: LLM 接入可用 | 支持 OpenAI/Claude/Ollama 对话 | 阶段 1.2-1.3 |
| M3: Chat 侧边栏 MVP | 完整的 AI 对话体验 | 阶段 1.4-1.5 |
| M4: Tab 补全可用 | 实时代码补全 | 阶段 2.1 |
| M5: Cmd+K 内联编辑 | 选中代码 → AI 修改 → diff | 阶段 2.2 |
| M6: 多文件 Diff 审查 | AI 修改后逐文件审查 | 阶段 2.3 |
| M7: 语义索引系统 | 全项目代码索引 | 阶段 3.1 |
| M8: 上下文引擎 | 自动注入相关上下文 | 阶段 3.2-3.3 |
| M9: Agent MVP | AI 自主完成简单任务 | 阶段 4.1-4.2 |
| M10: Agent 权限系统 | 安全的 Agent 执行 | 阶段 4.3-4.4 |
| M11: 完整产品发布 | 所有功能集成可用 | 全部 |

---

## 6. 技术风险与应对

### 6.1 上游同步风险

**风险**: Fork 后难以同步 VS Code 上游更新

**应对**:
- 添加 upstream remote，定期 rebase
- AI 功能集中在 `src/vs/workbench/contrib/ai/` 目录，减少对核心代码的修改
- 品牌定制通过 `product.json` 配置，不修改核心逻辑
- 修改核心文件时使用最小化 patch，并记录修改点

### 6.2 LLM API 兼容性

**风险**: 不同 LLM Provider 的 API 差异较大

**应对**:
- 设计统一的 Provider 接口，屏蔽差异
- 使用 OpenAI 兼容格式作为通用 fallback
- 流式响应统一转换为内部 chunk 格式
- 对每个 Provider 编写独立的适配测试

### 6.3 性能风险

**风险**: 语义索引和补全可能影响编辑器性能

**应对**:
- 索引在后台 Worker 线程执行，不阻塞 UI
- 补全请求添加去抖和取消机制
- 向量检索使用近似最近邻（ANN）算法
- 大文件分块索引，支持增量更新
- 补全结果缓存，避免重复请求

### 6.4 Token 成本控制

**风险**: 频繁的 LLM 调用导致高昂的 API 费用

**应对**:
- 上下文引擎智能裁剪，只发送必要内容
- 补全使用较小模型（如 GPT-4o-mini）
- 对话使用大模型（如 GPT-4o）
- 实现 Token 使用量统计和预算限制
- 支持本地模型（Ollama）作为零成本替代

### 6.5 安全风险

**风险**: Agent 模式下 AI 可能执行危险操作

**应对**:
- 分级权限系统，敏感操作必须用户确认
- 终端命令黑名单（rm -rf, format 等）
- 文件写入保护（.env, credentials 等）
- Git 操作防误删（禁止 force push）
- Agent 操作全程日志记录

---

## 7. 开发规范

### 7.1 代码组织

- 所有 AI 功能代码放在 `src/vs/workbench/contrib/ai/` 下
- 遵循 VS Code 的分层架构：`browser/` / `common/` / `node/`
- 新增服务通过 `createDecorator` 注册到 DI 容器
- 使用 VS Code 的 `Disposable` 模式管理生命周期

### 7.2 现有代码修改原则

- 优先通过新增文件扩展功能，减少对现有文件的修改
- 必须修改现有文件时，添加 `// [AI Editor]` 注释标记
- 不删除现有功能，通过配置开关控制启用/禁用
- 保持与 VS Code 编码风格一致（参见 `.github/copilot-instructions.md`）

### 7.3 测试规范

- 每个新增模块编写单元测试
- AI 工具测试参考 `extensions/copilot/test/` 的模式
- 使用 mock LLM Provider 进行集成测试
- 关键流程编写 e2e 测试

### 7.4 构建与发布

- 开发模式: `npm run watch` (监听编译)
- 类型检查: `npm run typecheck-client`
- Lint 检查: `npm run eslint`
- 打包构建: `npm run compile-build`
- 各平台打包参考 `build/gulpfile.vscode.ts`

---

> **文档版本**: 1.0
> **创建日期**: 2026-07-15
> **基于版本**: Code-OSS v1.130.0
