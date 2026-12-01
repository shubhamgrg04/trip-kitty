import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { TripDetail, User } from '../shared/types';
import { api } from './api';

// Signed-in user ---------------------------------------------------------------

interface Session {
  user: User | null;
  setUser: (user: User | null) => void;
}
const SessionContext = createContext<Session>({ user: null, setUser: () => {} });
export const SessionProvider = SessionContext.Provider;
export const useSession = () => useContext(SessionContext);

// Trips ------------------------------------------------------------------------
// Every change to a trip returns the whole fresh trip, which lands here. Keeping
// the last copy means moving between a trip and its expense form is instant.

const trips = new Map<string, TripDetail>();
const tripListeners = new Set<() => void>();

export function putTrip(trip: TripDetail) {
  trips.set(trip.id, trip);
  tripListeners.forEach((listener) => listener());
}

export function clearTrips() {
  trips.clear();
}

function subscribeTrips(listener: () => void) {
  tripListeners.add(listener);
  return () => tripListeners.delete(listener);
}

export function useTrip(id: string): { trip: TripDetail | undefined; error: string | null } {
  const trip = useSyncExternalStore(subscribeTrips, () => trips.get(id));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    setError(null);
    api
      .trip(id)
      .then((fresh) => current && putTrip(fresh))
      .catch((e: Error) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [id]);
  return { trip, error };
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
    timer.current = window.setTimeout(() => setMessage(null), 2600);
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
