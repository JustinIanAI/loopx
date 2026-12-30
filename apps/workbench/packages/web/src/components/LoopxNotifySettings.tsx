import { useCallback, useEffect, useState } from 'react';
import { t } from '../i18n';
import type { LoopxGoal, LoopxNotification } from '../loopx/status';
import { sortGoalTree } from '../loopx/status';
import {
  NotifyApiError,
  bootstrapGoalChannel,
  browserAlertsWanted,
  browserPermission,
  configureAutoNotify,
  createNotifyTarget,
  fetchNotifyTargetsState,
  fetchPairedFeishuChats,
  setBrowserAlertsWanted,
  setupGoalChannel,
  type FeishuGroupChat,
  type NotifyTarget,
} from '../loopx/notify';

type Bind =
  | { phase: 'idle' }
  | { phase: 'busy' }
  | { phase: 'confirm'; target: string; preview: string }
  | { phase: 'error'; message: string };

type TargetFormPhase =
  | { phase: 'idle' }
  | { phase: 'busy' }
  | { phase: 'confirm'; targetName: string; chatId: string; chatName: string; preview: string }
  | { phase: 'error'; message: string };

function suggestTargetName(label: string): string {
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+|[-._]+$/g, '')
    .slice(0, 48);
  return slug || 'feishu-alerts';
}

function GoalRow({
  token,
  goal,
  row,
  targets,
  onChanged,
  onExtensionUnavailable,
}: {
  token: string | undefined;
  goal: LoopxGoal;
  row?: LoopxNotification;
  targets: NotifyTarget[];
  onChanged: () => void;
  onExtensionUnavailable: () => void;
}) {
  const [target, setTarget] = useState(targets[0]?.targetName ?? '');
  const [bind, setBind] = useState<Bind>({ phase: 'idle' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!target && targets[0]) setTarget(targets[0].targetName);
  }, [targets, target]);
  const configured = row?.configured === true;
  const run = async (execute: boolean) => {
    if (!target) return;
    setBind({ phase: 'busy' });
    try {
      const result = await setupGoalChannel(token, goal.goalId, target, execute);
      if (!result.ok) {
        if (result.errorCode === 'extension_unavailable') onExtensionUnavailable();
        setBind({ phase: 'error', message: result.message ?? t('loopx.notify.bindFailed') });
        return;
      }
      if (execute) {
        setBind({ phase: 'idle' });
        onChanged();
      } else {
        setBind({ phase: 'confirm', target, preview: result.message ?? '' });
      }
    } catch (e) {
      if (e instanceof NotifyApiError && e.errorCode === 'extension_unavailable') {
        onExtensionUnavailable();
      }
      setBind({ phase: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  };
  const toggle = async (kind: 'human_gate' | 'blocked_notice', on: boolean) => {
    setBusy(true);
    setError('');
    try {
      const result = await configureAutoNotify(token, goal.goalId, kind, on);
      if (!result.ok) setError(result.message ?? t('loopx.notify.setupFailed'));
      else onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const switchLine = (kind: 'human_gate' | 'blocked_notice', label: string, on: boolean) => (
    <div className="personal-setting-line">
      <span>{label}</span>
      <button
        type="button"
        className="personal-switch"
        role="switch"
        aria-label={`${goal.title} · ${label}`}
        aria-checked={on}
        disabled={busy}
        onClick={() => void toggle(kind, !on)}
      >
        <span />
      </button>
    </div>
  );
  return (
    <li className="loopx-notify-row">
      <div className="loopx-notify-head">
        <strong>{goal.title}</strong>
        <span className={`loopx-notify-badge ${configured ? 'on' : ''}`}>
          {configured
            ? row?.enabled
              ? t('loopx.notify.bound')
              : t('loopx.notify.disabled')
            : t('loopx.notify.notBound')}
        </span>
      </div>
      {configured ? (
        <>
          <p className="loopx-notify-note">
            {[
              row?.targetRef ? t('loopx.notify.group', row.targetRef) : '',
              t('loopx.notify.sent', row?.receiptCount ?? 0),
              row?.lastNotifiedAt ? t('loopx.notify.recent', new Date(row.lastNotifiedAt).toLocaleString()) : '',
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {switchLine('human_gate', t('loopx.notify.humanGate'), row?.humanGateAutoNotify === true)}
          {switchLine('blocked_notice', t('loopx.notify.blocked'), row?.blockedNoticeAutoNotify === true)}
        </>
      ) : targets.length === 0 ? null : bind.phase === 'confirm' ? (
        <div className="loopx-notify-confirm">
          <p>{t('loopx.notify.bindConfirm', goal.title, bind.target)}</p>
          {bind.preview && <p className="loopx-notify-note">{bind.preview}</p>}
          <div className="settings-actions-inline">
            <button type="button" className="primary" onClick={() => void run(true)}>
              {t('loopx.notify.confirmBind')}
            </button>
            <button type="button" className="ghost" onClick={() => setBind({ phase: 'idle' })}>
              {t('common.cancel')}
            </button>
          </div>
        </div>
      ) : (
        <div className="loopx-notify-bind">
          <select
            aria-label={`${t('loopx.notify.bind')} · ${goal.title}`}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
          >
            {targets.map((x) => (
              <option key={x.targetName} value={x.targetName}>
                {x.targetName}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="ghost"
            disabled={!target || bind.phase === 'busy'}
            onClick={() => void run(false)}
          >
            {t('loopx.notify.bind')}
          </button>
        </div>
      )}
      {bind.phase === 'error' && (
        <p className="personal-warning" role="alert">
          {bind.message}
        </p>
      )}
      {error && (
        <p className="personal-warning" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

/** Browser system alert toggle row, reused by the consolidated Notifications page. */
export function BrowserNotifyControl() {
  const [wanted, setWanted] = useState(browserAlertsWanted);
  const [permission, setPermission] = useState(browserPermission);
  const toggleBrowser = async () => {
    if (wanted) {
      setBrowserAlertsWanted(false);
      setWanted(false);
      return;
    }
    let next = browserPermission();
    if (next === 'default') next = await Notification.requestPermission();
    setPermission(next);
    if (next === 'granted') {
      setBrowserAlertsWanted(true);
      setWanted(true);
    }
  };
  return (
    <div className="personal-setting-line browser-notify-row">
      <span>
        {t('loopx.notify.browserSwitch')}
        {(permission === 'unsupported' || permission === 'denied') && (
          <small className="personal-warning">
            {permission === 'unsupported'
              ? t('loopx.notify.browserUnsupported')
              : t('loopx.notify.browserDenied')}
          </small>
        )}
      </span>
      <button
        type="button"
        className="personal-switch"
        role="switch"
        aria-label={t('loopx.notify.browser')}
        aria-checked={wanted && permission === 'granted'}
        disabled={permission === 'unsupported' || permission === 'denied'}
        onClick={() => void toggleBrowser()}
      >
        <span />
      </button>
    </div>
  );
}

/** Per-Goal Feishu/Lark group notification bindings & switches. */
export function GoalGroupNotifyList({
  token,
  goals,
  notifications,
  failed,
  onChanged,
}: {
  token: string | undefined;
  goals: LoopxGoal[];
  notifications: LoopxNotification[];
  failed: boolean;
  onChanged: () => void;
}) {
  const [targets, setTargets] = useState<NotifyTarget[] | null>(null);
  const [extensionReady, setExtensionReady] = useState(true);
  const [targetsError, setTargetsError] = useState('');
  const [bootstrapBusy, setBootstrapBusy] = useState(false);
  const [bootstrapError, setBootstrapError] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);
  const [targetName, setTargetName] = useState('');
  const [chatId, setChatId] = useState('');
  const [chatName, setChatName] = useState('');
  const [chats, setChats] = useState<FeishuGroupChat[] | null>(null);
  const [chatsLoading, setChatsLoading] = useState(false);
  const [chatsError, setChatsError] = useState('');
  const [targetForm, setTargetForm] = useState<TargetFormPhase>({ phase: 'idle' });

  const loadTargets = useCallback(() => {
    if (failed) {
      setTargets([]);
      return () => {};
    }
    let live = true;
    fetchNotifyTargetsState(token)
      .then((state) => {
        if (live) {
          setTargets(state.targets);
          setExtensionReady(state.extensionReady);
          setTargetsError('');
        }
      })
      .catch((e) => {
        if (live) {
          setTargets([]);
          setTargetsError(e instanceof Error ? e.message : String(e));
        }
      });
    return () => {
      live = false;
    };
  }, [token, failed]);

  useEffect(() => loadTargets(), [loadTargets]);

  const activateExtension = async () => {
    setBootstrapBusy(true);
    setBootstrapError('');
    try {
      const result = await bootstrapGoalChannel(token, true);
      if (!result.ok) {
        setBootstrapError(result.message ?? t('loopx.notify.enableExtensionFailed'));
        return;
      }
      setExtensionReady(true);
      loadTargets();
    } catch (e) {
      setBootstrapError(e instanceof Error ? e.message : String(e));
    } finally {
      setBootstrapBusy(false);
    }
  };

  const loadChats = async () => {
    setChatsLoading(true);
    setChatsError('');
    try {
      const list = await fetchPairedFeishuChats(token);
      setChats(list);
      if (list[0] && !chatId) {
        setChatId(list[0].chatId);
        setChatName(list[0].name);
        if (!targetName) setTargetName(suggestTargetName(list[0].name));
      }
    } catch (e) {
      setChatsError(e instanceof Error ? e.message : String(e));
    } finally {
      setChatsLoading(false);
    }
  };

  const submitTarget = async (execute: boolean) => {
    const trimmedName = targetName.trim();
    const trimmedChat = chatId.trim();
    if (!trimmedName || !trimmedChat) return;
    setTargetForm({ phase: 'busy' });
    try {
      const result = await createNotifyTarget(token, {
        targetName: trimmedName,
        chatId: trimmedChat,
        chatName: chatName.trim() || undefined,
        execute,
      });
      if (!result.ok) {
        setTargetForm({ phase: 'error', message: result.message ?? t('loopx.notify.targetFailed') });
        return;
      }
      if (execute) {
        setTargetForm({ phase: 'idle' });
        setTargetName('');
        setChatId('');
        setChatName('');
        setShowAddForm(false);
        loadTargets();
      } else {
        setTargetForm({
          phase: 'confirm',
          targetName: trimmedName,
          chatId: trimmedChat,
          chatName: chatName.trim(),
          preview: result.message ?? '',
        });
      }
    } catch (e) {
      setTargetForm({ phase: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  };

  const sorted = sortGoalTree(goals.filter((goal) => goal.activationState === 'active'));
  const formOpen = targets !== null && !failed && !targetsError && sorted.length > 0 && (targets.length === 0 || showAddForm);

  return (
    <div className="loopx-notify-goals">
      {failed && (
        <p className="personal-warning" role="alert">
          {t('loopx.notify.coreDown')}
        </p>
      )}
      {targetsError && (
        <p className="personal-warning" role="alert">
          {targetsError}
        </p>
      )}
      {targets !== null && !failed && !extensionReady && (
        <div className="loopx-notify-confirm" data-testid="goal-channel-bootstrap">
          <p className="loopx-notify-note">{t('loopx.notify.extensionRequired')}</p>
          <div className="settings-actions-inline">
            <button
              type="button"
              className="primary"
              disabled={bootstrapBusy}
              onClick={() => void activateExtension()}
            >
              {bootstrapBusy ? t('loopx.notify.enablingExtension') : t('loopx.notify.enableExtension')}
            </button>
          </div>
          {bootstrapError && (
            <p className="personal-warning" role="alert">
              {bootstrapError}
            </p>
          )}
        </div>
      )}
      {targets === null && !failed && <p role="status">{t('common.loading')}</p>}
      {targets !== null && !failed && sorted.length === 0 && (
        <p className="loopx-notify-note">{t('loopx.notify.noGoals')}</p>
      )}
      {formOpen && (
        <div className="loopx-notify-confirm" data-testid="goal-channel-target-form">
          {targets.length === 0 && <p className="loopx-notify-note">{t('loopx.notify.noTargets')}</p>}
          {targetForm.phase === 'confirm' ? (
            <>
              <p>{t('loopx.notify.targetConfirm', targetForm.targetName)}</p>
              {targetForm.preview && <p className="loopx-notify-note">{targetForm.preview}</p>}
              <div className="settings-actions-inline">
                <button type="button" className="primary" onClick={() => void submitTarget(true)}>
                  {t('loopx.notify.confirmAddTarget')}
                </button>
                <button type="button" className="ghost" onClick={() => setTargetForm({ phase: 'idle' })}>
                  {t('common.cancel')}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="settings-actions-inline">
                <button
                  type="button"
                  className="ghost"
                  disabled={chatsLoading || targetForm.phase === 'busy'}
                  onClick={() => void loadChats()}
                >
                  {t('loopx.notify.loadChats')}
                </button>
              </div>
              {chats !== null && chats.length === 0 && (
                <p className="loopx-notify-note">{t('loopx.notify.noChatsFound')}</p>
              )}
              {chats !== null && chats.length > 0 && (
                <select
                  aria-label={t('loopx.notify.selectChat')}
                  value={chatId}
                  onChange={(e) => {
                    const selected = chats.find((c) => c.chatId === e.target.value);
                    setChatId(e.target.value);
                    if (selected) {
                      setChatName(selected.name);
                      if (!targetName) setTargetName(suggestTargetName(selected.name));
                    }
                  }}
                >
                  {chats.map((c) => (
                    <option key={c.chatId} value={c.chatId}>
                      {c.name}
                    </option>
                  ))}
                </select>
              )}
              {chatsError && (
                <p className="personal-warning" role="alert">
                  {chatsError}
                </p>
              )}
              <div className="loopx-notify-bind">
                <input
                  type="text"
                  aria-label={t('loopx.notify.targetName')}
                  placeholder={t('loopx.notify.targetName')}
                  value={targetName}
                  onChange={(e) => setTargetName(e.target.value)}
                />
                <input
                  type="text"
                  aria-label={t('loopx.notify.chatId')}
                  placeholder={t('loopx.notify.chatId')}
                  value={chatId}
                  onChange={(e) => setChatId(e.target.value)}
                />
                <button
                  type="button"
                  className="primary"
                  disabled={!targetName.trim() || !chatId.trim() || targetForm.phase === 'busy'}
                  onClick={() => void submitTarget(false)}
                >
                  {t('loopx.notify.addTarget')}
                </button>
                {targets.length > 0 && (
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => {
                      setShowAddForm(false);
                      setTargetForm({ phase: 'idle' });
                    }}
                  >
                    {t('common.cancel')}
                  </button>
                )}
              </div>
            </>
          )}
          {targetForm.phase === 'error' && (
            <p className="personal-warning" role="alert">
              {targetForm.message}
            </p>
          )}
        </div>
      )}
      {targets !== null && !failed && !targetsError && targets.length > 0 && sorted.length > 0 && !showAddForm && (
        <div className="settings-actions-inline">
          <button type="button" className="ghost" onClick={() => setShowAddForm(true)}>
            {t('loopx.notify.addTarget')}
          </button>
        </div>
      )}
      {targets !== null && !failed && sorted.length > 0 && (
        <ul className="loopx-notify-list">
          {sorted.map((goal) => (
            <GoalRow
              key={goal.goalId}
              token={token}
              goal={goal}
              row={notifications.find((x) => x.goalId === goal.goalId)}
              targets={targets}
              onChanged={onChanged}
              onExtensionUnavailable={() => setExtensionReady(false)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
