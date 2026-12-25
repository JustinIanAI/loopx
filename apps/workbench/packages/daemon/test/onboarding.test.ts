import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createRawHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentAdapter } from '../src/adapters/types.js';
import { AgyAdapter } from '../src/adapters/agy.js';
import { AttachmentStore } from '../src/attachments.js';
import { createHttpServer } from '../src/http.js';
import { checkNodeRuntime, computeNextStage, type OnboardingStatus } from '../src/onboarding.js';
import { Store } from '../src/store.js';
import { ThreadManager } from '../src/threads.js';
import { Workdirs } from '../src/workdirs.js';

const here = dirname(fileURLToPath(import.meta.url));
const TOKEN = 'onboarding-test-token-12345';
const auth = { Authorization: `Bearer ${TOKEN}` };

let server: Server;
let base: string;
let coreServer: Server;
let coreUrl: URL;
let coreHealthy = false;
let dataDir: string;
let workdir: string;
let store: Store;
let manager: ThreadManager;
let adapters: Map<string, AgentAdapter>;

async function req(path: string, init: RequestInit = {}, withAuth = true): Promise<Response> {
  const headers = { 'Content-Type': 'application/json', ...(withAuth ? auth : {}), ...(init.headers ?? {}) };
  return fetch(base + path, { ...init, headers });
}

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'loopx-onboard-data-'));
  workdir = mkdtempSync(join(tmpdir(), 'loopx-onboard-work-'));

  coreServer = createRawHttpServer((rq, rs) => {
    if (rq.url === '/healthz' && coreHealthy) {
      rs.writeHead(200, { 'Content-Type': 'application/json' });
      rs.end(JSON.stringify({ ok: true }));
      return;
    }
    rs.writeHead(503, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify({ ok: false }));
  });
  await new Promise<void>((resolve) => coreServer.listen(0, '127.0.0.1', () => resolve()));
  const corePort = (coreServer.address() as AddressInfo).port;
  coreUrl = new URL(`http://127.0.0.1:${corePort}`);

  adapters = new Map<string, AgentAdapter>();
  store = new Store(dataDir);
  manager = new ThreadManager(
    store,
    adapters,
    new Workdirs([workdir], join(dataDir, 'workdirs.json'), join(dataDir, 'scratch')),
    new AttachmentStore(dataDir),
  );
  server = createHttpServer({ manager, token: TOKEN, webDir: null, version: 'test', coreUrl });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  base = `http://127.0.0.1:${port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await new Promise<void>((resolve) => coreServer.close(() => resolve()));
  store.close();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(workdir, { recursive: true, force: true });
});

test('GET /api/health stays unauthenticated while /api/onboarding/status requires auth', async () => {
  const health = await req('/api/health', {}, false);
  assert.equal(health.status, 200);
  const healthBody = (await health.json()) as { ok: boolean; version: string };
  assert.equal(healthBody.ok, true);

  const unauth = await req('/api/onboarding/status', {}, false);
  assert.equal(unauth.status, 401);
});

test('GET /api/onboarding/status aggregates preflight, agents, feishu, and assistant readiness', async () => {
  coreHealthy = false;
  const res = await req('/api/onboarding/status');
  assert.equal(res.status, 200);
  const status = (await res.json()) as OnboardingStatus;

  assert.equal(status.shouldAutoOpen, true);
  assert.equal(status.nextStage, 'preflight');
  assert.equal(status.state.completed, false);
  assert.equal(status.state.dismissed, false);
  assert.equal(status.state.feishuSkipped, false);

  // Node check passes on Node 22+
  assert.equal(status.preflight.node.ok, true);
  assert.equal(status.preflight.node.required, '>=22');

  // Core is unreachable initially
  assert.equal(status.preflight.core.ok, false);
  assert.equal(status.preflight.core.status, 'unreachable');
  assert.equal(status.preflight.core.remediation, 'loopx serve');

  // Flip Core healthy and verify immediate update on re-check
  coreHealthy = true;
  const recheck = await req('/api/onboarding/status');
  assert.equal(recheck.status, 200);
  const updated = (await recheck.json()) as OnboardingStatus;
  assert.equal(updated.preflight.core.ok, true);
  assert.equal(updated.preflight.core.status, 'reachable');
  assert.equal(updated.preflight.core.remediation, null);

  // No agents configured yet
  assert.equal(updated.agents.available, 0);
  assert.equal(updated.agents.ready, false);

  // Assistant directory falls back to default personal directory
  assert.ok(updated.assistant.directory.length > 0);
});

test('PATCH /api/onboarding/state validates input and persists state in store.hubSetting', async () => {
  const badStage = await req('/api/onboarding/state', {
    method: 'PATCH',
    body: JSON.stringify({ currentStage: 'invalid-stage' }),
  });
  assert.equal(badStage.status, 400);

  const badType = await req('/api/onboarding/state', {
    method: 'PATCH',
    body: JSON.stringify({ dismissed: 'yes' }),
  });
  assert.equal(badType.status, 400);

  // Advance to agents stage
  const toAgents = await req('/api/onboarding/state', {
    method: 'PATCH',
    body: JSON.stringify({ currentStage: 'agents' }),
  });
  assert.equal(toAgents.status, 200);
  const agentsStatus = (await toAgents.json()) as OnboardingStatus;
  assert.equal(agentsStatus.state.currentStage, 'agents');
  assert.equal(agentsStatus.nextStage, 'agents');
  assert.ok(agentsStatus.state.updatedAt);

  // Dismiss wizard and verify persistence
  const dismissed = await req('/api/onboarding/state', {
    method: 'PATCH',
    body: JSON.stringify({ dismissed: true }),
  });
  assert.equal(dismissed.status, 200);
  const dismissedStatus = (await dismissed.json()) as OnboardingStatus;
  assert.equal(dismissedStatus.state.dismissed, true);
  assert.equal(dismissedStatus.shouldAutoOpen, false);

  // Verify persisted directly in hubSetting
  const stored = store.hubSetting<Record<string, unknown> | null>('onboarding.state', null);
  assert.ok(stored);
  assert.equal(stored.dismissed, true);
  assert.equal(stored.currentStage, 'agents');

  // Resume, add an available agent, skip Feishu, and complete assistant setup
  adapters.set('agy', new AgyAdapter([process.execPath, join(here, 'fixtures', 'fake-agy.mjs')]));
  const resumed = await req('/api/onboarding/state', {
    method: 'PATCH',
    body: JSON.stringify({ dismissed: false, currentStage: 'feishu' }),
  });
  const resumedStatus = (await resumed.json()) as OnboardingStatus;
  assert.equal(resumedStatus.shouldAutoOpen, true);
  assert.equal(resumedStatus.agents.ready, true);
  assert.equal(resumedStatus.nextStage, 'feishu');

  const skippedFeishu = await req('/api/onboarding/state', {
    method: 'PATCH',
    body: JSON.stringify({ feishuSkipped: true, currentStage: 'assistant' }),
  });
  const skippedStatus = (await skippedFeishu.json()) as OnboardingStatus;
  assert.equal(skippedStatus.stages.feishu.skipped, true);
  assert.equal(skippedStatus.stages.feishu.complete, true);
  assert.equal(skippedStatus.nextStage, 'assistant');

  const completed = await req('/api/onboarding/state', {
    method: 'PATCH',
    body: JSON.stringify({ completed: true, dismissed: false, currentStage: 'assistant' }),
  });
  const completedStatus = (await completed.json()) as OnboardingStatus;
  assert.equal(completedStatus.state.completed, true);
  assert.equal(completedStatus.shouldAutoOpen, false);
  assert.equal(completedStatus.stages.assistant.complete, true);
});

test('checkNodeRuntime and computeNextStage edge cases', () => {
  assert.equal(checkNodeRuntime('v20.11.0').ok, false);
  assert.ok(checkNodeRuntime('v20.11.0').remediation?.includes('22'));
  assert.equal(checkNodeRuntime('v22.0.0').ok, true);
  assert.equal(checkNodeRuntime('v22.0.0').remediation, null);

  assert.equal(
    computeNextStage(
      { completed: false, dismissed: false, feishuSkipped: false, currentStage: 'preflight', updatedAt: null },
      false,
      false,
    ),
    'preflight',
  );
  assert.equal(
    computeNextStage(
      { completed: false, dismissed: false, feishuSkipped: false, currentStage: 'agents', updatedAt: '2026-01-01T00:00:00Z' },
      false,
      false,
    ),
    'agents',
  );
  assert.equal(
    computeNextStage(
      { completed: false, dismissed: false, feishuSkipped: false, currentStage: 'agents', updatedAt: '2026-01-01T00:00:00Z' },
      true,
      false,
    ),
    'feishu',
  );
  assert.equal(
    computeNextStage(
      { completed: false, dismissed: false, feishuSkipped: true, currentStage: 'feishu', updatedAt: '2026-01-01T00:00:00Z' },
      true,
      true,
    ),
    'assistant',
  );
});
