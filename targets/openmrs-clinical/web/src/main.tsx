// Implements main.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { clinicalApi, errorMessage } from './api';
import { completeSignIn, loadConfig, signIn, takeCallback } from './oidc';
import type { Config, Session } from './oidc';
import { Workspace } from './Workspace';
import './styles.css';

const callback = takeCallback();

function App() {
  const [config, setConfig] = useState<Config>();
  const [session, setSession] = useState<Session>();
  const [pending, setPending] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    async function initialize() {
      try {
        const settings = await loadConfig();
        setConfig(settings);
        if (callback) setSession(await completeSignIn(settings, callback));
      } catch (failure) {
        setError(errorMessage(failure));
      } finally {
        setPending(false);
      }
    }
    void initialize();
  }, []);

  const expire = useCallback(() => {
    setSession(undefined);
    setNotice('Your session expired. Please sign in again.');
  }, []);

  useEffect(() => {
    if (!session) return;
    let timer: number | undefined;
    const checkExpiration = () => {
      window.clearTimeout(timer);
      const remaining = session.expiresAt - Date.now();
      if (remaining <= 0) expire();
      else timer = window.setTimeout(checkExpiration, Math.min(remaining, 2_147_483_647));
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setSession(undefined);
        setNotice('Please sign in again.');
      }
    };
    checkExpiration();
    window.addEventListener('focus', checkExpiration);
    window.addEventListener('pageshow', restore);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', checkExpiration);
      window.removeEventListener('pageshow', restore);
    };
  }, [session, expire]);

  const api = useMemo(() => session ? clinicalApi(session, expire) : undefined, [session, expire]);

  async function startSignIn() {
    if (!config || pending) return;
    setPending(true);
    setError('');
    setNotice('');
    try {
      await signIn(config);
    } catch (failure) {
      setError(errorMessage(failure));
      setPending(false);
    }
  }

  return (
    <main>
      <header className="masthead">
        <div><p className="brand">OpenMRS</p><h1>Clinical Workspace</h1></div>
        {session && <button type="button" className="secondary" onClick={() => {
          setSession(undefined);
          setNotice('Signed out of this workspace.');
        }}>Sign out</button>}
      </header>
      {!session && <section className="panel" aria-labelledby="signin-heading">
        <h2 id="signin-heading">Sign in to the workspace</h2>
        <p>Use your organization’s identity provider to access clinical records.</p>
        {notice && <p role="status">{notice}</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <button type="button" data-testid="clinical-sign-in" disabled={pending || !config} onClick={() => void startSignIn()}>
          {pending ? 'Connecting…' : 'Sign in'}
        </button>
        {!pending && !config && <button type="button" className="secondary" onClick={() => window.location.reload()}>Retry setup</button>}
      </section>}
      {session && !session.canRead && <p className="panel error" role="alert">Your account does not have a clinical role.</p>}
      {session?.canRead && api && <Workspace api={api} canWrite={session.canWrite} />}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
