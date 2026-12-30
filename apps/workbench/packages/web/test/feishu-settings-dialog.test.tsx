import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as React from 'react';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import type { Api, FeishuBrand, FeishuSettings, FeishuStatus } from '../src/api';
import { FeishuSettingsDialog } from '../src/components/FeishuSettingsDialog';
import { setLocale } from '../src/i18n/index.js';

const baseSettings = (patch: Partial<FeishuSettings> = {}): FeishuSettings => ({
  enabled: false,
  agent: 'claude',
  cwd: '/tmp/work',
  owner: 'ou_owner',
  echoWeb: false,
  ...patch,
});

const baseStatus = (patch: Partial<FeishuStatus> = {}): FeishuStatus => ({
  cli: true,
  configured: false,
  botReady: false,
  realtime: 'off',
  reason: null,
  pendingOwner: null,
  setup: { state: 'idle', kind: null, url: null, reason: null },
  records: [],
  dropped: 0,
  ...patch,
});

function installDomStubs(ctx: { after: (fn: () => void) => void }) {
  const prevReact = Object.getOwnPropertyDescriptor(globalThis, 'React');
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const intervals = new Map<number, () => void>();
  let nextId = 1;
  Object.defineProperty(globalThis, 'React', { value: React, configurable: true });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      setInterval: (fn: () => void) => {
        const id = nextId++;
        intervals.set(id, fn);
        return id;
      },
      clearInterval: (id: number) => {
        intervals.delete(id);
      },
      setTimeout: (fn: () => void) => {
        fn();
        return 0;
      },
      clearTimeout: () => {},
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    },
  });
  setLocale('en');
  ctx.after(() => {
    setLocale('zh');
    if (prevWindow) Object.defineProperty(globalThis, 'window', prevWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (prevReact) Object.defineProperty(globalThis, 'React', prevReact);
    else Reflect.deleteProperty(globalThis, 'React');
  });
  return {
    tickIntervals: async () => {
      for (const fn of [...intervals.values()]) fn();
      await Promise.resolve();
      await Promise.resolve();
    },
    intervalCount: () => intervals.size,
  };
}

function textOf(node: ReactTestInstance): string {
  return node.children
    .map(child => (typeof child === 'string' ? child : textOf(child)))
    .join('');
}

test('FeishuSettingsDialog renders waiting progress and working Cancel button when setup.url is null', async ctx => {
  installDomStubs(ctx);
  let cancelled = 0;
  let startedBrand: FeishuBrand | null = null;
  const api = {
    feishuSettings: async () => baseSettings(),
    feishuStatus: async () => baseStatus({
      configured: false,
      setup: { state: 'waiting', kind: 'create', url: null, reason: null },
    }),
    workdirs: async () => ({ workdirs: ['/tmp/work'] }),
    startFeishuSetup: async (brand: FeishuBrand = 'feishu') => {
      startedBrand = brand;
      return baseStatus({ configured: false, setup: { state: 'waiting', kind: 'create', url: null, reason: null } });
    },
    cancelFeishuSetup: async () => {
      cancelled += 1;
      return baseStatus({ configured: false, setup: { state: 'idle', kind: null, url: null, reason: null } });
    },
  } as unknown as Api;

  let view!: ReturnType<typeof create>;
  await act(async () => {
    view = create(<FeishuSettingsDialog api={api} agents={[]} />);
    await Promise.resolve();
    await Promise.resolve();
  });
  try {
    // Waiting indicator is visible even when setup.url is null.
    const statusEl = view.root.findByProps({ role: 'status' });
    assert.match(textOf(statusEl), /Waiting for the authorization link/);

    // Cancel button is active and calls DELETE /api/feishu/setup via api.cancelFeishuSetup().
    const cancelBtn = view.root.findAllByType('button').find(b => textOf(b) === 'Cancel setup');
    assert.ok(cancelBtn, 'Cancel setup button must be rendered while waiting without URL');
    assert.equal(cancelBtn.props.disabled, false);

    await act(async () => {
      cancelBtn.props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });
    assert.equal(cancelled, 1);

    // After cancelling, brand selector is visible and lets the user choose Lark before starting.
    const larkRadio = view.root.findAllByProps({ role: 'radio' }).find(b => textOf(b).includes('Lark'));
    assert.ok(larkRadio, 'Lark brand option should be rendered');
    await act(async () => {
      larkRadio.props.onClick();
    });
    const createBtn = view.root.findAllByType('button').find(b => textOf(b) === 'Create Feishu bot');
    assert.ok(createBtn);
    await act(async () => {
      createBtn.props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });
    assert.equal(startedBrand, 'lark');
  } finally {
    act(() => view.unmount());
  }
});

test('FeishuSettingsDialog polls while connecting, triggers manual reconnect, and requires confirmation before profile reset', async ctx => {
  const dom = installDomStubs(ctx);
  let statusCalls = 0;
  let reconnected = 0;
  let resetCalls = 0;
  let currentSettings = baseSettings({ enabled: true });
  let currentStatus = baseStatus({ configured: true, botReady: true, realtime: 'connecting' });

  const api = {
    feishuSettings: async () => ({ ...currentSettings }),
    saveFeishuSettings: async (next: FeishuSettings) => {
      currentSettings = { ...next };
      return { ...currentSettings };
    },
    feishuStatus: async () => {
      statusCalls += 1;
      return { ...currentStatus };
    },
    workdirs: async () => ({ workdirs: ['/tmp/work'] }),
    reconnectFeishu: async () => {
      reconnected += 1;
      currentStatus = baseStatus({ configured: true, botReady: true, realtime: 'connecting' });
      return { ...currentStatus };
    },
    resetFeishuProfile: async () => {
      resetCalls += 1;
      currentSettings = baseSettings({ enabled: false, owner: '' });
      currentStatus = baseStatus({ configured: false, botReady: false, realtime: 'off' });
      return { ...currentStatus };
    },
  } as unknown as Api;

  let view!: ReturnType<typeof create>;
  await act(async () => {
    view = create(<FeishuSettingsDialog api={api} agents={[]} />);
    await Promise.resolve();
    await Promise.resolve();
  });
  try {
    // Polling is active while enabled && realtime === 'connecting'.
    assert.ok(dom.intervalCount() >= 1, 'status polling interval should be active while connecting');
    const callsBeforePoll = statusCalls;
    currentStatus = baseStatus({ configured: true, botReady: true, realtime: 'console-off' });
    await act(async () => {
      await dom.tickIntervals();
    });
    assert.ok(statusCalls > callsBeforePoll, 'polling should fetch feishuStatus');
    assert.equal(dom.intervalCount(), 0, 'polling should stop once realtime leaves connecting');

    // Reconnect button appears during console-off and triggers api.reconnectFeishu().
    const reconnectBtn = view.root.findAllByType('button').find(b => textOf(b) === 'Reconnect');
    assert.ok(reconnectBtn, 'Reconnect button should appear during console-off');
    await act(async () => {
      reconnectBtn.props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });
    assert.equal(reconnected, 1);
    assert.ok(dom.intervalCount() >= 1, 'polling should resume after reconnect returns connecting');

    // Settle to live.
    currentStatus = baseStatus({ configured: true, botReady: true, realtime: 'live' });
    await act(async () => {
      await dom.tickIntervals();
    });
    assert.equal(dom.intervalCount(), 0);
    assert.equal(view.root.findAllByType('button').find(b => textOf(b) === 'Reconnect'), undefined);

    // Reset requires explicit confirmation.
    const resetBtn = view.root.findAllByType('button').find(b => textOf(b) === 'Reset bot profile');
    assert.ok(resetBtn);
    await act(async () => {
      resetBtn.props.onClick();
    });
    assert.equal(resetCalls, 0, 'clicking Reset bot profile must not reset without confirmation');

    const confirmBtn = view.root.findAllByType('button').find(b => textOf(b) === 'Confirm reset');
    assert.ok(confirmBtn, 'Confirm reset button should appear after clicking Reset bot profile');
    await act(async () => {
      confirmBtn.props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });
    assert.equal(resetCalls, 1);

    // After reset, UI returns to the unconfigured create-bot screen.
    const createBtn = view.root.findAllByType('button').find(b => textOf(b) === 'Create Feishu bot');
    assert.ok(createBtn, 'Create Feishu bot button should appear after profile reset');
  } finally {
    act(() => view.unmount());
  }
});
