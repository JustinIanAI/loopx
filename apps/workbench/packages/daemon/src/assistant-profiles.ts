import { HttpError } from './errors.js';
import type { Store } from './store.js';

const ASSISTANTS_SETTING_KEY = 'personal.assistants';
const PROFILE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const FEISHU_CHAT_ID_RE = /^oc_[\w-]{1,128}$/;

export interface AssistantProfile {
  /** Stable slug identifier (e.g. "code-reviewer"). */
  id: string;
  /** Human-readable display name. */
  name: string;
  /** Persona system instructions injected into threads bound to this assistant. */
  instructions: string;
  /** Base AgentInstance identifier (must exist in the daemon's adapter map). */
  agent: string;
  /** Default workspace directory for new threads created for this assistant. */
  cwd: string;
  /** Optional default model override for this assistant. */
  model?: string | null;
  /** Optional bound Feishu chat_id (e.g. "oc_..."). */
  feishuChatId?: string | null;
  /** Optional bound Feishu/Workbench thread id. */
  feishuThreadId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ControlProposalKind = 'assistant.create' | 'loop.launch' | 'loop.bind';
export type ControlProposalStatus = 'pending_approval' | 'approved' | 'applied' | 'denied' | 'failed';

export interface ControlProposal {
  id: string;
  kind: ControlProposalKind;
  status: ControlProposalStatus;
  approvalId: string | null;
  threadId: string;
  summary: string;
  payload: Record<string, unknown>;
  createdAt: string;
  resolvedAt?: string | null;
  result?: unknown;
  error?: string | null;
}

interface StoredAssistantState {
  profiles: AssistantProfile[];
  /** Maps Workbench threadId -> AssistantProfile.id. */
  threadBindings: Record<string, string>;
  /** Maps Feishu chatId -> active AssistantProfile.id. */
  chatActive: Record<string, string>;
  /** Default active AssistantProfile.id when no per-chat override is set. */
  defaultActive: string | null;
}

const EMPTY_STATE: StoredAssistantState = {
  profiles: [],
  threadBindings: {},
  chatActive: {},
  defaultActive: null,
};

/** Derives a safe slug id from a display name when an explicit id is omitted. */
export function normalizeAssistantId(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (!slug || !PROFILE_ID_RE.test(slug)) {
    throw new HttpError(400, 'assistant id must match /^[a-z0-9][a-z0-9_-]{0,63}$/');
  }
  return slug;
}

export function validateFeishuChatId(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !FEISHU_CHAT_ID_RE.test(value.trim())) {
    throw new HttpError(400, 'feishuChatId must be a valid Feishu chat_id (oc_...)');
  }
  return value.trim();
}

/**
 * Persistent registry of first-class Workbench assistant profiles and their Feishu chat/thread bindings.
 * Backed by `Store.hubSetting` so profiles survive daemon restarts without schema migrations.
 */
export class AssistantProfileStore {
  constructor(private readonly store: Store) {}

  private read(): StoredAssistantState {
    const raw = this.store.hubSetting<Partial<StoredAssistantState>>(ASSISTANTS_SETTING_KEY, EMPTY_STATE);
    return {
      profiles: Array.isArray(raw.profiles) ? raw.profiles : [],
      threadBindings: raw.threadBindings && typeof raw.threadBindings === 'object' ? { ...raw.threadBindings } : {},
      chatActive: raw.chatActive && typeof raw.chatActive === 'object' ? { ...raw.chatActive } : {},
      defaultActive: typeof raw.defaultActive === 'string' && raw.defaultActive ? raw.defaultActive : null,
    };
  }

  private write(state: StoredAssistantState): void {
    this.store.saveHubSetting(ASSISTANTS_SETTING_KEY, state);
  }

  list(): AssistantProfile[] {
    return this.read().profiles.map(profile => ({ ...profile }));
  }

  summary(): {
    profiles: AssistantProfile[];
    defaultActive: string | null;
    chatActive: Record<string, string>;
  } {
    const state = this.read();
    return {
      profiles: state.profiles.map(profile => ({ ...profile })),
      defaultActive: state.defaultActive,
      chatActive: { ...state.chatActive },
    };
  }

  get(idOrName: string): AssistantProfile | null {
    const query = idOrName.trim().toLowerCase();
    if (!query) return null;
    const profiles = this.read().profiles;
    const byId = profiles.find(p => p.id.toLowerCase() === query);
    if (byId) return { ...byId };
    const byName = profiles.find(p => p.name.trim().toLowerCase() === query);
    return byName ? { ...byName } : null;
  }

  upsert(profile: Omit<AssistantProfile, 'createdAt' | 'updatedAt'>): AssistantProfile {
    const state = this.read();
    const now = new Date().toISOString();
    const idx = state.profiles.findIndex(p => p.id === profile.id);
    const saved: AssistantProfile = {
      ...profile,
      model: profile.model ?? null,
      feishuChatId: profile.feishuChatId ?? null,
      feishuThreadId: profile.feishuThreadId ?? null,
      createdAt: idx >= 0 ? state.profiles[idx].createdAt : now,
      updatedAt: now,
    };
    if (idx >= 0) state.profiles[idx] = saved;
    else state.profiles.push(saved);

    if (saved.feishuChatId) state.chatActive[saved.feishuChatId] = saved.id;
    if (saved.feishuThreadId) state.threadBindings[saved.feishuThreadId] = saved.id;
    this.write(state);
    return { ...saved };
  }

  bindThread(threadId: string, profileId: string): AssistantProfile | null {
    const state = this.read();
    const idx = state.profiles.findIndex(p => p.id === profileId);
    if (idx < 0) return null;
    state.threadBindings[threadId] = profileId;
    state.profiles[idx] = {
      ...state.profiles[idx],
      feishuThreadId: threadId,
      updatedAt: new Date().toISOString(),
    };
    this.write(state);
    return { ...state.profiles[idx] };
  }

  profileForThread(threadId: string): AssistantProfile | null {
    const state = this.read();
    const boundId = state.threadBindings[threadId];
    if (boundId) {
      const found = state.profiles.find(p => p.id === boundId);
      if (found) return { ...found };
    }
    const direct = state.profiles.find(p => p.feishuThreadId === threadId);
    return direct ? { ...direct } : null;
  }

  activeForChat(chatId?: string | null): AssistantProfile | null {
    const state = this.read();
    if (chatId) {
      const chatIdKey = state.chatActive[chatId];
      if (chatIdKey) {
        const found = state.profiles.find(p => p.id === chatIdKey);
        if (found) return { ...found };
      }
      const direct = state.profiles.find(p => p.feishuChatId === chatId);
      if (direct) return { ...direct };
    }
    if (state.defaultActive) {
      const found = state.profiles.find(p => p.id === state.defaultActive);
      if (found) return { ...found };
    }
    return null;
  }

  setActiveForChat(profileId: string | null, chatId?: string | null): AssistantProfile | null {
    const state = this.read();
    let profile: AssistantProfile | null = null;
    if (profileId !== null) {
      const found = state.profiles.find(p => p.id === profileId)
        ?? state.profiles.find(p => p.name.trim().toLowerCase() === profileId.trim().toLowerCase());
      if (!found) throw new HttpError(404, `assistant profile not found: ${profileId}`);
      profile = { ...found };
      if (chatId) {
        state.chatActive[chatId] = found.id;
      } else {
        state.defaultActive = found.id;
      }
    } else if (chatId) {
      delete state.chatActive[chatId];
    } else {
      state.defaultActive = null;
    }
    this.write(state);
    return profile;
  }

  formatInstructionsBlock(profile: AssistantProfile): string {
    const safeName = profile.name.replace(/<\/loopx-context>/gi, '');
    const safeInstructions = profile.instructions.replace(/<\/loopx-context>/gi, '');
    return `<loopx-context kind="assistant-profile">\n[Assistant: ${safeName} (${profile.id})]\n${safeInstructions}\n</loopx-context>`;
  }
}
