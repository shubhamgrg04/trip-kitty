import { useState } from 'react';
import { api } from '../api';
import { Ticket } from '../components/Ticket';
import { Button, ErrorNote, useAction } from '../components/ui';
import { useSession } from '../store';

/** Create an account or sign in. Used on the welcome screen and on invite links. */
export function AuthPanel() {
  const { setUser } = useSession();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const { busy, error, run, setError } = useAction();

  async function create() {
    const user = await run(() => api.register({ name }));
    if (user) setUser(user);
  }
  async function signIn() {
    const user = await run(() => api.signIn());
    if (user) setUser(user);
  }

  if (creating) {
    return (
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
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
        <p className="hint">Your phone will ask for Face ID, fingerprint or your screen lock. That is your sign-in; there is no password.</p>
        <ErrorNote>{error}</ErrorNote>
        <Button type="submit" busy={busy} disabled={name.trim() === ''}>
          Create passkey
        </Button>
        <Button
          variant="quiet"
          onClick={() => {
            setCreating(false);
            setError(null);
          }}
        >
          Back
        </Button>
      </form>
    );
  }

  return (
    <div className="stack">
      <ErrorNote>{error}</ErrorNote>
      <Button onClick={() => setCreating(true)}>Create account</Button>
      <Button variant="secondary" busy={busy} onClick={signIn}>
        Sign in with passkey
      </Button>
    </div>
  );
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
