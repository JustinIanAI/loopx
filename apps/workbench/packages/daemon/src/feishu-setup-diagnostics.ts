/**
 * Deterministic diagnostic classification and actionable recovery guidance for Feishu / Lark setup.
 *
 * Raw CLI stderr and stdout are inspected only for known failure signatures and are never copied
 * into returned messages, ensuring tokens, local paths, and untrusted CLI output never leak.
 */

export type FeishuSetupDiagnosticCode =
  | 'cli_missing'
  | 'missing_bot_scopes'
  | 'invalid_credentials'
  | 'endpoint_unreachable'
  | 'lark_not_logged_in'
  | 'rate_limit'
  | 'bot_not_ready'
  | 'cli_failed';

export interface FeishuSetupDiagnostic {
  readonly code: FeishuSetupDiagnosticCode;
  readonly recovery: string;
  readonly retryable: boolean;
}

export const FEISHU_SETUP_DIAGNOSTICS: Readonly<Record<FeishuSetupDiagnosticCode, FeishuSetupDiagnostic>> = {
  cli_missing: {
    code: 'cli_missing',
    recovery: 'Install lark-cli on PATH (or configure LOOPX_WORKBENCH_LARK_CLI), then retry Feishu setup.',
    retryable: true,
  },
  missing_bot_scopes: {
    code: 'missing_bot_scopes',
    recovery: 'Grant the required Feishu bot scopes (including im:message and im:chat:read) in the Feishu Open Platform console, publish the app version, and retry setup.',
    retryable: true,
  },
  invalid_credentials: {
    code: 'invalid_credentials',
    recovery: 'Verify the Feishu App ID and App Secret in your lark-cli profile, then re-run Feishu bot setup.',
    retryable: true,
  },
  endpoint_unreachable: {
    code: 'endpoint_unreachable',
    recovery: 'Check network connectivity, DNS, and proxy settings for open.feishu.cn / open.larksuite.com, then retry setup.',
    retryable: true,
  },
  lark_not_logged_in: {
    code: 'lark_not_logged_in',
    recovery: 'Sign in with your Feishu account via QR login (lark-cli auth login --domain im) to bind your owner identity.',
    retryable: true,
  },
  rate_limit: {
    code: 'rate_limit',
    recovery: 'Feishu Open Platform rate limit reached. Wait briefly and retry setup without starting concurrent authorization flows.',
    retryable: true,
  },
  bot_not_ready: {
    code: 'bot_not_ready',
    recovery: 'Enable the bot capability and publish the latest Feishu app version in the developer console, then refresh status.',
    retryable: true,
  },
  cli_failed: {
    code: 'cli_failed',
    recovery: 'Feishu CLI setup did not complete. Retry pairing or verify lark-cli configuration.',
    retryable: true,
  },
};

const DIAGNOSTIC_RULES: ReadonlyArray<readonly [FeishuSetupDiagnosticCode, RegExp]> = [
  ['cli_missing', /\b(?:ENOENT|cli_missing|lark_cli_not_installed)\b/i],
  [
    'missing_bot_scopes',
    /(?:99991672|missing_bot_scopes|insufficient[_\s]+scope|one of the following scopes is required|bot scope.*missing|permission denied.*scope)/i,
  ],
  [
    'invalid_credentials',
    /(?:99991663|\b10003\b|invalid_credentials|invalid\s+app_?id|invalid\s+app_?secret|app_?secret\s+invalid|invalid\s+client\s+credentials)/i,
  ],
  [
    'endpoint_unreachable',
    /(?:endpoint_unreachable|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|EAI_AGAIN|dial tcp|connection refused|network unreachable|unable to reach)/i,
  ],
  [
    'lark_not_logged_in',
    /(?:lark_not_logged_in|auth_unavailable|not logged in|login required|user identity unavailable)/i,
  ],
  [
    'rate_limit',
    /(?:99991400|rate_limit|rate\s+limit|frequency\s+limit|too many requests|\bHTTP\s*429\b|\bstatus\s*429\b)/i,
  ],
];

/** Maps raw CLI output or an error code to a stable diagnostic entry without retaining raw stderr. */
export function classifyFeishuSetupDiagnostic(
  rawText: string | null | undefined,
  fallback: FeishuSetupDiagnosticCode = 'cli_failed',
): FeishuSetupDiagnostic {
  const normalized = String(rawText ?? '').replace(/\s+/g, ' ');
  for (const [code, pattern] of DIAGNOSTIC_RULES) {
    if (pattern.test(normalized)) {
      return FEISHU_SETUP_DIAGNOSTICS[code];
    }
  }
  return FEISHU_SETUP_DIAGNOSTICS[fallback];
}

/** Looks up the actionable diagnostic entry for an already-classified daemon error code. */
export function feishuSetupDiagnosticForCode(code: string | null | undefined): FeishuSetupDiagnostic | null {
  if (!code) return null;
  if (Object.prototype.hasOwnProperty.call(FEISHU_SETUP_DIAGNOSTICS, code)) {
    return FEISHU_SETUP_DIAGNOSTICS[code as FeishuSetupDiagnosticCode];
  }
  return null;
}
