import { useLayoutEffect, useState } from 'react';
import { CURRENCIES } from '../../shared/money';
import { TRIP_EMOJI } from '../../shared/types';
import { AppBar, TripDrawer } from '../components/Drawer';
import { CloseIcon } from '../components/Icons';
import { Kitty } from '../components/Kitty';
import { Avatar, Button, ErrorNote, TopBar, useAction } from '../components/ui';
import { changes, latestTrip } from '../data';
import { navigate } from '../router';
import { useLocal, useSession } from '../store';

/**
 * The first screen: the trip you had open last, or else the newest one on the go.
 * The others are a tap away in the drawer. With no trip on the go, a nudge to start one.
 */
export function Home() {
  const { ready, trips, status } = useLocal();
  const [drawer, setDrawer] = useState(false);
  const pick = ready ? latestTrip(trips) : undefined;

  const pickId = pick?.id;
  useLayoutEffect(() => {
    if (pickId) navigate(`/trips/${pickId}`, { replace: true });
  }, [pickId]);

  // A new device fetches its trips on the first sync; until then "no trips" would be wrong.
  const firstSync = status.lastSyncedAt === null && (status.state === 'idle' || status.state === 'syncing');
  if (!ready || pick || firstSync) {
    return (
      <main className="screen">
        <p className="loading">Opening your trips…</p>
      </main>
    );
  }

  const finished = [...trips.values()].some((t) => t.archived);
  return (
    <main className="screen has-dock">
      <AppBar title="Trip Kitty" onMenu={() => setDrawer(true)} />
      <div className="empty">
        <Kitty hue="blue" mood="up" shape={1} className="empty-kitty" />
        <h2>{finished ? 'No trips on the go' : 'No trips yet'}</h2>
        <p>Start one, add the people coming along, and log expenses as you go.</p>
        {status.lastSyncedAt === null && status.state === 'offline' && (
          <p>You’re offline, so trips from your other devices show up once you’re back online.</p>
        )}
      </div>
      <div className="dock">
        <Button onClick={() => navigate('/trips/new')}>Start a trip</Button>
      </div>
      <TripDrawer open={drawer} onClose={() => setDrawer(false)} />
    </main>
  );
}

export function NewTrip() {
  const { user } = useSession();
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState<string>(TRIP_EMOJI[0]);
  const [currency, setCurrency] = useState('INR');
  const [people, setPeople] = useState<string[]>([]);
  const [person, setPerson] = useState('');
  const { busy, error, run, setError } = useAction();
  // The trip lists you first, then everyone in the order added, so the kitties here match the ones on the trip.
  const roster = [{ id: '' }, ...people.map((p) => ({ id: p }))];

  function addPerson() {
    const clean = person.trim().replace(/\s+/g, ' ');
    if (clean === '') return;
    const taken = [user!.name, ...people].some((p) => p.toLowerCase() === clean.toLowerCase());
    if (taken) {
      setError(`${clean} is already on the list.`);
      return;
    }
    setError(null);
    setPeople([...people, clean]);
    setPerson('');
  }

  async function create() {
    // Count a name still sitting in the box, so nobody is lost by forgetting to tap Add.
    const pending = person.trim().replace(/\s+/g, ' ');
    const everyone = pending && !people.includes(pending) ? [...people, pending] : people;
    const tripId = await run(() => changes.createTrip({ name, emoji, currency, people: everyone }));
    if (tripId) navigate(`/trips/${tripId}`, { replace: true });
  }

  return (
    <main className="screen has-dock">
      <TopBar backTo="/" title="New trip" />
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <label className="field">
          <span>Trip name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Goa, December" maxLength={60} autoFocus required />
        </label>

        <fieldset className="field">
          <legend>Pick a stamp</legend>
          <div className="emoji-grid">
            {TRIP_EMOJI.map((option) => (
              <button
                key={option}
                type="button"
                className={`emoji-option ${option === emoji ? 'is-on' : ''}`}
                aria-pressed={option === emoji}
                onClick={() => setEmoji(option)}
              >
                {option}
              </button>
            ))}
          </div>
        </fieldset>

        <label className="field">
          <span>Currency</span>
          <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {CURRENCIES.map((c) => (
              <option key={c.code} value={c.code}>
                {c.code}, {c.label}
              </option>
            ))}
          </select>
        </label>

        <fieldset className="field">
          <legend>Who is coming</legend>
          <ul className="chip-list">
            <li className="chip is-fixed">
              <Avatar member={{ id: '', name: user!.name }} members={roster} size="sm" />
              {user!.name} (you)
            </li>
            {people.map((p) => (
              <li key={p} className="chip">
                <Avatar member={{ id: p, name: p }} members={roster} size="sm" />
                {p}
                <button type="button" aria-label={`Remove ${p}`} onClick={() => setPeople(people.filter((x) => x !== p))}>
                  <CloseIcon />
                </button>
              </li>
            ))}
          </ul>
          <div className="inline-add">
            <input
              value={person}
              onChange={(e) => setPerson(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addPerson();
                }
              }}
              placeholder="Add a name"
              aria-label="Add a person by name"
              maxLength={40}
              enterKeyHint="done"
            />
            <Button variant="secondary" onClick={addPerson} disabled={person.trim() === ''}>
              Add
            </Button>
          </div>
          <p className="hint">Names are enough for now. Everyone can join later with an invite link, or you can log expenses for them.</p>
        </fieldset>

        <ErrorNote>{error}</ErrorNote>
        <div className="dock">
          <Button type="submit" busy={busy} disabled={name.trim() === ''}>
            Create trip
          </Button>
        </div>
      </form>
    </main>
  );
}
