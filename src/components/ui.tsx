import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import type { Member } from '../../shared/types';
import { PasskeyCancelled } from '../api';
import { goBack } from '../router';
import { BackIcon, CloseIcon } from './Icons';
import { HUES, Kitty, type Mood } from './Kitty';

export function Button({
  variant = 'primary',
  busy,
  children,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'quiet' | 'danger'; busy?: boolean }) {
  return (
    <button type="button" className={`btn btn-${variant} ${className}`} disabled={busy || rest.disabled} aria-busy={busy} {...rest}>
      {children}
    </button>
  );
}

/** A round button that holds only an icon, so it must be given a label. */
export function IconButton({ label, children, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" className={`icon-btn ${className}`} aria-label={label} {...rest}>
      {children}
    </button>
  );
}

/** Top bar with a back arrow and an optional action on the right. */
export function TopBar({ backTo, title, action }: { backTo?: string; title?: string; action?: ReactNode }) {
  return (
    <header className="topbar">
      {backTo !== undefined ? (
        <IconButton label="Back" onClick={() => goBack(backTo)}>
          <BackIcon />
        </IconButton>
      ) : (
        <span />
      )}
      {title ? <h1 className="topbar-title">{title}</h1> : <span />}
      <span className="topbar-action">{action}</span>
    </header>
  );
}

/** You, as you appear first on the trips you start. */
export const meAsFirst = (id: string) => [{ id }];

/**
 * A person as a kitty, in a colour and shape that stay the same for them across the trip.
 * The name always sits next to it, so it is hidden from screen readers.
 */
export function Avatar({
  member,
  members,
  size = 'md',
  mood = 'look',
}: {
  member: Pick<Member, 'id' | 'name'>;
  members?: Pick<Member, 'id'>[];
  size?: 'sm' | 'md' | 'lg';
  mood?: Mood;
}) {
  const index = members ? Math.max(0, members.findIndex((m) => m.id === member.id)) : [...member.name].reduce((sum, c) => sum + c.charCodeAt(0), 0);
  return <Kitty hue={HUES[index % HUES.length]} shape={index % 3} mood={mood} className={`avatar avatar-${size}`} />;
}

/** The app's name with its kitty, for screens without a back button. */
export function Brand() {
  return (
    <p className="brand">
      <Kitty hue="pink" mood="look" />
      Trip Kitty
    </p>
  );
}

/** Bottom sheet for a short task that belongs to the screen behind it. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => event.target === ref.current && onClose()}
    >
      <div className="sheet-body">
        <div className="sheet-head">
          <h2>{title}</h2>
          <IconButton label="Close" className="is-ink" onClick={onClose}>
            <CloseIcon />
          </IconButton>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <p className="error-note" role="alert">
      {children}
    </p>
  );
}

/** Run an async action with a busy flag and a place to show what went wrong. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run<T>(action: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setError(null);
    try {
      return await action();
    } catch (e) {
      // A dismissed passkey prompt is not an error worth showing.
      if (!(e instanceof PasskeyCancelled)) setError((e as Error).message);
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run, setError };
}

/** Share through the phone's share sheet when there is one; otherwise copy. Returns what happened. */
export async function shareOrCopy(data: { title: string; text: string; url: string }): Promise<'shared' | 'copied' | 'failed'> {
  if (navigator.share) {
    try {
      await navigator.share(data);
      return 'shared';
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'shared';
    }
  }
  try {
    await navigator.clipboard.writeText(data.url);
    return 'copied';
  } catch {
    return 'failed';
  }
}
