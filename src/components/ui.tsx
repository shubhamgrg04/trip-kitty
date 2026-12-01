import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import type { Member } from '../../shared/types';
import { PasskeyCancelled } from '../api';
import { goBack } from '../router';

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

/** Top bar with a back arrow and an optional action on the right. */
export function TopBar({ backTo, title, action }: { backTo?: string; title?: string; action?: ReactNode }) {
  return (
    <header className="topbar">
      {backTo !== undefined ? (
        <button type="button" className="icon-btn" aria-label="Back" onClick={() => goBack(backTo)}>
          <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
            <path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      ) : (
        <span />
      )}
      {title ? <h1 className="topbar-title">{title}</h1> : <span />}
      <span className="topbar-action">{action}</span>
    </header>
  );
}

const AVATAR_HUES = ['marigold', 'lagoon', 'rose', 'sky', 'leaf', 'grape', 'coral', 'slate'];

/** A person's initial on a colour that stays the same for them across the trip. */
export function Avatar({ member, members, size = 'md' }: { member: Pick<Member, 'id' | 'name'>; members?: Pick<Member, 'id'>[]; size?: 'sm' | 'md' }) {
  const index = members ? Math.max(0, members.findIndex((m) => m.id === member.id)) : member.name.charCodeAt(0);
  return (
    <span className={`avatar avatar-${size} hue-${AVATAR_HUES[index % AVATAR_HUES.length]}`} aria-hidden="true">
      {[...member.name][0]?.toUpperCase()}
    </span>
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
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
            </svg>
          </button>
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
