import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import {
  feishuBotConflictText,
  feishuLine,
  feishuLoginPending,
  feishuNeedsScopeApply,
  feishuReason,
  feishuResult,
  feishuScopeApplyUrl,
  feishuSetupCopy,
} from '../src/feishu.js';
import { FeishuSettingsDialog } from '../src/components/FeishuSettingsDialog.js';
import { setLocale, t } from '../src/i18n/index.js';
import type { Api, FeishuRecord, FeishuSettings, FeishuStatus } from '../src/api.js';

(globalThis as unknown as { React: typeof React }).React = React;
const textOf = (node: ReactTestInstance | string): string => typeof node === 'string' ? node : node.children.map(textOf).join('');

const status = (patch: Partial<FeishuStatus> = {}): FeishuStatus => ({
  cli: true, configured: true, botReady: true, realtime: 'live', reason: null, pendingOwner: null,
  setup: { state: 'idle', kind: null, url: null, reason: null },
  records: [], dropped: 0, ...patch,
});

test('the line beside the switch: quiet while messages can arrive, a warning when a person can fix something', () => {
  assert.equal(feishuLine(null), null, 'nothing known yet, not a zero reading');
  assert.deepEqual(feishuLine(status({ cli: false })), { text: '找不到 lark-cli', warn: true });
  assert.deepEqual(feishuLine(status({ botReady: false })), { text: '机器人尚未就绪', warn: true });
  // The daemon's own reason says the same thing even when the flags have not caught up.
  assert.deepEqual(feishuLine(status({ cli: true, reason: 'cli_missing' })), { text: '找不到 lark-cli', warn: true });
  assert.deepEqual(feishuLine(status({ botReady: true, reason: 'bot_not_ready' })), { text: '机器人尚未就绪', warn: true });
  assert.deepEqual(feishuLine(status()), { text: '已连接', warn: false });
  assert.deepEqual(feishuLine(status({ realtime: 'connecting' })), { text: '连接中', warn: false });
  assert.deepEqual(feishuLine(status({ realtime: 'off' })), { text: '未连接', warn: false });
  assert.deepEqual(feishuLine(status({ realtime: 'console-off' })), { text: '需要在开放平台开启事件订阅', warn: true });
  assert.deepEqual(feishuLine(status({ realtime: 'busy-elsewhere' })), { text: '收消息连接已占用，稍后自动重试', warn: true });
  assert.deepEqual(feishuLine(status({ realtime: 'unavailable' })), { text: '收消息连接不可用，稍后自动重试', warn: true });
  assert.deepEqual(feishuLine(status({ realtime: 'error' })), { text: '收消息连接出错，自动重连中', warn: true });
});

test('a realtime value a newer daemon might send is neither off nor zero: the line just stays blank', () => {
  assert.equal(feishuLine(status({ realtime: 'paused' as FeishuStatus['realtime'] })), null);
});

test('reason codes become words; an unknown code passes through instead of hiding', () => {
  assert.equal(feishuReason(null), null);
  assert.equal(feishuReason(''), null);
  assert.equal(feishuReason('cli_missing'), '找不到 lark-cli');
  assert.equal(feishuReason('bot_not_ready'), '机器人尚未就绪');
  assert.equal(feishuReason('timeout'), '等待超时');
  assert.equal(feishuReason('owner_missing'), '尚未绑定主人');
  assert.equal(feishuReason('cli_failed'), 'lark-cli 出错');
  assert.equal(feishuReason('not_owner'), '非主人发送，已忽略');
  assert.equal(feishuReason('rate_limit'), '发送太频繁');
  assert.equal(feishuReason('console_off'), '开放平台未开启事件订阅');
  assert.equal(feishuReason('unsupported'), '不支持的消息类型');
  assert.equal(feishuReason('scope_missing'), '缺少必需的飞书机器人权限范围');
  assert.equal(feishuReason('invalid_credentials'), '飞书应用凭据无效');
  assert.equal(feishuReason('network_error'), '连接飞书服务网络出错');
  assert.equal(feishuReason('auth_unavailable'), '飞书登录态不可用，请重新授权');
  assert.equal(feishuReason('bus_busy'), '事件连接已被其他进程占用');
  assert.equal(feishuReason('invalid_status'), '无法解析 lark-cli 认证状态');
  assert.equal(feishuReason('new_code'), 'new_code');
});

test('a record outcome reads as one short word', () => {
  assert.equal(feishuResult('received'), '已收到');
  assert.equal(feishuResult('sent'), '已发出');
  assert.equal(feishuResult('failed'), '失败');
  assert.equal(feishuResult('dropped'), '已丢弃');
});

test('pairing copy follows the kind: the sign-in never speaks of creating a bot', () => {
  const create = feishuSetupCopy('create');
  const login = feishuSetupCopy('login');
  assert.ok(create.hint.includes('创建'), 'the create pane introduces the bot');
  assert.ok(!login.hint.includes('创建'), 'the sign-in pane never says create');
  assert.ok(login.hint.includes('身份'));
  assert.equal(login.waiting, '在飞书里打开下面的链接并同意登录，完成后自动填入你的账号。');
  assert.equal(login.failed, '登录失败');
  assert.equal(login.failed !== create.failed, true);
  assert.equal(feishuSetupCopy(null).waiting, create.waiting, 'a missing kind reads as the original bot creation');
  assert.equal(feishuSetupCopy(undefined).failed, create.failed);
});

test('a sign-in panel is up only while the login is out or failed', () => {
  assert.equal(feishuLoginPending(null), false);
  assert.equal(feishuLoginPending(status()), false, 'idle setup is no panel');
  assert.equal(feishuLoginPending(status({ setup: { state: 'waiting', kind: 'login', url: 'u', reason: null } })), true);
  assert.equal(feishuLoginPending(status({ setup: { state: 'failed', kind: 'login', url: null, reason: 'timeout' } })), true);
  assert.equal(feishuLoginPending(status({ setup: { state: 'done', kind: 'login', url: null, reason: null } })), false);
  assert.equal(feishuLoginPending(status({ setup: { state: 'waiting', kind: 'create', url: 'u', reason: null } })), false, 'a bot creation belongs to the unconfigured page');
});

test('feishuBotConflictText names the sibling owner holding the shared Feishu app event bus across zh/en/ja', () => {
  assert.equal(feishuBotConflictText(null), null);
  assert.equal(feishuBotConflictText(undefined), null);
  const conflict = {
    conflictingOwner: 'core-lark-bridge' as const,
    eventKey: 'im.message.receive_v1',
    matchedBy: 'app_id' as const,
    reasonCode: 'shared_bot_app_event_bus' as const,
  };
  assert.match(feishuBotConflictText(conflict)!, /管家与工作区桥接（Core）/);
  try {
    setLocale('en');
    assert.match(feishuBotConflictText(conflict)!, /Steward & workspace bridge/);
    setLocale('ja');
    assert.match(feishuBotConflictText(conflict)!, /Steward・ワークスペースブリッジ/);
  } finally {
    setLocale('zh');
  }
});

test('feishuScopeApplyUrl builds the Feishu console apply URL for valid cli_* app IDs and omits invalid ones without throwing', () => {
  assert.equal(feishuNeedsScopeApply('scope_missing'), true);
  assert.equal(feishuNeedsScopeApply('bot_not_ready'), true);
  assert.equal(feishuNeedsScopeApply('cli_failed'), false);
  assert.equal(feishuScopeApplyUrl(null), null);
  assert.equal(feishuScopeApplyUrl(undefined), null);
  assert.equal(feishuScopeApplyUrl('not-a-cli-id'), null);
  const url = feishuScopeApplyUrl('cli_a1b2c3d4e5');
  assert.ok(url);
  assert.match(url, /^https:\/\/open\.feishu\.cn\/page\/scope-apply\?clientID=cli_a1b2c3d4e5&scopes=/);
  const larkUrl = feishuScopeApplyUrl('cli_a1b2c3d4e5', 'open.larkoffice.com');
  assert.ok(larkUrl?.startsWith('https://open.larkoffice.com/page/scope-apply?clientID=cli_a1b2c3d4e5&scopes='));
});

test('FeishuSettingsDialog disables Create when CLI is missing, reports failed test sends accurately, and renders scope-apply link', async () => {
  const savedWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      setInterval,
      clearInterval,
      setTimeout,
      clearTimeout,
    },
  });
  let renderer: ReactTestRenderer | undefined;
  const makeApi = (st: FeishuStatus, testRecord?: FeishuRecord): Api => ({
    feishuSettings: async (): Promise<FeishuSettings> => ({ enabled: true, agent: 'claude', cwd: '/tmp', owner: 'ou_owner', echoWeb: false }),
    feishuStatus: async () => st,
    workdirs: async () => ({ workdirs: ['/tmp'] }),
    testFeishu: async () => testRecord ?? { key: 'k1', at: '2026-01-01T00:00:00Z', direction: 'out', threadId: null, title: 'LoopX', result: 'sent', reason: null },
  } as unknown as Api);
  try {
    await act(async () => {
      renderer = create(React.createElement(FeishuSettingsDialog, {
        api: makeApi(status({ cli: false, configured: false, botReady: false, reason: 'cli_missing' })),
        agents: [],
      }));
    });
    const createBtn = renderer!.root.findAllByType('button').find(b => textOf(b) === t('feishu.create'));
    assert.ok(createBtn, 'create button rendered');
    assert.equal(createBtn!.props.disabled, true, 'create button disabled when lark-cli is missing');
    await act(async () => renderer!.unmount());

    const failedRecord: FeishuRecord = {
      key: 'k_fail',
      at: '2026-01-01T00:00:00Z',
      direction: 'out',
      threadId: null,
      title: 'LoopX',
      result: 'failed',
      reason: 'scope_missing',
    };
    await act(async () => {
      renderer = create(React.createElement(FeishuSettingsDialog, {
        api: makeApi(status({ configured: true, botReady: true, appId: 'cli_a1b2c3d4e5', reason: null }), failedRecord),
        agents: [],
      }));
    });
    const testBtn = renderer!.root.findAllByType('button').find(b => textOf(b) === t('feishu.test'))!;
    await act(async () => { testBtn.props.onClick(); });
    const fullText = textOf(renderer!.root);
    assert.ok(!fullText.includes(t('feishu.testSent')), 'failed test send must not display Test sent');
    assert.ok(fullText.includes(t('feishu.testFailed')), 'failed test send displays failure warning');
    assert.ok(fullText.includes(feishuReason('scope_missing')!), 'failed test send displays mapped reason');
    const scopeLink = renderer!.root.findAllByType('a').find(a => textOf(a) === t('feishu.applyScopes'));
    assert.ok(scopeLink, 'scope-apply link rendered on scope_missing');
    assert.match(String(scopeLink!.props.href), /^https:\/\/open\.feishu\.cn\/page\/scope-apply\?clientID=cli_a1b2c3d4e5&scopes=/);
  } finally {
    await act(async () => renderer?.unmount());
    if (savedWindow) Object.defineProperty(globalThis, 'window', savedWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});
