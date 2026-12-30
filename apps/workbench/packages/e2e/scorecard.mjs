#!/usr/bin/env node
/**
 * Lightweight verification scorecard aggregator for onboarding & Feishu priority metrics:
 * - onboarding-time-to-first-feishu-reply (seconds, target < 180)
 * - first-attempt-feishu-setup-success-rate (ratio 0..1, target = 1.0)
 * - meta-assistant-bootstrap-success-rate (ratio 0..1, target = 1.0)
 *
 * Usage:
 *   node scorecard.mjs --input-dir <dir> [--out <file>]
 *   node scorecard.mjs --run [--skip-e2e] [--out <file>]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const workbenchRoot = resolve(here, '../..');
const repoRoot = resolve(here, '../../../..');

export const METRIC_NAMES = Object.freeze({
  onboardingTime: 'onboarding-time-to-first-feishu-reply',
  feishuSetupRate: 'first-attempt-feishu-setup-success-rate',
  metaBootstrapRate: 'meta-assistant-bootstrap-success-rate',
});

function readJsonIfExists(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

export function buildScorecard({ onboardingReport, feishuMatrixReport, bootstrapReport }) {
  const onboardingValue = typeof onboardingReport?.value === 'number' ? onboardingReport.value : null;
  const onboardingTarget = typeof onboardingReport?.target === 'number' ? onboardingReport.target : 180;
  const onboardingPassed = onboardingValue !== null && onboardingValue < onboardingTarget && onboardingReport?.passed !== false;

  const feishuValue = typeof feishuMatrixReport?.value === 'number' ? feishuMatrixReport.value : null;
  const feishuPassed = feishuValue !== null && feishuValue >= 1 && feishuMatrixReport?.passed !== false;

  const bootstrapValue = typeof bootstrapReport?.value === 'number' ? bootstrapReport.value : null;
  const bootstrapPassed = bootstrapValue !== null && bootstrapValue >= 1 && bootstrapReport?.passed !== false;

  const metrics = {
    [METRIC_NAMES.onboardingTime]: {
      value: onboardingValue,
      unit: 'seconds',
      target: onboardingTarget,
      passed: onboardingPassed,
    },
    [METRIC_NAMES.feishuSetupRate]: {
      value: feishuValue,
      unit: 'ratio',
      passed_cases: feishuMatrixReport?.passed_cases ?? 0,
      total_cases: feishuMatrixReport?.total_cases ?? 0,
      passed: feishuPassed,
    },
    [METRIC_NAMES.metaBootstrapRate]: {
      value: bootstrapValue,
      unit: 'ratio',
      passed_cases: bootstrapReport?.passed_cases ?? 0,
      total_cases: bootstrapReport?.total_cases ?? 0,
      passed: bootstrapPassed,
    },
  };

  return {
    schema_version: 'loopx_onboarding_verification_scorecard_v1',
    generated_at: new Date().toISOString(),
    [METRIC_NAMES.onboardingTime]: onboardingValue,
    [METRIC_NAMES.feishuSetupRate]: feishuValue,
    [METRIC_NAMES.metaBootstrapRate]: bootstrapValue,
    metrics,
    all_passed: onboardingPassed && feishuPassed && bootstrapPassed,
  };
}

function runCommand(command, args, cwd, env) {
  const result = spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: 'inherit',
  });
  return result.status ?? 1;
}

function main(argv) {
  let inputDir = null;
  let outFile = null;
  let runSuites = false;
  let skipE2e = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--input-dir' && argv[i + 1]) inputDir = resolve(argv[++i]);
    else if (arg === '--out' && argv[i + 1]) outFile = resolve(argv[++i]);
    else if (arg === '--run') runSuites = true;
    else if (arg === '--skip-e2e') skipE2e = true;
  }

  let tempDir = null;
  try {
    if (runSuites) {
      tempDir = mkdtempSync(join(tmpdir(), 'loopx-scorecard-'));
      inputDir = tempDir;

      const matrixOut = join(tempDir, 'feishu-setup-matrix.json');
      const bootstrapOut = join(tempDir, 'meta-assistant-bootstrap.json');
      const e2eOut = join(tempDir, 'onboarding-e2e.json');

      const daemonStatus = runCommand(
        'npx',
        ['tsx', '--import', './test/home-env.mjs', '--test', 'test/feishu-setup-matrix.test.ts'],
        join(workbenchRoot, 'packages/daemon'),
        { LOOPX_FEISHU_MATRIX_REPORT_OUT: matrixOut },
      );
      if (daemonStatus !== 0) process.exitCode = daemonStatus;

      const pytestCmd = existsSync(join(repoRoot, '.venv/bin/pytest'))
        ? join(repoRoot, '.venv/bin/pytest')
        : 'pytest';
      const coreStatus = runCommand(
        pytestCmd,
        ['-q', 'tests/extensions/test_feishu_onboarding_contracts.py'],
        repoRoot,
        { LOOPX_CORE_BOOTSTRAP_REPORT_OUT: bootstrapOut },
      );
      if (coreStatus !== 0) process.exitCode = coreStatus;

      if (!skipE2e) {
        const e2eStatus = runCommand(
          process.execPath,
          ['run.mjs', 'test/onboarding-feishu-journey.spec.mjs'],
          here,
          { LOOPX_ONBOARDING_METRICS_OUT: e2eOut },
        );
        if (e2eStatus !== 0) process.exitCode = e2eStatus;
      }
    }

    const dir = inputDir ?? process.cwd();
    const scorecard = buildScorecard({
      onboardingReport: readJsonIfExists(join(dir, 'onboarding-e2e.json')),
      feishuMatrixReport: readJsonIfExists(join(dir, 'feishu-setup-matrix.json')),
      bootstrapReport: readJsonIfExists(join(dir, 'meta-assistant-bootstrap.json')),
    });

    const json = JSON.stringify(scorecard, null, 2) + '\n';
    if (outFile) {
      mkdirSync(dirname(outFile), { recursive: true });
      writeFileSync(outFile, json);
    }
    process.stdout.write(json);
  } finally {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
