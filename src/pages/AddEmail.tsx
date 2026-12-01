import { api } from '../api';
import { EmailChange } from '../components/EmailCode';
import { Button } from '../components/ui';
import { clearTrips, useSession, useToast } from '../store';

/** Accounts made before email was required land here until they add one. */
export function AddEmail() {
  const { user, setUser } = useSession();
  const toast = useToast();

  async function signOut() {
    await api.signOut().catch(() => {});
    clearTrips();
    // Stay on this address: an invite link should still work after signing in as someone else.
    setUser(null);
  }

  return (
    <main className="screen">
      <p className="wordmark">Trip Kitty</p>
      <div className="stack">
        <h1 className="page-title">Add your email</h1>
        <p className="hint">
          Every Trip Kitty account now has an email address. If you lose your passkey, or you’re on a device without it, you can sign in with a code
          sent there.
        </p>
        <EmailChange
          hasEmail={false}
          onSaved={(updated) => {
            setUser(updated);
            toast('Email saved');
          }}
        />
        <Button variant="quiet" onClick={signOut}>
          Not {user!.name}? Sign out
        </Button>
      </div>
    </main>
  );
}
