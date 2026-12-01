import { useState } from 'react';
import type { SentCode, User } from '../../shared/types';
import { api } from '../api';
import { CodeEntry, EmailField } from '../components/EmailCode';
import { Ticket } from '../components/Ticket';
import { Button, ErrorNote, useAction } from '../components/ui';
import { useSession } from '../store';

type Step =
  | { kind: 'start' }
  /** New account: name and email. */
  | { kind: 'create' }
  /** New account: the code that proves the email, then the passkey. */
  | { kind: 'create-code'; sent: SentCode }
  /** Backup sign-in: which email. */
  | { kind: 'email' }
  | { kind: 'email-code'; sent: SentCode }
  /** Signed in with an email code: offer a passkey so next time is one tap. */
  | { kind: 'save-passkey'; user: User };

/** Create an account or sign in. Used on the welcome screen and on invite links. */
export function AuthPanel() {
  const { setUser } = useSession();
  const [step, setStep] = useState<Step>({ kind: 'start' });
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const { busy, error, run, setError } = useAction();

  function go(next: Step) {
    setError(null);
    setStep(next);
  }

  async function signIn() {
    const user = await run(() => api.signIn());
    if (user) setUser(user);
  }
  async function sendCode(purpose: 'signup' | 'login') {
    const sent = await run(() => api.sendCode(email, purpose));
    if (sent) go(purpose === 'signup' ? { kind: 'create-code', sent } : { kind: 'email-code', sent });
  }
  async function savePasskey() {
    const user = await run(() => api.register({ addToAccount: true }));
    if (user) setUser(user);
  }

  switch (step.kind) {
    case 'create':
      return (
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            void sendCode('signup');
          }}
        >
          <label className="field">
            <span>Your name</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="What your friends call you"
              autoComplete="given-name"
              maxLength={40}
              autoFocus
              required
            />
          </label>
          <EmailField value={email} onChange={setEmail} />
          <p className="hint">We’ll email you a code to check it’s yours. If you ever lose your passkey, you can sign in with a code sent there.</p>
          <ErrorNote>{error}</ErrorNote>
          <Button type="submit" busy={busy} disabled={name.trim() === '' || email.trim() === ''}>
            Email me a code
          </Button>
          <Button variant="quiet" onClick={() => go({ kind: 'start' })}>
            Back
          </Button>
        </form>
      );

    case 'create-code':
      return (
        <CodeEntry
          sent={step.sent}
          purpose="signup"
          submitLabel="Create passkey"
          submit={(codeId, code) => api.register({ name, emailCodeId: codeId, emailCode: code })}
          onDone={setUser}
          onBack={() => go({ kind: 'create' })}
          note={<p className="hint">Your phone will then ask for Face ID, fingerprint or your screen lock. That is your sign-in; there is no password.</p>}
        />
      );

    case 'email':
      return (
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            void sendCode('login');
          }}
        >
          <EmailField value={email} onChange={setEmail} autoFocus />
          <p className="hint">For when your passkey isn’t on this device. We’ll email you a code to sign in with.</p>
          <ErrorNote>{error}</ErrorNote>
          <Button type="submit" busy={busy} disabled={email.trim() === ''}>
            Email me a code
          </Button>
          <Button variant="quiet" onClick={() => go({ kind: 'start' })}>
            Back
          </Button>
        </form>
      );

    case 'email-code':
      return (
        <CodeEntry
          sent={step.sent}
          purpose="login"
          submitLabel="Sign in"
          submit={api.signInWithCode}
          onDone={(user) => go({ kind: 'save-passkey', user })}
          onBack={() => go({ kind: 'email' })}
        />
      );

    case 'save-passkey':
      return (
        <div className="stack">
          <p className="hint">
            <strong>You’re signed in.</strong> Save a passkey on this device and next time you can sign in with Face ID, fingerprint or your screen lock,
            without waiting for an email.
          </p>
          <ErrorNote>{error}</ErrorNote>
          <Button busy={busy} onClick={savePasskey}>
            Save a passkey here
          </Button>
          <Button variant="quiet" onClick={() => setUser(step.user)}>
            Not now
          </Button>
        </div>
      );

    default:
      return (
        <div className="stack">
          <ErrorNote>{error}</ErrorNote>
          <Button onClick={() => go({ kind: 'create' })}>Create account</Button>
          <Button variant="secondary" busy={busy} onClick={signIn}>
            Sign in with passkey
          </Button>
          <Button variant="quiet" onClick={() => go({ kind: 'email' })}>
            Sign in with an email code
          </Button>
        </div>
      );
  }
}

export function Welcome() {
  return (
    <main className="screen welcome">
      <p className="wordmark">Trip Kitty</p>
      <h1 className="welcome-title">Who paid for what, sorted before you’re home.</h1>
      <div className="welcome-ticket">
        <Ticket
          label="Example trip"
          top={
            <>
              <div className="ticket-heading">
                <span className="ticket-emoji">🏖️</span>
                <div>
                  <h2 className="ticket-name">Goa with the gang</h2>
                  <p className="ticket-sub">4 people</p>
                </div>
              </div>
              <ul className="sample-lines">
                <li>
                  <span>Dinner at the shack</span>
                  <span>₹3,200</span>
                </li>
                <li>
                  <span>Scooters, two days</span>
                  <span>₹1,800</span>
                </li>
                <li>
                  <span>Villa, first night</span>
                  <span>₹9,600</span>
                </li>
              </ul>
            </>
          }
          bottom={
            <dl className="ticket-figures">
              <div>
                <dt>Total spent</dt>
                <dd>₹14,600</dd>
              </div>
              <div>
                <dt>You get back</dt>
                <dd>₹1,150</dd>
              </div>
            </dl>
          }
        />
      </div>
      <AuthPanel />
    </main>
  );
}
