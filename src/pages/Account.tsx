import { useState, type ReactNode } from 'react';
import { api } from '../api';
import { EmailChange } from '../components/EmailCode';
import { DevicesIcon, HomeScreenIcon, KeyIcon, MailIcon, SignOutIcon } from '../components/Icons';
import { Avatar, Button, ErrorNote, Sheet, TopBar, meAsFirst, shareOrCopy, useAction } from '../components/ui';
import { eraseLocal, getSnapshot, syncNow } from '../data';
import { navigate } from '../router';
import { useSession, useToast } from '../store';

type Open = 'name' | 'email' | 'device' | 'install' | 'unsynced' | null;

/** One tappable line, like the rows on a trip: what it is, and its value or what it does. */
function Row({
  icon,
  title,
  sub,
  value,
  danger,
  disabled,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  sub?: string;
  value?: string | null;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <li>
      <button type="button" className="row" onClick={onClick} disabled={disabled}>
        {icon}
        <span className="row-main">
          <span className={`row-title ${danger ? 'tone-minus' : ''}`}>{title}</span>
          {sub && <span className="row-sub">{sub}</span>}
        </span>
        {value && <span className="row-value">{value}</span>}
      </button>
    </li>
  );
}

const badge = (icon: ReactNode, danger = false) => (
  <span className={`badge is-outline ${danger ? 'is-danger' : ''}`} aria-hidden="true">
    {icon}
  </span>
);

export function Account() {
  const { user, setUser } = useSession();
  const [open, setOpen] = useState<Open>(null);
  const passkey = useAction();
  const signingOut = useAction();
  const toast = useToast();
  const installed = window.matchMedia('(display-mode: standalone)').matches;
  const close = () => setOpen(null);

  async function savePasskey() {
    if (await passkey.run(() => api.register({ addToAccount: true }))) toast('Passkey saved on this phone');
  }

  /**
   * Signing out erases your trips from this device. Changes the server has not got yet
   * would go with them, so try to sync first, and ask before throwing any away.
   */
  async function signOut(discardUnsynced = false) {
    await signingOut.run(async () => {
      await syncNow();
      if (!discardUnsynced && getSnapshot().status.pending > 0) {
        setOpen('unsynced');
        return;
      }
      await api.signOut();
      await eraseLocal(user!.id);
      setUser(null);
      navigate('/', { replace: true });
    });
  }

  const unsynced = getSnapshot().status.pending;

  return (
    <main className="screen">
      <TopBar backTo="/" title="Account" />

      <section className="day">
        <h2 className="day-label">You</h2>
        <ul className="rows group">
          <Row
            icon={<Avatar member={{ id: user!.id, name: user!.name }} members={meAsFirst(user!.id)} mood="happy" />}
            title="Name"
            value={user!.name}
            onClick={() => setOpen('name')}
          />
          <Row icon={badge(<MailIcon />)} title="Email" value={user!.email} onClick={() => setOpen('email')} />
        </ul>
      </section>

      <section className="day">
        <h2 className="day-label">Signing in</h2>
        <ul className="rows group">
          <Row
            icon={badge(<KeyIcon />)}
            title="Save a passkey"
            sub="Face ID or fingerprint on this phone"
            disabled={passkey.busy}
            onClick={savePasskey}
          />
          <Row icon={badge(<DevicesIcon />)} title="Another device" sub="Sign in there with a one-time link" onClick={() => setOpen('device')} />
        </ul>
        <ErrorNote>{passkey.error}</ErrorNote>
      </section>

      <section className="day">
        <ul className="rows group">
          {!installed && <Row icon={badge(<HomeScreenIcon />)} title="Add to home screen" onClick={() => setOpen('install')} />}
          <Row icon={badge(<SignOutIcon />, true)} title="Sign out" danger disabled={signingOut.busy} onClick={() => signOut()} />
        </ul>
        <ErrorNote>{signingOut.error}</ErrorNote>
      </section>

      {open === 'name' && <NameSheet onClose={close} />}

      {open === 'email' && (
        <Sheet title="Email" onClose={close}>
          <p className="sheet-lead">Sign-in codes go to {user!.email}. To use another address, type it here and we’ll send a code to check it.</p>
          <EmailChange
            hasEmail
            onSaved={(updated) => {
              setUser(updated);
              close();
              toast('Email saved');
            }}
            onCancel={close}
          />
        </Sheet>
      )}

      {open === 'device' && <DeviceLinkSheet onClose={close} />}

      {open === 'install' && (
        <Sheet title="Add to home screen" onClose={close}>
          <p className="sheet-lead">
            On iPhone, open this page in Safari, tap Share, then “Add to Home Screen”. On Android, open the Chrome menu and tap “Add to Home
            screen” or “Install app”.
          </p>
        </Sheet>
      )}

      {open === 'unsynced' && (
        <Sheet title="Changes not synced yet" onClose={close}>
          <p className="sheet-lead">
            {unsynced === 1 ? 'One change' : `${unsynced} changes`} made on this phone {unsynced === 1 ? 'has' : 'have'} not reached the server.
            Signing out erases {unsynced === 1 ? 'it' : 'them'} along with your trips on this phone.
          </p>
          <ErrorNote>{signingOut.error}</ErrorNote>
          <Button variant="danger" busy={signingOut.busy} onClick={() => signOut(true)}>
            Sign out and lose {unsynced === 1 ? 'it' : 'them'}
          </Button>
          <Button variant="quiet" onClick={close}>
            Stay signed in
          </Button>
        </Sheet>
      )}
    </main>
  );
}

function NameSheet({ onClose }: { onClose: () => void }) {
  const { user, setUser } = useSession();
  const [name, setName] = useState(user!.name);
  const { busy, error, run } = useAction();
  const toast = useToast();

  async function save() {
    const updated = await run(() => api.rename(name));
    if (!updated) return;
    setUser(updated);
    toast('Name saved');
    onClose();
  }

  return (
    <Sheet title="Your name" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="field">
          <span>Your name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} required autoFocus />
        </label>
        <p className="hint">Used when you start or join a trip. To change how you show on one trip, use its People tab.</p>
        <ErrorNote>{error}</ErrorNote>
        <Button type="submit" busy={busy} disabled={name.trim() === '' || name.trim() === user!.name}>
          Save name
        </Button>
      </form>
    </Sheet>
  );
}

function DeviceLinkSheet({ onClose }: { onClose: () => void }) {
  const [link, setLink] = useState<{ url: string; minutes: number } | null>(null);
  const { busy, error, run } = useAction();
  const toast = useToast();

  async function create() {
    const created = await run(() => api.createDeviceLink());
    if (created) setLink(created);
  }

  async function share() {
    const result = await shareOrCopy({ title: 'Trip Kitty sign-in link', text: 'Open this on your other device to sign in to Trip Kitty.', url: link!.url });
    if (result === 'copied') toast('Link copied');
    if (result === 'failed') toast('Could not copy the link');
  }

  return (
    <Sheet title="Another device" onClose={onClose}>
      <p className="sheet-lead">
        Any phone or laptop can sign in with an email code. To put a passkey there instead, make a one-time link and open it on that device.
      </p>
      <ErrorNote>{error}</ErrorNote>
      {link ? (
        <>
          <p className="link-box">{link.url}</p>
          <p className="hint">Works once, for the next {link.minutes} minutes. Only open it on a device that is yours.</p>
          <Button onClick={share}>Share link</Button>
        </>
      ) : (
        <Button busy={busy} onClick={create}>
          Create one-time link
        </Button>
      )}
    </Sheet>
  );
}
