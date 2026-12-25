# RFC：3 分钟 Workbench 新手引导与飞书元助手（v0）

- **RFC 状态：** 已接受（待仓库 owner 拍板开放决策后合入实现 PR）
- **替代 / 关闭：** 无
- **交付成熟度：** Proposal
- **作者 / owner：** @JustinIanAI（LoopX Owner）
- **创建日期：** 2026-12-24
- **最近规范修订：** 2026-12-24
- **实现基线：** `JustinIanAI/loopx` `main @ a3a5c2f7cd`
- **相关契约：** `apps/workbench/AGENTS.md`、`docs/architecture/rfcs/steward-unified-entry-v0.zh-CN.md`、`docs/architecture/rfcs/goal-channel-collaboration-v0.zh-CN.md`、`docs/architecture/rfcs/anti-entropy-governance-v0.zh-CN.md`、`packages/loopx-lark/src/cli-runner.ts`、`packages/loopx-lark/src/bot-scopes.ts`、`apps/workbench/packages/daemon/src/feishu-chat.ts`、`apps/workbench/packages/daemon/src/personal.ts`、`apps/workbench/packages/daemon/src/personal-router.ts`
- **语言镜像：** [English](workbench-onboarding-feishu-meta-assistant-v0.md)
- **语言策略说明：** 仓库检查强制双语成对（`scripts/check_rfc_bilingual.py`、`examples/docs-governance-smoke.py` 与 `scripts/generate_rfc_status_index.py`）。本 RFC 将 `workbench-onboarding-feishu-meta-assistant-v0.md` 与 `workbench-onboarding-feishu-meta-assistant-v0.zh-CN.md` 作为同一 PR 中的成对变更交付。

> 语言说明：本文与[英文版](./workbench-onboarding-feishu-meta-assistant-v0.md)互为语义镜像；两者不一致属于缺陷。

## 文档地图与维护契约

- 第 1–10 节为持久规范设计、架构边界与验收契约。
- 第 11 节为规范性分阶段交付计划，包含准入/准出门禁与回滚路径。
- 第 12 节记录在实现 PR 合入前需由仓库 owner 拍板的开放决策节点（Open Decision Nodes）；推荐选项不构成批准。
- 附录 A–D 为非规范执行台账指引、决策记录、实证登记表及被否决方案。

---

## 1. 决策摘要

本 RFC 定义 **3 分钟 Workbench 新手引导与飞书元助手**（Loop `TVS8P12q4fI`）的端到端架构。核心目标是让新用户在 3 分钟内从空白 Workbench 安装走通至已验证可用的飞书元助手，并能直接通过飞书自助创建更多助手与 LoopX Goal，同时不引入平行 Agent 运行时、不弱化守护进程与 Token 安全边界。

1. **Daemon 驱动的新手引导状态机与 4 阶段向导**：在 Workbench Daemon SQLite 中通过 `store.hubSetting`（`apps/workbench/packages/daemon/src/store.ts`）持久化引导状态，暴露 `GET /api/onboarding/status` 与 `PATCH /api/onboarding/state`（`apps/workbench/packages/daemon/src/http.ts`），同时保持 `GET /api/health` 轻量且免鉴权。将 `OnboardingDialog.tsx` 升级为可恢复的 4 阶段向导（环境预检 → Agent 发现 → 飞书机器人配对与测试消息 → 首个元助手初始化），替换 `localStorage` 中的 `calli_onboard_dismissed`，并清理 `App.tsx` 中未使用的 `ExploreDialog` 导入。
2. **结构化飞书错误分类与可执行修复引导**：在 `LarkCliErrorKind` 与 `classifyLarkCliError`（`packages/loopx-lark/src/cli-runner.ts`）中新增 `scope_missing`、`invalid_credentials`、`network_error`（并在 `FeishuChat.runSetup` 中显式分类超时 `timeout`）；在 `FeishuChat.identity()` 中保留非“profile 尚未创建”类的真实错误原因；在 `FeishuChat.status()` 中暴露 `appId`；修复 `FeishuSettingsDialog.tsx` 使其检查 `POST /api/feishu/test` 返回的 `record.result` 并在缺少 `lark-cli` 时禁用/拦截 Create 操作；将 `recommendedBotScopeApplyUrl`（`packages/loopx-lark/src/bot-scopes.ts`）与 Core `/api/chat/lark/app-setups`（`loopx/chat/server.py`、`loopx/chat/lark_api.py`）接入 `LoopxLarkBridgeSettings.tsx`，并在 `fetchLarkBridgeOptions`（`apps/workbench/packages/web/src/loopx/lark-bridge.ts`）中呈现经校验的应用就绪状态。
3. **飞书默认路由至 `PersonalRouter` 与版本化元助手模板**：在飞书 setup/login 完成后自动从 `PersonalService.resolvedSettings()` 与 `defaultPersonalDirectory()` 回填空白的 `agent` 和 `cwd`，配置有效且无冲突时自动启用；在 `FeishuSettings` 中新增路由模式 `routingMode: 'assistant' | 'thread'`（默认 `'assistant'`）；将默认飞书文本与图片消息以 `personalOrigin: 'person'` 路由至 `PersonalRouter`，并通过 turn-binding 回调接入 `FeishuChat.onEvent`；在 `personal-router.ts` 的 `INTRO` 中加入版本化的 LoopX 元助手引导段（提升 `INSTRUCTIONS_VERSION`），同时保留 `/new`、`/list`、`/use` 用于显式编码线程，并新增 `/assistant` 切回元助手。
4. **基于 Workbench Personal Unix Socket 的受限元助手控制面**：引入一等公民助手档案实体（`AssistantProfile`），在单一 `FEISHU_PROFILE = 'loopx-workbench'` 机器人 profile 上实现多助手按会话/话题路由。通过 `LOOPX_WORKBENCH_TODO_SOCKET` 扩展 `loopx-context` 与 `PersonalService`，新增受限 `assistant` 与 `loop` 子命令，强制执行“两阶段预览 + owner 显式确认”（Loop 预览/应用路由至 `LoopxService.preview`/`apply`，会话绑定对接 Core Goal Channel API）。`sessionEnvironment()` 继续剥离 `LOOPX_WORKBENCH_TOKEN` 与 `LOOPX_WORKBENCH_HUB_TOKEN`。
5. **分层确定性验证套件与指标评分卡**：在现有测试运行器（`tsx --test`、Playwright E2E、`pytest tests/extensions/`）内零外网依赖地度量 `onboarding-time-to-first-feishu-reply <= 180s`、`first-attempt-feishu-setup-success-rate >= 95%`、`meta-assistant-bootstrap-success-rate >= 90%`，并先以 warn-only 模式在 CI 落地轻量 JSON 评分卡。
6. **保持不变的边界与本 RFC 暂不批准的事项**：
   - **飞书 Card 2.0 协同边界**：在活跃 PR `JustinIanAI/loopx#1`（上游 `#11574`）合入之前，本 RFC 对应的任何实现 PR **不得修改** `apps/workbench/packages/daemon/src/feishu-chat-cards.ts`、`apps/workbench/packages/daemon/src/vendor/agent-lark-ui/*`（由 `#1`/`#11574` 引入）或 `apps/workbench/packages/daemon/test/feishu-chat-cards.test.ts`。
   - **本阶段不为每个助手创建独立的飞书开放平台机器人应用**。
   - **本 PR 为纯文档 RFC**：不合入任何运行时代码变更；第 12 节的开放决策 OD-1 至 OD-4 需在实现 PR 合入前获得仓库 owner 明确拍板。

---

## 2. 问题与动机

当前从零搭建 LoopX Workbench 与可用飞书助手需要用户在多个设置面板之间手动摸索、猜测模糊的 CLI 报错、手工补全 Agent/工作目录，且无法在飞书内自助创建助手或绑定群聊 Goal。在 `main @ a3a5c2f7cd` 上已核实 5 项核心缺口阻塞了 3 分钟新手引导与飞书元助手自助闭环：

### 2.1 在 `main @ a3a5c2f7cd` 上核实的 5 项缺口

1. **碎片化的新手引导流程**：
   - `OnboardingDialog.tsx`（`apps/workbench/packages/web/src/components/OnboardingDialog.tsx`，L11、L47）仅为两步式本地 Agent 发现弹窗（`'ask' | 'results'`）。
   - `App.tsx`（`apps/workbench/packages/web/src/App.tsx`，L1717、L3787、L3792）仅在浏览器 `localStorage` 中持久化 `calli_onboard_dismissed`（无法跨设备/会话恢复，Daemon 无感知），且残留未使用的 `ExploreDialog` 导入（L125）。
   - `GET /api/health`（`apps/workbench/packages/daemon/src/http.ts`，L504）仅返回 `{ ok: true, version }`，缺少环境预检能力。
   - `FeishuIntegrationsSettings.tsx`（`apps/workbench/packages/web/src/components/FeishuIntegrationsSettings.tsx`，L12–14、L50–94）将飞书配置拆散为 3 个缺乏串联指引的区块（`LoopxLarkBridgeSettings`、`FeishuSettingsDialog`、`assistant/lark`）。

2. **飞书配置报错不透明且修复能力未接入**：
   - `classifyLarkCliError`（`packages/loopx-lark/src/cli-runner.ts`，L285–328）与 `FeishuChat.runSetup`（`apps/workbench/packages/daemon/src/feishu-chat.ts`，L784–820）将缺少机器人权限、凭据无效、网络故障与超时全部折叠为笼统的 `cli_failed`。
   - `FeishuChat.identity()`（`apps/workbench/packages/daemon/src/feishu-chat.ts`，L713–729）将 `cli_failed` 静默吞掉为 `reason: null`（L727），且 `FeishuChat.status()`（L739–764）未向前端暴露 `appId`。
   - `FeishuSettingsDialog.tsx`（`apps/workbench/packages/web/src/components/FeishuSettingsDialog.tsx`，L222、L226）忽略 `POST /api/feishu/test` 返回的 `record.result`（即便发送失败仍置 `tested = true` 并显示已发送），且在缺少 `lark-cli` 时仍保持 Create 按钮可点击（`SetupPane`，L46、L58）。
   - 已有修复能力在 Workbench UI 中零调用：`recommendedBotScopeApplyUrl`（`packages/loopx-lark/src/bot-scopes.ts`，L49）与 Core `/api/chat/lark/app-setups`（路由在 `loopx/chat/server.py` L157/L1424/L1550，处理逻辑在 `loopx/chat/lark_api.py` L443/L595–618）在 `apps/workbench/packages/web/src/` 中均无调用方。
   - `fetchLarkBridgeOptions`（`apps/workbench/packages/web/src/loopx/lark-bridge.ts`，L842–847）固定传 `verify=false` 调用 `/api/chat/lark/apps?verify=false`，掩盖了无效应用凭据直至运行时失败。

3. **缺少默认飞书元助手**：
   - `FeishuSettings` 默认值（`apps/workbench/packages/daemon/src/feishu-chat.ts`，L59、L85）在 `runSetup` 绑定 `owner`（L811–812）后仍将 `agent`、`cwd`、`enabled` 留空。
   - `FeishuChat.receive()`（`apps/workbench/packages/daemon/src/feishu-chat.ts`，L1518）默认拉起裸编码线程，与 `PersonalRouter`（`apps/workbench/packages/daemon/src/personal-router.ts`，L92）完全解耦。
   - `PersonalService.requireAssistant()`（`apps/workbench/packages/daemon/src/personal.ts`，L832–834）对非 router 线程一律返回 HTTP 403（`only available to the assistant`），导致飞书拉起的线程无法访问个人助手能力。

4. **无法从飞书自助创建助手或 Loop**：
   - `sessionEnvironment()`（`apps/workbench/packages/daemon/src/adapters/types.ts`，L655–688）刻意从 Agent 子进程环境中剥离 `LOOPX_WORKBENCH_TOKEN` 与 `LOOPX_WORKBENCH_HUB_TOKEN`（必须保留的安全不变量）。
   - `loopx-context`（`apps/workbench/packages/daemon/bin/loopx-context`，L18–85）包含 `todo`、`threads`、`wish`、`quiet`、`review`、`profile`、`settings`、`signals`、`dispatch`、`plan`、`prep` 与 `session`，但缺少 `assistant`、`loop` 与会话绑定子命令。
   - `FeishuChat` 在 `FEISHU_PROFILE = 'loopx-workbench'` 下硬编码单一 `{ agent, cwd, owner }` 配置（`apps/workbench/packages/daemon/src/feishu-chat.ts`，L82、L85）。
   - Core 管家 `/delegate`（`loopx/extensions/lark/private_conversations.py`，L87、L450）要求在单个预绑定 `project_ref` 上使用严格斜杠语法（`/delegate --tokens N ...`），且无法绑定群聊（`loopx goal-channel` 仅支持 CLI）。

5. **缺少自动化验证套件**：
   - 尚无确定性测试或基准覆盖 3 项核心指标（`onboarding-time-to-first-feishu-reply`、`first-attempt-feishu-setup-success-rate`、`meta-assistant-bootstrap-success-rate`）。
   - `onboarding-discover.spec.mjs`（`apps/workbench/packages/e2e/test/onboarding-discover.spec.mjs`，L29、L161）仅覆盖两步式本地 Agent 发现弹窗。
   - `feishu-notify-settings.spec.mjs`（`apps/workbench/packages/e2e/test/feishu-notify-settings.spec.mjs`，L39–112）依赖预置的管家绑定，未验证空白态飞书配对、错误修复或元助手引导闭环。

### 不变量（Invariants）

1. **子进程零 Token 泄露**：`sessionEnvironment()` 必须持续剥离 `LOOPX_WORKBENCH_TOKEN` 与 `LOOPX_WORKBENCH_HUB_TOKEN`。元助手控制面变更仅通过受限 Unix Socket（`LOOPX_WORKBENCH_TODO_SOCKET`）加会话密钥鉴权完成。
2. **Owner 人工轮次权限围栏**：仅已注册的元助手（`this.router.status().threadId === owner`）在活跃的人工发起 owner 轮次（`personalOrigin: 'person'`）内可调用控制面变更命令（`assistant`、`loop`、会话绑定）。非 owner、外部信号或 worker 轮次必须 fail-closed 返回 HTTP 403。
3. **两阶段预览 + 显式确认**：从飞书发起的助手、Loop 或飞书会话绑定变更，必须先展示可读预览并获得 owner 显式确认后方可执行副作用。
4. **健康检查保持快速免鉴权**：`GET /api/health` 保持返回 `{ ok: true, version }`，不做外部探测或重 I/O；全部预检聚合归口至 `GET /api/onboarding/status`。
5. **单机器人 Profile、零平行运行时**：多助手路由运行在既有 `FEISHU_PROFILE = 'loopx-workbench'` 与 `PersonalRouter` 之上，不引入第二套 Agent 守护进程或平行 Python 决策权威。
6. **UI 与国际化纪律**：Workbench 前端变更严格遵守 `apps/workbench/AGENTS.md`（不用原生浏览器控件，复用 `Dialog`/`Popover`/`icons.tsx` 与 `styles.css` 变量；禁止硬编码文案，同步补齐 `zh.ts`/`en.ts`/`ja.ts`；受限但仍可点击弹说明的控件不设 `disabled`）。
7. **确定性、零外网 CI 验证**：所有自动化测试基于假 Lark CLI 夹具与 Mock Core HTTP 服务确定性执行，禁止在 CI 中发起真实飞书 API 请求。

---

## 3. 范围与非目标

### 范围内（In scope）

- Daemon 驱动的新手引导状态机（`GET /api/onboarding/status`、`PATCH /api/onboarding/state`、`store.hubSetting`）与 4 阶段可恢复向导 `OnboardingDialog.tsx`。
- `@loopx/lark`（`packages/loopx-lark/src/cli-runner.ts`）结构化错误分类、Daemon setup/status 错误保留（`feishu-chat.ts`）、前端测试结果校验与 Create 守卫（`FeishuSettingsDialog.tsx`、`feishu.ts`、i18n）、`recommendedBotScopeApplyUrl` 与 Core `/api/chat/lark/app-setups` 接线及应用就绪校验（`LoopxLarkBridgeSettings.tsx`、`lark-bridge.ts`）。
- 飞书配对后的 `FeishuSettings` 自动回填、`routingMode: 'assistant' | 'thread'` 路由至 `PersonalRouter`、`FeishuChat.onEvent` 回调绑定、版本化元助手 `INTRO` 模板（提升 `INSTRUCTIONS_VERSION`）与 `/assistant` 命令。
- 一等公民 `AssistantProfile` 注册表、单 `FEISHU_PROFILE = 'loopx-workbench'` 多助手按会话/话题路由、基于 `LOOPX_WORKBENCH_TODO_SOCKET` 的 `loopx-context` `assistant`/`loop` 子命令，以及对接 `LoopxService.preview`/`apply` 与 Core Goal Channel API 的两阶段预览确认流。
- 分层确定性验证套件（`tsx --test`、Playwright E2E、`pytest tests/extensions/`）与轻量 JSON 指标评分卡脚本（CI 初期 warn-only）。

### 非目标（Non-goals）

- **为每个助手单独创建飞书开放平台机器人应用**：本阶段多助手通过单一 `loopx-workbench` 机器人 profile 按会话/话题路由；一助手一独立开放平台 App 明确不在本阶段范围内。
- **替代 Core `control_plane/` 或管家权威**：Loop 创建与 Goal Channel 绑定委托给既有 `LoopxService.preview`/`apply` 与 Core Goal Channel API；Workbench 不成为第二套 Goal 权威。
- **引入新测试框架或真实飞书 CI 依赖**：所有测试复用现有运行器与确定性夹具。
- **交互式卡片 Card 2.0 协议或渲染器改动**：受下方 Card 2.0 协同边界严格排除。

### 与活跃飞书 Card 2.0 PR（`JustinIanAI/loopx#1` / 上游 `#11574`）的协同边界

活跃的飞书 Card 2.0 PR `JustinIanAI/loopx#1`（上游 `#11574`）负责交互式卡片渲染与 vendor UI 组件。为避免合入冲突与职责分裂，在 `JustinIanAI/loopx#1` / 上游 `#11574` 合入之前，**本 RFC 对应的任何实现 PR 均不得修改以下文件**：

- `apps/workbench/packages/daemon/src/feishu-chat-cards.ts`
- `apps/workbench/packages/daemon/src/vendor/agent-lark-ui/*` *（由 `#1` / `#11574` 引入；当前 `main @ a3a5c2f7cd` 尚未存在）*
- `apps/workbench/packages/daemon/test/feishu-chat-cards.test.ts`

第 3 阶段的确认交互复用既有飞书文本/审批回复流，待 `#1` / `#11574` 合入后再按需升级为 Card 2.0 交互按钮。

---

## 4. 当前系统契约

基于 `JustinIanAI/loopx` `main @ a3a5c2f7cd` 核实：

| 组件 | 权威路径 | `main @ a3a5c2f7cd` 当前行为 | 已核实缺口 |
| --- | --- | --- | --- |
| 健康检查与 HTTP API | `apps/workbench/packages/daemon/src/http.ts`（L504、L966） | `GET /api/health` 返回 `{ ok: true, version }`；`POST /api/feishu/test` 返回 HTTP 202 及发送记录 | 缺少 `/api/onboarding/status` 与 `/api/onboarding/state`；无环境预检聚合 |
| Hub 持久化 | `apps/workbench/packages/daemon/src/store.ts`（L1082） | SQLite 内 `hubSetting<T>(key, fallback)` / `saveHubSetting` | 新手引导状态未持久化到 Daemon，仅依赖浏览器 `localStorage` |
| 新手引导 UI | `apps/workbench/packages/web/src/components/OnboardingDialog.tsx`（L11、L47）、`App.tsx`（L105、L125、L1717、L3787） | 两步式 `'ask' \| 'results'` 本地 Agent 发现；`localStorage` 存 `calli_onboard_dismissed`；残留未使用 `ExploreDialog` 导入 | 缺少环境预检、飞书配对与首个助手引导；不可跨会话恢复 |
| 飞书设置 UI | `FeishuIntegrationsSettings.tsx`（L12–94）、`FeishuSettingsDialog.tsx`（L43–59、L222–226）、`feishu.ts`（L27–57） | 3 个分散区块；`!status.cli` 时 `SetupPane` 仍保持 Create 可用；`testFeishu()` 不检查 `record.result` 即标记 `tested = true` | 测试发送失败仍误报已发送；多区块无引导；缺少结构化错误文案 |
| 共享 Lark CLI | `packages/loopx-lark/src/cli-runner.ts`（L285–328）、`bot-scopes.ts`（L49） | 8 种 `LarkCliErrorKind`；已导出 `recommendedBotScopeApplyUrl` | 缺少 `scope_missing`、`invalid_credentials`、`network_error`；`recommendedBotScopeApplyUrl` 在 Workbench UI 零调用 |
| Core Lark 配置 API | `loopx/chat/server.py`（L157、L1424、L1550）、`loopx/chat/lark_api.py`（L443、L595–618）、`web/src/loopx/lark-bridge.ts`（L842–847） | Core 暴露 `/api/chat/lark/app-setups`（`POST`/`GET`/`DELETE`）；`fetchLarkBridgeOptions` 传 `verify=false` | Workbench UI 零调用 `/api/chat/lark/app-setups`；`verify=false` 掩盖凭据异常 |
| Daemon 飞书聊天 | `apps/workbench/packages/daemon/src/feishu-chat.ts`（L59–85、L713–820、L1518、L1804） | `FEISHU_PROFILE = 'loopx-workbench'`；默认 `agent`/`cwd`/`enabled` 为空；`identity()` 吞掉 `cli_failed`；`runSetup` 非零退出/超时均报 `cli_failed`；`receive()` 拉起裸编码线程 | 配对后配置未回填；错误被折叠；`status()` 缺 `appId`；与 `PersonalRouter` 解耦 |
| 个人助手与路由 | `apps/workbench/packages/daemon/src/personal.ts`（L35、L127、L439、L832）、`personal-router.ts`（L12、L28、L92、L204） | `PersonalRouter`（`INSTRUCTIONS_VERSION = 2`、`INTRO`）；`PersonalService` 走 `LOOPX_WORKBENCH_TODO_SOCKET`；`requireAssistant()` 对非 router 线程返 403 | 未接入飞书默认路由；无元助手引导模板；无 `assistant`/`loop` 控制面命令 |
| 子进程环境与 CLI | `apps/workbench/packages/daemon/src/adapters/types.ts`（L655–688）、`daemon/bin/loopx-context`（L18–85） | `sessionEnvironment()` 剥离 `LOOPX_WORKBENCH_TOKEN` 与 `LOOPX_WORKBENCH_HUB_TOKEN`；`loopx-context` 支持 todo/threads/session/team/ask | `loopx-context` 缺少 `assistant` 与 `loop` 子命令；无助手注册表 |
| Loop 与 Goal Channel | `daemon/src/adapters/loopx/service.ts`（L703、L785）、`loopx/extensions/lark/private_conversations.py`（L87）、`goal_channel_setup.py` | `LoopxService.preview`/`apply`；管家 `/delegate --tokens N ...`；仅 CLI 的 `loopx goal-channel` | 刚性斜杠语法绑定单一 `project_ref`；无法在飞书中绑定群聊 |
| E2E 与验证 | `e2e/test/onboarding-discover.spec.mjs`、`e2e/test/feishu-notify-settings.spec.mjs` | 本地 Agent 发现 E2E；预置管家通知设置 E2E | 缺少新手引导耗时、飞书错误矩阵与元助手初始化验证 |

---

## 5. 提议架构

### 5.1 Daemon 驱动的新手引导状态机与 4 阶段向导

#### Daemon API 与持久化
- **保持 `GET /api/health` 不变**（`{ ok: true, version }`，快速且免鉴权）。
- **新增 `GET /api/onboarding/status`**（`apps/workbench/packages/daemon/src/http.ts`）：聚合实时环境预检与持久化进度，返回类型化 JSON 快照：
  - `state`：经 `store.hubSetting<OnboardingState>('onboarding', defaultState)` 持久化（`status: 'not_started' | 'in_progress' | 'completed' | 'dismissed'`、`currentStage: 1 | 2 | 3 | 4`、`skippedStages: number[]`、`startedAt`、`completedAt`、`updatedAt`）。
  - `preflight`：实时探测 `node`（版本校验）、`core`（LoopX Core 连通性）、`larkCli`（可执行文件与版本）、`agents`（已连接 `AgentInstance` 数量与就绪态）、`feishu`（`configured`、`botReady`、`appId`、`ownerBound`、`enabled`、`reason`）与 `personalAssistant`（`agent`、`directory`、`routerReady`）。
- **新增 `PATCH /api/onboarding/state`**（`http.ts`）：校验合法状态迁移（推进阶段、跳过阶段、暂停/关闭、重置/重新打开）并通过 `store.saveHubSetting('onboarding', next)` 持久化。

#### 4 阶段可恢复向导（`OnboardingDialog.tsx`）
将 `apps/workbench/packages/web/src/components/OnboardingDialog.tsx` 从 `'ask' | 'results'` 升级为由 `/api/onboarding/status` 驱动的 4 阶段向导：
1. **阶段 1 — 环境预检**：展示 Node.js、LoopX Core 连通性与 `lark-cli` 安装状态，提供内联修复指引与一键复检。
2. **阶段 2 — Agent 发现**：保留现有本地编码 Agent 发现与选择流程，持久化默认 Agent。
3. **阶段 3 — 飞书机器人配对与测试消息**：内嵌统一飞书配对流（创建/扫码登录、owner 绑定、权限不足时一键跳权），并校验真实测试消息回执（`record.result === 'sent'`）。
4. **阶段 4 — 首个元助手初始化**：确认自动回填的元助手配置（`agent`、`cwd`、`routingMode`），引导发送/验证首条飞书元助手回复后标记引导完成。

- 在 `App.tsx` 中用 `GET /api/onboarding/status` 与 `PATCH /api/onboarding/state` 替换 `localStorage` `calli_onboard_dismissed`（对老浏览器已存在的 `calli_onboard_dismissed === '1'` 做一次性只读兼容迁移）。
- 支持随时跳过、暂停以及从设置页重新打开向导。
- 删除 `App.tsx`（L125）中未使用的 `ExploreDialog` 导入。
- 遵守 `apps/workbench/AGENTS.md`：复用 `Dialog`/`Popover`/`icons.tsx`/CSS 变量，并同步更新 `zh.ts`、`en.ts`、`ja.ts` 国际化词条。

### 5.2 结构化飞书错误分类与可执行修复引导

#### `@loopx/lark`（`packages/loopx-lark/src/cli-runner.ts`）
- 在 `LarkCliErrorKind` 中新增 3 类结构化错误：
  - `'scope_missing'`（飞书权限/scope 缺失错误码或缺少 `im:message` / 事件订阅权限），
  - `'invalid_credentials'`（`app_id`/`app_secret` 无效、应用令牌失效或被吊销），
  - `'network_error'`（`ENOTFOUND`、`ECONNREFUSED`、`ECONNRESET`、`ETIMEDOUT`、TLS/代理异常）。
- 更新 `classifyLarkCliError(error, stdout, stderr)`，在兜底返回 `'cli_failed'` 前按确定性规则匹配上述类别。

#### Workbench Daemon（`apps/workbench/packages/daemon/src/feishu-chat.ts`）
- 在 `FeishuChat.runSetup(kind)` 中显式记录超时标记（`timedOut = true`），超时终止子进程时上报 `reason: 'timeout'` 而非 `'cli_failed'`；非零退出时对捕获的 `stdout`/`stderr` 调用 `classifyLarkCliError`，透传 `scope_missing`、`invalid_credentials`、`network_error`。
- 在 `FeishuChat.identity()` 中区分“profile 尚未初始化”（`reason: null`）与真实 CLI/鉴权/网络/权限异常，保留结构化错误原因而非将 `cli_failed` 抹为 `null`。
- 在 `FeishuChat.status()` 返回体中增加 `appId: id.appId`，供前端构造一键权限申请链接。

#### Workbench Web UI（`FeishuSettingsDialog.tsx`、`feishu.ts`、`LoopxLarkBridgeSettings.tsx`、`lark-bridge.ts`）
- **修复 `FeishuSettingsDialog.tsx`**：
  - 检查 `POST /api/feishu/test` 返回记录的 `result`：仅当 `record.result === 'sent'` 时显示 `feishu.testSent`；否则展示内联错误提示与 `feishuReason(record.reason)` 修复引导。
  - 当 `!status.cli` 时在 `SetupPane` 中拦截 Create 触发（按 `apps/workbench/AGENTS.md` 使用合法 ARIA 属性与安装说明，避免触发 `409 lark-cli is not installed` 报错）。
  - 当 `reason === 'scope_missing'` 且 `status.appId` 非空时，使用 `recommendedBotScopeApplyUrl`（`packages/loopx-lark/src/bot-scopes.ts`）渲染一键申请权限链接。
- **更新 `apps/workbench/packages/web/src/feishu.ts` 与 `zh.ts` / `en.ts` / `ja.ts`**：完整映射 `scope_missing`、`invalid_credentials`、`network_error`、`auth_unavailable` 至清晰可操作的多语言提示。
- **在 `LoopxLarkBridgeSettings.tsx` 中接入 Core `/api/chat/lark/app-setups`**：在 `apps/workbench/packages/web/src/loopx/lark-bridge.ts` 中新增 `POST`/`GET`/`DELETE /api/chat/lark/app-setups` 客户端封装（对接 `loopx/chat/server.py` 与 `loopx/chat/lark_api.py`），支持在 Workbench 内发起、轮询与取消 Core Lark 应用初始化。
- **在 `fetchLarkBridgeOptions` 中呈现经校验的应用就绪态**：支持按需或非阻塞 `verify=true` 校验，使无效凭据与未就绪机器人在 `LoopxLarkBridgeSettings.tsx` 中可见，而非被 `verify=false` 掩盖。

### 5.3 飞书默认路由至 `PersonalRouter` 与版本化元助手模板

- **配对后自动回填**：在 `FeishuChat.runSetup` 完成 `create`/`login` 后（L808–815），若 `settings.agent` 或 `settings.cwd` 为空，自动从 `PersonalService.resolvedSettings()` 与 `defaultPersonalDirectory()` 回填；当 `owner`、`agent`、`cwd` 均有效且无 `botConflict` 时，自动置 `enabled: true` 并触发 `configure()`。
- **`FeishuSettings` 新增路由模式**：扩展 `routingMode?: 'assistant' | 'thread'`（新配对默认 `'assistant'`；已有配置用户的升级默认值见开放决策 OD-1）。
- **默认 `PersonalRouter` 轮次路由**：
  - 当 `routingMode === 'assistant'` 时，`FeishuChat.receive()` 将入站文本与图片消息（除显式斜杠命令外）以 `personalOrigin: 'person'` 路由至 `PersonalRouter`，并注册 turn-binding 回调至 `FeishuChat.onEvent`，确保回复准确投递回原飞书会话。
  - 保留 `/new`、`/list`、`/use` 用于显式独立编码线程，并新增 `/assistant` 命令将当前飞书会话切回元助手（`PersonalRouter`）。
- **版本化元助手模板**：
  - 在 `apps/workbench/packages/daemon/src/personal-router.ts` 的 `INTRO` 中新增精简、版本化的 LoopX 元助手引导段（将 `INSTRUCTIONS_VERSION` 从 `2` 升至 `3`），指导元助手帮助新用户了解可用 Agent/工作目录，并通过受限 `loopx-context` 命令执行预览 + 确认流。

### 5.4 基于 Workbench Personal Unix Socket 的受限元助手控制面

#### 一等公民助手档案实体
在 Workbench Daemon SQLite（`store.ts`）中引入持久化助手档案注册表：

```ts
export interface AssistantProfile {
  id: string;                 // 稳定 slug / UUID
  displayName: string;        // 人类可读的助手名称
  instructions: string;       // 受限系统指令 / 角色设定
  agentId: string;            // 底层 AgentInstance id
  defaultCwd: string;         // 默认工作目录（须在允许根目录内）
  feishuBinding?: {
    chatId: string;           // 飞书 chat_id（单聊或群聊）
    threadRootId?: string;    // 可选话题/根消息 root_id
  } | null;
  createdAt: string;
  updatedAt: string;
}
```

- **单机器人 Profile 多助手路由**：`FeishuChat.receive()` 在单一 `FEISHU_PROFILE = 'loopx-workbench'` 上按 `(chatId, threadRootId)` 查询助手注册表并分发；未绑定时回退至默认元助手（`PersonalRouter`）。

#### 受限 `loopx-context` 与 `PersonalService` 命令
通过 `LOOPX_WORKBENCH_TODO_SOCKET` 扩展 `apps/workbench/packages/daemon/bin/loopx-context`（及 `loopx-context-personal.mjs`）与 `PersonalService`（`apps/workbench/packages/daemon/src/personal.ts`）：
- `loopx-context assistant list | show ID`（只读）
- `loopx-context assistant preview-create --name NAME --agent ID --cwd DIR --instructions-file FILE [--chat-id ID]`
- `loopx-context assistant apply-create --plan-id ID`
- `loopx-context assistant bind-chat --id ID --chat-id CHAT_ID [--thread-root-id ROOT_ID]`（预览 + 应用）
- `loopx-context loop preview --goal-file FILE --cwd DIR [--chat-id CHAT_ID]`（委托给 `LoopxService.preview`，`apps/workbench/packages/daemon/src/adapters/loopx/service.ts` L703）
- `loopx-context loop apply --plan-id ID`（委托给 `LoopxService.apply` L785 及可选 Core Goal Channel 绑定 API）

#### 两阶段预览确认与安全不变量
- 每个变更命令（`assistant` 创建/绑定、`loop` 创建/绑定）均生成短时效、不可变的 `planId` 预览，明确列出助手名称、底层 Agent、工作目录与目标会话/Goal。
- 执行 `planId` 必须获得 owner 在飞书中的显式确认（复用既有飞书回复/审批流；Card 2.0 交互按钮待 `#1`/`#11574` 合入后迭代）。
- **`PersonalService` 安全强制执行**：
  - `sessionEnvironment()`（`apps/workbench/packages/daemon/src/adapters/types.ts`，L655–688）继续剥离 `LOOPX_WORKBENCH_TOKEN` 与 `LOOPX_WORKBENCH_HUB_TOKEN`。
  - 所有变更型 Socket 处理器必须调用 `this.requireAssistant(owner)` 并校验 `this.router.humanTurn(owner)` 匹配当前活跃的 `personalOrigin: 'person'` 轮次；非 owner、外部信号或 worker 轮次一律返回 HTTP 403。

### 5.5 组件边界与归属表

| 边界 / 包 | 权威归属路径 | 本 RFC 职责 | 明确排除项 |
| --- | --- | --- | --- |
| `@loopx/lark` | `packages/loopx-lark/src/` | 扩展 `LarkCliErrorKind` 与 `classifyLarkCliError`；提供 `recommendedBotScopeApplyUrl` | 不含 Workbench Daemon 状态或 UI 渲染 |
| Workbench Daemon | `apps/workbench/packages/daemon/src/` | `/api/onboarding/{status,state}`、`store.hubSetting`、`FeishuChat` 配对/身份/状态/路由、`PersonalRouter` `INTRO` v3、`PersonalService` Socket 命令、`AssistantProfile` 注册表、`loopx-context` CLI | 在 `#1`/`#11574` 合入前**严禁修改** `feishu-chat-cards.ts`、`vendor/agent-lark-ui/*`、`feishu-chat-cards.test.ts`；禁止在 `sessionEnvironment()` 中注入 Token |
| Workbench Web UI | `apps/workbench/packages/web/src/` | 4 阶段 `OnboardingDialog.tsx`、`App.tsx` 清理、`FeishuSettingsDialog.tsx` 修复、`feishu.ts` + `zh`/`en`/`ja` 词条、`LoopxLarkBridgeSettings.tsx` 与 `lark-bridge.ts` 接线 | 不用浏览器原生控件；不硬编码界面文案；不以 `localStorage` 作为唯一引导权威 |
| Workbench E2E | `apps/workbench/packages/e2e/` | 空白态新手引导耗时 E2E（`harness.mjs` + Mock Core HTTP 服务）；飞书配对与错误修复 E2E | 禁止调用真实飞书 API；不弱化既有测试 |
| LoopX Core | `loopx/chat/`、`loopx/extensions/lark/`、`tests/extensions/` | 既有 `/api/chat/lark/app-setups` 与 Goal Channel API；错误码与元助手引导载荷契约测试 | 不新建平行 Python 引导状态机；不破坏既有 `loopx goal-channel` CLI |

---

## 6. 备选方案与设计取舍

1. **Daemon SQLite（`store.hubSetting`） vs 浏览器 `localStorage` 存储引导状态**：
   - *选择*：Daemon SQLite + `/api/onboarding/{status,state}`。
   - *权衡*：增加两个轻量 HTTP 接口，但换来跨设备/会话可恢复、CLI/E2E 可观测以及实时预检与持久化状态的统一聚合。
2. **受限 Unix Socket（`LOOPX_WORKBENCH_TODO_SOCKET`） vs 向元助手暴露 `LOOPX_WORKBENCH_TOKEN`**：
   - *选择*：受限 Unix Socket + `requireAssistant` + 活跃 `personalOrigin: 'person'` 轮次校验。
   - *权衡*：需在 `loopx-context` 中增加 `assistant`/`loop` 子命令，但守住零 Token 泄露安全不变量，防止提示注入或 worker 子进程调用任意 Hub HTTP 接口。
3. **单 `loopx-workbench` 机器人 Profile 按会话/话题路由 vs 一助手一开放平台机器人应用**：
   - *选择*：单一 `FEISHU_PROFILE = 'loopx-workbench'` + `AssistantProfile` 注册表按 `(chatId, threadRootId)` 路由。
   - *权衡*：多助手共享同一机器人应用身份，避免反复创建开放平台应用和等待管理员审批，确保满足 3 分钟上手目标。
4. **复用 `PersonalRouter` vs 新建“元助手 Agent 运行时”**：
   - *选择*：复用 `PersonalRouter` 并提升 `INSTRUCTIONS_VERSION`（2 → 3）。
   - *权衡*：保持单一规范助手线程，避免引入平行路由与状态机（符合 LoopX 反熵增治理原则）。

---

## 7. 安全、隐私与兼容性

- **凭据与 Token 隔离**：`sessionEnvironment()` 继续剥离 `LOOPX_WORKBENCH_TOKEN`、`LOOPX_WORKBENCH_HUB_TOKEN` 及历史别名。`GET /api/onboarding/status` 仅返回布尔就绪位、版本号与非敏感 `appId`（绝不暴露 `app_secret`、Token 或本地凭据）。
- **鉴权与防伪造**：变更型 `loopx-context assistant` / `loop` 命令必须同时满足：(a) 调用方为已注册元助手线程（`requireAssistant`）；(b) 处于活跃人工发起 owner 轮次（`personalOrigin: 'person'`）；(c) 持有有效未过期的 `planId` 且经 owner 确认；否则一律 fail-closed 返回 HTTP 403。
- **公私数据边界**：所有 RFC 文档、E2E 夹具、假 Lark CLI 脚本与 CI 评分卡均仅使用合成 ID/Token，不向仓库或 CI 提交真实飞书凭据或私聊记录。
- **向后兼容**：
  - `GET /api/health` 契约保持不变。
  - 既有飞书斜杠命令 `/new`、`/list`、`/use` 完整保留。
  - 缺少 `routingMode` 字段的存量 `FeishuSettings` 记录安全兼容（存量用户默认行为由 OD-1 拍板）。
  - 既有浏览器中 `calli_onboard_dismissed === '1'` 在首次加载时平滑兼容，避免打扰老用户。

---

## 8. 迁移与回滚

- **引导状态**：`store.hubSetting` 中纯增量键 `'onboarding'`。回滚第 1 阶段时忽略该键即可，无破坏性表结构迁移。
- **飞书配置**：`FeishuSettings` 中新增可选字段 `routingMode`。旧版 Daemon 忽略未知字段；回滚第 2 阶段自动恢复原线程路由且不丢数据。
- **`INSTRUCTIONS_VERSION` 升级（2 → 3）**：`PersonalRouter` 已内置 `state.instructionsVersion !== INSTRUCTIONS_VERSION` 检测（`personal-router.ts`，L265），下一轮自动重注 `INTRO`；回滚不破坏历史线程。
- **助手档案注册表**：`store.ts` 内纯增量存储。回滚第 3 阶段不影响既有 `PersonalRouter` 与编码线程。

---

## 9. 验证与验收

### 9.1 核心优先指标

| 指标 ID | 定义 | 目标值 |
| --- | --- | --- |
| `onboarding-time-to-first-feishu-reply` | 确定性空白态 E2E 中，从打开 Workbench 新手引导至收到首条经验证的飞书元助手回复的墙钟耗时 | `<= 180s` |
| `first-attempt-feishu-setup-success-rate` | 确定性飞书配对 + 结构化错误修复诊断矩阵（正常路径 + 全部分类故障可恢复路径）的首次通过率 | `>= 95%` |
| `meta-assistant-bootstrap-success-rate` | 空白态元助手初始化闭环（自动回填、`PersonalRouter` 路由、助手/Loop 预览确认、403 负向鉴权）的通过率 | `>= 90%` |

### 9.2 分层确定性验证架构

所有验证套件均复用仓库既有测试运行器，零真实飞书网络调用：

1. **Daemon 单测与诊断矩阵（`apps/workbench/packages/daemon` 下 `tsx --test`）**：
   - 扩展假 Lark CLI 夹具，覆盖 `scope_missing`、`invalid_credentials`、`network_error`、`timeout`、`cli_missing` 及未初始化 profile 场景。
   - 覆盖 `/api/onboarding/{status,state}`、`FeishuChat` 自动回填与 `PersonalRouter` 路由、`AssistantProfile` 增删改查/路由，以及非 owner/外部信号/worker 轮次的 HTTP 403 负向鉴权测试。
2. **Playwright E2E（`apps/workbench/packages/e2e`）**：
   - 基于 `harness.mjs` 与 Mock Core HTTP 服务新增空白态新手引导耗时用例，在桌面与移动端视口（亮色/深色主题）度量 `onboarding-time-to-first-feishu-reply`，同时确保 `onboarding-discover.spec.mjs` 与 `feishu-notify-settings.spec.mjs` 零回退。
3. **Python Core 契约测试（`pytest tests/extensions/`）**：
   - 校验 Core `/api/chat/lark/app-setups` 错误码、应用就绪校验响应以及元助手 Goal Channel 引导载荷契约。
4. **轻量 JSON 指标评分卡**：
   - 汇总上述确定性测试输出并生成单份 JSON 评分卡报告全部 3 项指标；CI 初期先以 **warn-only 模式**上线，稳定后再按 OD-3 晋升为必过检查。

### 9.3 验收矩阵

| 声明 | 测试或证据 | 必需结果 | 边界 / 排除项 |
| --- | --- | --- | --- |
| 预检与 4 阶段新手引导可恢复 | Daemon `tsx --test` + Playwright E2E（`harness.mjs`） | 刷新后 `status`/`state` 保持；`onboarding-time-to-first-feishu-reply <= 180s` | 基于 Mock Core HTTP 与假 Lark CLI；不度量真实飞书 OAuth 外网耗时 |
| 结构化飞书错误分类与 UI 修复 | `@loopx/lark` + Daemon `tsx --test` + Web 测试 | 3 类新错误 + `timeout` 准确分类；`testFeishu` 校验 `record.result`；`recommendedBotScopeApplyUrl` 与 `/api/chat/lark/app-setups` 接线；矩阵通过率 `>= 95%` | 合成 CLI 输出夹具；无真实开放平台调用 |
| 飞书默认路由至 `PersonalRouter` | Daemon `tsx --test` | 自动回填 `agent`/`cwd`/`enabled`；文本/图片以 `personalOrigin: 'person'` 进 `PersonalRouter`；`/new`、`/list`、`/use`、`/assistant` 正常 | 不触碰 Card 2.0 文件（`#1`/`#11574`） |
| 受限元助手控制面与安全边界 | Daemon `tsx --test` + `pytest tests/extensions/` | 强制预览 + 确认；`LOOPX_WORKBENCH_*TOKEN` 已剥离；非 owner/worker 返回 HTTP 403；引导通过率 `>= 90%` | 单 `loopx-workbench` 机器人 profile；不含一助手一开放平台应用 |
| 双语 RFC 与文档治理（本 PR） | `python3 scripts/check_rfc_bilingual.py`、`python3 scripts/generate_rfc_status_index.py --check`、`python3 examples/docs-governance-smoke.py` | 全部退出码 0 | 纯文档 PR；证明规范与仓库卫生，不证明运行时实现 |

---

## 10. 运维契约

- **类型化故障可观测**：每次飞书配对、登录或测试消息失败均返回明确 `reason` 枚举（`cli_missing`、`bot_not_ready`、`scope_missing`、`invalid_credentials`、`network_error`、`timeout`、`auth_unavailable`、`console_off`、`bus_busy`、`cli_failed`），配套多语言修复文案与（适用时）一键权限申请链接。
- **Fail-closed 默认策略**：未绑定或未确认的变更操作一律 fail-closed（HTTP 403 或过期 `planId`）；`botConflict` 检测持续防止同一飞书 App 的双消费者事件总线冲突。
- **超时与取消**：`FeishuChat.runSetup` 严格遵守 `setupTimeoutMs` 与 `cancelSetup()`，确保清理 `setupChild` 并上报 `'timeout'`，避免前端永久卡在 `'waiting'` 状态。
- **可重入**：用户可随时从设置页重新打开新手引导向导，不会清空既有 Agent、线程或飞书绑定。

---

## 11. 规范性分阶段交付计划

实现拆分为 4 个小而原子、独立可评审的 PR 阶段。在 `JustinIanAI/loopx#1` / 上游 `#11574` 合入前，所有阶段均严格遵守第 3 节的 Card 2.0 排除边界。

| 阶段 | 范围与交付行为 | 准入门禁 | 准出证据 | 回滚路径 |
| --- | --- | --- | --- | --- |
| **阶段 1：错误诊断修复 + 引导状态机与 4 阶段向导** | 扩展 `LarkCliErrorKind` / `classifyLarkCliError`；修复 `FeishuChat` `runSetup`/`identity`/`status`；修复 `FeishuSettingsDialog.tsx`（`record.result`、Create 守卫、权限链接）+ `feishu.ts` + `zh`/`en`/`ja` 词条；在 `LoopxLarkBridgeSettings.tsx` 接入 `/api/chat/lark/app-setups` 与就绪校验；新增 `GET /api/onboarding/status`、`PATCH /api/onboarding/state` 与 4 阶段 `OnboardingDialog.tsx`；移除未使用 `ExploreDialog` 导入 | 仓库 owner 批准本 RFC | Daemon `tsx --test` 错误矩阵与引导 API 测试；Web `npm run typecheck && npm test && npm run build`；Playwright 桌面/移动端亮暗色截图验收 | 回滚阶段 1 PR；`hubSetting('onboarding')` 为惰性数据 |
| **阶段 2：`PersonalRouter` 默认飞书路由与元助手模板** | 飞书配对/登录后自动回填 `agent`/`cwd`/`enabled`；`FeishuSettings` 新增 `routingMode`（`assistant` \| `thread`）；默认飞书文本/图片以 `personalOrigin: 'person'` 路由至 `PersonalRouter` 并绑定 `FeishuChat.onEvent` 回调；升级 `INSTRUCTIONS_VERSION`（2 → 3）并加入元助手 `INTRO`；保留 `/new`、`/list`、`/use` 并新增 `/assistant` | 阶段 1 合入 + OD-1 拍板 | Daemon `tsx --test` 路由与自动回填测试；既有飞书与个人路由测试全绿 | 回滚阶段 2 PR；`FeishuSettings.routingMode` 可安全忽略 |
| **阶段 3：受限元助手控制面、助手注册表与 Loop/会话绑定** | 在 `store.ts` 新增 `AssistantProfile` 注册表；在 `FEISHU_PROFILE = 'loopx-workbench'` 上实现多助手按会话/话题路由；经 `LOOPX_WORKBENCH_TODO_SOCKET` 扩展 `loopx-context` 与 `PersonalService` 的 `assistant`/`loop` 预览与应用命令；对接 `LoopxService.preview`/`apply` 与 Core Goal Channel API；强制 HTTP 403 负向鉴权 | 阶段 2 合入 + OD-2、OD-4 拍板 | Daemon `tsx --test` 控制面与 403 安全测试；`pytest tests/extensions/` 契约测试 | 回滚阶段 3 PR；既有 `PersonalRouter` 与编码线程不受影响 |
| **阶段 4：分层验证套件与 CI 评分卡** | 新增空白态 Playwright E2E 引导耗时用例（`harness.mjs` + Mock Core HTTP）；补齐 Daemon 诊断矩阵与 Python 契约套件；新增轻量 JSON 评分卡脚本并在 CI 以 warn-only 模式上线 | 阶段 1–3 合入 + OD-3 拍板 | 本地评分卡 JSON 全部 3 项指标达标（`<= 180s`、`>= 95%`、`>= 90%`）且零真实飞书外网调用；warn-only CI 全绿 | 移除或停用评分卡 CI 任务，不触及运行时代码 |

---

## 12. 开放决策（Open Decisions）

以下 4 项未决决策需在对应实现阶段 PR 合入前获得 `@JustinIanAI` 明确拍板：

1. **OD-1 — 存量已配置用户的默认 `routingMode`（`assistant` 还是 `thread`）**：
   - *决策人*：`@JustinIanAI`
   - *依赖里程碑*：阶段 2
   - *选项*：
     - (A) 仅对**新建**配对默认 `'assistant'`；对已启用且已配置 `agent` 的存量 `FeishuSettings` 记录保留 `'thread'`。
     - (B) 新老用户统一默认 `'assistant'`，并提供提示横幅及 `/new` 或设置开关切回 `'thread'`。
   - *推荐*：选项 (A)——既确保新用户 3 分钟上手即享元助手，又避免静默改变存量飞书用户的既有交互习惯。
   - *所需依据*：仓库 owner 产品偏好。

2. **OD-2 — 从飞书创建助手与 Loop 的确认交互粒度**：
   - *决策人*：`@JustinIanAI`
   - *依赖里程碑*：阶段 3
   - *选项*：
     - (A) 对**所有** `assistant` 创建/绑定与 `loop` 创建/绑定变更均要求两阶段预览 + owner 显式确认。
     - (B) 仅对 `loop` 创建/绑定（消耗额度/Token 并写入 Core Goal）要求两阶段确认；`assistant` 档案创建允许 owner 单轮直创并附带撤销/删除命令。
   - *推荐*：选项 (A)——保持统一安全契约，与不变量 3 及 Core 管家 `/confirm` 语义一致。
   - *所需依据*：仓库 owner 对体验与安全边界的权衡偏好。

3. **OD-3 — 3 指标评分卡从 warn-only 晋升为必过 CI 检查的标准**：
   - *决策人*：`@JustinIanAI`
   - *依赖里程碑*：阶段 4
   - *选项*：
     - (A) 在 `main` 连续 14 次全绿且零抖动后，将全部 3 项指标晋升为 PR 必过检查。
     - (B) 鉴于 CI Runner 性能波动，Playwright 耗时指标（`<= 180s`）保持 warn-only，而确定性配对诊断矩阵（`>= 95%`）与元助手引导契约（`>= 90%`）晋升为必过检查。
   - *推荐*：选项 (B)——避免 Runner 波动误伤无关 PR，同时对功能回退保持严格阻断。
   - *所需依据*：阶段 4 warn-only 观察期内的 Runner 耗时稳定性基线。

4. **OD-4 — 飞书 Card 2.0 PR（`JustinIanAI/loopx#1` / 上游 `#11574`）合入顺序与交互按钮升级时机**：
   - *决策人*：`@JustinIanAI`
   - *依赖里程碑*：阶段 3（确认交互）
   - *选项*：
     - (A) 阶段 3 先基于既有文本/回复确认流交付（零修改 Card 2.0 文件），待 `#1`/`#11574` 合入后再用小型跟进 PR 升级为 Card 2.0 交互确认按钮。
     - (B) 阶段 3 等待 `#1`/`#11574` 合入后直接一步接入 Card 2.0 交互确认按钮。
   - *推荐*：选项 (A)——立即解除阶段 1–3 阻塞，且与 `#1`/`#11574` 零合并冲突风险。
   - *所需依据*：仓库 owner 对 `JustinIanAI/loopx#1` 的合入排期。

---

## 附录 A：执行台账（非规范性）

已交付实现切片的带日期执行检查点将记录在 `ledger/workbench-onboarding-feishu-meta-assistant-v0/`（参见 [ledger/README.zh-CN.md](ledger/README.zh-CN.md)），每个切片对应一对 `YYYY-MM-DD-slug.md` 与 `.zh-CN.md` 文件。目前尚未合入运行时切片（`交付成熟度：Proposal`）。

## 附录 B：决策记录

| 日期 | 决策 | 决策人 / 批准记录 | 备选方案 | 变更的规范章节 |
| --- | --- | --- | --- | --- |
| 2026-12-24 | 发布 v0 架构 RFC 供 owner 评审（OD-1 至 OD-4 待拍板） | 待 `@JustinIanAI` 评审 | 见第 6 节与附录 D | 首次发布（第 1–12 节） |

## 附录 C：实证登记表

| 证据 ID | 声明 | 基线 / 环境 | 产物或命令 | 结果 | 隐私 / 有效性边界 |
| --- | --- | --- | --- | --- | --- |
| E1 | 全部 5 项现状缺口、文件路径与符号引用均已在 `main @ a3a5c2f7cd` 核实 | `JustinIanAI/loopx` `main @ a3a5c2f7cd` | 对 `apps/workbench/`、`packages/loopx-lark/`、`loopx/chat/`、`loopx/extensions/lark/` 进行静态源码核查 | 已核实 | 仅限公开源码；不代表运行时验证 |
| E2 | 双语 RFC 成对检查、状态索引与文档治理冒烟全部通过 | `JustinIanAI/loopx` RFC PR 分支 | `python3 scripts/check_rfc_bilingual.py`、`python3 scripts/generate_rfc_status_index.py --check`、`python3 examples/docs-governance-smoke.py` | PR Head 已核实 | 仅限静态文档治理；不证明运行时行为 |

## 附录 D：被否决或替代的方案

1. **一助手一独立飞书开放平台机器人应用**：v0 阶段否决。为每个新助手重复创建开放平台应用、配置事件订阅并等待企业管理员审批会带来数分钟乃至数小时的人工阻塞，直接违背 `<= 180s` 上手目标，且放大事件总线冲突面。若未来企业租户强需求独立头像/权限，可在 v0 之后重新评估。
2. **向个人助手子进程暴露 `LOOPX_WORKBENCH_TOKEN`**：否决。会破坏 `sessionEnvironment()` 的安全隔离边界（`apps/workbench/packages/daemon/src/adapters/types.ts`，L655–688），使被提示注入的工具调用或派生子进程能够绕过 owner 人工轮次鉴权。
3. **在 `GET /api/health` 中加入实时环境预检与 `lark-cli` 探测**：否决。`GET /api/health` 用于快速存活探测，若在每次健康检查中拉起 `lark-cli` 或探测 Core，会引入额外延迟并放大无关探针的瞬时失败。
