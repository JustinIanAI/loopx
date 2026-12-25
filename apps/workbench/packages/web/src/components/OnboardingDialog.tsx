import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AgentInfo,
  Api,
  FeishuSettings,
  FeishuStatus,
  OnboardingStage,
  OnboardingStatus,
  PersonalSettings,
  StreamBridgeCapability,
  SupportedAgent,
} from '../api';
import { copyText } from '../clipboard';
import { feishuReason, feishuSetupCopy } from '../feishu';
import { useIsCompact } from '../hooks';
import { t } from '../i18n';
import { DialogSurface } from './Dialog';
import { DirectoryPicker } from './DirectoryPicker';
import { AgentPicker } from './Pickers';
import { StreamBridgeOption } from './StreamBridgeOption';
import { AgentMark, IconCheck, IconClose, IconCopy, IconFolder, IconRefresh } from './icons';

const WIZARD_STAGES: readonly OnboardingStage[] = ['preflight', 'agents', 'feishu', 'assistant'] as const;
const FEISHU_POLL_MS = 1500;

export interface OnboardingDialogProps {
  api: Api;
  agents: AgentInfo[];
  initialStage?: OnboardingStage;
  initialStatus?: OnboardingStatus | null;
  /** When true, only runs Stage 2 (Agent Discovery) and closes after connecting agents. */
  singleStep?: boolean;
  onConnected: (newAgents: AgentInfo[]) => void;
  onCompleted?: (status: OnboardingStatus) => void;
  onStatusChange?: (status: OnboardingStatus) => void;
  onClose: () => void;
  onLater: (stage: OnboardingStage) => void;
}

interface InstalledItem {
  key: string;
  type: 'cli' | 'account';
  id: string;
  adapter: string;
  label: string;
  hint: string;
  icon?: string;
  command?: string;
  email?: string;
  env?: Record<string, string>;
  streamBridge?: StreamBridgeCapability;
}

interface UninstalledItem {
  adapter: string;
  label: string;
  icon?: string;
  installGuide?: string;
  installUrl?: string;
}

function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="onboard-remediation">
      <code className="onboard-remediation-code">{command}</code>
      <button
        type="button"
        className="ghost onboard-copy-btn"
        onClick={() => {
          void copyText(command).then((ok) => {
            if (!ok) return;
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
        <span>{t(copied ? 'common.copied' : 'common.copy')}</span>
      </button>
    </div>
  );
}

export function OnboardingDialog({
  api,
  agents,
  initialStage = 'preflight',
  initialStatus = null,
  singleStep = false,
  onConnected,
  onCompleted,
  onStatusChange,
  onClose,
  onLater,
}: OnboardingDialogProps) {
  const compact = useIsCompact();
  const [stage, setStage] = useState<OnboardingStage>(singleStep ? 'agents' : initialStage);
  const [status, setStatus] = useState<OnboardingStatus | null>(initialStatus);
  const [checkingPreflight, setCheckingPreflight] = useState(!singleStep && !initialStatus);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Stage 2: Agent discovery
  const [agentsLoading, setAgentsLoading] = useState(stage === 'agents');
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

  // Stage 3: Feishu bot pairing
  const [feishuStatus, setFeishuStatus] = useState<FeishuStatus | null>(null);
  const [feishuSettings, setFeishuSettings] = useState<FeishuSettings | null>(null);
  const [feishuLoading, setFeishuLoading] = useState(false);
  const [feishuOwnerDraft, setFeishuOwnerDraft] = useState('');
  const [feishuTested, setFeishuTested] = useState(false);
  const [feishuLinkCopied, setFeishuLinkCopied] = useState(false);

  // Stage 4: Personal assistant bootstrap
  const [personalSettings, setPersonalSettings] = useState<PersonalSettings | null>(null);
  const [assistantAgent, setAssistantAgent] = useState('');
  const [assistantDir, setAssistantDir] = useState('');
  const [workdirs, setWorkdirs] = useState<string[] | null>(null);
  const [pickingDir, setPickingDir] = useState(false);
  const [assistantLoading, setAssistantLoading] = useState(false);

  const availableAgents = useMemo(() => agents.filter((a) => !a.hidden && a.available), [agents]);

  const refreshStatus = useCallback(async () => {
    setCheckingPreflight(true);
    setError(null);
    try {
      const next = await api.onboardingStatus();
      setStatus(next);
      onStatusChange?.(next);
      return next;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setCheckingPreflight(false);
    }
  }, [api, onStatusChange]);

  const persistStage = useCallback(
    async (patch: { currentStage?: OnboardingStage; dismissed?: boolean; feishuSkipped?: boolean; completed?: boolean }) => {
      try {
        const next = await api.patchOnboardingState(patch);
        setStatus(next);
        onStatusChange?.(next);
        return next;
      } catch {
        return null;
      }
    },
    [api, onStatusChange],
  );

  // Initial status fetch when not provided
  useEffect(() => {
    if (singleStep || status) return;
    void refreshStatus();
  }, [singleStep, status, refreshStatus]);

  // Stage 2: Load discovery data whenever entering 'agents'
  useEffect(() => {
    if (stage !== 'agents') return;
    let cancelled = false;
    setAgentsLoading(true);
    setError(null);

    Promise.all([
      api.discoverAgents().catch(() => []),
      api.discoverAccounts().catch(() => []),
      api.supportedAgents().catch(() => []),
    ])
      .then(([clis, accounts, supported]) => {
        if (cancelled) return;
        setDiscoveredClis(clis);
        setDiscoveredAccounts(accounts);
        setSupportedList(supported);

        const defaultSelected = new Set<string>();
        for (const cli of clis) defaultSelected.add(`cli:${cli.id}`);
        for (const acc of accounts) defaultSelected.add(`acc:${acc.id}`);
        setSelectedKeys(defaultSelected);
        setStreamBridges({});
        setConnectedKeys(new Set());
        setAgentsLoading(false);
      })
      .catch((e) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
        setAgentsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [api, stage]);

  // Stage 3: Load Feishu status & settings when entering 'feishu'
  const loadFeishu = useCallback(async () => {
    setFeishuLoading(true);
    setError(null);
    try {
      const [nextStatus, nextSettings] = await Promise.all([api.feishuStatus(), api.feishuSettings()]);
      setFeishuStatus(nextStatus);
      setFeishuSettings(nextSettings);
      setFeishuOwnerDraft(nextSettings.owner);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setFeishuLoading(false);
    }
  }, [api]);

  useEffect(() => {
    if (stage !== 'feishu') return;
    if (status && !status.feishu.available) return;
    void loadFeishu();
  }, [stage, status?.feishu.available, loadFeishu]);

  // Poll Feishu authorization link while waiting
  useEffect(() => {
    if (stage !== 'feishu' || feishuStatus?.setup.state !== 'waiting') return;
    const timer = window.setInterval(() => {
      void api
        .feishuStatus()
        .then((next) => {
          setFeishuStatus(next);
          if (next.setup.state === 'done') {
            void api
              .feishuSettings()
              .then((settings) => {
                setFeishuSettings(settings);
                setFeishuOwnerDraft(settings.owner);
              })
              .catch(() => undefined);
          }
        })
        .catch(() => undefined);
    }, FEISHU_POLL_MS);
    return () => window.clearInterval(timer);
  }, [api, stage, feishuStatus?.setup.state]);

  // Poll for pending owner when bot is configured but owner is unbound
  useEffect(() => {
    if (stage !== 'feishu' || !feishuStatus?.configured || feishuSettings?.owner) return;
    const timer = window.setInterval(() => {
      void api
        .feishuStatus(true)
        .then((next) => {
          setFeishuStatus((cur) => (cur && cur.pendingOwner === next.pendingOwner ? cur : next));
        })
        .catch(() => undefined);
    }, FEISHU_POLL_MS * 2);
    return () => window.clearInterval(timer);
  }, [api, stage, feishuStatus?.configured, feishuSettings?.owner]);

  // Stage 4: Load personal settings & workdirs when entering 'assistant'
  useEffect(() => {
    if (stage !== 'assistant') return;
    let cancelled = false;
    setAssistantLoading(true);
    setError(null);

    Promise.all([api.personalSettings(), api.workdirs().catch(() => ({ workdirs: [] as string[] }))])
      .then(([personal, wd]) => {
        if (cancelled) return;
        setPersonalSettings(personal);
        setWorkdirs(wd.workdirs);
        setAssistantAgent(personal.agent ?? availableAgents[0]?.id ?? '');
        setAssistantDir(personal.directory ?? personal.defaultDirectory ?? wd.workdirs[0] ?? '');
        setAssistantLoading(false);
      })
      .catch((e) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
        setAssistantLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [api, stage, availableAgents]);

  const supportedMap = useMemo(() => new Map(supportedList.map((s) => [s.adapter, s])), [supportedList]);

  const installedItems = useMemo<InstalledItem[]>(() => {
    const items: InstalledItem[] = [];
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
  }, [discoveredClis, discoveredAccounts, supportedMap]);

  const uninstalledItems = useMemo<UninstalledItem[]>(() => {
    return supportedList.filter((s) => {
      const hasCli = discoveredClis.some((c) => c.adapter === s.adapter);
      const hasAcc = discoveredAccounts.some((a) => a.adapter === s.adapter);
      const hasAvailableInstance = agents.some((a) => a.adapter === s.adapter && a.available);
      return !hasCli && !hasAcc && !hasAvailableInstance;
    });
  }, [supportedList, discoveredClis, discoveredAccounts, agents]);

  const toggleSelect = (key: string, checked: boolean) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const selectedCount = selectedKeys.size;

  const goToStage = async (nextStage: OnboardingStage, extraPatch?: { feishuSkipped?: boolean }) => {
    setError(null);
    setStage(nextStage);
    if (!singleStep) {
      await persistStage({ currentStage: nextStage, dismissed: false, ...extraPatch });
    }
  };

  const handleConnectAgents = async () => {
    if (selectedCount === 0 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const toAdd = installedItems.filter((item) => selectedKeys.has(item.key) && !connectedKeys.has(item.key));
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
        setConnectedKeys((previous) => new Set([...previous, item.key]));
      }
      const freshList = await api.agents();
      onConnected(freshList);
      if (singleStep) {
        onClose();
        return;
      }
      await persistStage({ currentStage: 'feishu', dismissed: false });
      setStage('feishu');
      setBusy(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const handleFeishuStartSetup = async (kind: 'create' | 'login') => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = kind === 'login' ? await api.startFeishuLogin() : await api.startFeishuSetup();
      setFeishuStatus(next);
      if (next.setup.state === 'done') {
        const settings = await api.feishuSettings();
        setFeishuSettings(settings);
        setFeishuOwnerDraft(settings.owner);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleFeishuCancelSetup = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      setFeishuStatus(await api.cancelFeishuSetup());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleFeishuSaveOwner = async (ownerOverride?: string) => {
    if (!feishuSettings || busy) return;
    const owner = (ownerOverride ?? feishuOwnerDraft).trim();
    if (!owner) return;
    setBusy(true);
    setError(null);
    try {
      const nextSettings = await api.saveFeishuSettings({
        ...feishuSettings,
        owner,
        enabled: true,
        ...(feishuSettings.agent ? {} : availableAgents[0]?.id ? { agent: availableAgents[0].id } : {}),
      });
      setFeishuSettings(nextSettings);
      setFeishuOwnerDraft(nextSettings.owner);
      setFeishuStatus(await api.feishuStatus());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleFeishuTest = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setFeishuTested(false);
    try {
      await api.testFeishu();
      setFeishuTested(true);
      setFeishuStatus(await api.feishuStatus());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteAssistant = async () => {
    if (busy || !personalSettings || !assistantAgent || !assistantDir) return;
    setBusy(true);
    setError(null);
    try {
      const isDefaultDir =
        assistantDir === personalSettings.defaultDirectory ||
        (assistantDir === personalSettings.directory && Boolean(personalSettings.directoryIsDefault));
      await api.savePersonalSettings({
        ...personalSettings,
        agent: assistantAgent,
        directory: isDefaultDir ? null : assistantDir,
      });
      const doneStatus = await api.patchOnboardingState({
        completed: true,
        dismissed: false,
        currentStage: 'assistant',
      });
      setStatus(doneStatus);
      onStatusChange?.(doneStatus);
      onCompleted?.(doneStatus);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  if (pickingDir && workdirs && personalSettings) {
    return (
      <DirectoryPicker
        api={api}
        allowedOnly
        defaultDirectory={personalSettings.defaultDirectory}
        roots={workdirs}
        selected={assistantDir}
        machine=""
        onRootsChange={() => {}}
        onManageRoots={() => {}}
        onSelect={(dir) => setAssistantDir(dir)}
        onClose={() => setPickingDir(false)}
      />
    );
  }

  const stageTitle =
    stage === 'preflight'
      ? t('onboard.preflightTitle')
      : stage === 'agents'
        ? t('onboard.resultTitle')
        : stage === 'feishu'
          ? t('onboard.feishuTitle')
          : t('onboard.assistantTitle');

  const stageMessage =
    stage === 'preflight'
      ? t('onboard.preflightMessage')
      : stage === 'agents'
        ? t('onboard.resultMessage')
        : stage === 'feishu'
          ? t('onboard.feishuMessage')
          : t('onboard.assistantMessage');

  const isStageComplete = (id: OnboardingStage): boolean => {
    if (id === 'preflight') return Boolean(status?.stages.preflight.complete);
    if (id === 'agents') return availableAgents.length > 0 || Boolean(status?.stages.agents.complete);
    if (id === 'feishu') return Boolean(status?.stages.feishu.complete || (feishuStatus?.configured && feishuSettings?.owner));
    return Boolean(status?.stages.assistant.complete);
  };

  const activeIndex = WIZARD_STAGES.indexOf(stage);
  const dialogClass =
    stage === 'agents' ? 'onboard-dialog onboard-dialog-results onboard-wizard' : 'onboard-dialog onboard-wizard';

  const closeHandler = singleStep ? onClose : () => onLater(stage);

  const isDefaultAssistantDir = Boolean(
    personalSettings &&
      (assistantDir === personalSettings.defaultDirectory ||
        (assistantDir === personalSettings.directory && personalSettings.directoryIsDefault)),
  );
  const assistantDirLabel =
    personalSettings && isDefaultAssistantDir
      ? t('personal.defaultDirectory', personalSettings.defaultDirectoryDisplay ?? personalSettings.directoryDisplay ?? assistantDir)
      : personalSettings && assistantDir === personalSettings.directory
        ? (personalSettings.directoryDisplay ?? assistantDir)
        : assistantDir;

  const feishuSetupKind = feishuStatus?.setup.kind ?? 'create';
  const feishuSetupWaiting = feishuStatus?.setup.state === 'waiting';
  const feishuSetupFailed = feishuStatus?.setup.state === 'failed';
  const feishuSetupUrl = feishuStatus?.setup.url ?? null;
  const feishuCopy = feishuSetupCopy(feishuSetupKind);
  const feishuReadyToContinue = Boolean(feishuStatus?.configured && feishuSettings?.owner);

  return (
    <DialogSurface labelledBy="onboard-title" onClose={closeHandler} busy={busy} className={dialogClass}>
      <div className="dialog-title-row">
        <h2 id="onboard-title" className="dialog-title">
          {stageTitle}
        </h2>
        <button type="button" className="icon-btn" aria-label={t('common.close')} onClick={closeHandler} disabled={busy}>
          <IconClose size={18} />
        </button>
      </div>

      {!singleStep && (
        <ol className="onboard-stepper" aria-label={t('onboard.wizardTitle')}>
          {WIZARD_STAGES.map((stepId, idx) => {
            const active = stepId === stage;
            const done = idx < activeIndex || (isStageComplete(stepId) && !active);
            const stepLabel = t(`onboard.step.${stepId}`);
            return (
              <li
                key={stepId}
                className={`onboard-step-item${active ? ' is-active' : ''}${done ? ' is-done' : ''}`}
                aria-current={active ? 'step' : undefined}
              >
                <button
                  type="button"
                  className="onboard-step-btn"
                  disabled={busy}
                  onClick={() => void goToStage(stepId)}
                >
                  <span className="onboard-step-dot" aria-hidden="true">
                    {done ? <IconCheck size={11} /> : idx + 1}
                  </span>
                  <span className="onboard-step-label">{stepLabel}</span>
                </button>
              </li>
            );
          })}
        </ol>
      )}

      <p className="dialog-message">{stageMessage}</p>

      {error && (
        <p className="field-hint bad" role="alert">
          {error}
        </p>
      )}

      {/* Stage 1: Environment Preflight */}
      {stage === 'preflight' && (
        <div className="onboard-scroll-area" data-onboard-stage="preflight">
          <div className="onboard-preflight-toolbar">
            <button
              type="button"
              className="ghost onboard-recheck-btn"
              disabled={checkingPreflight || busy}
              onClick={() => void refreshStatus()}
            >
              <IconRefresh size={14} />
              <span>{t(checkingPreflight ? 'onboard.preflight.checking' : 'onboard.preflight.recheck')}</span>
            </button>
          </div>

          {!status && checkingPreflight ? (
            <div className="onboard-loading">
              <span className="connect-spinner" aria-hidden="true" />
              <span>{t('onboard.preflight.checking')}</span>
            </div>
          ) : status ? (
            <div className="onboard-preflight-list">
              <div className={`onboard-check-card${status.preflight.node.ok ? ' is-ok' : ' is-warn'}`} data-preflight="node">
                <div className="onboard-check-head">
                  <span className="onboard-item-name">{t('onboard.preflight.node')}</span>
                  <span className={`onboard-badge${status.preflight.node.ok ? ' is-ok' : ' is-warn'}`}>
                    {t(status.preflight.node.ok ? 'onboard.preflight.ready' : 'onboard.preflight.outdated')}
                  </span>
                </div>
                <p className="onboard-check-detail">
                  {t('onboard.preflight.nodeDetail', status.preflight.node.version, status.preflight.node.required)}
                </p>
                {!status.preflight.node.ok && status.preflight.node.remediation && (
                  <CopyCommand command={status.preflight.node.remediation} />
                )}
              </div>

              <div className={`onboard-check-card${status.preflight.core.ok ? ' is-ok' : ' is-warn'}`} data-preflight="core">
                <div className="onboard-check-head">
                  <span className="onboard-item-name">{t('onboard.preflight.core')}</span>
                  <span className={`onboard-badge${status.preflight.core.ok ? ' is-ok' : ' is-warn'}`}>
                    {t(status.preflight.core.ok ? 'onboard.preflight.ready' : 'onboard.preflight.unreachable')}
                  </span>
                </div>
                <p className="onboard-check-detail">
                  {status.preflight.core.ok
                    ? t('onboard.preflight.coreReachable', status.preflight.core.url)
                    : t('onboard.preflight.coreUnreachable', status.preflight.core.url)}
                </p>
                {!status.preflight.core.ok && status.preflight.core.remediation && (
                  <CopyCommand command={status.preflight.core.remediation} />
                )}
              </div>

              <div className={`onboard-check-card${status.preflight.larkCli.ok ? ' is-ok' : ' is-warn'}`} data-preflight="larkCli">
                <div className="onboard-check-head">
                  <span className="onboard-item-name">{t('onboard.preflight.larkCli')}</span>
                  <span className={`onboard-badge${status.preflight.larkCli.ok ? ' is-ok' : ' is-warn'}`}>
                    {t(status.preflight.larkCli.ok ? 'onboard.preflight.ready' : 'onboard.preflight.missing')}
                  </span>
                </div>
                <p className="onboard-check-detail">
                  {t(status.preflight.larkCli.ok ? 'onboard.preflight.larkReady' : 'onboard.preflight.larkMissing')}
                </p>
                {!status.preflight.larkCli.ok && status.preflight.larkCli.remediation && (
                  <CopyCommand command={status.preflight.larkCli.remediation} />
                )}
              </div>
            </div>
          ) : null}
        </div>
      )}

      {/* Stage 2: Agent Discovery */}
      {stage === 'agents' && (
        <div data-onboard-stage="agents">
          {!singleStep && availableAgents.length > 0 && (
            <p className="onboard-inline-note">{t('onboard.agentsConnectedHint', availableAgents.length)}</p>
          )}
          {agentsLoading ? (
            <div className="onboard-loading">
              <span className="connect-spinner" aria-hidden="true" />
              <span>{t('onboard.scanning')}</span>
            </div>
          ) : (
            <div className="onboard-scroll-area">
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
                          {item.streamBridge && (
                            <div className="onboard-entry-options">
                              <StreamBridgeOption
                                capability={item.streamBridge}
                                value={streamBridges[item.key] ?? false}
                                disabled={busy || connected || !isChecked}
                                compact
                                onChange={(enabled) => setStreamBridges((previous) => ({ ...previous, [item.key]: enabled }))}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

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
                              {item.installUrl && (
                                <>
                                  {' · '}
                                  <a href={item.installUrl} target="_blank" rel="noopener noreferrer">
                                    {t('onboard.installGuide')}
                                  </a>
                                </>
                              )}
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
        </div>
      )}

      {/* Stage 3: Feishu Bot Pairing */}
      {stage === 'feishu' && (
        <div className="onboard-scroll-area" data-onboard-stage="feishu">
          {status && !status.feishu.available ? (
            <p className="onboard-empty">{t('onboard.feishu.unavailable')}</p>
          ) : feishuLoading && !feishuStatus ? (
            <div className="onboard-loading">
              <span className="connect-spinner" aria-hidden="true" />
              <span>{t('common.loading')}</span>
            </div>
          ) : feishuStatus && !feishuStatus.cli ? (
            <div className="onboard-check-card is-warn">
              <div className="onboard-check-head">
                <span className="onboard-item-name">{t('onboard.preflight.larkCli')}</span>
                <span className="onboard-badge is-warn">{t('onboard.preflight.missing')}</span>
              </div>
              <p className="onboard-check-detail">{t('onboard.preflight.larkMissing')}</p>
              <CopyCommand command="npm install -g @larksuite/cli" />
              <div className="onboard-feishu-inline-actions">
                <button type="button" className="ghost" disabled={busy || feishuLoading} onClick={() => void loadFeishu()}>
                  <IconRefresh size={14} />
                  <span>{t('onboard.preflight.recheck')}</span>
                </button>
              </div>
            </div>
          ) : feishuStatus ? (
            <div className="onboard-feishu-steps">
              {/* Sub-step 1: Create bot */}
              <div className={`onboard-check-card${feishuStatus.configured ? ' is-ok' : ''}`}>
                <div className="onboard-check-head">
                  <span className="onboard-item-name">{t('onboard.feishu.stepCreate')}</span>
                  {feishuStatus.configured && <span className="onboard-badge is-ok">{t('onboard.feishu.botConfigured')}</span>}
                </div>
                {!feishuStatus.configured && (
                  <>
                    <p className="onboard-check-detail">{feishuSetupCopy('create').hint}</p>
                    {feishuSetupFailed && feishuSetupKind === 'create' && (
                      <p className="personal-warning" role="alert">
                        {feishuCopy.failed}
                        {feishuStatus.setup.reason && ` · ${feishuReason(feishuStatus.setup.reason) ?? feishuStatus.setup.reason}`}
                      </p>
                    )}
                    {feishuSetupWaiting && feishuSetupKind === 'create' && feishuSetupUrl ? (
                      <div className="feishu-setup-waiting">
                        <p className="onboard-check-detail">{feishuCopy.waiting}</p>
                        {compact ? (
                          <a className="primary feishu-open" href={feishuSetupUrl} target="_blank" rel="noreferrer">
                            {t('feishu.openInFeishu')}
                          </a>
                        ) : (
                          <a className="feishu-link" href={feishuSetupUrl} target="_blank" rel="noreferrer">
                            {feishuSetupUrl}
                          </a>
                        )}
                        <div className="feishu-setup-actions">
                          {!compact && (
                            <button
                              type="button"
                              className="ghost"
                              onClick={() => {
                                void copyText(feishuSetupUrl).then((ok) => {
                                  if (!ok) return;
                                  setFeishuLinkCopied(true);
                                  window.setTimeout(() => setFeishuLinkCopied(false), 1500);
                                });
                              }}
                            >
                              {t(feishuLinkCopied ? 'common.copied' : 'common.copy')}
                            </button>
                          )}
                          <button type="button" className="ghost" disabled={busy} onClick={() => void handleFeishuCancelSetup()}>
                            {t('feishu.cancelSetup')}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="onboard-feishu-inline-actions">
                        <button type="button" className="primary" disabled={busy} onClick={() => void handleFeishuStartSetup('create')}>
                          {t(busy ? 'feishu.creating' : feishuSetupFailed ? 'common.retry' : 'feishu.create')}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* Sub-step 2: Owner binding */}
              {feishuStatus.configured && feishuSettings && (
                <div className={`onboard-check-card${feishuSettings.owner ? ' is-ok' : ''}`}>
                  <div className="onboard-check-head">
                    <span className="onboard-item-name">{t('onboard.feishu.stepOwner')}</span>
                    {feishuSettings.owner && (
                      <span className="onboard-badge is-ok">{t('onboard.feishu.ownerBound', feishuSettings.owner)}</span>
                    )}
                  </div>
                  <div className="onboard-feishu-owner-row">
                    <input
                      value={feishuOwnerDraft}
                      placeholder={t('feishu.ownerPlaceholder')}
                      aria-label={t('feishu.owner')}
                      spellCheck={false}
                      disabled={busy}
                      onChange={(e) => setFeishuOwnerDraft(e.target.value)}
                    />
                    <button
                      type="button"
                      className="ghost"
                      disabled={busy || !feishuOwnerDraft.trim() || feishuOwnerDraft.trim() === feishuSettings.owner}
                      onClick={() => void handleFeishuSaveOwner()}
                    >
                      {t('onboard.feishu.saveOwner')}
                    </button>
                    <button
                      type="button"
                      className={feishuSettings.owner ? 'ghost' : 'primary'}
                      disabled={busy || (feishuSetupWaiting && feishuSetupKind === 'login')}
                      onClick={() => void handleFeishuStartSetup('login')}
                    >
                      {t(feishuSettings.owner ? 'feishu.rescan' : 'feishu.scanIdentity')}
                    </button>
                  </div>
                  {!feishuSettings.owner && feishuStatus.pendingOwner && (
                    <div className="onboard-feishu-inline-actions">
                      <span className="onboard-check-detail">{t('feishu.pendingOwnerHint')}</span>
                      <button
                        type="button"
                        className="ghost"
                        disabled={busy}
                        onClick={() => void handleFeishuSaveOwner(feishuStatus.pendingOwner!)}
                      >
                        {t('feishu.bindOwner')}
                      </button>
                    </div>
                  )}
                  {feishuSetupWaiting && feishuSetupKind === 'login' && feishuSetupUrl && (
                    <div className="feishu-setup-waiting">
                      <p className="onboard-check-detail">{feishuSetupCopy('login').waiting}</p>
                      <a className="feishu-link" href={feishuSetupUrl} target="_blank" rel="noreferrer">
                        {feishuSetupUrl}
                      </a>
                      <div className="feishu-setup-actions">
                        <button type="button" className="ghost" disabled={busy} onClick={() => void handleFeishuCancelSetup()}>
                          {t('feishu.cancelLogin')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Sub-step 3: Verify with test message */}
              {feishuStatus.configured && feishuSettings?.owner && (
                <div className={`onboard-check-card${feishuTested ? ' is-ok' : ''}`}>
                  <div className="onboard-check-head">
                    <span className="onboard-item-name">{t('onboard.feishu.stepTest')}</span>
                    <button
                      type="button"
                      className="ghost"
                      disabled={busy || !feishuStatus.botReady}
                      onClick={() => void handleFeishuTest()}
                    >
                      {t('feishu.test')}
                    </button>
                  </div>
                  {feishuTested && (
                    <p className="onboard-check-detail" role="status">
                      {t('onboard.feishu.testOk')}
                    </p>
                  )}
                </div>
              )}
            </div>
          ) : null}
        </div>
      )}

      {/* Stage 4: First-Assistant Bootstrap */}
      {stage === 'assistant' && (
        <div className="onboard-scroll-area" data-onboard-stage="assistant">
          {assistantLoading ? (
            <div className="onboard-loading">
              <span className="connect-spinner" aria-hidden="true" />
              <span>{t('common.loading')}</span>
            </div>
          ) : (
            <div className="onboard-assistant-form">
              <div className="personal-setting-line">
                <span>{t('personal.agent')}</span>
                <AgentPicker api={api} agents={agents} value={assistantAgent} onChange={setAssistantAgent} />
              </div>
              {availableAgents.length === 0 && (
                <p className="field-hint bad" role="alert">
                  {t('onboard.assistant.noAgent')}
                </p>
              )}
              <div className="personal-setting-line">
                <span>{t('personal.directory')}</span>
                <button
                  type="button"
                  className="context-btn personal-directory"
                  disabled={!workdirs || busy}
                  onClick={() => setPickingDir(true)}
                >
                  <IconFolder size={16} />
                  <span>{assistantDirLabel || t('personal.chooseDirectory')}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Footer Actions */}
      <div className="dialog-actions onboard-wizard-actions">
        <div className="onboard-actions-left">
          {!singleStep && stage !== 'preflight' && (
            <button
              type="button"
              className="ghost"
              disabled={busy}
              onClick={() => void goToStage(WIZARD_STAGES[Math.max(0, activeIndex - 1)])}
            >
              {t('onboard.back')}
            </button>
          )}
          <button type="button" className="ghost" disabled={busy} onClick={closeHandler}>
            {t(singleStep ? 'common.cancel' : 'onboard.later')}
          </button>
        </div>

        <div className="onboard-actions-right">
          {stage === 'preflight' && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => void goToStage('agents')}
              autoFocus
            >
              {t('onboard.continue')}
            </button>
          )}

          {stage === 'agents' &&
            (selectedCount > 0 || singleStep || availableAgents.length === 0 ? (
              <button
                type="button"
                className="primary"
                disabled={busy || agentsLoading || selectedCount === 0}
                onClick={() => void handleConnectAgents()}
              >
                {busy ? (
                  <>
                    <span className="connect-spinner" aria-hidden="true" />
                    <span>{t('onboard.connecting')}</span>
                  </>
                ) : (
                  t('onboard.connectN', selectedCount)
                )}
              </button>
            ) : (
              <button type="button" className="primary" disabled={busy} onClick={() => void goToStage('feishu')}>
                {t('onboard.continue')}
              </button>
            ))}

          {stage === 'feishu' && (
            <>
              <button
                type="button"
                className={feishuReadyToContinue ? 'ghost' : 'primary'}
                disabled={busy}
                onClick={() => void goToStage('assistant', { feishuSkipped: true })}
              >
                {t('onboard.skipFeishu')}
              </button>
              {feishuReadyToContinue && (
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => void goToStage('assistant', { feishuSkipped: false })}
                >
                  {t('onboard.continue')}
                </button>
              )}
            </>
          )}

          {stage === 'assistant' && (
            <button
              type="button"
              className="primary"
              disabled={busy || assistantLoading || !assistantAgent || !assistantDir}
              onClick={() => void handleCompleteAssistant()}
            >
              {busy ? (
                <>
                  <span className="connect-spinner" aria-hidden="true" />
                  <span>{t('onboard.assistant.completing')}</span>
                </>
              ) : (
                t('onboard.assistant.complete')
              )}
            </button>
          )}
        </div>
      </div>
    </DialogSurface>
  );
}
