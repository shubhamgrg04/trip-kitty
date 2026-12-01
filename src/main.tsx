import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/bricolage-grotesque/wdth.css';
import '@fontsource-variable/figtree';
import './styles.css';
import type { User } from '../shared/types';
import { api } from './api';
import { Account } from './pages/Account';
import { AddEmail } from './pages/AddEmail';
import { ExpenseForm } from './pages/ExpenseForm';
import { Join, LinkDevice } from './pages/Join';
import { Trip } from './pages/Trip';
import { NewTrip, Trips } from './pages/Trips';
import { Welcome } from './pages/Welcome';
import { match, navigate, usePath } from './router';
import { SessionProvider, ToastProvider } from './store';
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

  if (path === '/' || path === '') return <Trips />;
  if (path === '/account') return <Account />;
  if (path === '/trips/new') return <NewTrip />;
  if ((params = match('/trips/:id', path))) return <Trip id={params.id} />;
  if ((params = match('/trips/:id/add', path))) return <ExpenseForm tripId={params.id} />;
  if ((params = match('/trips/:id/expenses/:expenseId', path))) return <ExpenseForm tripId={params.id} expenseId={params.expenseId} />;

  return (
    <main className="screen">
      <div className="empty">
        <p className="empty-art" aria-hidden="true">
          🗺️
        </p>
        <h2>Nothing at this address</h2>
        <p>The link may be mistyped or out of date.</p>
        <Button variant="secondary" onClick={() => navigate('/', { replace: true })}>
          Go to your trips
        </Button>
      </div>
    </main>
  );
}

function App() {
  // undefined while we ask the server who is signed in.
  const [user, setUser] = useState<User | null | undefined>(undefined);
  useEffect(() => {
    api
      .me()
      .then(setUser)
      .catch(() => setUser(null));
  }, []);
  const session = useMemo(() => ({ user: user ?? null, setUser }), [user]);

  if (user === undefined) return <div className="splash" aria-label="Loading" />;
  return (
    <SessionProvider value={session}>
      <ToastProvider>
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
