# RFC: 3-Minute Workbench Onboarding & Feishu Meta-Assistant (v0)

- **RFC status:** Accepted, awaiting owner sign-off on Open Decisions before implementation PRs merge
- **Supersedes / closes:** none
- **Delivery maturity:** Proposal
- **Authors / owners:** @JustinIanAI (LoopX Owner)
- **Created:** 2026-12-24
- **Last normative revision:** 2026-12-24
- **Implementation baseline:** `JustinIanAI/loopx` `main @ a3a5c2f7cd`
- **Related contracts:** `apps/workbench/AGENTS.md`, `docs/architecture/rfcs/steward-unified-entry-v0.md`, `docs/architecture/rfcs/goal-channel-collaboration-v0.md`, `docs/architecture/rfcs/anti-entropy-governance-v0.md`, `packages/loopx-lark/src/cli-runner.ts`, `packages/loopx-lark/src/bot-scopes.ts`, `apps/workbench/packages/daemon/src/feishu-chat.ts`, `apps/workbench/packages/daemon/src/personal.ts`, `apps/workbench/packages/daemon/src/personal-router.ts`
- **Language mirror:** [中文版](workbench-onboarding-feishu-meta-assistant-v0.zh-CN.md)
- **Language policy note:** Repository checks enforce bilingual pairing (`scripts/check_rfc_bilingual.py`, `examples/docs-governance-smoke.py`, and `scripts/generate_rfc_status_index.py`). This RFC ships `workbench-onboarding-feishu-meta-assistant-v0.md` and `workbench-onboarding-feishu-meta-assistant-v0.zh-CN.md` as a paired change in the same PR.

> Language note: this English document and its [Chinese version](./workbench-onboarding-feishu-meta-assistant-v0.zh-CN.md) are semantic mirrors. A difference between them is a defect.

## Document map and maintenance contract

- Sections 1–10 are the durable normative design, architectural boundaries, and acceptance contract.
- Section 11 is the normative phased delivery plan with entry/exit gates and rollback paths.
- Section 12 records unresolved Open Decision Nodes requiring repository owner sign-off before implementation PRs merge; proposed recommendations are not approval.
- Appendices A–D contain the non-normative execution ledger pointer, decision log, evidence registry, and rejected alternatives.

---

## 1. Decision summary

This RFC defines the end-to-end architecture for **3-Minute Workbench Onboarding & Feishu Meta-Assistant** (Loop `TVS8P12q4fI`). Its goal is to let a new LoopX operator go from a clean Workbench install to a verified, working Feishu meta-assistant—and from there self-serve additional assistants and LoopX Goals—within three minutes, without introducing parallel agent runtimes or weakening daemon/token security boundaries.

1. **Daemon-backed onboarding state machine and 4-stage wizard**: Persist onboarding state in Workbench daemon SQLite via `store.hubSetting` (`apps/workbench/packages/daemon/src/store.ts`) behind `GET /api/onboarding/status` and `PATCH /api/onboarding/state` (`apps/workbench/packages/daemon/src/http.ts`), keeping `GET /api/health` fast and unauthenticated. Upgrade `OnboardingDialog.tsx` into a resumable 4-stage wizard (Environment Preflight → Agent Discovery → Feishu Bot Pairing & Test Message → First-Assistant Bootstrap), replacing `localStorage` `calli_onboard_dismissed` and removing the unused `ExploreDialog` import in `App.tsx`.
2. **Structured Feishu error classification and actionable remediation**: Extend `LarkCliErrorKind` and `classifyLarkCliError` (`packages/loopx-lark/src/cli-runner.ts`) with `scope_missing`, `invalid_credentials`, and `network_error` (plus explicit timeout classification in `FeishuChat.runSetup`), preserve non-profile errors in `FeishuChat.identity()`, expose `appId` in `FeishuChat.status()`, fix `FeishuSettingsDialog.tsx` to check `record.result` from `POST /api/feishu/test` and disable Create when `lark-cli` is unavailable, wire `recommendedBotScopeApplyUrl` (`packages/loopx-lark/src/bot-scopes.ts`) and Core `/api/chat/lark/app-setups` (`loopx/chat/server.py`, `loopx/chat/lark_api.py`) into `LoopxLarkBridgeSettings.tsx`, and surface verified app readiness in `fetchLarkBridgeOptions` (`apps/workbench/packages/web/src/loopx/lark-bridge.ts`).
3. **Default Feishu routing to `PersonalRouter` and versioned meta-assistant template**: Auto-hydrate empty `agent` and `cwd` after Feishu setup/login from `PersonalService.resolvedSettings()` and `defaultPersonalDirectory()`, auto-enable when valid, add `routingMode: 'assistant' | 'thread'` (default `'assistant'`) to `FeishuSettings`, route default Feishu text and image turns through `PersonalRouter` with `personalOrigin: 'person'` and turn-binding callbacks to `FeishuChat.onEvent`, and add a versioned LoopX meta-assistant bootstrap section to `INTRO` in `personal-router.ts` (bumping `INSTRUCTIONS_VERSION`) while keeping `/new`, `/list`, `/use` for explicit coding threads and adding `/assistant` to return to the meta-assistant.
4. **Scoped meta-assistant control plane over the Workbench Personal Unix socket**: Introduce a first-class assistant profile entity with multi-assistant per-chat/per-thread routing on the single `FEISHU_PROFILE = 'loopx-workbench'` bot profile. Extend `loopx-context` and `PersonalService` over `LOOPX_WORKBENCH_TODO_SOCKET` with scoped `assistant` and `loop` subcommands enforcing two-phase preview + explicit owner confirmation (routing Loop preview/apply through `LoopxService.preview`/`apply` and chat binding through Core Goal Channel APIs). `sessionEnvironment()` continues stripping `LOOPX_WORKBENCH_TOKEN` and `LOOPX_WORKBENCH_HUB_TOKEN`.
5. **Layered deterministic verification suites and metric scorecard**: Measure `onboarding-time-to-first-feishu-reply <= 180s`, `first-attempt-feishu-setup-success-rate >= 95%`, and `meta-assistant-bootstrap-success-rate >= 90%` across existing runners (`tsx --test`, Playwright E2E, `pytest tests/extensions/`) with zero live Feishu network calls and a lightweight JSON scorecard rolled out warn-only first.
6. **What remains unchanged and what is not yet approved**:
   - **Card 2.0 coordination boundary**: Implementation phases MUST NOT touch `apps/workbench/packages/daemon/src/feishu-chat-cards.ts`, `apps/workbench/packages/daemon/src/vendor/agent-lark-ui/*` (introduced by `#1`/`#11574`), or `apps/workbench/packages/daemon/test/feishu-chat-cards.test.ts` until active Feishu Card 2.0 PR `JustinIanAI/loopx#1` (upstream `#11574`) is merged.
   - **No separate Feishu Open Platform bot apps per assistant** in this phase.
   - **No runtime code changes** are approved by this doc-only RFC PR; Open Decisions OD-1 through OD-4 in §12 require explicit owner sign-off before implementation PRs merge.

---

## 2. Problem and motivation

Today, setting up LoopX Workbench with a working Feishu assistant requires manual cross-panel hunting, guessing around opaque CLI failures, manual configuration of agent/workspace fields, and CLI-only Goal Channel commands. Five verified gaps on `main @ a3a5c2f7cd` block a reliable 3-minute onboarding and self-serve Feishu meta-assistant experience:

### 2.1 Five verified gaps on `main @ a3a5c2f7cd`

1. **Fragmented onboarding flow**:
   - `OnboardingDialog.tsx` (`apps/workbench/packages/web/src/components/OnboardingDialog.tsx`, L11, L47) is only a 2-step local agent discovery modal (`'ask' | 'results'`).
   - `App.tsx` (`apps/workbench/packages/web/src/App.tsx`, L1717, L3787, L3792) persists only `calli_onboard_dismissed` in browser `localStorage` (not resumable across devices/sessions or visible to the daemon) and carries an unused `ExploreDialog` import (L125).
   - `GET /api/health` (`apps/workbench/packages/daemon/src/http.ts`, L504) returns only `{ ok: true, version }` with no environment preflight readiness checks.
   - `FeishuIntegrationsSettings.tsx` (`apps/workbench/packages/web/src/components/FeishuIntegrationsSettings.tsx`, L12–14, L50–94) splits Feishu setup across 3 unguided sections (`LoopxLarkBridgeSettings`, `FeishuSettingsDialog`, and `assistant/lark`) with no guided progression.

2. **Opaque Feishu setup errors and unwired remediation**:
   - `classifyLarkCliError` (`packages/loopx-lark/src/cli-runner.ts`, L285–328) and `FeishuChat.runSetup` (`apps/workbench/packages/daemon/src/feishu-chat.ts`, L784–820) collapse missing bot scopes, invalid credentials, network failures, and setup timeouts into generic `cli_failed`.
   - `FeishuChat.identity()` (`apps/workbench/packages/daemon/src/feishu-chat.ts`, L713–729) swallows `cli_failed` as `reason: null` (L727) and `FeishuChat.status()` (L739–764) does not expose `appId` to the UI.
   - `FeishuSettingsDialog.tsx` (`apps/workbench/packages/web/src/components/FeishuSettingsDialog.tsx`, L222, L226) ignores `record.result` from `POST /api/feishu/test` (unconditionally setting `tested = true` and displaying `feishu.testSent` even when the send failed) and keeps the Create button enabled when `lark-cli` is missing (`SetupPane`, L46, L58).
   - Existing remediation primitives have zero Workbench UI callers: `recommendedBotScopeApplyUrl` (`packages/loopx-lark/src/bot-scopes.ts`, L49) and Core `/api/chat/lark/app-setups` (`loopx/chat/server.py`, L157, L1424, L1550; handlers in `loopx/chat/lark_api.py`, L443, L595–618) are never called by `apps/workbench/packages/web/src/`.
   - `fetchLarkBridgeOptions` (`apps/workbench/packages/web/src/loopx/lark-bridge.ts`, L842–847) passes `verify=false` to `/api/chat/lark/apps?verify=false`, masking broken app credentials until runtime failure.

3. **No default Feishu meta-assistant**:
   - `FeishuSettings` defaults (`apps/workbench/packages/daemon/src/feishu-chat.ts`, L59, L85) leave `agent: ''`, `cwd: ''`, and `enabled: false` blank even after `runSetup` binds `owner` (L811–812).
   - `FeishuChat.receive()` (`apps/workbench/packages/daemon/src/feishu-chat.ts`, L1518) spawns bare generic coding threads decoupled from `PersonalRouter` (`apps/workbench/packages/daemon/src/personal-router.ts`, L92).
   - `PersonalService.requireAssistant()` (`apps/workbench/packages/daemon/src/personal.ts`, L832–834) returns HTTP 403 (`only available to the assistant`) for any thread whose `threadId !== router.status().threadId`, preventing Feishu-spawned threads from accessing personal assistant capabilities.

4. **No self-serve creation of assistants or Loops from Feishu**:
   - `sessionEnvironment()` (`apps/workbench/packages/daemon/src/adapters/types.ts`, L655–688) intentionally strips `LOOPX_WORKBENCH_TOKEN` and `LOOPX_WORKBENCH_HUB_TOKEN` from agent subprocesses (a security invariant that must be preserved).
   - `loopx-context` (`apps/workbench/packages/daemon/bin/loopx-context`, L18–85) exposes `todo`, `threads`, `wish`, `quiet`, `review`, `profile`, `settings`, `signals`, `dispatch`, `plan`, `prep`, and `session`, but omits `assistant`, `loop`, and chat-binding subcommands.
   - `FeishuChat` hardcodes a single `{ agent, cwd, owner }` record under `FEISHU_PROFILE = 'loopx-workbench'` (`apps/workbench/packages/daemon/src/feishu-chat.ts`, L82, L85).
   - Core Steward `/delegate` (`loopx/extensions/lark/private_conversations.py`, L87, L450) requires rigid slash syntax (`/delegate --tokens N ...`) on one pre-bound `project_ref` and cannot bind group chats (`loopx goal-channel` in `loopx/extensions/lark/goal_channel_setup.py` is CLI-only).

5. **No automated verification suites**:
   - Zero deterministic tests or benchmarks measure the 3 priority metrics (`onboarding-time-to-first-feishu-reply`, `first-attempt-feishu-setup-success-rate`, `meta-assistant-bootstrap-success-rate`).
   - `onboarding-discover.spec.mjs` (`apps/workbench/packages/e2e/test/onboarding-discover.spec.mjs`, L29, L161) covers only the 2-step local agent discovery modal.
   - `feishu-notify-settings.spec.mjs` (`apps/workbench/packages/e2e/test/feishu-notify-settings.spec.mjs`, L39–112) assumes pre-seeded steward bindings and does not exercise clean-slate Feishu setup, error remediation, or meta-assistant bootstrap.

### Invariants

1. **Zero token leakage into agent subprocesses**: `sessionEnvironment()` MUST continue stripping `LOOPX_WORKBENCH_TOKEN` and `LOOPX_WORKBENCH_HUB_TOKEN`. Meta-assistant control-plane mutations flow exclusively through the scoped Unix socket (`LOOPX_WORKBENCH_TODO_SOCKET`) with per-session key authentication.
2. **Owner-turn authority fencing**: Only the registered meta-assistant (`this.router.status().threadId === owner`) during an active human-initiated owner turn (`personalOrigin: 'person'`) may invoke control-plane mutations (`assistant`, `loop`, chat-bind). Non-owner, external signal, or worker turns MUST fail closed with HTTP 403.
3. **Two-phase preview + explicit confirmation**: Creating or modifying assistants, Loops, or Feishu chat bindings from Feishu MUST present a human-readable preview and require explicit owner confirmation before applying side effects.
4. **Fast, unauthenticated health endpoint**: `GET /api/health` remains `{ ok: true, version }` with zero I/O or external probes; all preflight aggregation lives under `GET /api/onboarding/status`.
5. **Single bot profile, zero parallel runtimes**: Multi-assistant routing operates over the existing `FEISHU_PROFILE = 'loopx-workbench'` profile and `PersonalRouter` without introducing a second agent daemon or parallel Python decision owner.
6. **UI and i18n discipline**: All Workbench UI changes follow `apps/workbench/AGENTS.md` (no native browser controls; use `Dialog`, `Popover`, `icons.tsx`, CSS variables in `styles.css`; zero hardcoded UI strings—add keys to `packages/web/src/i18n/locales/zh.ts`, `en.ts`, and `ja.ts` in lockstep; no `disabled` on restricted controls that still open an explanation).
7. **Deterministic, network-free CI verification**: All automated verification suites run deterministically against fake Lark CLI fixtures and mock Core HTTP servers with zero live Feishu API calls.

---

## 3. Scope and non-goals

### In scope

- Daemon-backed onboarding state machine (`GET /api/onboarding/status`, `PATCH /api/onboarding/state`, `store.hubSetting`) and 4-stage resumable `OnboardingDialog.tsx` wizard.
- Structured Feishu error classification in `@loopx/lark` (`packages/loopx-lark/src/cli-runner.ts`), daemon setup/status error preservation (`feishu-chat.ts`), UI test-result/Create-button fixes (`FeishuSettingsDialog.tsx`, `feishu.ts`, i18n locales), and wiring of `recommendedBotScopeApplyUrl`, Core `/api/chat/lark/app-setups`, and verified app readiness (`LoopxLarkBridgeSettings.tsx`, `lark-bridge.ts`).
- Auto-hydration of `FeishuSettings` after setup/login, `routingMode: 'assistant' | 'thread'` routing into `PersonalRouter`, `FeishuChat.onEvent` turn-binding callbacks, and versioned meta-assistant `INTRO` template (`INSTRUCTIONS_VERSION` bump) with `/assistant` command.
- First-class assistant profile registry, multi-assistant per-chat/per-thread routing on `FEISHU_PROFILE = 'loopx-workbench'`, scoped `loopx-context` `assistant` and `loop` subcommands over `LOOPX_WORKBENCH_TODO_SOCKET`, and two-phase preview/apply wiring to `LoopxService.preview`/`apply` and Core Goal Channel APIs.
- Layered deterministic verification suites (`tsx --test`, Playwright E2E, `pytest tests/extensions/`) and a lightweight JSON metric scorecard script (warn-only CI first).

### Non-goals

- **Separate Feishu Open Platform bot apps per assistant**: Multi-assistant support in this phase routes per-chat/per-thread through the single `loopx-workbench` bot profile; provisioning distinct Open Platform bot apps per assistant is explicitly out of scope.
- **Replacing Core `control_plane/` or Steward ownership**: Loop creation and Goal Channel binding delegate to existing `LoopxService.preview`/`apply` and Core Goal Channel APIs; Workbench does not become a second Goal authority.
- **New test frameworks or live Feishu CI dependencies**: All tests reuse existing runners (`tsx --test`, Playwright, `pytest`) with deterministic fixtures.
- **Interactive Card 2.0 schema/renderer changes**: Strictly excluded under the Card 2.0 coordination boundary below.

### Coordination boundary with active Feishu Card 2.0 PR (`JustinIanAI/loopx#1` / upstream `#11574`)

Active Feishu Card 2.0 work in `JustinIanAI/loopx#1` (upstream `#11574`) owns interactive card rendering and vendor UI components. To prevent merge conflicts and split ownership, **no implementation PR under this RFC may modify**:

- `apps/workbench/packages/daemon/src/feishu-chat-cards.ts`
- `apps/workbench/packages/daemon/src/vendor/agent-lark-ui/*` *(introduced by `#1` / `#11574`; not yet present on `main @ a3a5c2f7cd`)*
- `apps/workbench/packages/daemon/test/feishu-chat-cards.test.ts`

until `JustinIanAI/loopx#1` / upstream `#11574` is merged. Confirmation prompts in Phase 3 reuse existing Feishu text/approval reply flows and only adopt Card 2.0 interactive confirmation upgrades after `#1` / `#11574` lands.

---

## 4. Current-system contract

Audited against `JustinIanAI/loopx` `main @ a3a5c2f7cd`:

| Component | Authoritative path | Current behavior on `main @ a3a5c2f7cd` | Verified gap |
| --- | --- | --- | --- |
| Health & HTTP API | `apps/workbench/packages/daemon/src/http.ts` (L504, L966) | `GET /api/health` returns `{ ok: true, version }`; `POST /api/feishu/test` returns HTTP 202 with record | No `/api/onboarding/status` or `/api/onboarding/state`; no preflight readiness aggregation |
| Hub persistence | `apps/workbench/packages/daemon/src/store.ts` (L1082) | `hubSetting<T>(key, fallback)` / `saveHubSetting` in SQLite | Onboarding state not persisted in daemon; relies on browser `localStorage` |
| Onboarding UI | `apps/workbench/packages/web/src/components/OnboardingDialog.tsx` (L11, L47), `App.tsx` (L105, L125, L1717, L3787) | 2-step `'ask' \| 'results'` local agent discovery; `calli_onboard_dismissed` in `localStorage`; unused `ExploreDialog` import | No preflight, Feishu pairing, or first-assistant bootstrap; not resumable across sessions |
| Feishu settings UI | `FeishuIntegrationsSettings.tsx` (L12–94), `FeishuSettingsDialog.tsx` (L43–59, L222–226), `feishu.ts` (L27–57) | 3 unguided sections; `SetupPane` keeps Create enabled when `!status.cli`; `testFeishu()` marks `tested = true` regardless of `record.result` | Silent false-positive test confirmation; unguided multi-section flow; missing structured error copy |
| Shared Lark CLI | `packages/loopx-lark/src/cli-runner.ts` (L285–328), `bot-scopes.ts` (L49) | 8 `LarkCliErrorKind` variants; `recommendedBotScopeApplyUrl` exported | Missing `scope_missing`, `invalid_credentials`, `network_error`; zero Workbench UI callers for `recommendedBotScopeApplyUrl` |
| Core Lark setup API | `loopx/chat/server.py` (L157, L1424, L1550), `loopx/chat/lark_api.py` (L443, L595–618), `web/src/loopx/lark-bridge.ts` (L842–847) | Core exposes `/api/chat/lark/app-setups` (`POST`/`GET`/`DELETE`); `fetchLarkBridgeOptions` calls `/api/chat/lark/apps?verify=false` | Zero Workbench UI callers for `/api/chat/lark/app-setups`; `verify=false` hides credential failures |
| Daemon Feishu chat | `apps/workbench/packages/daemon/src/feishu-chat.ts` (L59–85, L713–820, L1518, L1804) | `FEISHU_PROFILE = 'loopx-workbench'`; empty `agent`/`cwd`/`enabled` defaults; `identity()` swallows `cli_failed`; `runSetup` returns `cli_failed` on non-zero exit/timeout; `receive()` spawns bare coding threads | Unhydrated settings after pairing; opaque setup errors; no `appId` in `status()`; decoupled from `PersonalRouter` |
| Personal assistant & router | `apps/workbench/packages/daemon/src/personal.ts` (L35, L127, L439, L832), `personal-router.ts` (L12, L28, L92, L204) | `PersonalRouter` with `INSTRUCTIONS_VERSION = 2` and `INTRO`; `PersonalService` over `LOOPX_WORKBENCH_TODO_SOCKET`; `requireAssistant()` returns 403 for non-router threads | No Feishu routing integration; no meta-assistant bootstrap template; no `assistant`/`loop` control-plane commands |
| Subprocess env & CLI | `apps/workbench/packages/daemon/src/adapters/types.ts` (L655–688), `daemon/bin/loopx-context` (L18–85) | `sessionEnvironment()` strips `LOOPX_WORKBENCH_TOKEN` & `LOOPX_WORKBENCH_HUB_TOKEN`; `loopx-context` handles todo/threads/session/team/ask | No `assistant` or `loop` subcommands in `loopx-context`; no assistant registry |
| Loop & Goal Channel | `daemon/src/adapters/loopx/service.ts` (L703, L785), `loopx/extensions/lark/private_conversations.py` (L87), `goal_channel_setup.py` | `LoopxService.preview`/`apply`; Steward `/delegate --tokens N ...`; CLI-only `loopx goal-channel` | Rigid slash syntax on single pre-bound `project_ref`; cannot bind group chats from Feishu |
| E2E / Verification | `e2e/test/onboarding-discover.spec.mjs`, `e2e/test/feishu-notify-settings.spec.mjs` | Local agent discovery E2E; pre-seeded steward notification E2E | No onboarding timing, Feishu error-matrix, or meta-assistant bootstrap verification |

---

## 5. Proposed architecture

### 5.1 Daemon-backed onboarding state machine & 4-stage wizard

#### Daemon API & persistence
- **Keep `GET /api/health` unchanged** (`{ ok: true, version }`, fast and unauthenticated).
- **Add `GET /api/onboarding/status`** in `apps/workbench/packages/daemon/src/http.ts`: aggregates live preflight checks and persisted state into a typed JSON snapshot:
  - `state`: persisted via `store.hubSetting<OnboardingState>('onboarding', defaultState)` (`status: 'not_started' | 'in_progress' | 'completed' | 'dismissed'`, `currentStage: 1 | 2 | 3 | 4`, `skippedStages: number[]`, `startedAt`, `completedAt`, `updatedAt`).
  - `preflight`: live readiness probes for `node` (version >= minimum), `core` (LoopX Core connectivity), `larkCli` (binary presence and version), `agents` (connected `AgentInstance` count and readiness), `feishu` (`configured`, `botReady`, `appId`, `ownerBound`, `enabled`, `reason`), and `personalAssistant` (`agent`, `directory`, `routerReady`).
- **Add `PATCH /api/onboarding/state`** in `http.ts`: validates legal state transitions (advance stage, skip stage, dismiss/pause, reset/reopen) and persists via `store.saveHubSetting('onboarding', next)`.

#### 4-Stage resumable wizard (`OnboardingDialog.tsx`)
Upgrade `apps/workbench/packages/web/src/components/OnboardingDialog.tsx` from `'ask' | 'results'` into a 4-stage resumable wizard driven by `/api/onboarding/status`:
1. **Stage 1 — Environment Preflight**: Displays live readiness checks (Node.js, LoopX Core connectivity, `lark-cli` installation) with inline actionable remediation links/commands and a single-click re-check.
2. **Stage 2 — Agent Discovery**: Preserves existing local coding-agent discovery and selection flow, persisting the chosen default agent.
3. **Stage 3 — Feishu Bot Pairing & Test Message**: Embeds the unified Feishu pairing flow (Create/Scan, owner binding, scope-apply remediation if needed) and verifies an actual test message (`record.result === 'sent'`).
4. **Stage 4 — First-Assistant Bootstrap**: Confirms auto-hydrated meta-assistant settings (`agent`, `cwd`, `routingMode`), lets the user send or trigger the first Feishu greeting, and marks onboarding complete.

- Replace `localStorage` `calli_onboard_dismissed` reads/writes in `App.tsx` with `GET /api/onboarding/status` and `PATCH /api/onboarding/state` (performing a one-time read migration if `calli_onboard_dismissed === '1'` exists on an existing browser).
- Allow skip, pause, and reopen from Settings at any time.
- Remove the unused `ExploreDialog` import in `App.tsx` (L125).
- Follow `apps/workbench/AGENTS.md`: use `Dialog`/`Popover`/`icons.tsx`/CSS variables, and add synchronized i18n keys to `zh.ts`, `en.ts`, and `ja.ts`.

### 5.2 Structured Feishu error classification & actionable remediation

#### `@loopx/lark` (`packages/loopx-lark/src/cli-runner.ts`)
- Extend `LarkCliErrorKind` with three structured failure categories:
  - `'scope_missing'` (e.g., Feishu permission/scope error codes or missing `im:message` / event scopes),
  - `'invalid_credentials'` (e.g., invalid `app_id`/`app_secret`, expired/revoked app token),
  - `'network_error'` (e.g., `ENOTFOUND`, `ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, TLS/proxy failures).
- Update `classifyLarkCliError(error, stdout, stderr)` to match these deterministic patterns before falling back to `'cli_failed'`.

#### Workbench Daemon (`apps/workbench/packages/daemon/src/feishu-chat.ts`)
- In `FeishuChat.runSetup(kind)`: track whether the setup timer fired (`timedOut = true`) so process termination reports `reason: 'timeout'` instead of `'cli_failed'`, and run `classifyLarkCliError` on captured `stdout`/`stderr` on non-zero exit so `scope_missing`, `invalid_credentials`, and `network_error` propagate cleanly.
- In `FeishuChat.identity()`: distinguish "profile does not exist yet" (unconfigured, `reason: null`) from genuine CLI/auth/network/scope errors, preserving structured non-profile error reasons instead of collapsing `cli_failed` to `null`.
- In `FeishuChat.status()`: include `appId: id.appId` in the returned status object so the Web UI can construct direct scope-apply links.

#### Workbench Web UI (`FeishuSettingsDialog.tsx`, `feishu.ts`, `LoopxLarkBridgeSettings.tsx`, `lark-bridge.ts`)
- **Fix `FeishuSettingsDialog.tsx`**:
  - Inspect the returned record's `result` from `POST /api/feishu/test`: show `feishu.testSent` ONLY when `record.result === 'sent'`; otherwise surface an inline alert with `feishuReason(record.reason)` and remediation action.
  - Guard the Create button in `SetupPane` when `!status.cli` (using accessible ARIA/guidance per `apps/workbench/AGENTS.md`, preventing broken `409 lark-cli is not installed` clicks while explaining how to install `lark-cli`).
  - When `reason === 'scope_missing'` and `status.appId` is present, render a direct one-click remediation link built with `recommendedBotScopeApplyUrl` (`packages/loopx-lark/src/bot-scopes.ts`).
- **Update `apps/workbench/packages/web/src/feishu.ts` and `zh.ts` / `en.ts` / `ja.ts`**: map `scope_missing`, `invalid_credentials`, `network_error`, and `auth_unavailable` to clear, actionable localized copy.
- **Wire Core `/api/chat/lark/app-setups` into `LoopxLarkBridgeSettings.tsx`**: add typed client helpers in `apps/workbench/packages/web/src/loopx/lark-bridge.ts` for `POST`/`GET`/`DELETE /api/chat/lark/app-setups` (backed by `loopx/chat/server.py` and `loopx/chat/lark_api.py`) so users can initiate, poll, and cancel Core Lark app setups directly from Workbench.
- **Surface verified app readiness in `fetchLarkBridgeOptions`**: support explicit verification (`verify=true` on demand or non-blocking follow-up verification) so invalid credentials or missing bot readiness are surfaced in `LoopxLarkBridgeSettings.tsx` instead of silently masked by `verify=false`.

### 5.3 Default Feishu routing to `PersonalRouter` & versioned meta-assistant template

- **Auto-hydration after pairing**: In `FeishuChat.runSetup` (post-`create` / post-`login` completion, L808–815), when `settings.agent` or `settings.cwd` is empty, auto-hydrate from `PersonalService.resolvedSettings()` and `defaultPersonalDirectory()`. When `owner`, `agent`, and `cwd` are all valid and no `botConflict` exists, auto-set `enabled: true` and call `configure()`.
- **Routing mode on `FeishuSettings`**: Extend `FeishuSettings` with `routingMode?: 'assistant' | 'thread'` (default `'assistant'` for new setups; migration behavior for existing configured users is Open Decision OD-1).
- **Default `PersonalRouter` turn routing**:
  - When `routingMode === 'assistant'`, `FeishuChat.receive()` routes inbound text and image messages (outside explicit slash commands) through `PersonalRouter` with `personalOrigin: 'person'`, registering a turn-binding callback to `FeishuChat.onEvent` so assistant replies stream/deliver back to the originating Feishu chat.
  - Preserve existing slash commands `/new`, `/list`, and `/use` for explicit standalone coding threads, and add `/assistant` to switch the active Feishu chat back to the meta-assistant (`PersonalRouter`).
- **Versioned meta-assistant template**:
  - Add a compact, versioned LoopX meta-assistant bootstrap section to `INTRO` in `apps/workbench/packages/daemon/src/personal-router.ts` (bumping `INSTRUCTIONS_VERSION` from `2` to `3`), instructing the assistant on how to orient a new user, explain available agents/workspaces, and use scoped `loopx-context` commands with preview + owner confirmation.

### 5.4 Scoped meta-assistant control plane over Workbench Personal Unix socket

#### First-class assistant profile entity
Introduce a durable assistant profile registry persisted in Workbench daemon SQLite (`store.ts`):

```ts
export interface AssistantProfile {
  id: string;                 // stable slug/UUID
  displayName: string;        // human-readable assistant name
  instructions: string;       // scoped system instructions / persona
  agentId: string;            // base AgentInstance id
  defaultCwd: string;         // default workspace path (within allowed roots)
  feishuBinding?: {
    chatId: string;           // Feishu chat_id (DM or group)
    threadRootId?: string;    // optional topic/thread root_id
  } | null;
  createdAt: string;
  updatedAt: string;
}
```

- **Multi-assistant routing on one bot profile**: `FeishuChat.receive()` resolves the target assistant by `(chatId, threadRootId)` binding against the assistant registry on the single `FEISHU_PROFILE = 'loopx-workbench'` bot profile, falling back to the default meta-assistant (`PersonalRouter`) when unbound.

#### Scoped `loopx-context` & `PersonalService` commands
Extend `apps/workbench/packages/daemon/bin/loopx-context` (and `loopx-context-personal.mjs`) and `PersonalService` (`apps/workbench/packages/daemon/src/personal.ts`) over `LOOPX_WORKBENCH_TODO_SOCKET`:
- `loopx-context assistant list | show ID` (read-only)
- `loopx-context assistant preview-create --name NAME --agent ID --cwd DIR --instructions-file FILE [--chat-id ID]`
- `loopx-context assistant apply-create --plan-id ID`
- `loopx-context assistant bind-chat --id ID --chat-id CHAT_ID [--thread-root-id ROOT_ID]` (preview + apply)
- `loopx-context loop preview --goal-file FILE --cwd DIR [--chat-id CHAT_ID]` (delegates to `LoopxService.preview`, `apps/workbench/packages/daemon/src/adapters/loopx/service.ts` L703)
- `loopx-context loop apply --plan-id ID` (delegates to `LoopxService.apply`, L785, and optional Core Goal Channel binding APIs)

#### Two-phase preview + owner confirmation & security invariants
- Every mutating command (`assistant` create/bind, `loop` create/bind) produces a short-lived, immutable `planId` preview summarizing exact parameters (assistant name, base agent, workspace path, target chat/goal).
- Applying a `planId` requires explicit owner confirmation in Feishu (reusing existing Feishu reply/approval flows; Card 2.0 interactive buttons deferred until `#1`/`#11574` merges).
- **Security enforcement in `PersonalService`**:
  - `sessionEnvironment()` (`apps/workbench/packages/daemon/src/adapters/types.ts`, L655–688) continues stripping `LOOPX_WORKBENCH_TOKEN` and `LOOPX_WORKBENCH_HUB_TOKEN`.
  - All mutating socket handlers call `this.requireAssistant(owner)` AND verify `this.router.humanTurn(owner)` matches the active `personalOrigin: 'person'` turn; non-owner, external signal, or worker turns receive HTTP 403.

### 5.5 Component boundary & ownership table

| Boundary / Package | Authoritative owner | Responsibilities in this RFC | Explicit exclusions |
| --- | --- | --- | --- |
| `@loopx/lark` | `packages/loopx-lark/src/` | `LarkCliErrorKind` & `classifyLarkCliError` extensions; `recommendedBotScopeApplyUrl` | No Workbench daemon state or UI rendering |
| Workbench Daemon | `apps/workbench/packages/daemon/src/` | `/api/onboarding/{status,state}`, `store.hubSetting`, `FeishuChat` setup/identity/status/routing, `PersonalRouter` `INTRO` v3, `PersonalService` socket commands, `AssistantProfile` registry, `loopx-context` CLI | **MUST NOT** modify `feishu-chat-cards.ts`, `vendor/agent-lark-ui/*`, or `feishu-chat-cards.test.ts` until `#1`/`#11574` merges; no token injection in `sessionEnvironment()` |
| Workbench Web UI | `apps/workbench/packages/web/src/` | 4-stage `OnboardingDialog.tsx`, `App.tsx` cleanup, `FeishuSettingsDialog.tsx` fixes, `feishu.ts` + `zh`/`en`/`ja` locales, `LoopxLarkBridgeSettings.tsx` & `lark-bridge.ts` wiring | No native browser dialogs; no hardcoded UI copy; no client-side `localStorage` as sole onboarding authority |
| Workbench E2E | `apps/workbench/packages/e2e/` | Clean-slate onboarding timing E2E (`harness.mjs` + mock Core HTTP server); Feishu setup & remediation E2E | No live Feishu API calls; no weakening of existing specs |
| LoopX Core | `loopx/chat/`, `loopx/extensions/lark/`, `tests/extensions/` | Existing `/api/chat/lark/app-setups` & Goal Channel APIs; contract tests for setup error codes & meta-assistant bootstrap payloads | No parallel Python onboarding state machine; no breaking changes to existing CLI `loopx goal-channel` |

---

## 6. Alternatives and design choices

1. **Daemon SQLite (`store.hubSetting`) vs. browser `localStorage` for onboarding state**:
   - *Choice*: Daemon SQLite behind `/api/onboarding/{status,state}`.
   - *Trade-off*: Adds two small HTTP endpoints, but makes onboarding resumable across browsers/devices, observable by CLI/E2E harnesses, and able to combine live preflight probes with persisted progress.
2. **Scoped Unix socket (`LOOPX_WORKBENCH_TODO_SOCKET`) vs. passing `LOOPX_WORKBENCH_TOKEN` to the meta-assistant**:
   - *Choice*: Scoped Unix socket with `requireAssistant` + active `personalOrigin: 'person'` turn check.
   - *Trade-off*: Requires adding `assistant`/`loop` subcommands to `loopx-context`, but preserves the zero-token-leakage invariant so a prompt-injected worker or external signal can never call arbitrary Hub HTTP endpoints.
3. **Single `loopx-workbench` bot profile with per-chat/per-thread routing vs. separate Feishu Open Platform bot apps per assistant**:
   - *Choice*: Single `FEISHU_PROFILE = 'loopx-workbench'` profile with an `AssistantProfile` registry mapping `(chatId, threadRootId)`.
   - *Trade-off*: Assistants share one Feishu bot avatar/app identity, avoiding repeated Open Platform app creation/admin-approval delays that would violate the 3-minute onboarding target.
4. **Extending `PersonalRouter` vs. building a new "Meta-Assistant Agent Runtime"**:
   - *Choice*: Reuse `PersonalRouter` and bump `INSTRUCTIONS_VERSION` (2 → 3).
   - *Trade-off*: Keeps a single canonical assistant thread and avoids parallel router/session state machines (aligned with loopx anti-entropy governance).

---

## 7. Safety, privacy, and compatibility

- **Credential & token isolation**: `sessionEnvironment()` continues stripping `LOOPX_WORKBENCH_TOKEN`, `LOOPX_WORKBENCH_HUB_TOKEN`, and legacy aliases. `GET /api/onboarding/status` returns only boolean readiness flags, version strings, and non-secret `appId` (never `app_secret`, tokens, or local credentials).
- **Authorization & anti-forgery**: Mutating `loopx-context assistant` / `loop` commands fail closed with HTTP 403 unless: (a) called by the registered meta-assistant thread (`requireAssistant`), (b) inside an active human-initiated owner turn (`personalOrigin: 'person'`), and (c) confirmed against a valid unexpired `planId`.
- **Public/private data boundary**: All RFC artifacts, E2E fixtures, fake Lark CLI scripts, and CI scorecards use synthetic IDs/tokens only; no live Feishu credentials or private chat transcripts enter git or CI.
- **Backward compatibility**:
  - `GET /api/health` contract is unchanged.
  - Existing `/new`, `/list`, `/use` Feishu slash commands remain fully supported.
  - Existing `FeishuSettings` records without `routingMode` continue to load safely (exact default for pre-existing users gated by OD-1).
  - Existing `calli_onboard_dismissed === '1'` in `localStorage` is honored on first load so returning users are not unexpectedly re-prompted.

---

## 8. Migration and rollback

- **Onboarding state**: Additive `hubSetting` key `'onboarding'`. Rolling back Phase 1 simply ignores the key; no destructive schema migration is performed.
- **Feishu settings**: Additive optional `routingMode` field on `FeishuSettings`. Older daemons ignore unknown fields; rolling back Phase 2 reverts routing to thread-per-conversation without data loss.
- **`INSTRUCTIONS_VERSION` bump (2 → 3)**: `PersonalRouter` already checks `state.instructionsVersion !== INSTRUCTIONS_VERSION` (`personal-router.ts`, L265) to re-inject `INTRO` cleanly on the next turn. Rolling back reverts `INSTRUCTIONS_VERSION` without corrupting thread history.
- **Assistant profile registry**: Additive SQLite table/setting in `store.ts`. Rolling back Phase 3 leaves existing `PersonalRouter` and coding threads intact.

---

## 9. Validation and acceptance

### 9.1 Priority metrics

| Metric ID | Definition | Target |
| --- | --- | --- |
| `onboarding-time-to-first-feishu-reply` | Elapsed wall-clock time in deterministic clean-slate E2E from opening Workbench onboarding to receiving the first verified Feishu meta-assistant reply | `<= 180s` |
| `first-attempt-feishu-setup-success-rate` | Pass rate across the deterministic Feishu setup + structured error-remediation diagnostic matrix (happy path + all classified failure modes recovering cleanly) | `>= 95%` |
| `meta-assistant-bootstrap-success-rate` | Pass rate of clean-slate meta-assistant bootstrap (auto-hydration, `PersonalRouter` routing, preview + owner confirmation for assistant/loop creation, 403 negative-auth checks) | `>= 90%` |

### 9.2 Layered deterministic verification architecture

All verification suites reuse existing repo test runners with zero live Feishu network calls:

1. **Daemon unit & diagnostic matrix (`tsx --test` in `apps/workbench/packages/daemon`)**:
   - Extended fake Lark CLI fixtures exercising `scope_missing`, `invalid_credentials`, `network_error`, `timeout`, `cli_missing`, and profile-not-found states.
   - Tests for `/api/onboarding/{status,state}`, `FeishuChat` auto-hydration and `PersonalRouter` routing, `AssistantProfile` CRUD/routing, and HTTP 403 enforcement for non-owner/external/worker turns.
2. **Playwright E2E (`apps/workbench/packages/e2e`)**:
   - Clean-slate onboarding timing spec built on `harness.mjs` and a mock Core HTTP server, measuring `onboarding-time-to-first-feishu-reply` across desktop and mobile viewports (light & dark themes) while verifying zero regressions in `onboarding-discover.spec.mjs` and `feishu-notify-settings.spec.mjs`.
3. **Python Core contract tests (`pytest tests/extensions/`)**:
   - Contract tests verifying Core `/api/chat/lark/app-setups` error codes, verified app readiness responses, and meta-assistant Goal Channel bootstrap payload contracts.
4. **Lightweight JSON metric scorecard**:
   - A small script aggregating deterministic test outputs into a single JSON scorecard reporting all 3 metrics; rolled out in **warn-only CI mode** first before promotion to a required check (see OD-3).

### 9.3 Acceptance matrix

| Claim | Test or evidence | Required result | Boundary / exclusions |
| --- | --- | --- | --- |
| Preflight & 4-stage onboarding wizard resumable | Daemon `tsx --test` + Playwright E2E (`harness.mjs`) | `status`/`state` persist across reload; `onboarding-time-to-first-feishu-reply <= 180s` | Uses mock Core HTTP & fake Lark CLI; does not measure live Feishu OAuth latency |
| Structured Feishu error classification & UI remediation | `@loopx/lark` + Daemon `tsx --test` + Web tests | All 3 new kinds + `timeout` classified; `testFeishu` checks `record.result`; `recommendedBotScopeApplyUrl` & `/api/chat/lark/app-setups` wired; `>= 95%` matrix pass | Synthetic CLI stderr/stdout fixtures; no live Open Platform calls |
| Default Feishu routing to `PersonalRouter` | Daemon `tsx --test` | Auto-hydration populates `agent`/`cwd`/`enabled`; text/image turns hit `PersonalRouter` with `personalOrigin: 'person'`; `/new`, `/list`, `/use`, `/assistant` work | Does not modify Card 2.0 files (`#1`/`#11574`) |
| Scoped meta-assistant control plane & security | Daemon `tsx --test` + `pytest tests/extensions/` | Preview + confirm required; `LOOPX_WORKBENCH_*TOKEN` stripped; non-owner/worker turns return HTTP 403; `>= 90%` bootstrap pass | Single `loopx-workbench` bot profile; no per-assistant Open Platform apps |
| Bilingual RFC & docs governance (this PR) | `python3 scripts/check_rfc_bilingual.py`, `python3 scripts/generate_rfc_status_index.py --check`, `python3 examples/docs-governance-smoke.py` | All exit 0 | Doc-only; certifies spec and repo hygiene, not runtime implementation |

---

## 10. Operational contract

- **Typed failure visibility**: Every Feishu setup, login, or test-message failure surfaces a typed `reason` code (`cli_missing`, `bot_not_ready`, `scope_missing`, `invalid_credentials`, `network_error`, `timeout`, `auth_unavailable`, `console_off`, `bus_busy`, `cli_failed`) with localized remediation copy and, where applicable, a direct scope-apply URL.
- **Fail-closed defaults**: Unbound or unconfirmed mutations fail closed (HTTP 403 or expired `planId`); `botConflict` detection continues preventing dual-consumer event bus contention on the same Feishu App.
- **Timeout & cancellation**: `FeishuChat.runSetup` honors `setupTimeoutMs` and `cancelSetup()`, always cleaning up `setupChild` and reporting `'timeout'` rather than leaving stuck `'waiting'` UI states.
- **Re-entry**: Operators can reopen the onboarding wizard from Settings at any time without wiping existing agents, threads, or Feishu bindings.

---

## 11. Normative delivery plan

Implementation is split into 4 small, independently reviewable, atomic PR phases. Every phase respects the Card 2.0 exclusion boundary (§3) until `JustinIanAI/loopx#1` / upstream `#11574` is merged.

| Phase | Scope & shipped behavior | Entry gate | Exit evidence | Rollback |
| --- | --- | --- | --- | --- |
| **Phase 1: Error diagnostics & remediation + Onboarding state machine & 4-stage wizard** | Extend `LarkCliErrorKind` / `classifyLarkCliError`; fix `FeishuChat` `runSetup`/`identity`/`status`; fix `FeishuSettingsDialog.tsx` (`record.result`, Create guard, scope URL) + `feishu.ts` + `zh`/`en`/`ja` locales; wire `/api/chat/lark/app-setups` & verified readiness in `LoopxLarkBridgeSettings.tsx`; add `GET /api/onboarding/status`, `PATCH /api/onboarding/state`, and 4-stage `OnboardingDialog.tsx`; remove unused `ExploreDialog` import | Owner approval of this RFC | Daemon `tsx --test` error matrix + onboarding API tests; Web `npm run typecheck && npm test && npm run build`; Playwright screenshot verification (desktop + mobile, light + dark) | Revert Phase 1 PRs; `hubSetting('onboarding')` is inert |
| **Phase 2: `PersonalRouter` default Feishu routing & meta-assistant template** | Auto-hydrate `agent`/`cwd`/`enabled` after Feishu setup/login; add `routingMode` (`assistant` \| `thread`) to `FeishuSettings`; route default Feishu text/image turns through `PersonalRouter` with `personalOrigin: 'person'` and `FeishuChat.onEvent` callbacks; bump `INSTRUCTIONS_VERSION` (2 → 3) with meta-assistant `INTRO`; preserve `/new`, `/list`, `/use` and add `/assistant` | Phase 1 merged + OD-1 signed off | Daemon `tsx --test` routing & hydration tests; existing Feishu & personal router tests green | Revert Phase 2 PR; `FeishuSettings.routingMode` ignored cleanly |
| **Phase 3: Scoped meta-assistant control plane, assistant registry & Loop/chat binding** | Add `AssistantProfile` registry in `store.ts`; multi-assistant per-chat/per-thread routing on `FEISHU_PROFILE = 'loopx-workbench'`; extend `loopx-context` & `PersonalService` over `LOOPX_WORKBENCH_TODO_SOCKET` with `assistant` and `loop` preview/apply commands; wire `LoopxService.preview`/`apply` & Core Goal Channel APIs; enforce HTTP 403 negative-auth boundaries | Phase 2 merged + OD-2 & OD-4 signed off | Daemon `tsx --test` control-plane + 403 security tests; `pytest tests/extensions/` contract tests | Revert Phase 3 PR; existing `PersonalRouter` and coding threads unaffected |
| **Phase 4: Layered verification suites & CI scorecard** | Add clean-slate Playwright E2E onboarding timing spec (`harness.mjs` + mock Core HTTP); add daemon diagnostic matrix & Python contract suite; add lightweight JSON scorecard script emitting all 3 priority metrics in warn-only CI mode | Phases 1–3 merged + OD-3 signed off | Scorecard JSON passes all 3 targets locally (`<= 180s`, `>= 95%`, `>= 90%`) with zero live Feishu network calls; warn-only CI green | Remove/disable scorecard CI job without touching runtime code |

---

## 12. Open decisions

Each unresolved decision below requires explicit sign-off from `@JustinIanAI` before the dependent implementation phase merges:

1. **OD-1 — Default `routingMode` (`assistant` vs `thread`) for existing configured users**:
   - *Owner*: `@JustinIanAI`
   - *Dependent milestone*: Phase 2
   - *Options*:
     - (A) Default `'assistant'` for **new** setups only; preserve `'thread'` for pre-existing `FeishuSettings` records that already have `enabled: true` and `agent` set.
     - (B) Default `'assistant'` for all users (new and existing), with an explicit banner/notice and `/new` or Settings toggle to switch back to `'thread'`.
   - *Recommendation*: Option (A) — delivers zero-config meta-assistant to every new 3-minute onboarding user while avoiding surprising existing Feishu users on upgrade.
   - *Evidence needed*: Owner product preference.

2. **OD-2 — Confirmation UX granularity for assistant and Loop creation from Feishu**:
   - *Owner*: `@JustinIanAI`
   - *Dependent milestone*: Phase 3
   - *Options*:
     - (A) Require explicit two-phase preview + owner confirmation for **every** `assistant` create/bind and `loop` create/bind mutation.
     - (B) Require explicit two-phase confirmation for `loop` create/bind (which consumes quota/tokens and touches Core Goals), while allowing single-turn owner-requested `assistant` profile creation with an undo/delete command.
   - *Recommendation*: Option (A) — uniform safety contract aligned with Invariant 3 and Core Steward `/confirm` semantics.
   - *Evidence needed*: Owner UX vs. safety preference.

3. **OD-3 — Warn-only to required CI promotion criteria for the 3-metric scorecard**:
   - *Owner*: `@JustinIanAI`
   - *Dependent milestone*: Phase 4
   - *Options*:
     - (A) Promote from warn-only to required PR check after 14 consecutive green `main` runs with zero flake on the 3-metric scorecard.
     - (B) Keep the Playwright timing metric (`<= 180s`) warn-only (due to runner variance) while promoting the deterministic setup-matrix (`>= 95%`) and bootstrap-contract (`>= 90%`) checks to required.
   - *Recommendation*: Option (B) — prevents CI runner jitter from flaking unrelated PRs while strictly gating functional regressions.
   - *Evidence needed*: Baseline runner timing stability observed during Phase 4 warn-only soak.

4. **OD-4 — Card 2.0 PR (`JustinIanAI/loopx#1` / upstream `#11574`) merge ordering and confirmation upgrade trigger**:
   - *Owner*: `@JustinIanAI`
   - *Dependent milestone*: Phase 3 (confirmation UX)
   - *Options*:
     - (A) Ship Phase 3 using existing text/reply confirmation flows (zero edits to Card 2.0 files) and add Card 2.0 interactive confirm/cancel buttons in a tiny follow-up PR after `#1`/`#11574` merges.
     - (B) Hold Phase 3 until `#1`/`#11574` merges so interactive Card 2.0 confirmation ships directly in Phase 3.
   - *Recommendation*: Option (A) — unblocks Phases 1–3 immediately with zero merge-conflict risk against `#1`/`#11574`.
   - *Evidence needed*: Owner merge timeline for `JustinIanAI/loopx#1`.

---

## Appendix A: Execution ledger (non-normative)

Dated execution checkpoints for shipped implementation slices will live in `ledger/workbench-onboarding-feishu-meta-assistant-v0/` (see [ledger/README.md](ledger/README.md)), one `YYYY-MM-DD-slug.md` + `.zh-CN.md` pair per slice. No runtime slices have shipped yet (`Delivery maturity: Proposal`).

## Appendix B: Decision log

| Date | Decision | Owner / approval | Alternatives | Normative sections changed |
| --- | --- | --- | --- | --- |
| 2026-12-24 | Initial v0 architecture RFC published for owner review (OD-1 through OD-4 open) | Pending `@JustinIanAI` review | See §6 and Appendix D | Initial publication (§1–§12) |

## Appendix C: Evidence registry

| Evidence id | Claim | Baseline / environment | Artifact or command | Result | Privacy / validity boundary |
| --- | --- | --- | --- | --- | --- |
| E1 | All 5 current-system gaps, file paths, and symbol references verified on `main @ a3a5c2f7cd` | `JustinIanAI/loopx` `main @ a3a5c2f7cd` | Static source inspection of `apps/workbench/`, `packages/loopx-lark/`, `loopx/chat/`, `loopx/extensions/lark/` | Verified | Public source only; no runtime execution |
| E2 | Bilingual RFC pairing, status index, and docs governance checks pass | `JustinIanAI/loopx` RFC PR branch | `python3 scripts/check_rfc_bilingual.py`, `python3 scripts/generate_rfc_status_index.py --check`, `python3 examples/docs-governance-smoke.py` | Verified on PR head | Static doc governance only; does not certify runtime behavior |

## Appendix D: Rejected or superseded alternatives

1. **Per-assistant Feishu Open Platform bot apps**: Rejected for v0 because provisioning, configuring event subscriptions, and securing tenant admin approval for a new Open Platform app per assistant adds minutes to hours of manual friction, violating the `<= 180s` onboarding target and multiplying event-bus conflict surface. Could be revisited post-v0 if enterprise tenants require distinct bot avatars/permissions per assistant.
2. **Exposing `LOOPX_WORKBENCH_TOKEN` to the personal assistant subprocess**: Rejected because it breaks the `sessionEnvironment()` security boundary (`apps/workbench/packages/daemon/src/adapters/types.ts`, L655–688) and allows any prompt-injected tool call or spawned child process to bypass owner-turn authorization.
3. **Expanding `GET /api/health` with live preflight and `lark-cli` probes**: Rejected because `GET /api/health` is used for fast liveness checks; spawning `lark-cli` or probing Core on every health poll would add latency and transient failures to unrelated probes.
