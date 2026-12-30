import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AgentAuthState, AgentInfo, AgentLogin, Api, StreamBridgeCapability, SupportedAgent } from '../api';
import { DialogSurface } from './Dialog';
import { AgentLoginPanel } from './AgentLoginPanel';
import { AgentMark, IconCheck, IconClose } from './icons';
import { t } from '../i18n';
import { StreamBridgeOption } from './StreamBridgeOption';

export function needsAgentOnboarding(agents: readonly Pick<AgentInfo, 'available' | 'ready'>[]): boolean {
  return agents.length === 0 || !agents.some((agent) => agent.available && agent.ready !== false);
}

export interface OnboardingDialogProps {
  api: Api;
  agents: AgentInfo[];
  initialStep?: 'ask' | 'results';
  onConnected: (newAgents: AgentInfo[]) => void;
  onClose: () => void;
  onLater: () => void;
  onTerminalLogin?: (agent: Pick<AgentInfo, 'id' | 'label'>) => Promise<void>;
}

interface InstalledItem {
  key: string;
  type: 'registered' | 'cli' | 'account';
  id: string;
  adapter: string;
  label: string;
  hint: string;
  icon?: string;
  command?: string;
  email?: string;
  env?: Record<string, string>;
  streamBridge?: StreamBridgeCapability;
  authState?: AgentAuthState;
  ready?: boolean;
  login?: 'terminal' | 'wizard';
}

interface UninstalledItem {
  adapter: string;
  label: string;
  icon?: string;
  installGuide?: string;
  installUrl?: string;
}

export function OnboardingDialog({
  api,
  agents,
  initialStep = 'ask',
  onConnected,
  onClose,
  onLater,
  onTerminalLogin,
}: OnboardingDialogProps) {
  const [step, setStep] = useState<'ask' | 'results'>(initialStep);
  const [loading, setLoading] = useState(initialStep === 'results');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [liveAgents, setLiveAgents] = useState<AgentInfo[]>(agents);
  const liveAgentsRef = useRef<AgentInfo[]>(agents);
  liveAgentsRef.current = liveAgents;
  useEffect(() => {
    setLiveAgents(agents);
  }, [agents]);

  const [discoveredClis, setDiscoveredClis] = useState<
    Array<{ id: string; adapter: string; command?: string; label?: string; icon?: string }>
  >([]);
  const [discoveredAccounts, setDiscoveredAccounts] = useState<
    Array<{ adapter: string; email: string; env: Record<string, string>; id: string; label: string }>
  >([]);
  const [supportedList, setSupportedList] = useState<SupportedAgent[]>([]);
  const [streamBridges, setStreamBridges] = useState<Record<string, boolean>>({});

  const [connectedKeys, setConnectedKeys] = useState<Set<string>>(new Set());
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [loginSessions, setLoginSessions] = useState<Record<string, AgentLogin>>({});
  const [expandedLogins, setExpandedLogins] = useState<Set<string>>(new Set());
  const [terminalLoginIds, setTerminalLoginIds] = useState<Set<string>>(new Set());
  const [loginBusyId, setLoginBusyId] = useState<string | null>(null);
  const scanSeqRef = useRef(0);

  const runScan = useCallback(async () => {
    const seq = ++scanSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const [clis, accounts, supported, freshAgents] = await Promise.all([
        api.discoverAgents().catch(() => []),
        api.discoverAccounts().catch(() => []),
        api.supportedAgents().catch(() => []),
        typeof api.agents === 'function' ? api.agents().catch(() => liveAgentsRef.current) : Promise.resolve(liveAgentsRef.current),
      ]);
      if (scanSeqRef.current !== seq) return;
      setDiscoveredClis(clis);
      setDiscoveredAccounts(accounts);
      setSupportedList(supported);
      setLiveAgents(freshAgents);

      // Select all newly discovered items by default
      const defaultSelected = new Set<string>();
      for (const cli of clis) {
        defaultSelected.add(`cli:${cli.id}`);
      }
      for (const acc of accounts) {
        defaultSelected.add(`acc:${acc.id}`);
      }
      setSelectedKeys(defaultSelected);
      setStreamBridges({});
      setConnectedKeys(new Set());
      setTerminalLoginIds((prev) => {
        const next = new Set<string>();
        for (const id of prev) {
          const agent = freshAgents.find((a) => a.id === id);
          if (agent?.authState === 'login_required') next.add(id);
        }
        return next;
      });
      setLoading(false);
    } catch (e) {
      if (scanSeqRef.current !== seq) return;
      setError(e instanceof Error ? e.message : String(e));
      setLoading(false);
    }
  }, [api]);

  // Load discovery data whenever entering the 'results' step
  useEffect(() => {
    if (step !== 'results') return;
    void runScan();
    return () => {
      scanSeqRef.current += 1;
    };
  }, [step, runScan]);

  const supportedMap = useMemo(() => {
    return new Map(supportedList.map((s) => [s.adapter, s]));
  }, [supportedList]);

  // Items installed on this host (registered available instances + newly discovered CLIs/accounts)
  const installedItems = useMemo<InstalledItem[]>(() => {
    const items: InstalledItem[] = [];
    for (const agent of liveAgents) {
      if (agent.hidden || !agent.available) continue;
      const adapter = agent.adapter ?? agent.id;
      const sup = supportedMap.get(adapter);
      items.push({
        key: `reg:${agent.id}`,
        type: 'registered',
        id: agent.id,
        adapter,
        label: agent.label,
        hint: agent.account ?? adapter,
        icon: agent.icon ?? sup?.icon,
        authState: agent.authState,
        ready: agent.ready,
        login: agent.login,
      });
    }
    for (const cli of discoveredClis) {
      const sup = supportedMap.get(cli.adapter);
      const displayLabel = cli.id === cli.adapter ? (sup?.label ?? cli.id) : cli.id;
      items.push({
        key: `cli:${cli.id}`,
        type: 'cli',
        id: cli.id,
        adapter: cli.adapter,
        label: displayLabel,
        hint: cli.command ?? '',
        icon: cli.icon ?? sup?.icon,
        command: cli.command,
        streamBridge: sup?.capabilities?.streamBridge,
      });
    }
    for (const acc of discoveredAccounts) {
      const sup = supportedMap.get(acc.adapter);
      items.push({
        key: `acc:${acc.id}`,
        type: 'account',
        id: acc.id,
        adapter: acc.adapter,
        label: acc.label,
        hint: acc.email,
        icon: sup?.icon,
        email: acc.email,
        env: acc.env,
        streamBridge: sup?.capabilities?.streamBridge,
      });
    }
    return items;
  }, [liveAgents, discoveredClis, discoveredAccounts, supportedMap]);

  // Supported agents that are not yet installed on this host
  const uninstalledItems = useMemo<UninstalledItem[]>(() => {
    return supportedList.filter((s) => {
      const hasCli = discoveredClis.some((c) => c.adapter === s.adapter);
      const hasAcc = discoveredAccounts.some((a) => a.adapter === s.adapter);
      const hasAvailableInstance = liveAgents.some((a) => (a.adapter ?? a.id) === s.adapter && a.available);
      return !hasCli && !hasAcc && !hasAvailableInstance;
    });
  }, [supportedList, discoveredClis, discoveredAccounts, liveAgents]);

  const toggleSelect = (key: string, checked: boolean) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const selectedCount = selectedKeys.size;
  const readyRegisteredCount = useMemo(
    () => liveAgents.filter((a) => !a.hidden && a.available && a.ready !== false).length,
    [liveAgents],
  );
  const canConnect = selectedCount > 0 || readyRegisteredCount > 0;

  const handleSignIn = async (item: InstalledItem) => {
    if (!item.login || loginBusyId) return;
    setLoginBusyId(item.id);
    setError(null);
    try {
      if (item.login === 'wizard') {
        const started = await api.startAgentLogin(item.id);
        setLoginSessions((prev) => ({ ...prev, [item.id]: started }));
        setExpandedLogins((prev) => new Set([...prev, item.id]));
      } else if (item.login === 'terminal') {
        if (onTerminalLogin) {
          await onTerminalLogin({ id: item.id, label: item.label });
        } else {
          await api.loginAgentTerminal(item.id);
        }
        setTerminalLoginIds((prev) => new Set([...prev, item.id]));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoginBusyId(null);
    }
  };

  const handleConnect = async () => {
    if (!canConnect || busy) return;
    setBusy(true);
    setError(null);
    try {
      const toAdd = installedItems.filter((item) => item.type !== 'registered' && selectedKeys.has(item.key) && !connectedKeys.has(item.key));
      for (const item of toAdd) {
        if (item.type === 'cli') {
          await api.addAgent({
            id: item.id,
            adapter: item.adapter,
            label: item.label,
            ...(item.command ? { command: [item.command] } : {}),
            ...(item.streamBridge ? { streamBridge: streamBridges[item.key] ?? false } : {}),
          });
        } else {
          await api.addAgent({
            id: item.id,
            adapter: item.adapter,
            label: item.label,
            env: item.env,
            account: item.email,
            ...(item.streamBridge ? { streamBridge: streamBridges[item.key] ?? false } : {}),
          });
        }
        setConnectedKeys(previous => new Set([...previous, item.key]));
      }
      const freshList = typeof api.agents === 'function' ? await api.agents() : liveAgents;
      onConnected(freshList);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  if (step === 'ask') {
    return (
      <DialogSurface labelledBy="onboard-title" onClose={onLater} className="onboard-dialog">
        <div className="dialog-title-row">
          <h2 id="onboard-title" className="dialog-title">
            {t('onboard.askTitle')}
          </h2>
          <button type="button" className="icon-btn" aria-label={t('common.close')} onClick={onLater}>
            <IconClose size={18} />
          </button>
        </div>
        <p className="dialog-message">{t('onboard.askMessage')}</p>
        <div className="dialog-actions">
          <button type="button" className="ghost" onClick={onLater}>
            {t('onboard.later')}
          </button>
          <button type="button" className="primary" onClick={() => setStep('results')} autoFocus>
            {t('onboard.discover')}
          </button>
        </div>
      </DialogSurface>
    );
  }

  return (
    <DialogSurface labelledBy="onboard-title" onClose={onClose} busy={busy} className="onboard-dialog onboard-dialog-results">
      <div className="dialog-title-row">
        <h2 id="onboard-title" className="dialog-title">
          {t('onboard.resultTitle')}
        </h2>
        <button type="button" className="icon-btn" aria-label={t('common.close')} onClick={onClose} disabled={busy}>
          <IconClose size={18} />
        </button>
      </div>
      <p className="dialog-message">{t('onboard.resultMessage')}</p>

      {error && (
        <p className="field-hint bad" role="alert">
          {error}
        </p>
      )}

      {loading ? (
        <div className="onboard-loading">
          <span className="connect-spinner" aria-hidden="true" />
          <span>{t('onboard.scanning')}</span>
        </div>
      ) : (
        <div className="onboard-scroll-area">
          {/* Section: Installed on this host */}
          <div className="onboard-group">
            <div className="onboard-group-header">
              <span className="onboard-group-title">{t('onboard.installedGroup')}</span>
              <span className="onboard-group-count">{installedItems.length}</span>
            </div>
            {installedItems.length === 0 ? (
              <p className="onboard-empty">{t('onboard.noneInstalled')}</p>
            ) : (
              <div className="onboard-list" role="group" aria-label={t('onboard.installedGroup')}>
                {installedItems.map((item) => {
                  if (item.type === 'registered') {
                    const needsLogin = item.authState === 'login_required';
                    const isReady = item.authState === 'ready' || (!needsLogin && item.ready === true);
                    const activeLogin = loginSessions[item.id];
                    const showLoginPanel = Boolean(activeLogin && expandedLogins.has(item.id));
                    const showTerminalHint = terminalLoginIds.has(item.id) && needsLogin;
                    return (
                      <div key={item.key} className="onboard-entry">
                        <div className="onboard-row onboard-row-registered">
                          <span className="onboard-item-icon">
                            {item.icon ? <AgentMark path={item.icon} size={18} /> : null}
                          </span>
                          <span className="onboard-item-body">
                            <span className="onboard-item-name">{item.label}</span>
                            <span className="onboard-item-hint">{item.hint}</span>
                          </span>
                          <span className="onboard-row-actions">
                            {needsLogin ? (
                              <span className="onboard-badge onboard-badge-warn">{t('onboard.signInRequired')}</span>
                            ) : isReady ? (
                              <span className="onboard-badge onboard-badge-ready">{t('onboard.ready')}</span>
                            ) : (
                              <span className="onboard-badge">{t('onboard.connected')}</span>
                            )}
                            {needsLogin && item.login && !showLoginPanel && (
                              <button
                                type="button"
                                className="ghost onboard-signin-btn"
                                disabled={busy || loading || loginBusyId === item.id}
                                onClick={() => void handleSignIn(item)}
                              >
                                {t('onboard.signIn')}
                              </button>
                            )}
                          </span>
                        </div>
                        {showTerminalHint && (
                          <p className="onboard-login-hint" role="status">{t('onboard.terminalLoginHint')}</p>
                        )}
                        {showLoginPanel && activeLogin && (
                          <AgentLoginPanel
                            key={activeLogin.id}
                            api={api}
                            agent={{ id: item.id, label: item.label }}
                            initial={activeLogin}
                            onState={(next) => setLoginSessions((prev) => ({ ...prev, [item.id]: next }))}
                            onReload={() => void runScan()}
                            onSuccess={() => {
                              setExpandedLogins((prev) => {
                                const next = new Set(prev);
                                next.delete(item.id);
                                return next;
                              });
                            }}
                            onCollapse={() => setExpandedLogins((prev) => {
                              const next = new Set(prev);
                              next.delete(item.id);
                              return next;
                            })}
                            onDismiss={() => {
                              setExpandedLogins((prev) => {
                                const next = new Set(prev);
                                next.delete(item.id);
                                return next;
                              });
                              setLoginSessions((prev) => {
                                const next = { ...prev };
                                delete next[item.id];
                                return next;
                              });
                            }}
                          />
                        )}
                      </div>
                    );
                  }
                  const isChecked = selectedKeys.has(item.key);
                  const connected = connectedKeys.has(item.key);
                  return (
                    <div key={item.key} className="onboard-entry">
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={isChecked}
                        disabled={busy || connected}
                        className={`onboard-row onboard-row-installed${isChecked ? ' checked' : ''}`}
                        onClick={() => toggleSelect(item.key, !isChecked)}
                      >
                        <span className={`onboard-checkbox${isChecked ? ' checked' : ''}`} aria-hidden="true">
                          {isChecked && <IconCheck size={12} />}
                        </span>
                        <span className="onboard-item-icon">
                          {item.icon ? <AgentMark path={item.icon} size={18} /> : null}
                        </span>
                        <span className="onboard-item-body">
                          <span className="onboard-item-name">{item.label}</span>
                          <span className="onboard-item-hint">{item.hint}</span>
                        </span>
                        {connected && <span className="onboard-badge">{t('onboard.connected')}</span>}
                      </button>
                      {item.streamBridge && <div className="onboard-entry-options">
                        <StreamBridgeOption capability={item.streamBridge} value={streamBridges[item.key] ?? false} disabled={busy || connected || !isChecked} compact
                          onChange={enabled => setStreamBridges(previous => ({ ...previous, [item.key]: enabled }))} />
                      </div>}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Section: Supported but not installed */}
          {uninstalledItems.length > 0 && (
            <div className="onboard-group onboard-group-uninstalled">
              <div className="onboard-group-header">
                <span className="onboard-group-title">{t('onboard.uninstalledGroup')}</span>
                <span className="onboard-group-count">{uninstalledItems.length}</span>
              </div>
              <div className="onboard-list" role="group" aria-label={t('onboard.uninstalledGroup')}>
                {uninstalledItems.map((item) => (
                  <div key={item.adapter} className="onboard-row onboard-row-uninstalled">
                    <span className="onboard-item-icon">
                      {item.icon ? <AgentMark path={item.icon} size={18} /> : null}
                    </span>
                    <span className="onboard-item-body">
                      <span className="onboard-item-name">{item.label}</span>
                      {item.installGuide ? (
                        <span className="onboard-item-hint" title={item.installGuide}>
                          {item.installGuide}
                          {item.installUrl && <> · <a href={item.installUrl} target="_blank" rel="noopener noreferrer">{t('onboard.installGuide')}</a></>}
                        </span>
                      ) : null}
                    </span>
                    <span className="onboard-badge">{t('onboard.notInstalled')}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      <div className="dialog-actions">
        <button type="button" className="ghost" onClick={onClose} disabled={busy}>
          {t('common.cancel')}
        </button>
        <button type="button" className="ghost" onClick={() => void runScan()} disabled={busy || loading}>
          {t('onboard.rescan')}
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy || loading || !canConnect}
          onClick={() => void handleConnect()}
        >
          {busy ? (
            <>
              <span className="connect-spinner" aria-hidden="true" />
              <span>{t('onboard.connecting')}</span>
            </>
          ) : selectedCount > 0 ? (
            t('onboard.connectN', selectedCount)
          ) : readyRegisteredCount > 0 ? (
            t('onboard.continue')
          ) : (
            t('onboard.connectN', 0)
          )}
        </button>
      </div>
    </DialogSurface>
  );
}
