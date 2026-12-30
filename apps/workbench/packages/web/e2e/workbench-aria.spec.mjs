import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import axe from 'axe-core';
import { launchBrowser } from '../../e2e/harness.mjs';

let vite;
let browser;
let base;

const TARGET_RULES = [
  'aria-allowed-attr',
  'label-content-name-mismatch',
  'label',
  'aria-required-children',
  'aria-valid-attr-value',
  'aria-input-field-name',
  'aria-roles',
  'nested-interactive',
  'button-name',
  'image-alt',
  'role-img-alt',
];

before(async () => {
  vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    server: { port: 0, host: '127.0.0.1' },
  });
  await vite.listen();
  base = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  await vite?.close();
});

async function openFixture(t, mode, { phone = false, theme = 'light', lang = 'en' } = {}) {
  const context = await browser.newContext({
    viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 860 },
    isMobile: phone,
    hasTouch: phone,
    colorScheme: theme,
  });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  await page.addInitScript(({ theme }) => {
    window.addEventListener('DOMContentLoaded', () => {
      document.documentElement.dataset.theme = theme;
    }, { once: true });
  }, { theme });
  await page.route('**/src/main.tsx', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: "import '/e2e/workbench-aria-fixture.tsx';" }),
  );
  await page.goto(`${base}/?mode=${mode}&lang=${lang}`);
  await page.addScriptTag({ content: axe.source });
  return page;
}

async function assertZeroAxeViolations(page, label) {
  const results = await page.evaluate(async (rules) => {
    const res = await window.axe.run(document, {
      runOnly: { type: 'rule', values: rules },
    });
    return res.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      nodes: v.nodes.map((n) => ({ html: n.html, failureSummary: n.failureSummary })),
    }));
  }, TARGET_RULES);
  assert.deepEqual(results, [], `axe-core violations in ${label}: ${JSON.stringify(results, null, 2)}`);
}

test('Composer (idle, slash menu, mention menu) and MachinePicker pass axe-core with zero ARIA/label violations', async (t) => {
  const page = await openFixture(t, 'composer');
  const textarea = page.locator('textarea[role="combobox"]');
  await textarea.waitFor();
  await assertZeroAxeViolations(page, 'Composer idle + MachinePicker');

  // Verify MachinePicker accessible name starts with visible label
  const trigger = page.locator('button.machine-trigger');
  const triggerInfo = await trigger.evaluate((el) => ({
    visible: el.textContent?.trim() ?? '',
    ariaLabel: el.getAttribute('aria-label') ?? '',
  }));
  assert.ok(triggerInfo.ariaLabel.startsWith(triggerInfo.visible), JSON.stringify(triggerInfo));

  // Open slash-command menu
  await textarea.click();
  await textarea.fill('/');
  await page.locator('.command-menu-list[role="listbox"]').waitFor();
  await assertZeroAxeViolations(page, 'Composer slash-command menu');

  // Open mention menu
  await textarea.fill('@');
  await page.locator('.coord-mention-menu [role="listbox"]').waitFor();
  await assertZeroAxeViolations(page, 'Composer mention menu');
});

test('CommandPalette passes axe-core in both populated and empty states', async (t) => {
  const page = await openFixture(t, 'palette');
  const input = page.locator('input[role="combobox"]');
  await input.waitFor();
  await assertZeroAxeViolations(page, 'CommandPalette populated');

  await input.fill('zzzz-no-match');
  await page.locator('.palette-empty').waitFor();
  await assertZeroAxeViolations(page, 'CommandPalette empty');
});

test('McpNoteDialog passes axe-core in both local command and HTTP URL modes', async (t) => {
  const page = await openFixture(t, 'mcp');
  await page.locator('.mcp-note').waitFor();
  await assertZeroAxeViolations(page, 'McpNoteDialog command mode');

  await page.getByText('HTTP URL').click();
  await page.locator('input[placeholder="https://example.com/mcp"]').waitFor();
  await assertZeroAxeViolations(page, 'McpNoteDialog url mode');
});

test('Lightbox passes axe-core for gallery filmstrip and Mermaid SVG diagram', async (t) => {
  const galleryPage = await openFixture(t, 'lightbox-gallery');
  await galleryPage.locator('ul[data-testid="lightbox-filmstrip"] li button.lightbox-film-item').first().waitFor();
  await assertZeroAxeViolations(galleryPage, 'Lightbox gallery filmstrip');

  const svgPage = await openFixture(t, 'lightbox-svg');
  await svgPage.locator('.lightbox-vector[role="img"][aria-label] svg').waitFor({ state: 'attached' });
  await svgPage.evaluate(() => window.dispatchEvent(new Event('resize')));
  await svgPage.locator('.lightbox-vector[role="img"][aria-label]').waitFor();
  await assertZeroAxeViolations(svgPage, 'Lightbox Mermaid SVG');
});
