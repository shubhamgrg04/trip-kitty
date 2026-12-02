import { createContext, useCallback, useContext, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { TripDetail, User } from '../shared/types';
import { getSnapshot, subscribe, type LocalSnapshot } from './data';

// Signed-in user ---------------------------------------------------------------
// The account is remembered on the device too, so the app opens with your trips
// when there is no connection.

interface Session {
  user: User | null;
  setUser: (user: User | null) => void;
}
const SessionContext = createContext<Session>({ user: null, setUser: () => {} });
export const SessionProvider = SessionContext.Provider;
export const useSession = () => useContext(SessionContext);

const USER_KEY = 'trip-kitty:user';

export function readCachedUser(): User | null {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as User) : null;
  } catch {
    return null;
  }
}

export function cacheUser(user: User | null) {
  try {
    if (user) localStorage.setItem(USER_KEY, JSON.stringify(user));
    else localStorage.removeItem(USER_KEY);
  } catch {
    // Storage blocked: the app asks the server each time instead.
  }
}

// Trips on this device ------------------------------------------------------------

export function useLocal(): LocalSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** One trip from the phone's copy. `missing` once the phone has synced and still has no such trip. */
export function useTrip(id: string): { trip: TripDetail | undefined; missing: boolean } {
  const { ready, trips, status } = useLocal();
  const trip = trips.get(id);
  const settled = ready && status.lastSyncedAt !== null && status.state !== 'syncing';
  return { trip, missing: !trip && (settled || (ready && status.state === 'offline')) };
}

// Toasts -------------------------------------------------------------------------

const ToastContext = createContext<(message: string) => void>(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<number>(undefined);
  const show = useCallback((text: string) => {
    setMessage(text);
    window.clearTimeout(timer.current);
    // Longer messages stay up longer.
    timer.current = window.setTimeout(() => setMessage(null), Math.max(2600, text.length * 55));
  }, []);
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="toast-region" role="status" aria-live="polite">
        {message && <div className="toast">{message}</div>}
      </div>
    </ToastContext.Provider>
  );
}
