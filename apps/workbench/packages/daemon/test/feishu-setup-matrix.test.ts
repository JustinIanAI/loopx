import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { AttachmentStore } from '../src/attachments.js';
import { ClaudeAcpAdapter } from '../src/adapters/claude.js';
import { LarkChannel } from '../src/channels/lark.js';
import { FeishuChat } from '../src/feishu-chat.js';
import {
  classifyFeishuSetupDiagnostic,
  feishuSetupDiagnosticForCode,
  type FeishuSetupDiagnosticCode,
} from '../src/feishu-setup-diagnostics.js';
import type { PersonalService } from '../src/personal.js';
import { Store } from '../src/store.js';
import { ThreadManager } from '../src/threads.js';
import { Workdirs } from '../src/workdirs.js';

const RAW_STDERR_SENTINELS = [
  'RAW_STDERR_SENTINEL_SCOPE_SECRET',
  'RAW_STDERR_SENTINEL_CRED_SECRET',
  'RAW_STDERR_SENTINEL_NET_SECRET',
  'RAW_STDERR_SENTINEL_RATE_SECRET',
  'RAW_STDERR_SENTINEL_AUTH_SECRET',
  'untrusted CLI diagnostics must not leak',
];

const pause = (ms = 20) => new Promise<void>(resolvePause => setTimeout(resolvePause, ms));
async function wait(predicate: () => boolean | Promise<boolean>, label: string, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await pause();
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function assertNoRawStderrLeak(payload: unknown): void {
  const serialized = JSON.stringify(payload);
  for (const sentinel of RAW_STDERR_SENTINELS) {
    assert.equal(serialized.includes(sentinel), false, `raw CLI stderr leaked: ${sentinel}`);
  }
}

function createFeishuHarness(config: Record<string, unknown>, opts: { missingCli?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'loopx-feishu-matrix-'));
  const configPath = join(dir, 'config.json');
  const eventsPath = join(dir, 'events.ndjson');
  const logPath = join(dir, 'calls.ndjson');
  writeFileSync(configPath, JSON.stringify(config));
  writeFileSync(eventsPath, '');
  writeFileSync(logPath, '');

  const store = new Store(dir);
  const adapters = new Map([['claude', new ClaudeAcpAdapter([process.execPath, '-e', 'process.exit(0)'])]]);
  const manager = new ThreadManager(store, adapters, new Workdirs([dir], join(dir, 'dirs')), new AttachmentStore(dir));
  const executable = opts.missingCli
    ? join(dir, 'missing-lark-cli')
    : resolve('test/fixtures/fake-lark-feishu.mjs');
  const chat = new FeishuChat(store, manager, {
    executable,
    env: {
      ...process.env,
      FAKE_LARK_CONFIG: configPath,
      FAKE_LARK_EVENTS: eventsPath,
      FAKE_LARK_LOG: logPath,
    },
    setupTimeoutMs: 5_000,
  });

  return {
    chat,
    dir,
    changeConfig(patch: Record<string, unknown>) {
      const next = { ...config, ...patch };
      Object.assign(config, patch);
      writeFileSync(configPath, JSON.stringify(next));
    },
    async close() {
      await chat.dispose();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function createChannelHarness(config: Record<string, unknown>, opts: { missingCli?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'loopx-lark-channel-matrix-'));
  const dataPath = join(dir, 'fixture.json');
  const logPath = join(dir, 'calls.jsonl');
  writeFileSync(dataPath, JSON.stringify(config));
  writeFileSync(logPath, '');

  const store = new Store(dir);
  const personal = {
    directory: () => dir,
    manager: { broadcastTodo() {}, startTurn: async () => ({ turnId: 't_1' }) },
    router: { status: () => ({ threadId: 'router' }), receiveSignals: async () => ({ threadId: 'router' }) },
  } as unknown as Pick<PersonalService, 'directory' | 'router' | 'manager'>;
  const executable = opts.missingCli
    ? join(dir, 'missing-lark-cli')
    : resolve('test/fixtures/fake-lark-channel.mjs');
  const channel = new LarkChannel(store, personal, {
    executable,
    env: { ...process.env, FAKE_LARK_DATA: dataPath, FAKE_LARK_LOG: logPath },
  });

  return {
    channel,
    async close() {
      await channel.dispose();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

interface MatrixOutcome {
  scenario: string;
  expected_code: FeishuSetupDiagnosticCode | 'ok';
  actual_code: string;
  recovery: string | null;
  passed: boolean;
}

test('Feishu setup diagnostic matrix verifies all targeted failure classes and clean first-attempt pairing', async () => {
  const outcomes: MatrixOutcome[] = [];

  // 1. Missing CLI (FeishuChat + LarkChannel)
  {
    const feishu = createFeishuHarness({}, { missingCli: true });
    const channel = createChannelHarness({}, { missingCli: true });
    try {
      const status = await feishu.chat.status();
      assert.equal(status.cli, false);
      assert.equal(status.reason, 'cli_missing');
      const diag = feishuSetupDiagnosticForCode(status.reason);
      assert.ok(diag);
      assert.equal(diag.code, 'cli_missing');
      assert.match(diag.recovery, /Install lark-cli/i);
      assertNoRawStderrLeak({ status, diag });

      const chStatus = await channel.channel.status();
      assert.equal(chStatus.cli, false);
      assert.equal(chStatus.lastError, 'cli_missing');
      assertNoRawStderrLeak(chStatus);

      outcomes.push({
        scenario: 'missing_cli',
        expected_code: 'cli_missing',
        actual_code: status.reason,
        recovery: diag.recovery,
        passed: true,
      });
    } finally {
      await feishu.close();
      await channel.close();
    }
  }

  // 2-5. Setup failure matrix via fake-lark-feishu.mjs: missing bot scopes, invalid credentials,
  //      unreachable endpoint, rate limits.
  const setupFailureCases: Array<{
    scenario: string;
    configPatch: Record<string, unknown>;
    expectedCode: FeishuSetupDiagnosticCode;
    recoveryPattern: RegExp;
  }> = [
    {
      scenario: 'missing_bot_scopes',
      configPatch: { missingBotScopes: true },
      expectedCode: 'missing_bot_scopes',
      recoveryPattern: /bot scopes|im:message/i,
    },
    {
      scenario: 'invalid_credentials',
      configPatch: { invalidCredentials: true },
      expectedCode: 'invalid_credentials',
      recoveryPattern: /App ID|App Secret/i,
    },
    {
      scenario: 'unreachable_endpoint',
      configPatch: { unreachableEndpoint: true },
      expectedCode: 'endpoint_unreachable',
      recoveryPattern: /network connectivity|DNS|proxy/i,
    },
    {
      scenario: 'rate_limit',
      configPatch: { rateLimited: true },
      expectedCode: 'rate_limit',
      recoveryPattern: /rate limit|retry/i,
    },
  ];

  for (const item of setupFailureCases) {
    const feishu = createFeishuHarness({
      configured: false,
      setupDelayMs: 30,
      ...item.configPatch,
    });
    const channel = createChannelHarness(item.configPatch);
    try {
      await feishu.chat.startSetup();
      await wait(async () => (await feishu.chat.status()).setup.state === 'failed', item.scenario);
      const status = await feishu.chat.status();
      assert.equal(status.setup.state, 'failed');
      assert.equal(status.setup.reason, item.expectedCode);
      const diag = feishuSetupDiagnosticForCode(status.setup.reason);
      assert.ok(diag, `expected diagnostic catalog entry for ${item.expectedCode}`);
      assert.equal(diag.code, item.expectedCode);
      assert.equal(diag.retryable, true);
      assert.match(diag.recovery, item.recoveryPattern);
      assertNoRawStderrLeak({ status, diag });

      // Channel probe also fails safely without leaking raw CLI stderr.
      const chStatus = await channel.channel.status();
      assert.equal(chStatus.loggedIn, false);
      assert.ok(chStatus.lastError);
      assertNoRawStderrLeak(chStatus);

      outcomes.push({
        scenario: item.scenario,
        expected_code: item.expectedCode,
        actual_code: status.setup.reason,
        recovery: diag.recovery,
        passed: true,
      });
    } finally {
      await feishu.close();
      await channel.close();
    }
  }

  // 6. Unlogged-in user (both LarkChannel probe and FeishuChat QR login failure)
  {
    const channel = createChannelHarness({ loggedIn: false });
    const feishu = createFeishuHarness({
      configured: true,
      userAvailable: false,
      loginDelayMs: 30,
      notLoggedIn: true,
    });
    try {
      const chStatus = await channel.channel.status();
      assert.equal(chStatus.cli, true);
      assert.equal(chStatus.loggedIn, false);
      assert.equal(chStatus.lastError, 'lark_not_logged_in');
      const chDiag = feishuSetupDiagnosticForCode(chStatus.lastError);
      assert.ok(chDiag);
      assert.match(chDiag.recovery, /Sign in|QR login/i);
      assertNoRawStderrLeak({ chStatus, chDiag });

      await feishu.chat.startLogin();
      await wait(async () => (await feishu.chat.status()).setup.state === 'failed', 'unlogged_in_user');
      const status = await feishu.chat.status();
      assert.equal(status.setup.reason, 'lark_not_logged_in');
      const diag = feishuSetupDiagnosticForCode(status.setup.reason);
      assert.ok(diag);
      assert.equal(diag.code, 'lark_not_logged_in');
      assertNoRawStderrLeak({ status, diag });

      outcomes.push({
        scenario: 'unlogged_in_user',
        expected_code: 'lark_not_logged_in',
        actual_code: status.setup.reason,
        recovery: diag.recovery,
        passed: true,
      });
    } finally {
      await channel.close();
      await feishu.close();
    }
  }

  // 7. Clean first-attempt pairing (create bot -> QR URL -> approve -> configured + owner adopted)
  {
    const feishu = createFeishuHarness({
      configured: false,
      setupWait: true,
      openId: 'ou_first_attempt_owner',
    });
    try {
      const initial = await feishu.chat.status();
      assert.equal(initial.cli, true);
      assert.equal(initial.configured, false);

      const waiting = await feishu.chat.startSetup();
      assert.equal(waiting.setup.state, 'waiting');
      assert.ok(waiting.setup.url?.startsWith('https://'));

      feishu.changeConfig({ setupFinish: true });
      await wait(async () => (await feishu.chat.status()).setup.state === 'done', 'first_attempt_pairing');

      const completed = await feishu.chat.status();
      assert.equal(completed.configured, true);
      assert.equal(completed.botReady, true);
      assert.equal(completed.setup.state, 'done');
      assert.equal(completed.setup.reason, null);
      assert.equal(feishu.chat.getSettings().owner, 'ou_first_attempt_owner');
      assertNoRawStderrLeak(completed);

      outcomes.push({
        scenario: 'clean_first_attempt_pairing',
        expected_code: 'ok',
        actual_code: 'ok',
        recovery: null,
        passed: true,
      });
    } finally {
      await feishu.close();
    }
  }

  // Verify classifier never leaks raw stderr on direct invocation either.
  const direct = classifyFeishuSetupDiagnostic('99991672 RAW_STDERR_SENTINEL_SCOPE_SECRET');
  assert.equal(direct.code, 'missing_bot_scopes');
  assertNoRawStderrLeak(direct);

  const passedCount = outcomes.filter(o => o.passed).length;
  const totalCount = outcomes.length;
  assert.equal(totalCount, 7);
  assert.equal(passedCount, 7);

  const report = {
    schema_version: 'feishu_setup_matrix_report_v1',
    metric: 'first-attempt-feishu-setup-success-rate',
    value: passedCount / totalCount,
    passed_cases: passedCount,
    total_cases: totalCount,
    passed: passedCount === totalCount,
    scenarios: outcomes,
  };

  if (process.env.LOOPX_FEISHU_MATRIX_REPORT_OUT) {
    mkdirSync(dirname(process.env.LOOPX_FEISHU_MATRIX_REPORT_OUT), { recursive: true });
    writeFileSync(process.env.LOOPX_FEISHU_MATRIX_REPORT_OUT, JSON.stringify(report, null, 2) + '\n');
  }
});
