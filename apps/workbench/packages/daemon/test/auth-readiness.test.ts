import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClaudeAcpAdapter } from '../src/adapters/claude.js';
import { CodexAppServerAdapter } from '../src/adapters/codex.js';
import { agentLoginRequired } from '../src/adapters/diagnostics.js';
import type { AgentAdapter, AgentAuthState } from '../src/adapters/types.js';
import { Store } from '../src/store.js';
import { ThreadManager } from '../src/threads.js';

function withCleanEnv<T>(keys: string[], run: () => T): T {
  const saved = new Map<string, string | undefined>();
  for (const key of keys) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  try {
    return run();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('ClaudeAcpAdapter.authState checks local API keys, settings, and credential files without RPC', () => {
  const dir = mkdtempSync(join(tmpdir(), 'loopx-claude-auth-'));
  try {
    withCleanEnv(
      ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CONFIG_DIR'],
      () => {
        const configDir = join(dir, 'claude-empty');
        mkdirSync(configDir, { recursive: true });
        const unauthenticated = new ClaudeAcpAdapter(['claude'], { CLAUDE_CONFIG_DIR: configDir, HOME: dir });
        assert.equal(unauthenticated.authState(), 'login_required');

        const apiKeyAdapter = new ClaudeAcpAdapter(['claude'], { CLAUDE_CONFIG_DIR: configDir, HOME: dir, ANTHROPIC_API_KEY: 'sk-ant-test' });
        assert.equal(apiKeyAdapter.authState(), 'ready');

        // Explicit empty override isolates an account from process.env API keys.
        process.env.ANTHROPIC_API_KEY = 'sk-ant-ambient';
        const isolated = new ClaudeAcpAdapter(['claude'], { CLAUDE_CONFIG_DIR: configDir, HOME: dir, ANTHROPIC_API_KEY: '' });
        assert.equal(isolated.authState(), 'login_required');
        delete process.env.ANTHROPIC_API_KEY;

        // Local .credentials.json OAuth token marks the adapter ready.
        const credsDir = join(dir, 'claude-creds');
        mkdirSync(credsDir, { recursive: true });
        writeFileSync(join(credsDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'tok-123' } }), { mode: 0o600 });
        const credsAdapter = new ClaudeAcpAdapter(['claude'], { CLAUDE_CONFIG_DIR: credsDir, HOME: dir });
        assert.equal(credsAdapter.authState(), 'ready');

        // Local .claude.json oauthAccount marks the adapter ready (e.g. macOS Keychain logins).
        const oauthDir = join(dir, 'claude-oauth');
        mkdirSync(oauthDir, { recursive: true });
        writeFileSync(join(oauthDir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'dev@example.com' } }), { mode: 0o600 });
        const oauthAdapter = new ClaudeAcpAdapter(['claude'], { CLAUDE_CONFIG_DIR: oauthDir, HOME: dir });
        assert.equal(oauthAdapter.authState(), 'ready');
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CodexAppServerAdapter.authState checks local API keys, auth.json, and config.toml without RPC', () => {
  const dir = mkdtempSync(join(tmpdir(), 'loopx-codex-auth-'));
  try {
    withCleanEnv(['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_HOME'], () => {
      const emptyHome = join(dir, 'codex-empty');
      mkdirSync(emptyHome, { recursive: true });
      const unauthenticated = new CodexAppServerAdapter(['codex', 'app-server'], { CODEX_HOME: emptyHome, HOME: dir });
      assert.equal(unauthenticated.authState(), 'login_required');

      const envKey = new CodexAppServerAdapter(['codex', 'app-server'], { CODEX_HOME: emptyHome, HOME: dir, OPENAI_API_KEY: 'sk-openai-test' });
      assert.equal(envKey.authState(), 'ready');

      const authJsonHome = join(dir, 'codex-auth');
      mkdirSync(authJsonHome, { recursive: true });
      writeFileSync(join(authJsonHome, 'auth.json'), JSON.stringify({ tokens: { access_token: 'codex-tok' } }), { mode: 0o600 });
      const authJsonAdapter = new CodexAppServerAdapter(['codex', 'app-server'], { CODEX_HOME: authJsonHome, HOME: dir });
      assert.equal(authJsonAdapter.authState(), 'ready');

      const customHome = join(dir, 'codex-custom');
      mkdirSync(customHome, { recursive: true });
      writeFileSync(join(customHome, 'config.toml'), 'requires_openai_auth = false\n');
      const customAdapter = new CodexAppServerAdapter(['codex', 'app-server'], { CODEX_HOME: customHome, HOME: dir });
      assert.equal(customAdapter.authState(), 'ready');
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ThreadManager.listAgents returns non-blocking authState and ready and honors diagnosticCache', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'loopx-list-agents-'));
  const binDir = join(dir, 'bin');
  mkdirSync(binDir, { recursive: true });
  const fakeBin = join(binDir, 'fake-cli');
  writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n');
  chmodSync(fakeBin, 0o755);

  let modelProbes = 0;
  let mockAuthState: AgentAuthState = 'login_required';
  let mockModelsFailAuth = false;

  const makeMockAdapter = (id: string, opts: { available: boolean; authState?: () => AgentAuthState }): AgentAdapter => ({
    id,
    label: id,
    capabilities: {
      resume: false,
      approvals: false,
      permissionModes: [],
      effortLevels: [],
      images: false,
      deleteSession: false,
      history: false,
      quota: false,
      fork: false,
      forkAt: false,
      multiAccount: false,
      forkInto: false,
    },
    available: async () => opts.available,
    authState: opts.authState,
    models: async () => {
      modelProbes += 1;
      if (mockModelsFailAuth) throw agentLoginRequired(id);
      return [{ id: 'test-model', label: 'Test Model' }];
    },
    commands: async () => [],
    resumeCommand: () => id,
    start: async () => { throw new Error('not used'); },
  });

  const store = new Store(join(dir, 'store.db'));
  try {
    const adapters = new Map<string, AgentAdapter>([
      ['signed-out', makeMockAdapter('signed-out', { available: true, authState: () => mockAuthState })],
      ['missing-cli', makeMockAdapter('missing-cli', { available: false, authState: () => 'ready' })],
      ['unknown-auth', makeMockAdapter('unknown-auth', { available: true })],
    ]);
    const manager = new ThreadManager(store, adapters, [dir]);

    const t0 = performance.now();
    const first = await manager.listAgents();
    const elapsedMs = performance.now() - t0;

    assert.ok(elapsedMs < 200, `expected listAgents() under 200ms, got ${elapsedMs}ms`);
    assert.equal(modelProbes, 0, 'listAgents() must not spawn model probes');

    const signedOut = first.find((a) => a.id === 'signed-out')!;
    assert.equal(signedOut.available, true);
    assert.equal(signedOut.authState, 'login_required');
    assert.equal(signedOut.ready, false);

    const missing = first.find((a) => a.id === 'missing-cli')!;
    assert.equal(missing.available, false);
    assert.equal(missing.authState, 'unknown');
    assert.equal(missing.ready, false);

    const unknown = first.find((a) => a.id === 'unknown-auth')!;
    assert.equal(unknown.available, true);
    assert.equal(unknown.authState, 'unknown');
    assert.equal(unknown.ready, true);

    // After a settled diagnostic reports authentication failure, listAgents reflects login_required.
    mockAuthState = 'ready';
    mockModelsFailAuth = true;
    await manager.agentDiagnostic('signed-out', true);
    const afterAuthFail = (await manager.listAgents()).find((a) => a.id === 'signed-out')!;
    assert.equal(afterAuthFail.authState, 'login_required');
    assert.equal(afterAuthFail.ready, false);

    // After a settled diagnostic reports ready, listAgents reflects ready.
    mockModelsFailAuth = false;
    await manager.agentDiagnostic('signed-out', true);
    const afterReady = (await manager.listAgents()).find((a) => a.id === 'signed-out')!;
    assert.equal(afterReady.authState, 'ready');
    assert.equal(afterReady.ready, true);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
