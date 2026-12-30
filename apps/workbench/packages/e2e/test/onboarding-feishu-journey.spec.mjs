/**
 * End-to-end verification for clean-slate Workbench onboarding to first Feishu reply:
 * 1. Start with empty agent config and unconfigured Feishu bot
 * 2. Load Workbench UI -> auto-discover and connect local agent (`agy2`)
 * 3. Pair Feishu bot via QR setup flow -> enable bot with discovered agent
 * 4. Create default meta-assistant and verify secondary assistant + loop bootstrap against Mock Core
 * 5. Deliver inbound Feishu message -> verify first outbound Feishu reply
 * 6. Assert wall-clock elapsed time < 180s and emit `onboarding-time-to-first-feishu-reply`
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { api, launchBrowser, openUi, repoRoot, startDaemon } from '../harness.mjs';

const fixtures = join(repoRoot, 'daemon', 'test', 'fixtures');
const MAX_ONBOARDING_SECONDS = 180;
const BINDING_ID = 'f1e2d3c4b5a6f1e2d3c4b5a6';

function setupIsolatedBin() {
  const dir = mkdtempSync(join(tmpdir(), 'loopx-onboard-e2e-bin-'));
  symlinkSync(process.execPath, join(dir, 'node'));
  writeFileSync(
    join(dir, 'agy2'),
    `#!/bin/sh\nexec "${process.execPath}" "${join(fixtures, 'fake-agy.mjs')}" "$@"\n`,
    { mode: 0o755 },
  );
  return {
    dir,
    path: `${dir}:/usr/local/bin:/usr/bin:/bin`,
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Mock Core HTTP server modeled on feishu-notify-settings.spec.mjs with bootstrap endpoints. */
function startMockCore() {
  const state = {
    registeredAssistants: [],
    createdLoops: [],
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    res.setHeader('Content-Type', 'application/json');
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      if (url.pathname === '/status.json') {
        res.end(
          JSON.stringify({
            ok: true,
            served_at: new Date().toISOString(),
            run_history: { goals: [] },
            goal_channel_notification_projection: { goals: [] },
            attention_queue: { items: [] },
          }),
        );
        return;
      }
      if (url.pathname === '/api/chat/lark/private-conversations' && req.method === 'GET') {
        res.end(
          JSON.stringify({
            ok: true,
            revision: 1,
            app_steward_binding_id: BINDING_ID,
            connections: [],
            stop_recoveries: [],
          }),
        );
        return;
      }
      if (url.pathname === '/api/chat/lark/connections') {
        res.end(JSON.stringify({ ok: true, connections: [] }));
        return;
      }
      if (url.pathname === '/api/chat/goal-channel/targets') {
        res.end(JSON.stringify({ ok: true, targets: [] }));
        return;
      }
      if (url.pathname === '/api/chat/lark/apps') {
        res.end(
          JSON.stringify({
            ok: true,
            apps: [{ app_ref: 'loopx-workbench', label: 'Workbench Bot', brand: 'feishu', active: true, ready: true }],
          }),
        );
        return;
      }
      if (url.pathname === '/api/chat/projects') {
        res.end(JSON.stringify({ ok: true, projects: [{ project_ref: 'proj-onboard', title: 'Onboarding Workspace', grant: 'workspace_write' }] }));
        return;
      }
      if (url.pathname === '/api/chat/capabilities') {
        res.end(
          JSON.stringify({
            ok: true,
            adapters: [{ agent_id: 'agy2', display_name: 'agy2', available: true }],
            lark_cli: { available: true },
          }),
        );
        return;
      }
      if (url.pathname === '/api/chat/goals/agents' && req.method === 'POST') {
        if (!body.goal_id || !body.agent_id || typeof body.agent_id !== 'string') {
          res.statusCode = 400;
          res.end(JSON.stringify({ ok: false, error: 'goal_id and agent_id are required' }));
          return;
        }
        state.registeredAssistants.push(body);
        res.statusCode = 201;
        res.end(
          JSON.stringify({
            ok: true,
            schema_version: 'loopx_chat_goal_agent_register_v1',
            goal_id: body.goal_id,
            agent_id: body.agent_id,
            registered_agents: state.registeredAssistants.map((a) => a.agent_id),
            changed: true,
            written: true,
          }),
        );
        return;
      }
      if (url.pathname === '/api/chat/goals/loops' && req.method === 'POST') {
        if (!body.loop_id || !body.goal_id || !body.objective || !body.assistant_id) {
          res.statusCode = 400;
          res.end(JSON.stringify({ ok: false, error: 'loop_id, goal_id, objective, and assistant_id are required' }));
          return;
        }
        state.createdLoops.push(body);
        res.statusCode = 201;
        res.end(
          JSON.stringify({
            ok: true,
            schema_version: 'loopx_meta_assistant_loop_v1',
            loop_id: body.loop_id,
            goal_id: body.goal_id,
            assistant_id: body.assistant_id,
            feishu_binding_id: body.feishu_binding_id ?? BINDING_ID,
            autonomy_mode: body.autonomy_mode ?? 'propose',
            status: 'active',
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ ok: false, error: 'not_found' }));
    });
  });

  return { server, state };
}

async function waitFor(predicate, label, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

test('clean-slate onboarding through agent discovery, Feishu setup, meta-assistant creation, and first Feishu reply completes under 180s', { timeout: 180_000 }, async () => {
  const isolated = setupIsolatedBin();
  const { server: coreServer, state: coreState } = startMockCore();
  await new Promise((resolveListen) => coreServer.listen(0, '127.0.0.1', resolveListen));
  const corePort = coreServer.address().port;
  const coreBase = `http://127.0.0.1:${corePort}`;

  const larkDir = mkdtempSync(join(tmpdir(), 'loopx-onboard-lark-'));
  const larkConfig = join(larkDir, 'config.json');
  const larkEvents = join(larkDir, 'events.ndjson');
  const larkLog = join(larkDir, 'calls.ndjson');
  const initialLarkConfig = { configured: false, setupWait: true, openId: 'ou_owner' };
  writeFileSync(larkConfig, JSON.stringify(initialLarkConfig));
  writeFileSync(larkEvents, '');
  writeFileSync(larkLog, '');

  let daemon;
  let browser;
  const startedAt = performance.now();

  try {
    daemon = await startDaemon({
      LOOPX_WORKBENCH_AGENTS_JSON: JSON.stringify({ agents: [] }),
      LOOPX_WORKBENCH_LOOPX_CORE_URL: coreBase,
      LOOPX_WORKBENCH_LARK_CLI: resolve(fixtures, 'fake-lark-feishu.mjs'),
      FAKE_LARK_CONFIG: larkConfig,
      FAKE_LARK_EVENTS: larkEvents,
      FAKE_LARK_LOG: larkLog,
      PATH: isolated.path,
    });
    browser = await launchBrowser();
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      colorScheme: 'light',
    });

    try {
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', (err) => pageErrors.push(String(err)));

      // Step 1: Initial Workbench load with empty agent config -> agent discovery modal
      await openUi(page, daemon);
      const askDialog = page.locator('.onboard-dialog');
      await askDialog.waitFor({ timeout: 15_000 });
      await page.getByRole('button', { name: '自动发现', exact: true }).click();

      const resultsDialog = page.locator('.onboard-dialog-results');
      await resultsDialog.waitFor({ timeout: 15_000 });
      await page.locator('.onboard-row-installed').filter({ hasText: 'agy2' }).waitFor();
      await page.getByRole('button', { name: /连接 1 个/, exact: true }).click();
      await resultsDialog.waitFor({ state: 'detached', timeout: 15_000 });

      const agents = await (await api(daemon, '/api/agents')).json();
      assert.ok(agents.some((a) => a.id === 'agy2' && a.available), 'discovered agy2 agent must be available');

      // Step 2: Navigate to Feishu Integrations -> pair bot via QR flow
      await page.evaluate(() => {
        location.hash = '#/settings/feishu-integrations/bot';
      });
      const botGroup = page.locator('[data-settings-group="bot"]');
      await botGroup.waitFor({ timeout: 15_000 });

      const createBotBtn = botGroup.getByRole('button', { name: '创建飞书机器人', exact: true });
      await createBotBtn.waitFor({ timeout: 15_000 });
      await createBotBtn.click();

      // Verify authorization URL is displayed while waiting for Feishu QR approval
      const authLink = botGroup.locator('.feishu-link');
      await authLink.waitFor({ timeout: 15_000 });
      const authHref = await authLink.getAttribute('href');
      assert.ok(authHref?.startsWith('https://'), `expected authorization URL, got ${authHref}`);

      // Simulate user approving QR code in Feishu
      writeFileSync(larkConfig, JSON.stringify({ ...initialLarkConfig, setupFinish: true }));

      // Wait for setup completion and configured controls to appear
      const feishuSwitch = botGroup.getByRole('switch', { name: '飞书对话', exact: true });
      await feishuSwitch.waitFor({ timeout: 15_000 });

      // Enable Feishu bot bound to discovered `agy2` agent and daemon workdir
      const saveRes = await api(daemon, '/api/feishu/settings', {
        method: 'PUT',
        body: JSON.stringify({
          enabled: true,
          agent: 'agy2',
          cwd: daemon.workdir,
          owner: 'ou_owner',
          echoWeb: false,
        }),
      });
      assert.equal(saveRes.status, 200);

      await waitFor(async () => {
        const st = await (await api(daemon, '/api/feishu/status')).json();
        return st.configured && st.botReady && st.realtime === 'live';
      }, 'Feishu bot realtime live');

      if (process.env.LOOPX_ONBOARDING_SHOT_PATH) {
        await page.reload();
        await page.locator('[data-settings-group="bot"]').waitFor({ timeout: 15_000 });
        await page.waitForTimeout(300);
        mkdirSync(dirname(process.env.LOOPX_ONBOARDING_SHOT_PATH), { recursive: true });
        await page.screenshot({ path: process.env.LOOPX_ONBOARDING_SHOT_PATH });
      }

      // Step 3: Default meta-assistant creation + secondary assistant and loop bootstrap via Mock Core
      const metaThreadRes = await api(daemon, '/api/threads', {
        method: 'POST',
        body: JSON.stringify({
          agent: 'agy2',
          cwd: daemon.workdir,
          title: 'Default Meta-Assistant',
        }),
      });
      assert.equal(metaThreadRes.status, 201);
      const metaThread = await metaThreadRes.json();
      assert.ok(metaThread.id, 'default meta-assistant thread must have an id');

      const secondaryRes = await fetch(`${coreBase}/api/chat/goals/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          goal_id: 'meta-bootstrap-goal',
          agent_id: 'secondary-assistant',
          require_new: true,
        }),
      });
      assert.equal(secondaryRes.status, 201);
      const secondaryPayload = await secondaryRes.json();
      assert.equal(secondaryPayload.ok, true);
      assert.equal(secondaryPayload.schema_version, 'loopx_chat_goal_agent_register_v1');

      const loopRes = await fetch(`${coreBase}/api/chat/goals/loops`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          loop_id: 'onboarding-health-loop',
          goal_id: 'meta-bootstrap-goal',
          objective: 'Verify onboarding Feishu reply loop',
          assistant_id: 'secondary-assistant',
          feishu_binding_id: BINDING_ID,
          autonomy_mode: 'propose',
        }),
      });
      assert.equal(loopRes.status, 201);
      const loopPayload = await loopRes.json();
      assert.equal(loopPayload.ok, true);
      assert.equal(loopPayload.schema_version, 'loopx_meta_assistant_loop_v1');
      assert.equal(coreState.registeredAssistants.length, 1);
      assert.equal(coreState.createdLoops.length, 1);

      // Step 4: Deliver first inbound Feishu message and wait for first outbound Feishu reply
      const inboundMessageId = 'om_onboard_first_1';
      appendFileSync(
        larkEvents,
        JSON.stringify({
          message_id: inboundMessageId,
          chat_id: 'oc_private',
          chat_type: 'p2p',
          sender_id: 'ou_owner',
          sender_type: 'user',
          message_type: 'text',
          content: 'hello from feishu onboarding',
        }) + '\n',
      );

      const firstReply = await waitFor(() => {
        const lines = readFileSync(larkLog, 'utf8').split('\n').filter(Boolean);
        for (const line of lines) {
          const entry = JSON.parse(line);
          if (
            entry.args?.[2] === 'api'
            && entry.args?.[3] === 'POST'
            && entry.args?.[4] === `/open-apis/im/v1/messages/${inboundMessageId}/reply`
          ) {
            return entry;
          }
        }
        return null;
      }, 'first outbound Feishu reply', 30_000);

      assert.ok(firstReply, 'expected first outbound Feishu reply');
      assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);

      const elapsedSeconds = Number(((performance.now() - startedAt) / 1000).toFixed(3));
      assert.ok(
        elapsedSeconds < MAX_ONBOARDING_SECONDS,
        `onboarding-time-to-first-feishu-reply ${elapsedSeconds}s exceeded ${MAX_ONBOARDING_SECONDS}s limit`,
      );

      const metricsReport = {
        schema_version: 'onboarding_e2e_report_v1',
        metric: 'onboarding-time-to-first-feishu-reply',
        value: elapsedSeconds,
        unit: 'seconds',
        target: MAX_ONBOARDING_SECONDS,
        passed: elapsedSeconds < MAX_ONBOARDING_SECONDS,
        meta_assistant_thread_id: metaThread.id,
        secondary_assistant_id: secondaryPayload.agent_id,
        loop_id: loopPayload.loop_id,
        inbound_message_id: inboundMessageId,
      };

      if (process.env.LOOPX_ONBOARDING_METRICS_OUT) {
        mkdirSync(dirname(process.env.LOOPX_ONBOARDING_METRICS_OUT), { recursive: true });
        writeFileSync(process.env.LOOPX_ONBOARDING_METRICS_OUT, JSON.stringify(metricsReport, null, 2) + '\n');
      }
    } finally {
      await context.close();
    }
  } finally {
    await browser?.close();
    await daemon?.stop();
    await new Promise((resolveClose) => coreServer.close(resolveClose));
    rmSync(larkDir, { recursive: true, force: true });
    isolated.cleanup();
  }
});
