import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { needsAgentOnboarding, OnboardingDialog } from '../src/components/OnboardingDialog.js';
import type { AgentInfo, AgentLogin, Api, SupportedAgent } from '../src/api.js';

function stubDom(t: { after: (fn: () => void) => void }) {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevCaf = (globalThis as Record<string, unknown>).cancelAnimationFrame;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    window: { addEventListener() {}, removeEventListener() {} },
    document: {
      activeElement: null,
      addEventListener() {},
      removeEventListener() {},
    },
    requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
    cancelAnimationFrame: () => {},
  });
  t.after(() => {
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWindow;
    if (prevDocument === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDocument;
    if (prevCaf === undefined) delete (globalThis as Record<string, unknown>).cancelAnimationFrame;
    else (globalThis as Record<string, unknown>).cancelAnimationFrame = prevCaf;
    if (prevRaf === undefined) delete (globalThis as Record<string, unknown>).requestAnimationFrame;
    else (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
  });
}

function makeAgent(overrides: Partial<AgentInfo> & { id: string; label: string }): AgentInfo {
  return {
    available: true,
    authState: 'ready',
    ready: true,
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
    },
    ...overrides,
  };
}

function buttonText(node: { children: unknown[] }): string {
  return node.children.map((c) => (typeof c === 'string' ? c : '')).join('');
}

test('needsAgentOnboarding stays true until at least one agent is both available and ready', () => {
  assert.equal(needsAgentOnboarding([]), true);
  assert.equal(needsAgentOnboarding([{ available: false, ready: false }]), true);
  assert.equal(needsAgentOnboarding([{ available: true, ready: false }]), true);
  assert.equal(needsAgentOnboarding([{ available: true, ready: true }]), false);
  // Backwards-compatible with older daemons that do not emit `ready`.
  assert.equal(needsAgentOnboarding([{ available: true }]), false);
});

test('OnboardingDialog offers an active Re-scan button at 0 agents and detects newly installed CLIs in place', async (t) => {
  stubDom(t);
  let scanCount = 0;
  let discoverCalls = 0;
  let accountCalls = 0;
  let supportedCalls = 0;
  let agentsCalls = 0;
  const supported: SupportedAgent[] = [
    { adapter: 'claude', label: 'Claude Code', installGuide: 'npm install -g @anthropic-ai/claude-code' },
  ];
  const api = {
    discoverAgents: async () => {
      discoverCalls += 1;
      return scanCount >= 2 ? [{ id: 'claude-2', adapter: 'claude', command: '/usr/local/bin/claude-2', label: 'Claude Code' }] : [];
    },
    discoverAccounts: async () => { accountCalls += 1; return []; },
    supportedAgents: async () => { supportedCalls += 1; return supported; },
    agents: async () => { agentsCalls += 1; return []; },
    addAgent: async () => ({ id: 'claude-2' }),
  } as unknown as Api;

  let view!: ReactTestRenderer;
  try {
    scanCount = 1;
    await act(async () => {
      view = create(createElement(OnboardingDialog, {
        api,
        agents: [],
        initialStep: 'results',
        onConnected: () => {},
        onClose: () => {},
        onLater: () => {},
      }));
    });

    const findRescan = () => view.root.findAllByType('button').find((b) => buttonText(b).includes('重新扫描') || buttonText(b).includes('Re-scan'));
    const findPrimary = () => view.root.findAllByType('button').filter((b) => b.props.className === 'primary').at(-1);

    const rescanBtn = findRescan();
    assert.ok(rescanBtn, 'Re-scan button must be rendered when zero agents are installed');
    assert.equal(rescanBtn.props.disabled, false);
    assert.equal(findPrimary()?.props.disabled, true);

    // User installs a CLI in another terminal and clicks Re-scan in place.
    scanCount = 2;
    await act(async () => {
      await rescanBtn.props.onClick();
    });

    assert.equal(discoverCalls, 2);
    assert.equal(accountCalls, 2);
    assert.equal(supportedCalls, 2);
    assert.equal(agentsCalls, 2);
    assert.match(JSON.stringify(view.toJSON()), /claude-2/);
    assert.equal(findPrimary()?.props.disabled, false);
  } finally {
    await act(async () => view?.unmount());
  }
});

test('OnboardingDialog shows Sign in required badge, starts inline login, and updates to Ready after re-scan', async (t) => {
  stubDom(t);
  let signedIn = false;
  let wizardStarts = 0;
  let terminalStarts = 0;
  const loginState: AgentLogin = {
    id: 'login-claude',
    status: 'waiting',
    url: 'https://claude.ai/oauth/authorize',
    input: 'code-or-url',
  };
  const currentAgents = (): AgentInfo[] => [
    makeAgent({
      id: 'claude',
      adapter: 'claude',
      label: 'Claude Code',
      available: true,
      authState: signedIn ? 'ready' : 'login_required',
      ready: signedIn,
      login: 'wizard',
    }),
    makeAgent({
      id: 'codex',
      adapter: 'codex',
      label: 'Codex',
      available: true,
      authState: 'login_required',
      ready: false,
      login: 'terminal',
    }),
  ];
  const api = {
    discoverAgents: async () => [],
    discoverAccounts: async () => [],
    supportedAgents: async () => [],
    agents: async () => currentAgents(),
    startAgentLogin: async (id: string) => {
      assert.equal(id, 'claude');
      wizardStarts += 1;
      return loginState;
    },
    agentLogin: async () => loginState,
    loginAgentTerminal: async (id: string) => {
      assert.equal(id, 'codex');
      terminalStarts += 1;
      return { terminalId: 'term-1' };
    },
  } as unknown as Api;

  let view!: ReactTestRenderer;
  try {
    await act(async () => {
      view = create(createElement(OnboardingDialog, {
        api,
        agents: currentAgents(),
        initialStep: 'results',
        onConnected: () => {},
        onClose: () => {},
        onLater: () => {},
      }));
    });

    const initialText = JSON.stringify(view.toJSON());
    assert.match(initialText, /需要登录|Sign in required/);

    const signInButtons = view.root.findAllByType('button').filter((b) => String(b.props.className ?? '').includes('onboard-signin-btn'));
    assert.equal(signInButtons.length, 2);

    // Start wizard login for Claude
    await act(async () => { await signInButtons[0].props.onClick(); });
    assert.equal(wizardStarts, 1);
    assert.match(JSON.stringify(view.toJSON()), /claude\.ai\/oauth\/authorize/);

    // Start terminal login for Codex
    const remainingSignIn = view.root.findAllByType('button').filter((b) => String(b.props.className ?? '').includes('onboard-signin-btn'));
    assert.equal(remainingSignIn.length, 1);
    await act(async () => { await remainingSignIn[0].props.onClick(); });
    assert.equal(terminalStarts, 1);

    // After Claude finishes signing in and user clicks Re-scan, readiness updates to ready and dialog primary button unlocks.
    signedIn = true;
    const rescanBtn = view.root.findAllByType('button').find((b) => buttonText(b).includes('重新扫描') || buttonText(b).includes('Re-scan'))!;
    await act(async () => { await rescanBtn.props.onClick(); });

    const refreshedText = JSON.stringify(view.toJSON());
    assert.match(refreshedText, /已就绪|Ready/);
    const primary = view.root.findAllByType('button').filter((b) => b.props.className === 'primary').at(-1)!;
    assert.equal(primary.props.disabled, false);
  } finally {
    await act(async () => view?.unmount());
  }
});
