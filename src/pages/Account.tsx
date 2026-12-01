import { useState } from 'react';
import { api } from '../api';
import { Button, ErrorNote, TopBar, shareOrCopy, useAction } from '../components/ui';
import { navigate } from '../router';
import { clearTrips, useSession, useToast } from '../store';

export function Account() {
  const { user, setUser } = useSession();
  const [name, setName] = useState(user!.name);
  const [link, setLink] = useState<{ url: string; minutes: number } | null>(null);
  const saving = useAction();
  const linking = useAction();
  const toast = useToast();
  const installed = window.matchMedia('(display-mode: standalone)').matches;

  async function save() {
    const updated = await saving.run(() => api.rename(name));
    if (updated) {
      setUser(updated);
      toast('Name saved');
    }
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
        <h2 className="block-title">Sign in on another device</h2>
        <p className="hint">
          Passkeys sync within Apple or Google devices on their own. To use a different kind of device, such as an Android phone alongside an
          iPhone, make a one-time link here and open it there.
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
