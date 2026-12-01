import { useMemo, useState } from 'react';
import { computeBalances, simplifyDebts, spendByCategory, totalSpent, type Transfer } from '../../shared/balance';
import { currencySymbol, formatMoney, parseAmount, toInputString } from '../../shared/money';
import { CATEGORIES, TRIP_EMOJI, type Expense, type Member, type TripDetail } from '../../shared/types';
import { api } from '../api';
import { Ticket } from '../components/Ticket';
import { Avatar, Button, ErrorNote, Sheet, TopBar, shareOrCopy, useAction } from '../components/ui';
import { dateLabel, today } from '../format';
import { Link, navigate, useSearch } from '../router';
import { putTrip, useToast, useTrip } from '../store';

const TABS = [
  { id: 'expenses', label: 'Expenses' },
  { id: 'balances', label: 'Balances' },
  { id: 'people', label: 'People' },
] as const;
type TabId = (typeof TABS)[number]['id'];

const categoryEmoji = (id: string) => CATEGORIES.find((c) => c.id === id)?.emoji ?? '🧾';

export function Trip({ id }: { id: string }) {
  const { trip, error } = useTrip(id);
  const search = useSearch();
  const tab = (TABS.find((t) => t.id === search.get('tab'))?.id ?? 'expenses') as TabId;

  const balances = useMemo(
    () => (trip ? computeBalances(trip.members.map((m) => m.id), trip.expenses) : new Map<string, number>()),
    [trip],
  );

  if (!trip) {
    return (
      <main className="screen">
        <TopBar backTo="/" />
        {error ? <ErrorNote>{error}</ErrorNote> : <p className="loading">Loading the trip…</p>}
      </main>
    );
  }

  const mine = balances.get(trip.myMemberId) ?? 0;
  const nameOf = (memberId: string) => trip.members.find((m) => m.id === memberId)?.name ?? 'Someone';

  return (
    <main className="screen has-dock">
      <TopBar backTo="/" />
      <Ticket
        top={
          <div className="ticket-heading">
            <span className="ticket-emoji" aria-hidden="true">
              {trip.emoji}
            </span>
            <div>
              <h1 className="ticket-name">{trip.name}</h1>
              <p className="ticket-sub">
                {trip.members.length === 1 ? 'Just you so far' : `${trip.members.length} people`}
                {trip.archived && ', finished'}
              </p>
            </div>
          </div>
        }
        bottom={
          <dl className="ticket-figures">
            <div>
              <dt>Total spent</dt>
              <dd>{formatMoney(totalSpent(trip.expenses), trip.currency)}</dd>
            </div>
            <div>
              <dt>{mine > 0 ? 'You get back' : mine < 0 ? 'You owe' : 'Your balance'}</dt>
              <dd>{mine === 0 ? 'Settled' : formatMoney(Math.abs(mine), trip.currency)}</dd>
            </div>
          </dl>
        }
      />

      <div className="tabs" role="tablist" aria-label="Trip sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls="tab-panel"
            className="tab"
            onClick={() => navigate(`/trips/${id}?tab=${t.id}`, { replace: true })}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div id="tab-panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {tab === 'expenses' && <ExpensesTab trip={trip} nameOf={nameOf} />}
        {tab === 'balances' && <BalancesTab trip={trip} balances={balances} nameOf={nameOf} />}
        {tab === 'people' && <PeopleTab trip={trip} />}
      </div>

      <div className="dock">
        <Button onClick={() => navigate(`/trips/${id}/add`)}>Add expense</Button>
      </div>
    </main>
  );
}

// Expenses -----------------------------------------------------------------------

/** What an expense did to the signed-in person's balance. */
function myEffect(expense: Expense, me: string, currency: string): { text: string; tone: 'plus' | 'minus' | 'even' } {
  const share = expense.shares.find((s) => s.memberId === me)?.amountMinor ?? 0;
  const net = (expense.paidBy === me ? expense.amountMinor : 0) - share;
  if (net > 0) return { text: `you lent ${formatMoney(net, currency)}`, tone: 'plus' };
  if (net < 0) return { text: `you owe ${formatMoney(-net, currency)}`, tone: 'minus' };
  return { text: share > 0 ? 'all yours' : 'not you', tone: 'even' };
}

function ExpensesTab({ trip, nameOf }: { trip: TripDetail; nameOf: (id: string) => string }) {
  const [payment, setPayment] = useState<Expense | null>(null);
  const toast = useToast();
  const { busy, error, run } = useAction();
  const me = trip.myMemberId;
  const who = (memberId: string) => (memberId === me ? 'You' : nameOf(memberId));

  if (trip.expenses.length === 0) {
    return (
      <div className="empty">
        <p className="empty-art" aria-hidden="true">
          🧾
        </p>
        <h2>Nothing logged yet</h2>
        <p>Add the first expense: what it was, who paid, and who shared it.</p>
      </div>
    );
  }

  const days: { date: string; items: Expense[] }[] = [];
  for (const expense of trip.expenses) {
    const last = days[days.length - 1];
    if (last?.date === expense.spentOn) last.items.push(expense);
    else days.push({ date: expense.spentOn, items: [expense] });
  }

  async function deletePayment() {
    const fresh = await run(() => api.deleteExpense(trip.id, payment!.id));
    if (fresh) {
      putTrip(fresh);
      setPayment(null);
      toast('Payment deleted');
    }
  }

  return (
    <>
      {days.map((day) => (
        <section key={day.date} className="day">
          <h2 className="day-label">{dateLabel(day.date)}</h2>
          <ul className="rows">
            {day.items.map((expense) => {
              if (expense.kind === 'settlement') {
                const to = expense.shares[0]?.memberId ?? '';
                return (
                  <li key={expense.id}>
                    <button type="button" className="row" onClick={() => setPayment(expense)}>
                      <span className="row-icon is-payment" aria-hidden="true">
                        💸
                      </span>
                      <span className="row-main">
                        <span className="row-title">
                          {who(expense.paidBy)} paid {to === me ? 'you' : nameOf(to)} back
                        </span>
                        <span className="row-sub">Settle-up payment</span>
                      </span>
                      <span className="row-side">
                        <span className="row-amount">{formatMoney(expense.amountMinor, trip.currency)}</span>
                      </span>
                    </button>
                  </li>
                );
              }
              const effect = myEffect(expense, me, trip.currency);
              return (
                <li key={expense.id}>
                  <Link to={`/trips/${trip.id}/expenses/${expense.id}`} className="row">
                    <span className="row-icon" aria-hidden="true">
                      {categoryEmoji(expense.category)}
                    </span>
                    <span className="row-main">
                      <span className="row-title">{expense.description}</span>
                      <span className="row-sub">
                        {who(expense.paidBy)} paid {formatMoney(expense.amountMinor, trip.currency)}
                      </span>
                    </span>
                    <span className="row-side">
                      <span className={`row-effect tone-${effect.tone}`}>{effect.text}</span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {payment && (
        <Sheet title="Settle-up payment" onClose={() => setPayment(null)}>
          <p className="sheet-lead">
            {who(payment.paidBy)} paid {nameOf(payment.shares[0]?.memberId ?? '')} {formatMoney(payment.amountMinor, trip.currency)} on{' '}
            {dateLabel(payment.spentOn).toLowerCase()}.
          </p>
          <ErrorNote>{error}</ErrorNote>
          <Button variant="danger" busy={busy} onClick={deletePayment}>
            Delete payment
          </Button>
        </Sheet>
      )}
    </>
  );
}

// Balances -----------------------------------------------------------------------

function BalancesTab({ trip, balances, nameOf }: { trip: TripDetail; balances: Map<string, number>; nameOf: (id: string) => string }) {
  const [paying, setPaying] = useState<Transfer | null>(null);
  const transfers = useMemo(() => simplifyDebts(balances), [balances]);
  const categories = useMemo(() => spendByCategory(trip.expenses), [trip.expenses]);
  const me = trip.myMemberId;
  const who = (memberId: string) => (memberId === me ? 'You' : nameOf(memberId));
  const largest = categories[0]?.amountMinor ?? 0;

  if (trip.expenses.length === 0) {
    return (
      <div className="empty">
        <p className="empty-art" aria-hidden="true">
          ⚖️
        </p>
        <h2>No balances yet</h2>
        <p>Once there are expenses, this shows who owes whom and the quickest way to settle.</p>
      </div>
    );
  }

  return (
    <>
      <section className="block">
        <h2 className="block-title">Settle up</h2>
        {transfers.length === 0 ? (
          <p className="all-square">Everyone is settled up. Nobody owes anything.</p>
        ) : (
          <ul className="rows">
            {transfers.map((t) => (
              <li key={`${t.from}-${t.to}`} className="row is-static">
                <span className="row-main">
                  <span className="row-title">
                    {who(t.from)} {t.from === me ? 'pay' : 'pays'} {t.to === me ? 'you' : nameOf(t.to)}
                  </span>
                  <span className="row-amount">{formatMoney(t.amountMinor, trip.currency)}</span>
                </span>
                <Button variant="secondary" className="btn-small" onClick={() => setPaying(t)}>
                  Mark as paid
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="block">
        <h2 className="block-title">Where everyone stands</h2>
        <ul className="rows">
          {trip.members.map((member) => {
            const balance = balances.get(member.id) ?? 0;
            return (
              <li key={member.id} className="row is-static">
                <Avatar member={member} members={trip.members} />
                <span className="row-main">
                  <span className="row-title">
                    {member.name}
                    {member.id === me && <span className="you-tag"> (you)</span>}
                  </span>
                </span>
                <span className={`row-effect tone-${balance > 0 ? 'plus' : balance < 0 ? 'minus' : 'even'}`}>
                  {balance > 0
                    ? `gets back ${formatMoney(balance, trip.currency)}`
                    : balance < 0
                      ? `owes ${formatMoney(-balance, trip.currency)}`
                      : 'settled'}
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      {categories.length > 0 && (
        <section className="block">
          <h2 className="block-title">Where the money went</h2>
          <ul className="bars">
            {categories.map((c) => {
              const category = CATEGORIES.find((x) => x.id === c.category);
              return (
                <li key={c.category}>
                  <span className="bar-label">
                    <span aria-hidden="true">{category?.emoji}</span> {category?.label ?? 'Other'}
                  </span>
                  <span className="bar-amount">{formatMoney(c.amountMinor, trip.currency)}</span>
                  <span className="bar-track" aria-hidden="true">
                    <span className="bar-fill" style={{ width: `${Math.max(4, (c.amountMinor / largest) * 100)}%` }} />
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {paying && <PaymentSheet trip={trip} transfer={paying} nameOf={nameOf} onClose={() => setPaying(null)} />}
    </>
  );
}

function PaymentSheet({
  trip,
  transfer,
  nameOf,
  onClose,
}: {
  trip: TripDetail;
  transfer: Transfer;
  nameOf: (id: string) => string;
  onClose: () => void;
}) {
  const [amount, setAmount] = useState(toInputString(transfer.amountMinor, trip.currency));
  const { busy, error, run, setError } = useAction();
  const toast = useToast();

  async function record() {
    const amountMinor = parseAmount(amount, trip.currency);
    if (!amountMinor) {
      setError('Enter the amount that was paid.');
      return;
    }
    const fresh = await run(() => api.settle(trip.id, { from: transfer.from, to: transfer.to, amountMinor, spentOn: today() }));
    if (fresh) {
      putTrip(fresh);
      toast('Payment recorded');
      onClose();
    }
  }

  return (
    <Sheet title="Record a payment" onClose={onClose}>
      <p className="sheet-lead">
        {nameOf(transfer.from)} paid {nameOf(transfer.to)} outside the app, in cash or by transfer. Recording it here clears the balance.
      </p>
      <label className="field">
        <span>Amount paid</span>
        <span className="money-input">
          <span aria-hidden="true">{currencySymbol(trip.currency)}</span>
          <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" aria-label="Amount paid" />
        </span>
      </label>
      <ErrorNote>{error}</ErrorNote>
      <Button busy={busy} onClick={record}>
        Record payment
      </Button>
    </Sheet>
  );
}

// People -------------------------------------------------------------------------

function PeopleTab({ trip }: { trip: TripDetail }) {
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<Member | null>(null);
  const [settings, setSettings] = useState(false);
  const { busy, error, run } = useAction();
  const toast = useToast();
  const waiting = trip.members.filter((m) => !m.joined).length;

  async function invite() {
    const result = await shareOrCopy({
      title: `Join ${trip.name} on Trip Kitty`,
      text: `Join “${trip.name}” on Trip Kitty so we can split expenses.`,
      url: `${location.origin}/join/${trip.inviteToken}`,
    });
    if (result === 'copied') toast('Invite link copied');
    if (result === 'failed') toast('Could not copy the link');
  }

  async function add() {
    const fresh = await run(() => api.addMember(trip.id, name));
    if (fresh) {
      putTrip(fresh);
      setName('');
    }
  }

  return (
    <>
      <section className="invite">
        <div>
          <h2>Invite the group</h2>
          <p>
            {waiting === 0
              ? 'Anyone with the link can join this trip and add expenses.'
              : `${waiting} ${waiting === 1 ? 'person has' : 'people have'} not joined yet. Send the link so they can add expenses too.`}
          </p>
        </div>
        <Button onClick={invite}>Share invite link</Button>
      </section>

      <section className="block">
        <h2 className="block-title">On this trip</h2>
        <ul className="rows">
          {trip.members.map((member) => (
            <li key={member.id}>
              <button type="button" className="row" onClick={() => setEditing(member)}>
                <Avatar member={member} members={trip.members} />
                <span className="row-main">
                  <span className="row-title">
                    {member.name}
                    {member.id === trip.myMemberId && <span className="you-tag"> (you)</span>}
                  </span>
                  <span className="row-sub">{member.joined ? 'Joined' : 'Not joined yet'}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        <form
          className="inline-add"
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Add a name" aria-label="Add a person by name" maxLength={40} />
          <Button type="submit" variant="secondary" busy={busy} disabled={name.trim() === ''}>
            Add
          </Button>
        </form>
        <ErrorNote>{error}</ErrorNote>
      </section>

      <section className="block">
        <Button variant="quiet" onClick={() => setSettings(true)}>
          Trip settings
        </Button>
      </section>

      {editing && <MemberSheet trip={trip} member={editing} onClose={() => setEditing(null)} />}
      {settings && <SettingsSheet trip={trip} onClose={() => setSettings(false)} />}
    </>
  );
}

function MemberSheet({ trip, member, onClose }: { trip: TripDetail; member: Member; onClose: () => void }) {
  const [name, setName] = useState(member.name);
  const { busy, error, run } = useAction();
  const toast = useToast();
  const isMe = member.id === trip.myMemberId;

  async function apply(action: () => Promise<TripDetail>, done: string) {
    const fresh = await run(action);
    if (fresh) {
      putTrip(fresh);
      toast(done);
      onClose();
    }
  }

  return (
    <Sheet title={isMe ? 'You on this trip' : member.name} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void apply(() => api.renameMember(trip.id, member.id, name), 'Name saved');
        }}
      >
        <label className="field">
          <span>Name on this trip</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} required />
        </label>
        <ErrorNote>{error}</ErrorNote>
        <Button type="submit" busy={busy} disabled={name.trim() === '' || name.trim() === member.name}>
          Save name
        </Button>
      </form>
      {!isMe && member.joined && (
        <div className="sheet-extra">
          <p className="hint">
            If {member.name} lost access to their account, unlink it. They can then make a new account, open the invite link and pick themselves
            again. Their expenses stay.
          </p>
          <Button variant="secondary" busy={busy} onClick={() => apply(() => api.unlinkMember(trip.id, member.id), 'Account unlinked')}>
            Unlink account
          </Button>
        </div>
      )}
      {!isMe && (
        <div className="sheet-extra">
          <Button variant="danger" busy={busy} onClick={() => apply(() => api.removeMember(trip.id, member.id), `${member.name} removed`)}>
            Remove from trip
          </Button>
        </div>
      )}
    </Sheet>
  );
}

function SettingsSheet({ trip, onClose }: { trip: TripDetail; onClose: () => void }) {
  const [name, setName] = useState(trip.name);
  const [emoji, setEmoji] = useState(trip.emoji);
  const { busy, error, run } = useAction();
  const toast = useToast();

  async function apply(input: Parameters<typeof api.updateTrip>[1], done: string) {
    const fresh = await run(() => api.updateTrip(trip.id, input));
    if (fresh) {
      putTrip(fresh);
      toast(done);
      onClose();
    }
  }

  return (
    <Sheet title="Trip settings" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void apply({ name, emoji }, 'Trip saved');
        }}
      >
        <label className="field">
          <span>Trip name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />
        </label>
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
        <ErrorNote>{error}</ErrorNote>
        <Button type="submit" busy={busy} disabled={name.trim() === ''}>
          Save trip
        </Button>
      </form>
      <div className="sheet-extra">
        <p className="hint">
          {trip.archived
            ? 'This trip is in your finished list. Reopen it to move it back to the top.'
            : 'Finished trips move to the bottom of your list. Nothing is deleted, and you can reopen a trip any time.'}
        </p>
        <Button
          variant="secondary"
          busy={busy}
          onClick={() => apply({ archived: !trip.archived }, trip.archived ? 'Trip reopened' : 'Trip marked as finished')}
        >
          {trip.archived ? 'Reopen trip' : 'Mark trip as finished'}
        </Button>
      </div>
    </Sheet>
  );
}
