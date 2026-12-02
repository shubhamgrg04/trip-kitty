import { useState } from 'react';
import type { SentCode, User } from '../../shared/types';
import { api } from '../api';
import { CodeEntry, EmailField } from '../components/EmailCode';
import { Kitty } from '../components/Kitty';
import { offerPasskeySoon } from '../components/PasskeyOffer';
import { Brand, Button, ErrorNote, useAction } from '../components/ui';
import { useSession } from '../store';

type Step =
  | { kind: 'start' }
  | { kind: 'email' }
  /** The code that proves the address. */
  | { kind: 'code'; sent: SentCode }
  /** A new address: the one thing still needed is what to call them. */
  | { kind: 'name'; codeId: string };

/**
 * One way in for everyone: an email and the code sent to it. Someone with an account
 * is signed straight in; someone new is asked their name, and that is the account
 * made. A passkey is offered afterwards (PasskeyOffer), never required. Returning
 * people with a passkey can skip all of it with one tap.
 */
export function AuthPanel({
  suggestedName,
  onDone,
  onProgress,
  emailFirst = false,
}: {
  /** Already known (picked from an invite), so a new account skips asking for it. */
  suggestedName?: string;
  /** What happens once signed in. Opens the app unless given. */
  onDone?: (user: User) => Promise<void> | void;
  /** Told which step is showing, so the screen around it can make room. */
  onProgress?: (step: Step['kind']) => void;
  /** Start at the email box, for screens that have already said what this is for. */
  emailFirst?: boolean;
}) {
  const { setUser } = useSession();
  const [step, setStep] = useState<Step>({ kind: emailFirst ? 'email' : 'start' });
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const { busy, error, run, setError } = useAction();

  function go(next: Step) {
    setError(null);
    setStep(next);
    onProgress?.(next.kind);
  }

  // On the welcome screen each step says what it wants; an invite already says what this is for.
  const title = (text: string) => !emailFirst && <h1 className="page-title auth-title">{text}</h1>;

  async function finish(user: User, { withPasskey = false } = {}) {
    if (!withPasskey) offerPasskeySoon(user.id);
    await (onDone ?? setUser)(user);
  }

  async function signInWithPasskey() {
    const user = await run(() => api.signIn());
    if (user) await finish(user, { withPasskey: true });
  }
  async function sendCode() {
    const sent = await run(() => api.sendCode(email, 'continue'));
    if (sent) go({ kind: 'code', sent });
  }
  async function createAccount(codeId: string) {
    const user = await run(() => api.finishSignup(codeId, name));
    if (user) await finish(user);
  }

  const passkeyButton = (
    <Button variant={emailFirst ? 'quiet' : 'secondary'} busy={busy} onClick={signInWithPasskey}>
      Sign in with passkey
    </Button>
  );

  switch (step.kind) {
    case 'email':
      return (
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            void sendCode();
          }}
        >
          {title('What’s your email?')}
          <EmailField value={email} onChange={setEmail} autoFocus={!emailFirst} />
          <ErrorNote>{error}</ErrorNote>
          <Button type="submit" busy={busy} disabled={email.trim() === ''}>
            Email me a code
          </Button>
          {emailFirst ? (
            passkeyButton
          ) : (
            <Button variant="quiet" onClick={() => go({ kind: 'start' })}>
              Back
            </Button>
          )}
        </form>
      );

    case 'code':
      return (
        <div className="stack">
          {title('Check your email')}
          <CodeEntry
          sent={step.sent}
          purpose="continue"
          submitLabel="Continue"
          submit={async (codeId, code) => {
            const result = await api.continueWithEmail(codeId, code);
            if (result.user) return { user: result.user, codeId };
            // New here, and the name is already known from the invite: no need to ask.
            if (suggestedName) return { user: await api.finishSignup(codeId, suggestedName), codeId };
            return { user: null, codeId };
          }}
          onDone={({ user, codeId }) => {
            if (user) void finish(user);
            else go({ kind: 'name', codeId });
          }}
          onBack={() => go({ kind: 'email' })}
          />
        </div>
      );

    case 'name':
      return (
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            void createAccount(step.codeId);
          }}
        >
          {title('What should we call you?')}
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
          <ErrorNote>{error}</ErrorNote>
          <Button type="submit" busy={busy} disabled={name.trim() === ''}>
            Create account
          </Button>
        </form>
      );

    default:
      return (
        <div className="stack">
          <ErrorNote>{error}</ErrorNote>
          <Button onClick={() => go({ kind: 'email' })}>Continue with email</Button>
          {passkeyButton}
        </div>
      );
  }
}

export function Welcome() {
  // Once someone starts, the pitch steps aside so each step sits at the top of the screen.
  const [started, setStarted] = useState(false);
  return (
    <main className="screen welcome">
      <Brand />
      {!started && (
        <>
          <h1 className="display">Who paid for what, sorted before you’re home.</h1>
          <div className="peek">
            <Kitty hue="pink" mood="down" />
            <section className="card sample hue-blue" aria-label="Example trip">
              <div className="sample-head">
                <h2 className="card-title">Goa with the gang</h2>
                <span className="tag">4 people</span>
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
              <dl className="figures">
                <div>
                  <dt>Total spent</dt>
                  <dd>₹14,600</dd>
                </div>
                <div>
                  <dt>You get back</dt>
                  <dd>₹1,150</dd>
                </div>
              </dl>
            </section>
          </div>
        </>
      )}
      <AuthPanel onProgress={(step) => setStarted(step !== 'start')} />
    </main>
  );
}
