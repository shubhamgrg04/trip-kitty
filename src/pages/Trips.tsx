import { useEffect, useState } from 'react';
import { formatMoney, CURRENCIES } from '../../shared/money';
import { TRIP_EMOJI, type TripSummary } from '../../shared/types';
import { api } from '../api';
import { Avatar, Button, ErrorNote, TopBar, useAction } from '../components/ui';
import { myBalanceLine } from '../format';
import { Link, navigate } from '../router';
import { putTrip, useSession } from '../store';

function TripStub({ trip }: { trip: TripSummary }) {
  const balance = myBalanceLine(trip.myBalanceMinor, trip.currency);
  return (
    <li>
      <Link to={`/trips/${trip.id}`} className="stub">
        <span className="stub-emoji" aria-hidden="true">
          {trip.emoji}
        </span>
        <span className="stub-body">
          <span className="stub-name">{trip.name}</span>
          <span className="stub-meta">
            {trip.memberCount === 1 ? 'Just you' : `${trip.memberCount} people`}, {formatMoney(trip.totalMinor, trip.currency)} spent
          </span>
          <span className={`stub-balance tone-${balance.tone}`}>{balance.text}</span>
        </span>
      </Link>
    </li>
  );
}

export function Trips() {
  const { user } = useSession();
  const [trips, setTrips] = useState<TripSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .trips()
      .then(setTrips)
      .catch((e: Error) => setError(e.message));
  }, []);

  const current = trips?.filter((t) => !t.archived) ?? [];
  const finished = trips?.filter((t) => t.archived) ?? [];

  return (
    <main className="screen has-dock">
      <header className="home-head">
        <h1>Your trips</h1>
        <Link to="/account" className="avatar-link" aria-label="Your account">
          <Avatar member={{ id: user!.id, name: user!.name }} />
        </Link>
      </header>

      <ErrorNote>{error}</ErrorNote>
      {trips === null && !error && <p className="loading">Loading your trips…</p>}

      {trips !== null && trips.length === 0 && (
        <div className="empty">
          <p className="empty-art" aria-hidden="true">
            🧳
          </p>
          <h2>No trips yet</h2>
          <p>Start one, add the people coming along, and log expenses as you go.</p>
        </div>
      )}

      {current.length > 0 && <ul className="stub-list">{current.map((trip) => <TripStub key={trip.id} trip={trip} />)}</ul>}

      {finished.length > 0 && (
        <>
          <h2 className="section-title">Finished</h2>
          <ul className="stub-list is-finished">{finished.map((trip) => <TripStub key={trip.id} trip={trip} />)}</ul>
        </>
      )}

      <div className="dock">
        <Button onClick={() => navigate('/trips/new')}>Start a trip</Button>
      </div>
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
    const trip = await run(() => api.createTrip({ name, emoji, currency, people: everyone }));
    if (trip) {
      putTrip(trip);
      navigate(`/trips/${trip.id}`, { replace: true });
    }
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
            <li className="chip is-fixed">{user!.name} (you)</li>
            {people.map((p) => (
              <li key={p} className="chip">
                {p}
                <button type="button" aria-label={`Remove ${p}`} onClick={() => setPeople(people.filter((x) => x !== p))}>
                  ×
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
