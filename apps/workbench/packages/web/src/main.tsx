import './components/GoalEvidenceCard.css';
import './storage-migration';
import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App, type AppStart } from './App';
import { saveToken, loadToken } from './api';
import { takeUpdateLocation, type UpdateLocation } from './appHistory';
import { loadHost, saveHost } from './hosts';
import {
  AuthKindError,
  captureBootstrapToken,
  captureLinkToken,
  exchangeBootstrapToken,
  takeInitialBootstrap,
  takeInitialLogin,
} from './link-auth';
import { localeTag, t } from './i18n';
import 'katex/dist/katex.min.css';
import './styles.css';
import './liquid-glass.css';
import './markdown-html.css';
import './workbench-surface.css';
import './components/goal-surface.css';
import './components/ConversationSkeleton.css';
import './components/goal-home.css';
import './components/goal-loop-turn.css';
import './components/image-quote.css';
import './components/selection-menu.css';
import './components/goal-optimize.css';

// The language was settled when the i18n module loaded; the page says so for fonts, screen readers and spell check.
document.documentElement.lang = localeTag();
const update = takeUpdateLocation();
const initialBootstrap = takeInitialBootstrap();
const initialToken = initialBootstrap ? '' : takeInitialLogin();
// Start the single-use exchange once outside React StrictMode effects so a double mount never redeems it twice.
const initialBootstrapPromise: Promise<string> | null = initialBootstrap ? exchangeBootstrapToken(initialBootstrap) : null;

function bootstrapErrorReason(err: unknown): string {
  if (err instanceof AuthKindError) {
    if (err.reason === 'bootstrap_expired') return t('auth.bootstrapExpired');
    if (err.reason === 'bootstrap_forbidden') return t('auth.bootstrapForbidden');
    if (err.reason === 'bootstrap_invalid') return t('auth.bootstrapInvalid');
  }
  return t('auth.bootstrapInvalid');
}

/**
 * Which machine the page shows, and whether it is connected at all. Each machine is a hub of its
 * own, and the demo is a workspace of its own, so switching either starts the app over.
 */
function Root() {
  const [at, setAt] = useState<{ hostId: string | null; start?: AppStart; update?: UpdateLocation }>(() => ({ hostId: loadHost(), update }));
  const current = useRef(0);
  const [{ token, generation }, setLogin] = useState({ token: initialToken, generation: 0 });
  const [bootstrapping, setBootstrapping] = useState(Boolean(initialBootstrapPromise));
  // Set when the app starts over on the demo with the connect dialog open, and why.
  const [connect, setConnect] = useState<{ reason?: string } | undefined>();
  useEffect(() => {
    if (!initialBootstrapPromise) return;
    let active = true;
    void initialBootstrapPromise
      .then((ownerToken) => {
        if (!active) return;
        saveToken(ownerToken);
        setLogin({ token: ownerToken, generation: ++current.current });
        setConnect(undefined);
        setAt({ hostId: loadHost(), update });
        setBootstrapping(false);
      })
      .catch((err) => {
        if (!active) return;
        const fallback = loadToken();
        if (fallback) {
          setLogin({ token: fallback, generation: ++current.current });
          setConnect(undefined);
        } else {
          setConnect({ reason: bootstrapErrorReason(err) });
        }
        setBootstrapping(false);
      });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    const onHash = () => {
      const boot = captureBootstrapToken();
      if (boot) {
        void exchangeBootstrapToken(boot)
          .then((ownerToken) => {
            saveToken(ownerToken);
            setLogin({ token: ownerToken, generation: ++current.current });
            setConnect(undefined);
            setAt({ hostId: loadHost() });
          })
          .catch((err) => {
            if (!loadToken()) setConnect({ reason: bootstrapErrorReason(err) });
          });
        return;
      }
      const next = captureLinkToken();
      if (!next) return;
      setLogin({ token: next, generation: ++current.current });
      setConnect(undefined);
      setAt({ hostId: loadHost() });
    };
    // The route listener can save the address for a later navigation. Consume
    // the credential first, even when children's effects registered first.
    window.addEventListener('hashchange', onHash, true);
    return () => window.removeEventListener('hashchange', onHash, true);
  }, []);
  if (bootstrapping) return null;
  // Without a token there is only the demo, which is no machine.
  const hostId = token ? at.hostId : null;
  return (
    <App
      key={`${generation}:${hostId ?? ''}`}
      token={token}
      hostId={hostId}
      start={at.start}
      update={at.update}
      connect={connect}
      onHost={(hostId, start) => {
        if (current.current !== generation) return;
        saveHost(hostId);
        setAt({ hostId, start });
      }}
      onToken={(next, reason) => {
        // A late authorization error from the previous login cannot sign out
        // the new one. Remount on every switch, including link to permanent.
        if (current.current !== generation) return;
        saveToken(next, Boolean(reason));
        setLogin({ token: next, generation: ++current.current });
        setConnect(!next && reason ? { reason } : undefined);
        if (next) setAt({ hostId: loadHost() });
      }}
    />
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
