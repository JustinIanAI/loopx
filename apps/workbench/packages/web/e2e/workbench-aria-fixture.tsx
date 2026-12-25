import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import '../src/styles.css';
import '../src/loopx/loopx.css';
import { setLocale } from '../src/i18n';
import { Composer } from '../src/components/Composer';
import { MachinePicker } from '../src/components/Hosts';
import { CommandPalette } from '../src/components/CommandPalette';
import { McpNoteDialog } from '../src/components/McpPage';
import { Lightbox } from '../src/components/Lightbox';
import type { Api, HostInfo, SlashCommand } from '../src/api';
import type { PaletteItem } from '../src/command-palette';

const params = new URLSearchParams(window.location.search);
const mode = params.get('mode') ?? 'composer';
const lang = (params.get('lang') as 'zh' | 'en' | 'ja' | null) ?? 'en';
setLocale(lang);

const commands: SlashCommand[] = [
  { name: 'review', description: 'Review the latest diff', kind: 'command' },
  { name: 'deploy', description: 'Deploy the service', kind: 'skill' },
];
const hosts: HostInfo[] = [
  { id: 'build-1', label: 'Build box', target: 'ssh://build-1', status: 'online' } as HostInfo,
];
const paletteItems: PaletteItem[] = [
  { id: 'c1', group: 'commands', label: 'New session' },
  { id: 's1', group: 'sessions', label: 'Accessibility audit', hint: '/work/loopx' },
  { id: 'g1', group: 'goals', label: 'Ship WCAG 2.2 Level A fixes', needsYou: true },
];
const fakeApi = { mcpSaveEntry: async () => {} } as unknown as Api;
const samplePng = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="%233b82f6"/><text x="160" y="108" font-size="24" text-anchor="middle" fill="white">Sample</text></svg>';
const sampleDiagram = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 120" width="280" height="120"><rect x="10" y="20" width="100" height="50" rx="8" fill="#2563eb"/><text x="60" y="50" font-size="14" text-anchor="middle" fill="#ffffff">Composer</text><rect x="170" y="20" width="100" height="50" rx="8" fill="#16a34a"/><text x="220" y="50" font-size="14" text-anchor="middle" fill="#ffffff">Listbox</text><line x1="110" y1="45" x2="170" y2="45" stroke="#94a3b8" stroke-width="2"/></svg>';

function App() {
  const [host, setHost] = useState<string | null>(null);
  return (
    <main style={{ padding: 24, minHeight: '100vh', background: 'var(--bg)', color: 'var(--text)' }}>
      <h1 style={{ fontSize: 18, marginBottom: 16 }}>Workbench ARIA Verification</h1>
      {mode === 'composer' && (
        <div style={{ maxWidth: 680, margin: '180px auto 0' }}>
          <div style={{ marginBottom: 16 }}>
            <MachinePicker hosts={hosts} current={host} onPick={setHost} onManage={() => {}} />
          </div>
          <Composer
            draftKey="e2e-aria-composer"
            running={false}
            placeholder="Write a message…"
            header={null}
            left={null}
            right={null}
            commands={commands}
            actions={[]}
            hiddenCommands={[]}
            attachBlocked={null}
            queued={[]}
            restore={null}
            note={null}
            onNoteConsumed={() => {}}
            onStop={() => {}}
            onError={() => {}}
            onRemoveQueued={() => {}}
            onEditQueued={async () => ({ text: '', images: [] })}
            onSendQueuedNow={() => {}}
            planMode={{ active: true, disabled: false, onChange: () => {} }}
            mentionOptions={[
              { kind: 'member', id: 'm1', name: 'alice', label: 'Alice' },
              { kind: 'agent', id: 'a1', name: 'codex', label: 'Codex' },
            ]}
            onSend={async () => {}}
            onAction={() => {}}
          />
        </div>
      )}
      {mode === 'palette' && (
        <CommandPalette items={paletteItems} onPick={() => {}} onClose={() => {}} />
      )}
      {mode === 'mcp' && (
        <McpNoteDialog row={null} client={fakeApi} onClose={() => {}} onDone={() => {}} onError={() => {}} />
      )}
      {mode === 'lightbox-gallery' && (
        <Lightbox
          url={samplePng}
          images={[
            { url: samplePng, label: 'Architecture overview' },
            { url: samplePng, label: 'Mobile viewport' },
          ]}
          initialIndex={0}
          onClose={() => {}}
        />
      )}
      {mode === 'lightbox-svg' && (
        <Lightbox svg={sampleDiagram} onClose={() => {}} />
      )}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
