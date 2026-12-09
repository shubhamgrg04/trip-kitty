import { StrictMode, useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/figtree';
import './styles.css';
import type { User } from '../shared/types';
import { api } from './api';
import { onRejectedChanges, setSessionHandlers, startLocal, stopLocal, syncSoon } from './data';
import { Account } from './pages/Account';
import { AddEmail } from './pages/AddEmail';
import { ExpenseForm } from './pages/ExpenseForm';
import { Join, LinkDevice } from './pages/Join';
import { Trip } from './pages/Trip';
import { Home, NewTrip } from './pages/Trips';
import { Welcome } from './pages/Welcome';
import { listenToServiceWorker, refreshPush } from './push';
import { match, navigate, usePath } from './router';
import { SessionProvider, ToastProvider, cacheUser, readCachedUser, useToast } from './store';
import { Kitty } from './components/Kitty';
import { Button } from './components/ui';

function Screen({ user }: { user: User | null }) {
  const path = usePath();
  let params: Record<string, string> | null;

  // Accounts made before email was required add one before anything else.
  if (user && !user.email) return <AddEmail />;

  // These two work whether or not you are signed in.
  if ((params = match('/join/:token', path))) return <Join token={params.token} />;
  if ((params = match('/link/:token', path))) return <LinkDevice token={params.token} />;

  if (!user) return <Welcome />;

  if (path === '/' || path === '') return <Home />;
  if (path === '/account') return <Account />;
  if (path === '/trips/new') return <NewTrip />;
  if ((params = match('/trips/:id', path))) return <Trip id={params.id} />;
  if ((params = match('/trips/:id/add', path))) return <ExpenseForm tripId={params.id} />;
  if ((params = match('/trips/:id/expenses/:expenseId', path))) return <ExpenseForm tripId={params.id} expenseId={params.expenseId} />;

  return (
    <main className="screen">
      <div className="empty">
        <Kitty hue="orange" mood="look" shape={2} className="empty-kitty" />
        <h2>Nothing at this address</h2>
        <p>The link may be mistyped or out of date.</p>
        <Button variant="secondary" onClick={() => navigate('/', { replace: true })}>
          Go to your trips
        </Button>
      </div>
    </main>
  );
}

/** Tells you when the server turned down a change made on this phone, and why. */
function RejectedChanges() {
  const toast = useToast();
  useEffect(
    () =>
      onRejectedChanges((messages) =>
        toast(messages.length === 1 ? messages[0] : `${messages.length} changes could not be saved. ${messages[0]}`),
      ),
    [toast],
  );
  return null;
}

/** Notifications: a tap opens the trip in the app already open, and the server is kept up to date with this device. */
function Notifications({ userId }: { userId: string | null }) {
  useEffect(() => listenToServiceWorker({ open: (path) => navigate(path), sync: () => syncSoon(0) }), []);
  useEffect(() => {
    if (userId) refreshPush().catch(() => {});
  }, [userId]);
  return null;
}

function App() {
  // With an account remembered on this device, open at once, online or not.
  // undefined: nothing remembered, so wait for the server.
  const [user, setUserState] = useState<User | null | undefined>(() => readCachedUser() ?? undefined);

  const setUser = useCallback((next: User | null) => {
    cacheUser(next);
    if (next) void startLocal(next);
    // Trips stay saved on the device. Signing out from Account is what erases them.
    else stopLocal();
    setUserState(next);
  }, []);

  useEffect(() => {
    setSessionHandlers({
      // The server no longer knows this session. Ask to sign in again; what was saved here waits.
      signedOut: () => setUser(null),
      userChanged: (next) => {
        cacheUser(next);
        setUserState(next);
      },
    });
    const cached = readCachedUser();
    if (cached) void startLocal(cached);
    api
      .me()
      .then(setUser)
      .catch(() => {
        // Offline: carry on with the account remembered here, if there is one.
        if (!cached) setUserState(null);
      });
  }, [setUser]);

  const session = useMemo(() => ({ user: user ?? null, setUser }), [user, setUser]);

  if (user === undefined) return <div className="splash" aria-label="Loading" />;
  return (
    <SessionProvider value={session}>
      <ToastProvider>
        <RejectedChanges />
        <Notifications userId={user?.id ?? null} />
        <Screen user={user} />
      </ToastProvider>
    </SessionProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
