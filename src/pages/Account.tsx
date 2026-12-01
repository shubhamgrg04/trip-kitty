import { useState } from 'react';
import { api } from '../api';
import { EmailChange } from '../components/EmailCode';
import { Button, ErrorNote, TopBar, shareOrCopy, useAction } from '../components/ui';
import { navigate } from '../router';
import { clearTrips, useSession, useToast } from '../store';

export function Account() {
  const { user, setUser } = useSession();
  const [name, setName] = useState(user!.name);
  const [link, setLink] = useState<{ url: string; minutes: number } | null>(null);
  const [changingEmail, setChangingEmail] = useState(false);
  const saving = useAction();
  const linking = useAction();
  const passkey = useAction();
  const toast = useToast();
  const installed = window.matchMedia('(display-mode: standalone)').matches;

  async function save() {
    const updated = await saving.run(() => api.rename(name));
    if (updated) {
      setUser(updated);
      toast('Name saved');
    }
  }

  async function savePasskey() {
    if (await passkey.run(() => api.register({ addToAccount: true }))) toast('Passkey saved on this device');
  }

  async function createLink() {
    const created = await linking.run(() => api.createDeviceLink());
    if (created) setLink(created);
  }

  async function sendLink() {
    const result = await shareOrCopy({ title: 'Trip Kitty sign-in link', text: 'Open this on your other device to sign in to Trip Kitty.', url: link!.url });
    if (result === 'copied') toast('Link copied');
    if (result === 'failed') toast('Could not copy the link');
  }

  async function signOut() {
    await api.signOut().catch(() => {});
    clearTrips();
    setUser(null);
    navigate('/', { replace: true });
  }

  return (
    <main className="screen">
      <TopBar backTo="/" title="Your account" />

      <form
        className="stack block"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="field">
          <span>Your name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} required />
        </label>
        <p className="hint">Used when you start or join a trip. To change how you appear on a trip you are already on, open its People tab.</p>
        <ErrorNote>{saving.error}</ErrorNote>
        <Button type="submit" variant="secondary" busy={saving.busy} disabled={name.trim() === '' || name.trim() === user!.name}>
          Save name
        </Button>
      </form>

      <section className="block stack">
        <h2 className="block-title">Email</h2>
        {changingEmail ? (
          <EmailChange
            hasEmail
            onSaved={(updated) => {
              setUser(updated);
              setChangingEmail(false);
              toast('Email saved');
            }}
            onCancel={() => setChangingEmail(false)}
          />
        ) : (
          <>
            <p className="email-value">{user!.email}</p>
            <p className="hint">On a device without your passkey, choose “Sign in with an email code” and we’ll send one here.</p>
            <Button variant="secondary" onClick={() => setChangingEmail(true)}>
              Change email
            </Button>
          </>
        )}
      </section>

      <section className="block stack">
        <h2 className="block-title">Passkey on this device</h2>
        <p className="hint">Signed in here with an email code? Save a passkey and next time it’s Face ID, fingerprint or your screen lock.</p>
        <ErrorNote>{passkey.error}</ErrorNote>
        <Button variant="secondary" busy={passkey.busy} onClick={savePasskey}>
          Save a passkey on this device
        </Button>
      </section>

      <section className="block stack">
        <h2 className="block-title">Sign in on another device</h2>
        <p className="hint">
          Any device can sign in with an email code. Passkeys also sync within Apple or Google devices on their own. To put your passkey on a
          different kind of device, such as an Android phone alongside an iPhone, make a one-time link here and open it there.
        </p>
        <ErrorNote>{linking.error}</ErrorNote>
        {link ? (
          <>
            <p className="link-box">{link.url}</p>
            <p className="hint">Works once, for the next {link.minutes} minutes. Only open it on a device that is yours.</p>
            <Button onClick={sendLink}>Share link</Button>
          </>
        ) : (
          <Button variant="secondary" busy={linking.busy} onClick={createLink}>
            Create one-time link
          </Button>
        )}
      </section>

      {!installed && (
        <section className="block stack">
          <h2 className="block-title">Add to your home screen</h2>
          <p className="hint">
            On iPhone, open this page in Safari, tap Share, then “Add to Home Screen”. On Android, open the Chrome menu and tap “Add to Home
            screen” or “Install app”.
          </p>
        </section>
      )}

      <section className="block">
        <Button variant="quiet" onClick={signOut}>
          Sign out
        </Button>
      </section>
    </main>
  );
}
