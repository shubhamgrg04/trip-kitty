import { useEffect, useMemo, useRef, useState } from 'react';
import { computeBalances, simplifyDebts, spendByCategory, totalSpent, type Transfer } from '../../shared/balance';
import { currencySymbol, formatMoney, parseAmount, toInputString } from '../../shared/money';
import { CATEGORIES, TRIP_EMOJI, type CategoryId, type Expense, type Member, type TripDetail } from '../../shared/types';
import { AppBar, TripDrawer } from '../components/Drawer';
import { CategoryBadge, LinkIcon, PaymentIcon, SettingsIcon } from '../components/Icons';
import { Kitty, type Mood } from '../components/Kitty';
import { Avatar, Button, ErrorNote, Sheet, shareOrCopy, useAction } from '../components/ui';
import { changes, rememberTrip } from '../data';
import { dateLabel, today } from '../format';
import { Link, navigate, useSearch } from '../router';
import { useLocal, useToast, useTrip } from '../store';
import { useSwipe } from '../swipe';

const TABS = [
  { id: 'expenses', label: 'Expenses' },
  { id: 'balances', label: 'Balances' },
  { id: 'people', label: 'People' },
] as const;
type TabId = (typeof TABS)[number]['id'];

/** How the kitty on a card looks at a balance: pleased to be paid back, sideways at a debt, eyes closed when it's square. */
const moodFor = (balance: number): Mood => (balance > 0 ? 'happy' : balance < 0 ? 'look' : 'sleepy');

/** People still on the trip. Those taken off stay in trip.members so old payments keep a name. */
const onTrip = (trip: TripDetail) => trip.members.filter((m) => !m.removed);

export function Trip({ id }: { id: string }) {
  const { trip, missing } = useTrip(id);
  const search = useSearch();
  const [drawer, setDrawer] = useState(false);
  const tab = (TABS.find((t) => t.id === search.get('tab'))?.id ?? 'expenses') as TabId;
  const index = TABS.findIndex((t) => t.id === tab);
  /** Which side the new tab's content slides in from. */
  const [enter, setEnter] = useState<'next' | 'previous' | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const tabButtons = useRef<(HTMLButtonElement | null)[]>([]);

  function go(to: number) {
    const next = TABS[to];
    if (!next || to === index) return;
    setEnter(to > index ? 'next' : 'previous');
    navigate(`/trips/${id}?tab=${next.id}`, { replace: true });
  }

  // Swipe left for the next tab, right for the one before. The content follows the
  // finger, and holds back at the first and last tab where there is nowhere to go.
  const swipe = useSwipe({
    onSwipe: (direction) => go(index + direction),
    onDrag: (dx) => {
      const el = panel.current;
      if (!el) return;
      const nowhere = (dx > 0 && index === 0) || (dx < 0 && index === TABS.length - 1);
      el.style.transform = dx ? `translateX(${dx * (nowhere ? 0.12 : 0.35)}px)` : '';
      el.classList.toggle('is-dragging', dx !== 0);
    },
  });

  // This is the trip the app opens on next time.
  useEffect(() => rememberTrip(id), [id]);

  const balances = useMemo(
    () => (trip ? computeBalances(onTrip(trip).map((m) => m.id), trip.expenses) : new Map<string, number>()),
    [trip],
  );

  if (!trip) {
    return (
      <main className="screen">
        <AppBar title={missing ? 'Trip not found' : ''} onMenu={() => setDrawer(true)} />
        {missing ? (
          <div className="stack">
            <ErrorNote>That trip is not on this phone. It may have been deleted, or you were taken off it.</ErrorNote>
            <Button variant="secondary" onClick={() => navigate('/', { replace: true })}>
              Go to your trips
            </Button>
          </div>
        ) : (
          <p className="loading">Loading the trip…</p>
        )}
        <TripDrawer open={drawer} onClose={() => setDrawer(false)} />
      </main>
    );
  }

  const nameOf = (memberId: string) => trip.members.find((m) => m.id === memberId)?.name ?? 'Someone';

  return (
    <main className="screen has-dock is-swipeable" {...swipe}>
      <AppBar title={trip.name} onMenu={() => setDrawer(true)} />

      <div
        className="tabs"
        role="tablist"
        aria-label="Trip sections"
        onKeyDown={(event) => {
          // Arrow keys move between tabs, as they do in any tab list.
          const to =
            event.key === 'ArrowRight' ? (index + 1) % TABS.length
            : event.key === 'ArrowLeft' ? (index + TABS.length - 1) % TABS.length
            : event.key === 'Home' ? 0
            : event.key === 'End' ? TABS.length - 1
            : null;
          if (to === null) return;
          event.preventDefault();
          go(to);
          tabButtons.current[to]?.focus();
        }}
      >
        {TABS.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              tabButtons.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls="tab-panel"
            tabIndex={tab === t.id ? 0 : -1}
            className="tab"
            onClick={() => go(i)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div
        key={tab}
        ref={panel}
        id="tab-panel"
        role="tabpanel"
        aria-labelledby={`tab-${tab}`}
        className={`tab-panel ${enter ? `enter-${enter}` : ''}`}
      >
        {tab === 'expenses' && <ExpensesTab trip={trip} nameOf={nameOf} />}
        {tab === 'balances' && <BalancesTab trip={trip} balances={balances} nameOf={nameOf} />}
        {tab === 'people' && <PeopleTab trip={trip} />}
      </div>

      <div className="dock">
        <Button onClick={() => navigate(`/trips/${id}/add`)}>Add expense</Button>
      </div>
      <TripDrawer open={drawer} onClose={() => setDrawer(false)} currentId={trip.id} />
    </main>
  );
}

// Expenses -----------------------------------------------------------------------

/** Expenses in runs of the same day, keeping their order (newest day first, as the trip has them). */
function byDay(expenses: Expense[]): { date: string; items: Expense[] }[] {
  const days: { date: string; items: Expense[] }[] = [];
  for (const expense of expenses) {
    const last = days[days.length - 1];
    if (last?.date === expense.spentOn) last.items.push(expense);
    else days.push({ date: expense.spentOn, items: [expense] });
  }
  return days;
}

/** A day's heading, with what was spent that day on the right. Settle-up payments are not spending, so they do not count. */
function DayHeading({ date, items, currency }: { date: string; items: Expense[]; currency: string }) {
  const spent = totalSpent(items);
  return (
    <h2 className="day-label day-head">
      <span>{dateLabel(date)}</span>
      {spent > 0 && (
        <span className="day-total">
          <span className="visually-hidden">, spent </span>
          {formatMoney(spent, currency)}
        </span>
      )}
    </h2>
  );
}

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
  const { unsynced } = useLocal();
  const { busy, error, run } = useAction();
  const me = trip.myMemberId;
  /** A small mark on anything this phone has not got onto the server yet. */
  const waiting = (expenseId: string) =>
    unsynced.has(expenseId) && (
      <span className="sync-dot" title="Waiting to sync">
        <span className="visually-hidden">Waiting to sync. </span>
      </span>
    );
  const who = (memberId: string) => (memberId === me ? 'You' : nameOf(memberId));

  if (trip.expenses.length === 0) {
    return (
      <div className="empty">
        <Kitty hue="olive" mood="up" shape={2} className="empty-kitty" />
        <h2>Nothing logged yet</h2>
        <p>Add the first expense: what it was, who paid, and who shared it.</p>
      </div>
    );
  }

  const days = byDay(trip.expenses);

  async function deletePayment() {
    if ((await run(() => changes.deleteExpense(trip.id, payment!.id).then(() => true))) !== true) return;
    setPayment(null);
    toast('Payment deleted');
  }

  return (
    <>
      {days.map((day) => (
        <section key={day.date} className="day">
          <DayHeading date={day.date} items={day.items} currency={trip.currency} />
          <ul className="rows group">
            {day.items.map((expense) => {
              if (expense.kind === 'settlement') {
                const to = expense.shares[0]?.memberId ?? '';
                return (
                  <li key={expense.id}>
                    <button type="button" className="row" onClick={() => setPayment(expense)}>
                      <span className="badge is-outline" aria-hidden="true">
                        <PaymentIcon />
                      </span>
                      <span className="row-main">
                        <span className="row-title">
                          {who(expense.paidBy)} paid {to === me ? 'you' : nameOf(to)} back
                        </span>
                        <span className="row-sub">
                          {waiting(expense.id)}
                          Settle-up payment
                        </span>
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
                    <CategoryBadge category={expense.category} />
                    <span className="row-main">
                      <span className="row-title">{expense.description}</span>
                      <span className="row-sub">
                        {waiting(expense.id)}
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
  const [category, setCategory] = useState<CategoryId | null>(null);
  const transfers = useMemo(() => simplifyDebts(balances), [balances]);
  const categories = useMemo(() => spendByCategory(trip.expenses), [trip.expenses]);
  const me = trip.myMemberId;
  const who = (memberId: string) => (memberId === me ? 'You' : nameOf(memberId));

  if (trip.expenses.length === 0) {
    return (
      <div className="empty">
        <Kitty hue="blue" mood="sleepy" shape={1} className="empty-kitty" />
        <h2>No balances yet</h2>
        <p>Once there are expenses, this shows who owes whom and the quickest way to settle.</p>
      </div>
    );
  }

  const total = totalSpent(trip.expenses);
  const tone = (balance: number) => (balance > 0 ? 'plus' : balance < 0 ? 'minus' : 'even');

  return (
    <>
      <section className="day">
        <h2 className="day-label">Settle up</h2>
        <ul className="rows group">
          {transfers.length === 0 ? (
            <li className="row is-static">
              <span className="row-main">
                <span className="row-title">Everyone is settled up</span>
                <span className="row-sub">Nobody owes anything.</span>
              </span>
            </li>
          ) : (
            transfers.map((t) => (
              <li key={`${t.from}-${t.to}`}>
                <button type="button" className="row" onClick={() => setPaying(t)}>
                  <Avatar member={{ id: t.from, name: nameOf(t.from) }} members={trip.members} />
                  <span className="row-main">
                    <span className="row-title is-wrap">
                      {who(t.from)} {t.from === me ? 'pay' : 'pays'} {t.to === me ? 'you' : nameOf(t.to)}
                    </span>
                    <span className="row-money">{formatMoney(t.amountMinor, trip.currency)}</span>
                  </span>
                  <span className="row-tag">Mark as paid</span>
                </button>
              </li>
            ))
          )}
        </ul>
      </section>

      <section className="day">
        <h2 className="day-label">Everyone</h2>
        <ul className="rows group">
          {onTrip(trip).map((member) => {
            const balance = balances.get(member.id) ?? 0;
            return (
              <li key={member.id} className="row is-static">
                <Avatar member={member} members={trip.members} mood={moodFor(balance)} />
                <span className="row-main">
                  <span className="row-title">
                    {member.name}
                    {member.id === me && <span className="you-tag"> (you)</span>}
                  </span>
                </span>
                <span className={`row-effect tone-${tone(balance)}`}>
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
        <section className="day">
          <h2 className="day-label">{formatMoney(total, trip.currency)} spent</h2>
          <ul className="rows group">
            {categories.map((c) => (
              <li key={c.category}>
                <button type="button" className="row" onClick={() => setCategory(c.category as CategoryId)}>
                  <CategoryBadge category={c.category} />
                  <span className="row-main">
                    <span className="row-title">{categoryLabel(c.category)}</span>
                    <span className="row-sub">{Math.max(1, Math.round((c.amountMinor / total) * 100))}% of the total</span>
                  </span>
                  <span className="row-amount">{formatMoney(c.amountMinor, trip.currency)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {paying && <PaymentSheet trip={trip} transfer={paying} nameOf={nameOf} onClose={() => setPaying(null)} />}
      {category && <CategorySheet trip={trip} category={category} nameOf={nameOf} onClose={() => setCategory(null)} />}
    </>
  );
}

const categoryLabel = (id: string) => CATEGORIES.find((x) => x.id === id)?.label ?? 'Other';

/** Every expense in one category, day by day, each opening the expense itself. */
function CategorySheet({
  trip,
  category,
  nameOf,
  onClose,
}: {
  trip: TripDetail;
  category: CategoryId;
  nameOf: (id: string) => string;
  onClose: () => void;
}) {
  const expenses = trip.expenses.filter((e) => e.kind === 'expense' && e.category === category);
  const days = byDay(expenses);
  const total = totalSpent(expenses);
  const who = (memberId: string) => (memberId === trip.myMemberId ? 'You' : nameOf(memberId));

  return (
    <Sheet title={categoryLabel(category)} onClose={onClose}>
      <p className="sheet-lead">
        {formatMoney(total, trip.currency)} across {expenses.length} {expenses.length === 1 ? 'expense' : 'expenses'}
        {days.length > 1 && ` on ${days.length} days`}.
      </p>
      <div className="sheet-days">
        {days.map((day) => (
          <section key={day.date} className="day">
            <DayHeading date={day.date} items={day.items} currency={trip.currency} />
            <ul className="rows group">
              {day.items.map((expense) => (
                <li key={expense.id}>
                  <Link to={`/trips/${trip.id}/expenses/${expense.id}`} className="row">
                    <CategoryBadge category={expense.category} />
                    <span className="row-main">
                      <span className="row-title">{expense.description}</span>
                      <span className="row-sub">{who(expense.paidBy)} paid</span>
                    </span>
                    <span className="row-side">
                      <span className="row-amount">{formatMoney(expense.amountMinor, trip.currency)}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Sheet>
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
    if ((await run(() => changes.settle(trip.id, { from: transfer.from, to: transfer.to, amountMinor, spentOn: today() }).then(() => true))) !== true) return;
    toast('Payment recorded');
    onClose();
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
  const people = onTrip(trip);
  const waiting = people.filter((m) => !m.joined).length;

  async function invite() {
    if (!trip.inviteToken) return;
    const result = await shareOrCopy({
      title: `Join ${trip.name} on Trip Kitty`,
      text: `Join “${trip.name}” on Trip Kitty so we can split expenses.`,
      url: `${location.origin}/join/${trip.inviteToken}`,
    });
    if (result === 'copied') toast('Invite link copied');
    if (result === 'failed') toast('Could not copy the link');
  }

  async function add() {
    if ((await run(() => changes.addMember(trip.id, name).then(() => true))) === true) setName('');
  }

  return (
    <>
      <section className="day">
        <h2 className="day-label">On this trip</h2>
        <ul className="rows group">
          {people.map((member) => (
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

      <section className="day">
        <ul className="rows group">
          <li>
            <button type="button" className="row" onClick={invite} disabled={!trip.inviteToken}>
              <span className="badge hue-pink" aria-hidden="true">
                <LinkIcon />
              </span>
              <span className="row-main">
                <span className="row-title">Share invite link</span>
                <span className="row-sub">
                  {!trip.inviteToken
                    ? 'Ready once this trip syncs'
                    : waiting === 0
                      ? 'Anyone with the link can join'
                      : `${waiting} ${waiting === 1 ? 'person has' : 'people have'} not joined yet`}
                </span>
              </span>
            </button>
          </li>
          <li>
            <button type="button" className="row" onClick={() => setSettings(true)}>
              <span className="badge is-outline" aria-hidden="true">
                <SettingsIcon />
              </span>
              <span className="row-main">
                <span className="row-title">Trip settings</span>
                <span className="row-sub">Name, stamp, or finish the trip</span>
              </span>
            </button>
          </li>
        </ul>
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

  async function apply(action: () => Promise<void>, done: string) {
    if ((await run(() => action().then(() => true))) !== true) return;
    toast(done);
    onClose();
  }

  return (
    <Sheet title={isMe ? 'You on this trip' : member.name} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void apply(() => changes.renameMember(trip.id, member.id, name), 'Name saved');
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
          <Button variant="secondary" busy={busy} onClick={() => apply(() => changes.unlinkMember(trip.id, member.id), 'Account unlinked')}>
            Unlink account
          </Button>
        </div>
      )}
      {!isMe && (
        <div className="sheet-extra">
          <Button variant="danger" busy={busy} onClick={() => apply(() => changes.removeMember(trip.id, member.id), `${member.name} removed`)}>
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
  const [startDate, setStartDate] = useState(trip.startDate ?? '');
  const [endDate, setEndDate] = useState(trip.endDate ?? '');
  const datesBackwards = startDate !== '' && endDate !== '' && endDate < startDate;
  const { busy, error, run } = useAction();
  const toast = useToast();

  async function apply(input: { name?: string; emoji?: string; archived?: boolean; startDate?: string | null; endDate?: string | null }, done: string) {
    if ((await run(() => changes.updateTrip(trip.id, input).then(() => true))) !== true) return;
    toast(done);
    onClose();
  }

  return (
    <Sheet title="Trip settings" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void apply({ name, emoji, startDate: startDate || null, endDate: endDate || null }, 'Trip saved');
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
        <div className="date-pair">
          <label className="field">
            <span>Starts (optional)</span>
            <input type="date" value={startDate} max={endDate || '2099-12-31'} onChange={(e) => setStartDate(e.target.value)} />
          </label>
          <label className="field">
            <span>Ends (optional)</span>
            <input type="date" value={endDate} min={startDate || undefined} max="2099-12-31" onChange={(e) => setEndDate(e.target.value)} />
          </label>
        </div>
        <ErrorNote>{datesBackwards ? 'The trip cannot end before it starts.' : error}</ErrorNote>
        <Button type="submit" busy={busy} disabled={name.trim() === '' || datesBackwards}>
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
