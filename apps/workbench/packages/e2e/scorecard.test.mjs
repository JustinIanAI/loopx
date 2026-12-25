import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildScorecard, METRIC_NAMES } from './scorecard.mjs';

const here = dirname(fileURLToPath(import.meta.url));

test('buildScorecard emits all three priority metric names and evaluates pass/fail thresholds', () => {
  const passing = buildScorecard({
    onboardingReport: { value: 12.4, target: 180, passed: true },
    feishuMatrixReport: { value: 1, passed_cases: 7, total_cases: 7, passed: true },
    bootstrapReport: { value: 1, passed_cases: 2, total_cases: 2, passed: true },
  });

  assert.equal(passing.schema_version, 'loopx_onboarding_verification_scorecard_v1');
  assert.equal(passing[METRIC_NAMES.onboardingTime], 12.4);
  assert.equal(passing[METRIC_NAMES.feishuSetupRate], 1);
  assert.equal(passing[METRIC_NAMES.metaBootstrapRate], 1);
  assert.equal(passing.all_passed, true);

  const slow = buildScorecard({
    onboardingReport: { value: 181.2, target: 180, passed: false },
    feishuMatrixReport: { value: 1, passed_cases: 7, total_cases: 7, passed: true },
    bootstrapReport: { value: 1, passed_cases: 2, total_cases: 2, passed: true },
  });
  assert.equal(slow.metrics[METRIC_NAMES.onboardingTime].passed, false);
  assert.equal(slow.all_passed, false);
});

test('scorecard CLI aggregates JSON reports from --input-dir and writes valid JSON to --out', () => {
  const dir = mkdtempSync(join(tmpdir(), 'loopx-scorecard-test-'));
  try {
    writeFileSync(join(dir, 'onboarding-e2e.json'), JSON.stringify({ value: 8.5, target: 180, passed: true }));
    writeFileSync(join(dir, 'feishu-setup-matrix.json'), JSON.stringify({ value: 1, passed_cases: 7, total_cases: 7, passed: true }));
    writeFileSync(join(dir, 'meta-assistant-bootstrap.json'), JSON.stringify({ value: 1, passed_cases: 2, total_cases: 2, passed: true }));
    const outFile = join(dir, 'scorecard.json');

    const stdout = execFileSync(process.execPath, [join(here, 'scorecard.mjs'), '--input-dir', dir, '--out', outFile], {
      encoding: 'utf8',
    });
    const parsed = JSON.parse(stdout);
    const written = JSON.parse(readFileSync(outFile, 'utf8'));

    assert.deepEqual(parsed, written);
    assert.equal(parsed['onboarding-time-to-first-feishu-reply'], 8.5);
    assert.equal(parsed['first-attempt-feishu-setup-success-rate'], 1);
    assert.equal(parsed['meta-assistant-bootstrap-success-rate'], 1);
    assert.equal(parsed.all_passed, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
