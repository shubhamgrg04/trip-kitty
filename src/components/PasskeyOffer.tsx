import { useState } from 'react';
import { api } from '../api';
import { useSession, useToast } from '../store';
import { Button, ErrorNote, Sheet, useAction } from './ui';

// Getting in only takes an email code. Once someone is in, they are offered a
// passkey once on that device, so next time is Face ID or a fingerprint instead
// of waiting for an email. "Not now" is fine: Account offers it again any time.

const key = (userId: string) => `trip-kitty:offer-passkey:${userId}`;
const canMakePasskeys = () => typeof window !== 'undefined' && 'PublicKeyCredential' in window;

/** Ask once, on this device, after signing in with an email code. */
export function offerPasskeySoon(userId: string) {
  try {
    if (canMakePasskeys()) localStorage.setItem(key(userId), '1');
  } catch {
    // Storage blocked: nothing is offered, which is fine.
  }
}

function pending(userId: string) {
  try {
    return localStorage.getItem(key(userId)) === '1';
  } catch {
    return false;
  }
}

export function PasskeyOffer() {
  const { user } = useSession();
  const [open, setOpen] = useState(() => Boolean(user && pending(user.id)));
  const { busy, error, run } = useAction();
  const toast = useToast();

  function close() {
    try {
      if (user) localStorage.removeItem(key(user.id));
    } catch {
      // Storage blocked.
    }
    setOpen(false);
  }

  async function save() {
    if (await run(() => api.register({ addToAccount: true }))) {
      toast('Passkey saved on this phone');
      close();
    }
  }

  if (!open || !user) return null;
  return (
    <Sheet title="Sign in faster next time" onClose={close}>
      <p className="sheet-lead">Save a passkey and next time it’s Face ID, your fingerprint or screen lock. No code to wait for.</p>
      <ErrorNote>{error}</ErrorNote>
      <Button busy={busy} onClick={save}>
        Save a passkey
      </Button>
      <Button variant="quiet" onClick={close}>
        Not now
      </Button>
    </Sheet>
  );
}
