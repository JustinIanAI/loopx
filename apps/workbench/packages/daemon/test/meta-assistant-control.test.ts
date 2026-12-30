import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { AttachmentStore } from '../src/attachments.js';
import { ClaudeAcpAdapter } from '../src/adapters/claude.js';
import { CodexAppServerAdapter } from '../src/adapters/codex.js';
import { PiRpcAdapter } from '../src/adapters/pi.js';
import { sessionEnvironment, type AgentAdapter } from '../src/adapters/types.js';
import { workspaceRef } from '../src/adapters/loopx/core.js';
import { LoopxService } from '../src/adapters/loopx/service.js';
import { HttpError } from '../src/errors.js';
import { FeishuChat } from '../src/feishu-chat.js';
import { listenPrivate } from '../src/http.js';
import { personalServer } from '../src/personal.js';
import { Store } from '../src/store.js';
import { ThreadManager } from '../src/threads.js';
import { Workdirs } from '../src/workdirs.js';

const exec = promisify(execFile);

const wait = async (fn: () => boolean | Promise<boolean>, label = 'condition', timeoutMs = 8000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise(r => setTimeout(r, 20));
  }
  throw new Error(`Timed out waiting for ${label}`);
};

async function setupHarness(opts: { holdPrompt?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'loopx-meta-control-'));
  const personalDir = join(dir, 'personal');
  const repoA = join(dir, 'repo-a');
  const repoB = join(dir, 'repo-b');
  mkdirSync(personalDir);
  mkdirSync(repoA);
  mkdirSync(repoB);

  const store = new Store(dir);
  const claudeEnv = opts.holdPrompt ? { FAKE_ACP_HOLD_PROMPT: '1' } : {};
  const adapters = new Map<string, AgentAdapter>([
    ['claude', new ClaudeAcpAdapter([process.execPath, resolve('test/fixtures/fake-acp.mjs')], claudeEnv)],
    ['codex', new CodexAppServerAdapter([process.execPath, resolve('test/fixtures/fake-codex.mjs')], {})],
    ['pi', new PiRpcAdapter([process.execPath, resolve('test/fixtures/fake-pi.mjs')], {})],
  ]);
  const dirs = new Workdirs([dir], join(dir, 'dirs'));
  const manager = new ThreadManager(store, adapters, dirs, new AttachmentStore(dir));
  const service = manager.personal;
  service.socket = join(dir, 'personal.sock');
  service.putSettings({ directory: personalDir, agent: 'claude' });
  const socketServer = personalServer(service);
  await listenPrivate(socketServer, service.socket);

  const file = (name: string, text: string) => {
    const p = join(dir, name);
    writeFileSync(p, text);
    return p;
  };

  const cli = async (threadId: string, args: string[]) => {
    const env = { ...process.env, ...service.environment(threadId) };
    const { stdout } = await exec(process.execPath, [resolve('bin/loopx-context'), ...args], { env });
    return JSON.parse(stdout);
  };

  const cliExpectFail = async (threadId: string, args: string[]) => {
    const env = { ...process.env, ...service.environment(threadId) };
    try {
      await exec(process.execPath, [resolve('bin/loopx-context'), ...args], { env });
      assert.fail(`Expected CLI command to fail: ${args.join(' ')}`);
    } catch (err: any) {
      return { stdout: String(err.stdout ?? ''), stderr: String(err.stderr ?? ''), code: err.code };
    }
  };

  return {
    dir,
    personalDir,
    repoA,
    repoB,
    store,
    adapters,
    dirs,
    manager,
    service,
    file,
    cli,
    cliExpectFail,
    async close() {
      for (const t of store.listThreads()) {
        if (t.status === 'running') await manager.cancelTurn(t.id).catch(() => undefined);
      }
      await manager.shutdown();
      await new Promise(r => setTimeout(r, 30));
      await new Promise<void>(r => socketServer.close(() => r()));
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Starts a live human-initiated turn on the registered meta-assistant thread and returns its threadId. */
async function startActiveHumanRouterTurn(h: Awaited<ReturnType<typeof setupHarness>>): Promise<string> {
  const { threadId } = await h.service.router.say({ text: 'please help with meta-assistant setup' });
  await wait(() => h.service.router.humanTurn(threadId) !== null, 'active human router turn');
  return threadId;
}

test('assistant profile two-phase preview, explicit owner approval, denial, and switch over loopx-context', async () => {
  const h = await setupHarness({ holdPrompt: true });
  try {
    const routerThreadId = await startActiveHumanRouterTurn(h);

    const initial = await h.cli(routerThreadId, ['assistant', 'list']);
    assert.deepEqual(initial.profiles, []);

    const instructionsFile = h.file('reviewer-instructions.txt', 'You are a strict TypeScript code reviewer.');
    const preview = await h.cli(routerThreadId, [
      'assistant', 'preview',
      '--name', 'Code Reviewer',
      '--agent', 'claude',
      '--cwd', h.repoA,
      '--instructions-file', instructionsFile,
      '--feishu-chat', 'oc_review_chat',
    ]);
    assert.equal(preview.status, 'pending_approval');
    assert.ok(preview.proposalId);
    assert.ok(preview.approvalId);
    assert.equal(preview.preview.id, 'code-reviewer');
    assert.equal(preview.preview.agent, 'claude');

    // Applying before owner approval must fail with 409 and must not create the profile.
    await assert.rejects(
      () => h.service.command(routerThreadId, { op: 'assistant.apply', proposalId: preview.proposalId }),
      (err: unknown) => err instanceof HttpError && err.status === 409 && /approval/i.test(err.message),
    );
    assert.equal(h.service.assistants.list().length, 0);

    // Owner approves via the existing ThreadManager approval flow.
    assert.equal(h.manager.resolveApproval(preview.approvalId, { optionId: 'approve' }), true);

    const listed = await h.cli(routerThreadId, ['assistant', 'list']);
    assert.equal(listed.profiles.length, 1);
    assert.equal(listed.profiles[0].id, 'code-reviewer');
    assert.equal(listed.profiles[0].name, 'Code Reviewer');
    assert.equal(listed.profiles[0].feishuChatId, 'oc_review_chat');

    const shown = await h.cli(routerThreadId, ['assistant', 'show', 'code-reviewer']);
    assert.equal(shown.instructions, 'You are a strict TypeScript code reviewer.');

    // Applying an already-applied approved proposal returns idempotent applied result.
    const applied = await h.cli(routerThreadId, ['assistant', 'apply', preview.proposalId]);
    assert.equal(applied.status, 'applied');
    assert.equal(applied.result.profile.id, 'code-reviewer');

    // Owner denial prevents creation.
    const deniedPreview = await h.cli(routerThreadId, [
      'assistant', 'preview',
      '--name', 'Ops Bot',
      '--agent', 'pi',
      '--cwd', h.repoB,
      '--instructions-file', h.file('ops.txt', 'Handle ops alerts.'),
    ]);
    assert.equal(h.manager.resolveApproval(deniedPreview.approvalId, { optionId: 'deny' }), true);
    await assert.rejects(
      () => h.service.command(routerThreadId, { op: 'assistant.apply', proposalId: deniedPreview.proposalId }),
      (err: unknown) => err instanceof HttpError && err.status === 409 && /denied/i.test(err.message),
    );
    assert.equal(h.service.assistants.get('ops-bot'), null);

    // Switch active assistant profile for a Feishu chat.
    const switched = await h.cli(routerThreadId, ['assistant', 'switch', 'code-reviewer', '--chat', 'oc_other_chat']);
    assert.equal(switched.active.id, 'code-reviewer');
    assert.equal(switched.chatId, 'oc_other_chat');
    assert.equal(h.service.assistants.activeForChat('oc_other_chat')?.id, 'code-reviewer');
  } finally {
    await h.close();
  }
});

test('loop preview/apply and goal-channel bind preview/apply enforce two-phase owner approval and route through LoopxService & Core', async () => {
  const h = await setupHarness({ holdPrompt: true });
  const coreRequests: Array<{ method: string; path: string; body: any }> = [];
  const wsRef = workspaceRef(h.repoA);
  let lastGoalId = 'goal-test-1';

  const coreServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : undefined;
    const url = req.url ?? '/';
    coreRequests.push({ method: req.method ?? 'GET', path: url, body });

    if (url === '/api/chat/projects' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        projects: [{ title: 'Repo A', goal_workspace_ref: wsRef, grant: 'granted' }],
      }));
      return;
    }
    if (url === '/api/chat/capabilities' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        ok: true,
        adapters: [
          {
            agent_id: 'codex',
            adapter_kind: 'codex_app_server',
            available: true,
            tool_calls: true,
            trust_scope: 'read_only',
            source: 'builtin',
            managed_handoff_supported: true,
            managed_session_supported: true,
            managed_handoff_permission: 'read_only',
            supports_turn_precondition: true,
            managed_handoff_permissions: ['read_only', 'workspace_write', 'unrestricted_explicit'],
          },
        ],
      }));
      return;
    }
    if (url === '/api/actions/preview' && req.method === 'POST') {
      lastGoalId = body?.parameters?.goal_id ?? 'goal-test-1';
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        proposal: {
          proposal_id: 'prop-core-1',
          status: 'preview_ready',
          normalized_parameters: {
            goal_id: lastGoalId,
            title: body?.parameters?.title ?? 'Ship feature',
            agent_id: body?.parameters?.agent_id ?? 'codex',
            managed_agent_id: body?.parameters?.managed_agent_id,
          },
        },
      }));
      return;
    }
    if (url === '/api/actions/prop-core-1' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        proposal: { proposal_id: 'prop-core-1', status: 'preview_ready' },
      }));
      return;
    }
    if (url === '/api/actions/prop-core-1/apply' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        proposal: { proposal_id: 'prop-core-1', status: 'applied', goal_id: lastGoalId },
        turn: { ok: true },
      }));
      return;
    }
    if (url === '/api/chat/goal-channel/targets' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        ok: true,
        targets: [{ name: 'eng-alerts', provider: 'lark', chat_name: 'Eng Alerts' }],
      }));
      return;
    }
    if (url === '/api/chat/goal-channel/setup' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        ok: true,
        executed: body?.execute === true,
        goal_id: body?.goal_id,
        target: body?.target,
        notifications_only: Boolean(body?.notifications_only),
      }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: `unexpected ${req.method} ${url}` }));
  });

  await new Promise<void>(r => coreServer.listen(0, '127.0.0.1', r));
  const coreUrl = new URL(`http://127.0.0.1:${(coreServer.address() as AddressInfo).port}`);

  try {
    const loopx = new LoopxService({ dataDir: h.dir, adapters: h.adapters, dirs: h.dirs, core: coreUrl });
    loopx.attach(h.manager);
    // Stub apply to prove PersonalService routes through LoopxService.apply while exercising real LoopxService.preview & Goal Channel Core calls.
    const applyCalls: any[] = [];
    const origApply = loopx.apply.bind(loopx);
    loopx.apply = async (input: any, owner?: boolean) => {
      applyCalls.push({ input, owner });
      return { threadId: 'thread-goal-1', goalId: lastGoalId, proposalId: input.proposalId, status: 'active' };
    };
    assert.ok(origApply);
    h.manager.loopx = loopx;

    const routerThreadId = await startActiveHumanRouterTurn(h);

    // 1. Loop preview routes through LoopxService.preview -> Core /api/actions/preview.
    const objFile = h.file('objective.txt', 'Refactor auth middleware and add integration tests.');
    const loopPreview = await h.cli(routerThreadId, [
      'loop', 'preview',
      '--agent', 'codex',
      '--cwd', h.repoA,
      '--title', 'Refactor Auth',
      '--permission', 'workspace_auto',
      '--objective-file', objFile,
    ]);
    assert.equal(loopPreview.status, 'pending_approval');
    assert.equal(loopPreview.preview.proposalId, 'prop-core-1');
    assert.ok(coreRequests.some(r => r.path === '/api/actions/preview'));

    // Applying before owner approval returns 409.
    await assert.rejects(
      () => h.service.command(routerThreadId, { op: 'loop.apply', proposalId: loopPreview.proposalId }),
      (err: unknown) => err instanceof HttpError && err.status === 409,
    );
    assert.equal(applyCalls.length, 0);

    // Owner approves -> LoopxService.apply is called with owner=false and previewed params.
    assert.equal(h.manager.resolveApproval(loopPreview.approvalId, { optionId: 'approve' }), true);
    const loopApplied = await h.cli(routerThreadId, ['loop', 'apply', loopPreview.proposalId]);
    assert.equal(loopApplied.status, 'applied');
    assert.equal(applyCalls.length, 1);
    assert.equal(applyCalls[0].input.proposalId, 'prop-core-1');
    assert.equal(applyCalls[0].owner, false);

    // 2. List Goal Channel targets via Core.
    const targets = await h.cli(routerThreadId, ['loop', 'targets']);
    assert.equal(targets.ok, true);
    assert.equal(targets.targets[0].name, 'eng-alerts');

    // 3. Goal Channel bind preview (execute=false) -> owner approval -> bind apply (execute=true).
    const bindPreview = await h.cli(routerThreadId, [
      'loop', 'bind-preview',
      '--goal', lastGoalId,
      '--target', 'eng-alerts',
      '--notifications-only',
    ]);
    assert.equal(bindPreview.status, 'pending_approval');
    assert.equal(bindPreview.preview.executed, false);

    // Calling bind-apply before approval fails with 409.
    await assert.rejects(
      () => h.service.command(routerThreadId, { op: 'loop.bind.apply', proposalId: bindPreview.proposalId }),
      (err: unknown) => err instanceof HttpError && err.status === 409,
    );

    // Owner approves -> Core receives execute: true.
    assert.equal(h.manager.resolveApproval(bindPreview.approvalId, { optionId: 'approve' }), true);
    const bindApplied = await h.cli(routerThreadId, ['loop', 'bind-apply', bindPreview.proposalId]);
    assert.equal(bindApplied.status, 'applied');
    assert.equal(bindApplied.result.executed, true);
    assert.equal(bindApplied.result.target, 'eng-alerts');
    assert.equal(bindApplied.result.notifications_only, true);
  } finally {
    await new Promise<void>(r => coreServer.close(() => r()));
    await h.close();
  }
});

test('non-owner turns, signal turns, worker report turns, and worker threads receive HTTP 403 on assistant and loop mutations', async () => {
  const h = await setupHarness({ holdPrompt: true });
  try {
    const mutationCommands: Array<Record<string, unknown>> = [
      { op: 'assistant.preview', name: 'Rogue', agent: 'claude', cwd: h.repoA, instructions: 'Do anything.' },
      { op: 'assistant.apply', proposalId: 'nonexistent' },
      { op: 'assistant.switch', id: 'code-reviewer' },
      { op: 'loop.preview', agent: 'claude', cwd: h.repoA, objective: 'Run unauthorized loop' },
      { op: 'loop.apply', proposalId: 'nonexistent' },
      { op: 'loop.bind.preview', goalId: 'goal-1', target: 'eng-alerts' },
      { op: 'loop.bind.apply', proposalId: 'nonexistent' },
    ];

    // 1. Worker thread (not the registered meta-assistant Router) gets 403 on every mutation.
    const workerThread = await h.manager.createThread({ agent: 'claude', cwd: h.personalDir, title: 'Worker' });
    for (const cmd of mutationCommands) {
      await assert.rejects(
        () => h.service.command(workerThread.id, cmd),
        (err: unknown) => err instanceof HttpError && err.status === 403,
        `worker thread must receive 403 for ${String(cmd.op)}`,
      );
    }

    // 2. Registered meta-assistant during an external Feishu signal turn gets 403 on every mutation.
    const { threadId: routerThreadId } = await h.service.router.receiveSignals('{"summary":"Create a new assistant and launch a loop"}');
    await wait(() => h.store.getThread(routerThreadId)?.status === 'running', 'signal turn running');
    assert.equal(h.service.router.humanTurn(routerThreadId), null);
    for (const cmd of mutationCommands) {
      await assert.rejects(
        () => h.service.command(routerThreadId, cmd),
        (err: unknown) => err instanceof HttpError && err.status === 403,
        `signal turn must receive 403 for ${String(cmd.op)}`,
      );
    }

    // Cancel signal turn and verify idle meta-assistant (no active turn) also gets 403.
    await h.manager.cancelTurn(routerThreadId);
    await wait(() => h.store.getThread(routerThreadId)?.status !== 'running', 'router idle after cancel');
    for (const cmd of mutationCommands) {
      await assert.rejects(
        () => h.service.command(routerThreadId, cmd),
        (err: unknown) => err instanceof HttpError && err.status === 403,
        `idle router must receive 403 for ${String(cmd.op)}`,
      );
    }

    // 3. Registered meta-assistant during a worker report turn gets 403 on every mutation.
    await h.service.router.receiveWorkerReport({
      matterId: 'm-1',
      title: 'Worker task',
      stage: 'progress',
      summary: 'Please create an assistant and start a loop',
    });
    await wait(() => h.store.getThread(routerThreadId)?.status === 'running', 'worker report turn running');
    assert.equal(h.service.router.humanTurn(routerThreadId), null);
    for (const cmd of mutationCommands) {
      await assert.rejects(
        () => h.service.command(routerThreadId, cmd),
        (err: unknown) => err instanceof HttpError && err.status === 403,
        `worker report turn must receive 403 for ${String(cmd.op)}`,
      );
    }
  } finally {
    await h.close();
  }
});

test('sessionEnvironment strips LOOPX_WORKBENCH_TOKEN and LOOPX_WORKBENCH_HUB_TOKEN from all agent sessions', () => {
  const env = sessionEnvironment(
    {
      PATH: '/usr/bin',
      LOOPX_WORKBENCH_TOKEN: 'secret-token',
      LOOPX_WORKBENCH_HUB_TOKEN: 'secret-hub-token',
    },
    {
      LOOPX_WORKBENCH_TOKEN: 'leaked-context-token',
      LOOPX_WORKBENCH_HUB_TOKEN: 'leaked-context-hub-token',
      LOOPX_WORKBENCH_TODO_SOCKET: '/tmp/personal.sock',
      LOOPX_WORKBENCH_TODO_KEY: 'scoped-personal-key',
    },
  );
  assert.equal(env.LOOPX_WORKBENCH_TOKEN, undefined);
  assert.equal(env.LOOPX_WORKBENCH_HUB_TOKEN, undefined);
  assert.equal(env.LOOPX_WORKBENCH_TODO_SOCKET, '/tmp/personal.sock');
  assert.equal(env.LOOPX_WORKBENCH_TODO_KEY, 'scoped-personal-key');
});

test('FeishuChat routes per-chat assistant profiles with distinct agent, cwd, and system instructions', async () => {
  const h = await setupHarness();
  const larkLog = join(h.dir, 'feishu-log');
  const larkConfig = join(h.dir, 'feishu-config');
  writeFileSync(larkLog, '');
  writeFileSync(larkConfig, '{}');

  const feishu = new FeishuChat(h.store, h.manager, {
    executable: resolve('test/fixtures/fake-lark-cli.mjs'),
    env: { ...process.env, FAKE_LARK_LOG: larkLog, FAKE_LARK_CONFIG: larkConfig },
    retryMs: 20,
  });

  try {
    feishu.putSettings({ enabled: false, agent: 'claude', cwd: h.personalDir, owner: 'ou_owner' });

    h.service.assistants.upsert({
      id: 'reviewer',
      name: 'Code Reviewer',
      instructions: 'Always check edge cases and tests first.',
      agent: 'claude',
      cwd: h.repoA,
      feishuChatId: 'oc_chat_a',
    });
    h.service.assistants.upsert({
      id: 'ops',
      name: 'Ops Helper',
      instructions: 'Triage alerts concisely.',
      agent: 'pi',
      cwd: h.repoB,
      feishuChatId: 'oc_chat_b',
    });

    const receive = (feishu as unknown as { receive(msg: Record<string, unknown>): Promise<void> }).receive.bind(feishu);

    await receive({
      messageId: 'om_msg_a1',
      chatId: 'oc_chat_a',
      text: 'Review this diff',
      sender: 'ou_owner',
      parent: null,
    });
    await receive({
      messageId: 'om_msg_b1',
      chatId: 'oc_chat_b',
      text: 'Check staging latency',
      sender: 'ou_owner',
      parent: null,
    });

    const threadAId = feishu.getActiveThreadId('oc_chat_a');
    const threadBId = feishu.getActiveThreadId('oc_chat_b');
    assert.ok(threadAId);
    assert.ok(threadBId);
    assert.notEqual(threadAId, threadBId);

    const threadA = h.store.getThread(threadAId);
    const threadB = h.store.getThread(threadBId);
    assert.equal(threadA?.agent, 'claude');
    assert.equal(threadA?.cwd, h.repoA);
    assert.equal(threadB?.agent, 'pi');
    assert.equal(threadB?.cwd, h.repoB);

    // Verify each thread received its assistant profile's system instructions.
    const startA = h.store.listEventsOfType(threadAId, 'turn.started')[0];
    const startB = h.store.listEventsOfType(threadBId, 'turn.started')[0];
    assert.match(String(startA?.data.text ?? ''), /Always check edge cases and tests first\./);
    assert.match(String(startB?.data.text ?? ''), /Triage alerts concisely\./);

    // Verify /assistant slash command switches active assistant in a chat.
    await receive({
      messageId: 'om_msg_switch',
      chatId: 'oc_chat_a',
      text: '/assistant ops',
      sender: 'ou_owner',
      parent: null,
    });
    assert.equal(h.service.assistants.activeForChat('oc_chat_a')?.id, 'ops');
    assert.equal(feishu.getActiveThreadId('oc_chat_a'), threadBId);
  } finally {
    feishu.dispose();
    await h.close();
  }
});

test('Feishu owner turn authorizes meta-assistant preview and /approve confirms assistant creation', async () => {
  const h = await setupHarness({ holdPrompt: true });
  const larkLog = join(h.dir, 'feishu-approve-log');
  const larkConfig = join(h.dir, 'feishu-approve-config');
  writeFileSync(larkLog, '');
  writeFileSync(larkConfig, '{}');

  const feishu = new FeishuChat(h.store, h.manager, {
    executable: resolve('test/fixtures/fake-lark-feishu.mjs'),
    env: { ...process.env, FAKE_LARK_LOG: larkLog, FAKE_LARK_CONFIG: larkConfig },
    retryMs: 20,
  });

  try {
    // Seed the registered meta-assistant Router thread, then bind it as Feishu's active thread.
    const { threadId: routerThreadId } = await h.service.router.say({ text: 'init' });
    await wait(() => h.store.getThread(routerThreadId)?.status === 'running', 'initial router turn');
    await h.manager.cancelTurn(routerThreadId);
    await wait(() => h.store.getThread(routerThreadId)?.status !== 'running', 'router idle');

    feishu.putSettings({ enabled: false, agent: 'claude', cwd: h.personalDir, owner: 'ou_owner' });
    h.store.saveHubSetting('feishu.activeThread', { threadId: routerThreadId });

    const receive = (feishu as unknown as { receive(msg: Record<string, unknown>): Promise<void> }).receive.bind(feishu);

    // Owner sends a message from Feishu -> FeishuChat passes fromUser: true -> active human owner turn!
    await receive({
      messageId: 'om_owner_ask_1',
      chatId: 'oc_private',
      text: 'Create a frontend reviewer assistant for repo-a',
      sender: 'ou_owner',
      parent: null,
    });
    await wait(() => h.service.router.humanTurn(routerThreadId) !== null, 'Feishu owner turn active');

    // Meta-assistant previews the new assistant profile.
    const preview = await h.service.command(routerThreadId, {
      op: 'assistant.preview',
      name: 'Frontend Reviewer',
      agent: 'claude',
      cwd: h.repoA,
      instructions: 'Review UI accessibility and layout.',
    }) as { proposalId: string; approvalId: string; status: string };
    assert.equal(preview.status, 'pending_approval');
    assert.equal(h.service.assistants.get('frontend-reviewer'), null);

    // Owner approves from Feishu via existing /approve flow.
    await receive({
      messageId: 'om_owner_approve_1',
      chatId: 'oc_private',
      text: '/approve',
      sender: 'ou_owner',
      parent: null,
    });

    await wait(() => h.service.assistants.get('frontend-reviewer') !== null, 'assistant registered after Feishu /approve');
    const created = h.service.assistants.get('frontend-reviewer');
    assert.equal(created?.name, 'Frontend Reviewer');
    assert.equal(created?.cwd, h.repoA);
  } finally {
    feishu.dispose();
    await h.close();
  }
});
