import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import { Composer } from '../src/components/Composer';
import { MachinePicker } from '../src/components/Hosts';
import { CommandPalette } from '../src/components/CommandPalette';
import { McpNoteDialog } from '../src/components/McpPage';
import { Lightbox } from '../src/components/Lightbox';
import { setLocale, t } from '../src/i18n';
import type { Api, HostInfo, SlashCommand } from '../src/api';
import type { PaletteItem } from '../src/command-palette';

async function inLocale<T>(id: 'zh' | 'en' | 'ja', fn: () => Promise<T> | T): Promise<T> {
  setLocale(id);
  try {
    return await fn();
  } finally {
    setLocale('zh');
  }
}

function installDomStubs(): () => void {
  const g = globalThis as Record<string, unknown>;
  const prevWindow = g.window;
  const prevDocument = g.document;
  const prevRaf = g.requestAnimationFrame;
  const prevCancelRaf = g.cancelAnimationFrame;
  const noop = () => {};
  const stubWindow = {
    innerWidth: 1280,
    innerHeight: 860,
    addEventListener: noop,
    removeEventListener: noop,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop }),
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  };
  const stubDocument = {
    activeElement: null,
    hidden: false,
    body: { style: {} },
    addEventListener: noop,
    removeEventListener: noop,
  };
  g.window = stubWindow;
  g.document = stubDocument;
  g.requestAnimationFrame = () => 1;
  g.cancelAnimationFrame = noop;
  return () => {
    if (prevWindow === undefined) delete g.window; else g.window = prevWindow;
    if (prevDocument === undefined) delete g.document; else g.document = prevDocument;
    if (prevRaf === undefined) delete g.requestAnimationFrame; else g.requestAnimationFrame = prevRaf;
    if (prevCancelRaf === undefined) delete g.cancelAnimationFrame; else g.cancelAnimationFrame = prevCancelRaf;
  };
}

function hasAncestor(node: ReactTestInstance, predicate: (n: ReactTestInstance) => boolean): boolean {
  let cur = node.parent;
  while (cur) {
    if (predicate(cur)) return true;
    cur = cur.parent;
  }
  return false;
}

test('Composer exposes combobox semantics, stable option IDs, tabIndex=-1, and no aria-checked on options', async (ctx) => {
  const restoreDom = installDomStubs();
  ctx.after(() => { act(() => ui.unmount()); restoreDom(); });
  const commands: SlashCommand[] = [
    { name: 'review', description: 'Review changes', kind: 'command' },
    { name: 'deploy', description: 'Deploy service', kind: 'skill' },
  ];
  let ui!: ReturnType<typeof create>;
  await act(async () => {
    ui = create(
      React.createElement(Composer, {
        draftKey: 'aria-test-composer',
        running: false,
        placeholder: 'Write a message…',
        header: null,
        left: null,
        right: null,
        commands,
        actions: [],
        hiddenCommands: [],
        attachBlocked: null,
        queued: [],
        restore: null,
        note: null,
        onNoteConsumed: () => {},
        onStop: () => {},
        onError: () => {},
        onRemoveQueued: () => {},
        onEditQueued: async () => ({ text: '', images: [] }),
        onSendQueuedNow: () => {},
        planMode: { active: true, disabled: false, onChange: () => {} },
        mentionOptions: [
          { kind: 'member', id: 'm1', name: 'alice', label: 'Alice' },
          { kind: 'agent', id: 'a1', name: 'codex', label: 'Codex' },
        ],
        onSend: async () => {},
        onAction: () => {},
      }),
    );
  });
  const textarea = ui.root.findByType('textarea');
  assert.equal(textarea.props.role, 'combobox');
  assert.equal(textarea.props['aria-multiline'], undefined);
  assert.equal(textarea.props['aria-autocomplete'], 'list');
  assert.equal(textarea.props['aria-expanded'], false);
  assert.equal(textarea.props['aria-controls'], undefined);
  assert.equal(textarea.props['aria-activedescendant'], undefined);

  // Open slash-command menu by typing "/"
  await act(async () => {
    textarea.props.onChange({ target: { value: '/', selectionStart: 1, selectionEnd: 1 } });
  });
  assert.equal(textarea.props['aria-expanded'], true);
  const slashListbox = ui.root.findByProps({ role: 'listbox' });
  assert.ok(typeof slashListbox.props.id === 'string' && slashListbox.props.id.length > 0);
  assert.equal(textarea.props['aria-controls'], slashListbox.props.id);

  const slashOptions = slashListbox.findAllByProps({ role: 'option' });
  assert.ok(slashOptions.length >= 2);
  const slashIds = new Set<string>();
  for (const opt of slashOptions) {
    assert.equal(opt.props.tabIndex, -1);
    assert.equal(opt.props['aria-checked'], undefined, 'role="option" must not set invalid aria-checked');
    assert.ok(typeof opt.props.id === 'string' && opt.props.id.length > 0);
    slashIds.add(opt.props.id);
  }
  assert.equal(slashIds.size, slashOptions.length, 'every option ID must be unique');
  assert.equal(textarea.props['aria-activedescendant'], slashOptions[0].props.id);

  // Open mention menu by typing "@"
  await act(async () => {
    textarea.props.onChange({ target: { value: '@', selectionStart: 1, selectionEnd: 1 } });
  });
  assert.equal(textarea.props['aria-expanded'], true);
  const mentionListbox = ui.root.findByProps({ role: 'listbox' });
  assert.equal(textarea.props['aria-controls'], mentionListbox.props.id);

  const mentionOptions = mentionListbox.findAllByProps({ role: 'option' });
  assert.equal(mentionOptions.length, 2);
  for (const opt of mentionOptions) {
    assert.equal(opt.props.tabIndex, -1);
    assert.ok(typeof opt.props.id === 'string' && opt.props.id.length > 0);
  }
  assert.equal(textarea.props['aria-activedescendant'], mentionOptions[0].props.id);

  // Dismiss button must remain outside role="listbox"
  const dismissBtn = ui.root.findByProps({ 'aria-label': t('composer.noMention') });
  assert.equal(hasAncestor(dismissBtn, (n) => n.props?.role === 'listbox'), false);
});

test('MachinePicker trigger accessible name starts with visible host text across locales', async (ctx) => {
  const hosts: HostInfo[] = [
    { id: 'remote-1', label: 'Build box', target: 'ssh://build', status: 'online' } as HostInfo,
  ];
  for (const lang of ['en', 'zh', 'ja'] as const) {
    await inLocale(lang, async () => {
      let ui!: ReturnType<typeof create>;
      await act(async () => {
        ui = create(
          React.createElement(MachinePicker, {
            hosts,
            current: null,
            onPick: () => {},
            onManage: () => {},
          }),
        );
      });
      const trigger = ui.root.findByProps({ className: 'context-btn machine-trigger' });
      const visible = t('hosts.local');
      assert.ok(
        typeof trigger.props['aria-label'] === 'string' && trigger.props['aria-label'].startsWith(visible),
        `[${lang}] expected "${trigger.props['aria-label']}" to start with "${visible}"`,
      );
      await act(async () => ui.unmount());
    });
  }
  ctx.after(() => setLocale('zh'));
});

test('CommandPalette binds localized names to combobox and listbox with presentation wrappers and tabIndex=-1', async (ctx) => {
  const restoreDom = installDomStubs();
  const items: PaletteItem[] = [
    { id: 'c1', group: 'commands', label: 'New session' },
    { id: 'g1', group: 'goals', label: 'Ship accessibility fixes', needsYou: true },
  ];
  let ui!: ReturnType<typeof create>;
  ctx.after(() => { act(() => ui?.unmount()); restoreDom(); });
  await act(async () => {
    ui = create(
      React.createElement(CommandPalette, {
        items,
        onPick: () => {},
        onClose: () => {},
      }),
    );
  });

  const input = ui.root.findByProps({ role: 'combobox' });
  assert.equal(input.props['aria-label'], t('palette.searchLabel'));
  assert.equal(input.props['aria-autocomplete'], 'list');
  assert.equal(input.props['aria-expanded'], true);
  assert.equal(input.props['aria-controls'], 'palette-list');
  assert.equal(input.props['aria-activedescendant'], 'palette-0');

  const listbox = ui.root.findByProps({ role: 'listbox' });
  assert.equal(listbox.props['aria-label'], t('palette.listLabel'));
  const options = listbox.findAllByProps({ role: 'option' });
  assert.equal(options.length, 2);
  for (const opt of options) {
    assert.equal(opt.props.tabIndex, -1);
    assert.equal(opt.parent?.props.role, 'presentation');
  }

  // Empty search result removes role="listbox" so non-option prose is never inside a listbox
  await act(async () => {
    input.props.onChange({ target: { value: 'zzzz-no-match' } });
  });
  assert.equal(input.props['aria-expanded'], false);
  assert.equal(input.props['aria-controls'], undefined);
  assert.equal(ui.root.findAllByProps({ role: 'listbox' }).length, 0);
});

test('McpNoteDialog associates explicit <label htmlFor> elements with command, args, env, and url inputs', async (ctx) => {
  const restoreDom = installDomStubs();
  const fakeClient = { mcpSaveEntry: async () => {} } as unknown as Api;
  let ui!: ReturnType<typeof create>;
  ctx.after(() => { act(() => ui?.unmount()); restoreDom(); });
  await act(async () => {
    ui = create(
      React.createElement(McpNoteDialog, {
        row: null,
        client: fakeClient,
        onClose: () => {},
        onDone: () => {},
        onError: () => {},
      }),
    );
  });

  const labels = ui.root.findAllByType('label').filter((l) => typeof l.props.htmlFor === 'string');
  const byFor = new Map(labels.map((l) => [l.props.htmlFor as string, l]));

  // Command mode: command, args, env
  for (const expectedText of [t('mcp.commandLabel'), t('mcp.argsLabel'), t('mcp.envLabel')]) {
    const labelNode = labels.find((l) => l.children.join('') === expectedText);
    assert.ok(labelNode, `missing <label> for "${expectedText}"`);
    const targetId = labelNode.props.htmlFor as string;
    const control = ui.root.findByProps({ id: targetId });
    assert.ok(control.type === 'input' || control.type === 'textarea');
  }
  assert.equal(byFor.size, 3);

  // Switch to URL mode
  const radios = ui.root.findAllByProps({ type: 'radio', name: 'mcp-kind' });
  assert.equal(radios.length, 2);
  await act(async () => {
    radios[1].props.onChange();
  });
  const urlLabel = ui.root.findAllByType('label').find((l) => l.children.join('') === t('mcp.urlLabel'));
  assert.ok(urlLabel && typeof urlLabel.props.htmlFor === 'string');
  const urlInput = ui.root.findByProps({ id: urlLabel.props.htmlFor });
  assert.equal(urlInput.type, 'input');
});

test('Lightbox renders gallery filmstrip as ul > li > button and sets role="img" + aria-label on Mermaid SVG', async (ctx) => {
  const restoreDom = installDomStubs();
  const gallery = [
    { url: 'data:image/png;base64,a', label: 'First shot' },
    { url: 'data:image/png;base64,b', label: 'Second shot' },
  ];
  let ui!: ReturnType<typeof create>;
  let svgUi!: ReturnType<typeof create>;
  ctx.after(() => {
    act(() => { ui?.unmount(); svgUi?.unmount(); });
    restoreDom();
  });
  await act(async () => {
    ui = create(
      React.createElement(Lightbox, {
        url: gallery[0].url,
        images: gallery,
        initialIndex: 0,
        portal: false,
        onClose: () => {},
      }),
    );
  });

  const list = ui.root.findByProps({ 'data-testid': 'lightbox-filmstrip' });
  assert.equal(list.type, 'ul');
  const items = list.findAllByType('li');
  assert.equal(items.length, 2);
  for (const li of items) {
    const btn = li.findByType('button');
    assert.equal(btn.props.type, 'button');
    assert.equal(btn.props.role, undefined, 'thumbnail button must not override native button role');
  }

  // Mermaid SVG container
  await act(async () => {
    svgUi = create(
      React.createElement(Lightbox, {
        svg: '<svg viewBox="0 0 100 100"><rect width="100" height="100" /></svg>',
        portal: false,
        onClose: () => {},
      }),
    );
  });

  const vector = svgUi.root.findByProps({ className: 'lightbox-vector' });
  assert.equal(vector.props.role, 'img');
  assert.equal(vector.props['aria-label'], t('lightbox.diagramAlt'));
});
