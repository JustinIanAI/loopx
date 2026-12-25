import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { FeishuChat } from './feishu-chat.js';
import { HttpError } from './errors.js';
import type { Store } from './store.js';
import type { ThreadManager } from './threads.js';

export type OnboardingStage = 'preflight' | 'agents' | 'feishu' | 'assistant';

export const ONBOARDING_STAGES: readonly OnboardingStage[] = ['preflight', 'agents', 'feishu', 'assistant'] as const;

export interface OnboardingState {
  completed: boolean;
  dismissed: boolean;
  feishuSkipped: boolean;
  currentStage: OnboardingStage;
  updatedAt: string | null;
}

export interface OnboardingStatePatch {
  completed?: boolean;
  dismissed?: boolean;
  feishuSkipped?: boolean;
  currentStage?: OnboardingStage;
}

export interface OnboardingNodeCheck {
  ok: boolean;
  version: string;
  required: string;
  remediation: string | null;
}

export interface OnboardingCoreCheck {
  ok: boolean;
  url: string;
  status: 'reachable' | 'unreachable';
  reason: string | null;
  remediation: string | null;
}

export interface OnboardingLarkCliCheck {
  ok: boolean;
  available: boolean;
  reason: string | null;
  remediation: string | null;
}

export interface OnboardingAgentSummary {
  id: string;
  adapter: string;
  label: string;
  available: boolean;
}

export interface OnboardingFeishuSummary {
  available: boolean;
  cli: boolean;
  configured: boolean;
  botReady: boolean;
  enabled: boolean;
  owner: string;
  ownerBound: boolean;
  pendingOwner: string | null;
  reason: string | null;
  setup: {
    kind: 'create' | 'login' | null;
    state: 'idle' | 'waiting' | 'done' | 'failed';
    url: string | null;
    reason: string | null;
  };
}

export interface OnboardingAssistantSummary {
  ready: boolean;
  agent: string | null;
  directory: string;
  directoryDisplay: string | null;
  directoryIsDefault: boolean;
  defaultDirectory: string;
  defaultDirectoryDisplay: string | null;
}

export interface OnboardingStatus {
  state: OnboardingState;
  shouldAutoOpen: boolean;
  nextStage: OnboardingStage;
  stages: {
    preflight: { complete: boolean };
    agents: { complete: boolean };
    feishu: { complete: boolean; skipped: boolean };
    assistant: { complete: boolean };
  };
  preflight: {
    node: OnboardingNodeCheck;
    core: OnboardingCoreCheck;
    larkCli: OnboardingLarkCliCheck;
  };
  agents: {
    total: number;
    available: number;
    ready: boolean;
    items: OnboardingAgentSummary[];
  };
  feishu: OnboardingFeishuSummary;
  assistant: OnboardingAssistantSummary;
}

const ONBOARDING_SETTING_KEY = 'onboarding.state';
const CORE_PROBE_TIMEOUT_MS = 1500;
const MIN_NODE_MAJOR = 22;

const DEFAULT_STATE: OnboardingState = {
  completed: false,
  dismissed: false,
  feishuSkipped: false,
  currentStage: 'preflight',
  updatedAt: null,
};

function isOnboardingStage(value: unknown): value is OnboardingStage {
  return typeof value === 'string' && (ONBOARDING_STAGES as readonly string[]).includes(value);
}

export function readOnboardingState(store: Store): OnboardingState {
  const raw = store.hubSetting<Partial<OnboardingState> | null>(ONBOARDING_SETTING_KEY, null);
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_STATE };
  return {
    completed: raw.completed === true,
    dismissed: raw.dismissed === true,
    feishuSkipped: raw.feishuSkipped === true,
    currentStage: isOnboardingStage(raw.currentStage) ? raw.currentStage : 'preflight',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  };
}

export function patchOnboardingState(store: Store, input: unknown): OnboardingState {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'invalid onboarding state patch');
  }
  const raw = input as Record<string, unknown>;
  const current = readOnboardingState(store);

  if (Object.hasOwn(raw, 'completed') && typeof raw.completed !== 'boolean') {
    throw new HttpError(400, 'completed must be a boolean');
  }
  if (Object.hasOwn(raw, 'dismissed') && typeof raw.dismissed !== 'boolean') {
    throw new HttpError(400, 'dismissed must be a boolean');
  }
  if (Object.hasOwn(raw, 'feishuSkipped') && typeof raw.feishuSkipped !== 'boolean') {
    throw new HttpError(400, 'feishuSkipped must be a boolean');
  }
  if (Object.hasOwn(raw, 'currentStage') && !isOnboardingStage(raw.currentStage)) {
    throw new HttpError(400, 'currentStage must be preflight, agents, feishu, or assistant');
  }

  const next: OnboardingState = {
    completed: Object.hasOwn(raw, 'completed') ? (raw.completed as boolean) : current.completed,
    dismissed: Object.hasOwn(raw, 'dismissed') ? (raw.dismissed as boolean) : current.dismissed,
    feishuSkipped: Object.hasOwn(raw, 'feishuSkipped') ? (raw.feishuSkipped as boolean) : current.feishuSkipped,
    currentStage: Object.hasOwn(raw, 'currentStage') ? (raw.currentStage as OnboardingStage) : current.currentStage,
    updatedAt: new Date().toISOString(),
  };

  store.saveHubSetting(ONBOARDING_SETTING_KEY, next);
  return next;
}

export function checkNodeRuntime(version = process.version): OnboardingNodeCheck {
  const match = /^v?(\d+)/.exec(version);
  const major = match ? Number(match[1]) : 0;
  const ok = Number.isFinite(major) && major >= MIN_NODE_MAJOR;
  return {
    ok,
    version,
    required: `>=${MIN_NODE_MAJOR}`,
    remediation: ok ? null : `nvm install ${MIN_NODE_MAJOR} && nvm use ${MIN_NODE_MAJOR}`,
  };
}

export async function probeLoopxCore(targetCore: URL, timeoutMs = CORE_PROBE_TIMEOUT_MS): Promise<OnboardingCoreCheck> {
  const probeUrl = new URL('/healthz', targetCore);
  const displayUrl = targetCore.origin;
  const requester = probeUrl.protocol === 'https:' ? httpsRequest : httpRequest;

  return new Promise<OnboardingCoreCheck>((resolve) => {
    let settled = false;
    const finish = (ok: boolean, reason: string | null) => {
      if (settled) return;
      settled = true;
      resolve({
        ok,
        url: displayUrl,
        status: ok ? 'reachable' : 'unreachable',
        reason,
        remediation: ok ? null : 'loopx serve',
      });
    };

    const req = requester(probeUrl, { method: 'GET', timeout: timeoutMs }, (res) => {
      res.resume();
      const statusCode = res.statusCode ?? 0;
      if (statusCode >= 200 && statusCode < 300) {
        finish(true, null);
      } else {
        finish(false, `HTTP ${statusCode}`);
      }
    });

    req.on('timeout', () => {
      req.destroy();
      finish(false, 'timeout');
    });
    req.on('error', (err) => {
      finish(false, err.message || 'unreachable');
    });
    req.end();
  });
}

export function computeNextStage(
  state: OnboardingState,
  agentsReady: boolean,
  feishuComplete: boolean,
): OnboardingStage {
  if (state.completed) return 'assistant';
  if (!agentsReady) {
    return state.currentStage === 'agents' ? 'agents' : 'preflight';
  }
  if (!feishuComplete && !state.feishuSkipped) {
    if (state.currentStage === 'assistant') return 'assistant';
    return 'feishu';
  }
  return 'assistant';
}

export interface OnboardingDeps {
  manager: ThreadManager;
  feishu?: FeishuChat;
  coreUrl: URL;
}

export async function getOnboardingStatus(deps: OnboardingDeps): Promise<OnboardingStatus> {
  const state = deps.manager.onboardingState();
  const nodeCheck = checkNodeRuntime();

  const [coreCheck, feishuRaw, agentList, personalView] = await Promise.all([
    probeLoopxCore(deps.coreUrl),
    deps.feishu ? deps.feishu.status(true).catch(() => null) : Promise.resolve(null),
    deps.manager.listAgents(),
    deps.manager.personal.settingsView(),
  ]);

  const visibleAgents = agentList.filter((a) => !a.hidden);
  const availableAgents = visibleAgents.filter((a) => a.available);
  const agentsReady = availableAgents.length > 0;

  const feishuSettings = deps.feishu ? deps.feishu.getSettings() : null;
  const larkCliAvailable = Boolean(feishuRaw?.cli);
  const larkCliCheck: OnboardingLarkCliCheck = {
    ok: larkCliAvailable,
    available: larkCliAvailable,
    reason: !deps.feishu
      ? 'feishu_unavailable'
      : larkCliAvailable
        ? null
        : (feishuRaw?.reason ?? 'cli_missing'),
    remediation: larkCliAvailable ? null : 'npm install -g @larksuite/cli',
  };

  const owner = feishuSettings?.owner ?? '';
  const ownerBound = owner.trim().length > 0;
  const configured = Boolean(feishuRaw?.configured);
  const botReady = Boolean(feishuRaw?.botReady);
  const feishuComplete = state.feishuSkipped || (configured && ownerBound && botReady);

  const feishuSummary: OnboardingFeishuSummary = {
    available: Boolean(deps.feishu),
    cli: larkCliAvailable,
    configured,
    botReady,
    enabled: Boolean(feishuSettings?.enabled),
    owner,
    ownerBound,
    pendingOwner: feishuRaw?.pendingOwner ?? null,
    reason: feishuRaw?.reason ?? null,
    setup: feishuRaw?.setup
      ? {
          kind: feishuRaw.setup.kind ?? null,
          state: feishuRaw.setup.state,
          url: feishuRaw.setup.url ?? null,
          reason: feishuRaw.setup.reason ?? null,
        }
      : { kind: null, state: 'idle', url: null, reason: null },
  };

  const assistantReady = Boolean(personalView.agent && personalView.directory);
  const assistantSummary: OnboardingAssistantSummary = {
    ready: assistantReady,
    agent: personalView.agent,
    directory: personalView.directory,
    directoryDisplay: personalView.directoryDisplay,
    directoryIsDefault: personalView.directoryIsDefault,
    defaultDirectory: personalView.defaultDirectory,
    defaultDirectoryDisplay: personalView.defaultDirectoryDisplay,
  };

  const nextStage = computeNextStage(state, agentsReady, feishuComplete);
  const shouldAutoOpen = !state.completed && !state.dismissed && (!agentsReady || state.updatedAt !== null);

  return {
    state,
    shouldAutoOpen,
    nextStage,
    stages: {
      preflight: { complete: nodeCheck.ok },
      agents: { complete: agentsReady },
      feishu: { complete: feishuComplete, skipped: state.feishuSkipped },
      assistant: { complete: state.completed && assistantReady },
    },
    preflight: {
      node: nodeCheck,
      core: coreCheck,
      larkCli: larkCliCheck,
    },
    agents: {
      total: visibleAgents.length,
      available: availableAgents.length,
      ready: agentsReady,
      items: visibleAgents.map((a) => ({
        id: a.id,
        adapter: a.adapter ?? a.id,
        label: a.label,
        available: a.available,
      })),
    },
    feishu: feishuSummary,
    assistant: assistantSummary,
  };
}
