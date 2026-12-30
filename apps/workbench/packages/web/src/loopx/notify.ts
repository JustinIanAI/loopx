/** Goal notifications: the Lark group each Goal can be bound to, and the browser's own alert when something waits on you. */
import { localeTag } from '../i18n';
import { loopxApiPath } from './host-url';
import type { LoopxAttention } from './status';
import { needsYouGoalIds } from './status';

export interface NotifyTarget { enabled: boolean; provider: string; targetName: string }
export interface NotifyTargetsState { targets: NotifyTarget[]; extensionReady: boolean }
export interface NotifyResult { ok: boolean; message?: string; errorCode?: string }
export interface FeishuGroupChat { chatId: string; name: string }

const GOAL_CHANNEL = '/api/loopx/api/chat/goal-channel';
const LARK_CHATS = '/api/loopx/api/chat/lark/chats';
const WORKBENCH_FEISHU_PROFILE = 'loopx-workbench';

export class NotifyApiError extends Error {
  readonly errorCode?: string;
  constructor(message: string, errorCode?: string) {
    super(message);
    this.errorCode = errorCode;
  }
}

async function callUrl<T>(token: string | undefined, url: string, body?: unknown): Promise<T> {
  const res = await fetch(loopxApiPath(url), {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token ?? ''}`, 'Accept-Language': localeTag(), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = await res.json().catch(() => ({})) as T & { error?: string; error_code?: string };
  if (!res.ok) throw new NotifyApiError(json.error ?? `HTTP ${res.status}`, json.error_code);
  return json;
}

const call = <T>(token: string | undefined, path: string, body?: unknown): Promise<T> =>
  callUrl<T>(token, `${GOAL_CHANNEL}/${path}`, body);

export const fetchNotifyTargetsState = (token: string | undefined): Promise<NotifyTargetsState> =>
  call<{ targets?: { enabled: boolean; provider: string; target_name: string }[]; extension_ready?: boolean }>(token, 'targets')
    .then(r => ({
      targets: (r.targets ?? []).map(x => ({ enabled: x.enabled, provider: x.provider, targetName: x.target_name })),
      extensionReady: r.extension_ready !== false,
    }));

export const fetchNotifyTargets = (token: string | undefined): Promise<NotifyTarget[]> =>
  fetchNotifyTargetsState(token).then(r => r.targets);

interface RawOperation { ok?: boolean; blocker?: string; public_summary?: string; error_code?: string }
const asResult = (raw: RawOperation): NotifyResult => ({ ok: raw.ok === true, message: raw.public_summary ?? raw.blocker, errorCode: raw.error_code });

/** Activate (install, enable, and doctor) the bundled Lark extension on demand in Core. */
export const bootstrapGoalChannel = (token: string | undefined, execute: boolean) =>
  call<RawOperation>(token, 'bootstrap', { execute }).then(asResult);

/** Create or preview a shared Goal Channel target; Workbench daemon supplies the paired Feishu profile and bot_app_id. */
export const createNotifyTarget = (
  token: string | undefined,
  input: { targetName: string; chatId: string; chatName?: string; execute: boolean },
) =>
  call<RawOperation>(token, 'targets', {
    target_name: input.targetName,
    chat_id: input.chatId,
    ...(input.chatName ? { chat_name: input.chatName } : {}),
    execute: input.execute,
  }).then(asResult);

/** List Feishu group chats visible to the paired Workbench bot profile. */
export const fetchPairedFeishuChats = (token: string | undefined, profile = WORKBENCH_FEISHU_PROFILE): Promise<FeishuGroupChat[]> =>
  callUrl<{ chats?: { chat_id?: string; name?: string }[] }>(
    token,
    `${LARK_CHATS}?app_ref=${encodeURIComponent(profile)}`,
  ).then(r =>
    (r.chats ?? [])
      .filter((c): c is { chat_id: string; name?: string } => typeof c.chat_id === 'string' && c.chat_id.startsWith('oc_'))
      .map(c => ({ chatId: c.chat_id, name: c.name?.trim() || c.chat_id })),
  );

/** Bind a Goal to a group. `execute: false` only previews; the core answers with what it would do. */
export const setupGoalChannel = (token: string | undefined, goalId: string, target: string, execute: boolean) =>
  call<RawOperation>(token, 'setup', { goal_id: goalId, target, execute, notifications_only: true }).then(asResult);

export const configureAutoNotify = (token: string | undefined, goalId: string, kind: 'human_gate' | 'blocked_notice', on: boolean) =>
  call<RawOperation>(token, 'configure', { goal_id: goalId, ...(kind === 'blocked_notice' ? { auto_notify_blocked_notices: on } : { auto_notify_human_gates: on }) }).then(asResult);

/** Goals that started waiting on the person since the last read. The first read only sets the baseline, so a reload is not a flood. */
export function newlyWaiting(previous: Set<string> | null, attention: LoopxAttention[]): { now: Set<string>; fresh: string[] } {
  const now = needsYouGoalIds(attention);
  if (previous === null) return { now, fresh: [] };
  return { now, fresh: [...now].filter(id => !previous.has(id)) };
}

const KEY = 'loopx-workbench.notify.browser';
export const browserAlertsWanted = (): boolean => {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
};
export const setBrowserAlertsWanted = (on: boolean): void => {
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* storage may be off */ }
};
/** 'unsupported' covers a browser without the API and a page the browser will not allow it on (plain http off localhost). */
export const browserPermission = (): NotificationPermission | 'unsupported' =>
  typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
