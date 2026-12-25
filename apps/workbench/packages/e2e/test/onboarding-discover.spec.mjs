import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createRawHttpServer } from 'node:http';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDaemon, openUi, api, launchBrowser, repoRoot } from '../harness.mjs';

const fixtures = join(repoRoot, 'daemon', 'test', 'fixtures');

function setupIsolatedBin() {
  const dir = mkdtempSync(join(tmpdir(), 'loochat-isolated-bin-'));
  symlinkSync(process.execPath, join(dir, 'node'));
  writeFileSync(
    join(dir, 'agy2'),
    `#!/bin/sh\nexec "${process.execPath}" "${join(fixtures, 'fake-agy.mjs')}" "$@"\n`,
    { mode: 0o755 },
  );
  return {
    dir,
    path: `${dir}:/usr/local/bin:/usr/bin:/bin`,
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function startMockCore() {
  let healthy = false;
  const server = createRawHttpServer((req, res) => {
    if (req.url === '/healthz' && healthy) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    setHealthy(next) {
      healthy = next;
    },
    async stop() {
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

test('four-stage onboarding wizard across desktop/mobile and light/dark modes', { timeout: 240_000 }, async () => {
  const isolated = setupIsolatedBin();
  const core = await startMockCore();
  let browser;

  try {
    browser = await launchBrowser();
    for (const mobile of [false, true]) {
      for (const colorScheme of ['light', 'dark']) {
        core.setHealthy(false);
        const daemon = await startDaemon({
          LOOPX_WORKBENCH_AGENTS_JSON: JSON.stringify({ agents: [] }),
          LOOPX_WORKBENCH_LOOPX_CORE_URL: core.url,
          PATH: isolated.path,
        });

        const context = await browser.newContext({
          viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
          isMobile: mobile,
          hasTouch: mobile,
          colorScheme,
        });

        try {
          const page = await context.newPage();
          const errors = [];
          page.on('pageerror', (error) => errors.push(String(error)));

          await openUi(page, daemon);

          // Stage 1: Environment Preflight auto-opens
          const dialog = page.locator('.onboard-dialog');
          await dialog.waitFor({ timeout: 15_000 });
          await dialog.locator('[data-onboard-stage="preflight"]').waitFor({ timeout: 15_000 });
          await dialog.locator('[data-preflight="node"]').getByText('就绪').waitFor();
          await dialog.locator('[data-preflight="core"]').getByText('未连接').waitFor();
          await dialog.locator('[data-preflight="core"]').getByText('loopx serve').waitFor();
          await dialog.locator('[data-preflight="larkCli"]').getByText('未安装').waitFor();
          await page.waitForTimeout(250);

          // Verify no horizontal overflow on Stage 1
          assert.ok(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            `no horizontal overflow on stage 1 (${mobile ? 'mobile' : 'desktop'} ${colorScheme})`,
          );

          if (process.env.LOOPX_WORKBENCH_E2E_SHOTS_DIR) {
            mkdirSync(process.env.LOOPX_WORKBENCH_E2E_SHOTS_DIR, { recursive: true });
            await page.screenshot({
              path: join(
                process.env.LOOPX_WORKBENCH_E2E_SHOTS_DIR,
                `onboard-preflight-${mobile ? 'phone' : 'desktop'}-${colorScheme}.png`,
              ),
            });
          }

          // Bring Core online and verify Re-check updates immediately
          core.setHealthy(true);
          await dialog.getByRole('button', { name: '重新检查', exact: true }).click();
          await dialog.locator('[data-preflight="core"]').getByText('就绪').waitFor({ timeout: 10_000 });

          // Advance to Stage 2: Agent Discovery
          await dialog.getByRole('button', { name: '继续', exact: true }).click();
          const resultsDialog = page.locator('.onboard-dialog-results');
          await resultsDialog.waitFor({ timeout: 15_000 });
          await page.getByText('本机已安装').waitFor();
          await page.getByText('支持但未安装').waitFor();

          const agy2Row = page.locator('.onboard-row-installed').filter({ hasText: 'agy2' });
          await agy2Row.waitFor();
          assert.equal(await agy2Row.getAttribute('role'), 'checkbox');
          assert.equal(await agy2Row.getAttribute('aria-checked'), 'true');
          assert.equal(await agy2Row.locator('.onboard-checkbox svg').count(), 1);

          // Toggle checkbox off and back on
          await agy2Row.click();
          assert.equal(await agy2Row.getAttribute('aria-checked'), 'false');
          const zeroBtn = page.getByRole('button', { name: /连接 0 个/, exact: true });
          assert.equal(await zeroBtn.isDisabled(), true);
          await agy2Row.click();
          assert.equal(await agy2Row.getAttribute('aria-checked'), 'true');

          assert.ok(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            `no horizontal overflow on stage 2 (${mobile ? 'mobile' : 'desktop'} ${colorScheme})`,
          );

          if (process.env.LOOPX_WORKBENCH_E2E_SHOTS_DIR) {
            await page.screenshot({
              path: join(
                process.env.LOOPX_WORKBENCH_E2E_SHOTS_DIR,
                `onboard-agents-${mobile ? 'phone' : 'desktop'}-${colorScheme}.png`,
              ),
            });
          }

          // Connect agy2 -> transitions to Stage 3 (Feishu Bot Pairing)
          const connectBtn = page.getByRole('button', { name: /连接 1 个/, exact: true });
          await connectBtn.waitFor();
          await connectBtn.click();

          await dialog.locator('[data-onboard-stage="feishu"]').waitFor({ timeout: 15_000 });

          // Verify backend has the new agent configured and available
          const agents = await (await api(daemon, '/api/agents')).json();
          assert.ok(agents.some((a) => a.id === 'agy2' && a.available));

          // Verify no localStorage calli_onboard_dismissed is written and reload resumes at Stage 3
          assert.equal(await page.evaluate(() => localStorage.getItem('calli_onboard_dismissed')), null);
          await page.reload();
          await page.locator('.onboard-dialog [data-onboard-stage="feishu"]').waitFor({ timeout: 15_000 });
          await page.waitForTimeout(300);

          if (process.env.LOOPX_WORKBENCH_E2E_SHOTS_DIR) {
            await page.screenshot({
              path: join(
                process.env.LOOPX_WORKBENCH_E2E_SHOTS_DIR,
                `onboard-feishu-${mobile ? 'phone' : 'desktop'}-${colorScheme}.png`,
              ),
            });
          }

          assert.ok(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            `no horizontal overflow on stage 3 (${mobile ? 'mobile' : 'desktop'} ${colorScheme})`,
          );

          // Skip Feishu -> transitions to Stage 4 (First-Assistant Bootstrap)
          await page.getByRole('button', { name: '暂时跳过飞书', exact: true }).click();
          await page.locator('.onboard-dialog [data-onboard-stage="assistant"]').waitFor({ timeout: 15_000 });
          const finishBtn = page.getByRole('button', { name: '完成配置', exact: true });
          await finishBtn.waitFor();
          await page.waitForFunction(() => {
            const btn = document.querySelector('.onboard-actions-right .primary');
            return btn && !btn.disabled;
          });
          await page.waitForTimeout(200);

          if (process.env.LOOPX_WORKBENCH_E2E_SHOTS_DIR) {
            await page.screenshot({
              path: join(
                process.env.LOOPX_WORKBENCH_E2E_SHOTS_DIR,
                `onboard-assistant-${mobile ? 'phone' : 'desktop'}-${colorScheme}.png`,
              ),
            });
          }

          assert.ok(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            `no horizontal overflow on stage 4 (${mobile ? 'mobile' : 'desktop'} ${colorScheme})`,
          );

          // Complete Stage 4 -> saves personal settings and marks onboarding complete
          await finishBtn.click();
          await page.locator('.onboard-dialog').waitFor({ state: 'detached', timeout: 15_000 });

          // Verify daemon persisted completion and personal settings
          const onboardStatus = await (await api(daemon, '/api/onboarding/status')).json();
          assert.equal(onboardStatus.state.completed, true);
          assert.equal(onboardStatus.state.feishuSkipped, true);
          assert.equal(onboardStatus.shouldAutoOpen, false);

          const personal = await (await api(daemon, '/api/personal/settings')).json();
          assert.equal(personal.agent, 'agy2');

          assert.deepEqual(errors, []);
        } finally {
          await context.close();
          await daemon.stop();
        }
      }
    }
  } finally {
    await browser?.close();
    await core.stop();
    isolated.cleanup();
  }
});

test('onboarding: pausing persists on daemon, prevents auto-popup, and Settings reopens wizard', { timeout: 90_000 }, async () => {
  const isolated = setupIsolatedBin();
  let daemon;
  let browser;

  try {
    daemon = await startDaemon({
      LOOPX_WORKBENCH_AGENTS_JSON: JSON.stringify({ agents: [] }),
      PATH: isolated.path,
    });

    browser = await launchBrowser();
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      colorScheme: 'light',
    });

    try {
      const page = await context.newPage();
      await openUi(page, daemon);

      // Auto-popup appears at Stage 1
      const dialog = page.locator('.onboard-dialog');
      await dialog.waitFor({ timeout: 15_000 });
      await dialog.locator('[data-onboard-stage="preflight"]').waitFor();

      // Click "稍后" to pause
      await page.getByRole('button', { name: '稍后', exact: true }).click();
      await dialog.waitFor({ state: 'detached', timeout: 10_000 });

      // Confirm daemon persisted dismissed=true and localStorage was not used
      assert.equal(await page.evaluate(() => localStorage.getItem('calli_onboard_dismissed')), null);
      const statusAfterLater = await (await api(daemon, '/api/onboarding/status')).json();
      assert.equal(statusAfterLater.state.dismissed, true);
      assert.equal(statusAfterLater.shouldAutoOpen, false);

      // Refresh page -> dialog does NOT auto-popup
      await page.reload();
      await page.waitForTimeout(1000);
      assert.equal(await page.locator('.onboard-dialog').count(), 0);

      // Reopen full wizard from Settings -> General -> Setup Wizard
      await page.getByRole('button', { name: '配置', exact: true }).click();
      await page.locator('[data-setting="onboarding-wizard"]').getByRole('button', { name: '打开向导', exact: true }).click();
      await page.locator('.onboard-dialog [data-onboard-stage="preflight"]').waitFor({ timeout: 15_000 });
      await page.getByRole('button', { name: '稍后', exact: true }).click();
      await page.locator('.onboard-dialog').waitFor({ state: 'detached', timeout: 10_000 });

      // Manual single-step agent trigger from Settings -> Agents -> Add agent still opens directly into Stage 2
      await page.locator('.settings-nav').getByRole('button', { name: 'Agents', exact: true }).click();
      await page.getByRole('button', { name: '添加 agent', exact: true }).click();
      await page.getByRole('button', { name: '接入已安装的 agent 或已有账号', exact: true }).click();

      const resultsDialog = page.locator('.onboard-dialog-results');
      await resultsDialog.waitFor({ timeout: 15_000 });
      await page.getByText('本机已安装').waitFor();
      await page.getByText('支持但未安装').waitFor();
    } finally {
      await context.close();
    }
  } finally {
    await browser?.close();
    await daemon?.stop();
    isolated.cleanup();
  }
});
