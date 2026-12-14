import { useEffect, useRef } from 'react';
import { computeBalances, totalSpent } from '../../shared/balance';
import { formatMoney } from '../../shared/money';
import type { TripDetail } from '../../shared/types';
import type { SyncStatus } from '../data';
import { myBalanceLine, tripLength } from '../format';
import { Link, navigate } from '../router';
import { useLocal, useSession } from '../store';
import { CloseIcon, MenuIcon } from './Icons';
import { hueFor } from './Kitty';
import { Avatar, Button, IconButton, meAsFirst } from './ui';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What the sync is up to, in a sentence. */
export function syncLine(status: SyncStatus): string {
  const waiting = plural(status.pending, 'change', 'changes');
  if (status.state === 'signed-out') return 'Signed out on this device. Sign in again to sync your changes.';
  if (status.state === 'offline') {
    return status.pending > 0 ? `Offline. ${waiting} saved on this phone will sync when you’re back online.` : 'Offline. Your trips are saved on this phone.';
  }
  if (status.state === 'error') return `Can’t reach the server just now. ${status.pending > 0 ? `${waiting} saved on this phone. ` : ''}Trying again soon.`;
  if (status.pending > 0) return `Syncing ${waiting}…`;
  return status.lastSyncedAt ? 'Everything is synced.' : 'Syncing your trips…';
}

/** The bar at the top of a trip: the menu that opens the drawer, and the trip's name. */
export function AppBar({ title, onMenu }: { title: string; onMenu: () => void }) {
  const { status } = useLocal();
  const waiting = status.pending > 0 || status.state === 'offline' || status.state === 'signed-out';
  return (
    <header className="appbar">
      <IconButton label={waiting ? `Your trips. ${syncLine(status)}` : 'Your trips'} className="menu-btn" onClick={onMenu}>
        <MenuIcon />
        {waiting && <span className="menu-dot" aria-hidden="true" />}
      </IconButton>
      <h1 className="appbar-title">{title}</h1>
    </header>
  );
}

function DrawerTrip({ trip, current, onGo }: { trip: TripDetail; current: boolean; onGo: () => void }) {
  const people = trip.members.filter((m) => !m.removed);
  const balance = computeBalances(
    people.map((m) => m.id),
    trip.expenses,
  ).get(trip.myMemberId);
  const line = myBalanceLine(balance ?? 0, trip.currency);
  // What the trip came to, how long it is or was, and how many went.
  const facts = [`${formatMoney(totalSpent(trip.expenses), trip.currency)} spent`, tripLength(trip), plural(people.length, 'person', 'people')].filter(Boolean);
  return (
    <li>
      <Link to={`/trips/${trip.id}`} replace className="drawer-trip" aria-current={current ? 'page' : undefined} onClick={onGo}>
        <span className={`drawer-stamp hue-${hueFor(trip.id)}`} aria-hidden="true">
          {trip.emoji}
        </span>
        <span className="drawer-trip-body">
          <span className="drawer-trip-name">{trip.name}</span>
          {!trip.archived && (
            <span className="drawer-trip-meta">
              <span className={`tone-${line.tone}`}>{line.text}</span>
            </span>
          )}
          <span className="drawer-trip-facts">{facts.join(' · ')}</span>
        </span>
      </Link>
    </li>
  );
}

/** Every trip, from the left edge: the one open, the others on the go, then the finished ones. */
export function TripDrawer({ open, onClose, currentId }: { open: boolean; onClose: () => void; currentId?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { user } = useSession();
  const { trips, status } = useLocal();

  useEffect(() => {
    const dialog = ref.current!;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  const all = [...trips.values()].sort((a, b) => b.createdAt - a.createdAt);
  const current = all.filter((t) => !t.archived);
  const finished = all.filter((t) => t.archived);

  return (
    <dialog
      ref={ref}
      className="drawer"
      aria-label="Your trips"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => event.target === ref.current && onClose()}
    >
      <div className="drawer-body">
        <div className="drawer-head">
          <h2>Your trips</h2>
          <IconButton label="Close" className="is-ink" onClick={onClose}>
            <CloseIcon />
          </IconButton>
        </div>

        <Button
          onClick={() => {
            onClose();
            navigate('/trips/new');
          }}
        >
          Start a trip
        </Button>

        {current.length > 0 && (
          <ul className="drawer-list">
            {current.map((trip) => (
              <DrawerTrip key={trip.id} trip={trip} current={trip.id === currentId} onGo={onClose} />
            ))}
          </ul>
        )}

        {finished.length > 0 && (
          <section>
            <h3 className="drawer-section">Finished</h3>
            <ul className="drawer-list is-finished">
              {finished.map((trip) => (
                <DrawerTrip key={trip.id} trip={trip} current={trip.id === currentId} onGo={onClose} />
              ))}
            </ul>
          </section>
        )}

        <div className="drawer-foot">
          <p className={`sync-line is-${status.pending > 0 || status.state !== 'idle' ? 'waiting' : 'done'}`} role="status">
            {syncLine(status)}
          </p>
          {user && (
            <Link to="/account" className="account-row" onClick={onClose}>
              <Avatar member={{ id: user.id, name: user.name }} members={meAsFirst(user.id)} size="sm" />
              <span>{user.name}</span>
              <span className="account-row-hint">Account</span>
            </Link>
          )}
        </div>
      </div>
    </dialog>
  );
}
