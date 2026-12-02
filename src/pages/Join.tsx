import { useEffect, useState } from 'react';
import type { InvitePreview } from '../../shared/types';
import { api } from '../api';
import { companionHue, hueFor, Kitty } from '../components/Kitty';
import { Brand, Button, ErrorNote, TopBar, useAction } from '../components/ui';
import { eraseLocal, syncNow } from '../data';
import { nameList } from '../format';
import { navigate } from '../router';
import { useSession } from '../store';
import { AuthPanel } from './Welcome';

/** Opened from an invite link. Works signed out: shows the trip, then asks you to sign in. */
export function Join({ token }: { token: string }) {
  const { user, setUser } = useSession();
  const [invite, setInvite] = useState<InvitePreview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  useEffect(() => {
    api
      .invite(token)
      .then((preview) => {
        if (preview.alreadyMember) navigate(`/trips/${preview.tripId}`, { replace: true });
        else setInvite(preview);
      })
      .catch((e: Error) => setLoadError(e.message));
  }, [token, user?.id]);

  async function join(memberId?: string) {
    const result = await run(() => api.join(token, memberId));
    if (!result) return;
    // Fetch the trip onto this phone before opening it.
    await syncNow();
    navigate(`/trips/${result.tripId}`, { replace: true });
  }

  if (!invite) {
    return (
      <main className="screen">
        {loadError ? (
          <>
            <ErrorNote>{loadError}</ErrorNote>
            <Button variant="secondary" onClick={() => navigate('/', { replace: true })}>
              Go to your trips
            </Button>
          </>
        ) : (
          <p className="loading">Opening the invite…</p>
        )}
      </main>
    );
  }

  return (
    <main className="screen">
      {user ? <TopBar backTo="/" /> : <Brand />}
      <div className="peek">
        <Kitty hue={companionHue(hueFor(invite.tripId))} mood="down" />
        <section className={`card invite-card hue-${hueFor(invite.tripId)}`}>
          <span className="stamp" aria-hidden="true">
            {invite.emoji}
          </span>
          <p className="card-lead">You are invited to</p>
          <h1 className="card-title">{invite.name}</h1>
          <p>With {nameList(invite.memberNames)}</p>
        </section>
      </div>

      {!user && (
        <section className="block">
          <h2 className="block-title">Sign in to join</h2>
          <AuthPanel />
        </section>
      )}

      {user && (
        <section className="block stack">
          {invite.unclaimed.length > 0 ? (
            <>
              <h2 className="block-title">Which one are you?</h2>
              <p className="hint">These people were added by name. Pick yourself to keep the expenses already logged for you.</p>
              {invite.unclaimed.map((person) => (
                <Button key={person.id} variant="secondary" busy={busy} onClick={() => join(person.id)}>
                  I’m {person.name}
                </Button>
              ))}
              <Button variant="quiet" busy={busy} onClick={() => join()}>
                None of these, add me as {user.name}
              </Button>
            </>
          ) : (
            <Button busy={busy} onClick={() => join()}>
              Join as {user.name}
            </Button>
          )}
          <ErrorNote>{error}</ErrorNote>
          <Button
            variant="quiet"
            onClick={() =>
              run(async () => {
                await api.signOut();
                await eraseLocal(user.id);
                setUser(null);
              })
            }
          >
            Not {user.name}? Sign out
          </Button>
        </section>
      )}
    </main>
  );
}

/** Opened from a one-time link made on another device: adds a passkey here for the same account. */
export function LinkDevice({ token }: { token: string }) {
  const { setUser } = useSession();
  const [name, setName] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  useEffect(() => {
    api
      .deviceLink(token)
      .then((link) => setName(link.name))
      .catch((e: Error) => setLoadError(e.message));
  }, [token]);

  async function add() {
    const user = await run(() => api.register({ linkToken: token }));
    if (user) {
      setUser(user);
      navigate('/', { replace: true });
    }
  }

  return (
    <main className="screen">
      <Brand />
      {loadError && (
        <>
          <ErrorNote>{loadError}</ErrorNote>
          <Button variant="secondary" onClick={() => navigate('/', { replace: true })}>
            Go to the start
          </Button>
        </>
      )}
      {!loadError && name === null && <p className="loading">Checking the link…</p>}
      {name !== null && (
        <div className="stack">
          <h1 className="page-title">Use {name}’s account on this device</h1>
          <p className="hint">
            This saves a passkey here, so you can sign in on this device with Face ID, fingerprint or screen lock. Only continue if you are {name}.
          </p>
          <ErrorNote>{error}</ErrorNote>
          <Button busy={busy} onClick={add}>
            Create passkey on this device
          </Button>
        </div>
      )}
    </main>
  );
}
