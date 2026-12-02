import { useMemo, useState } from 'react';
import { currencySymbol, formatMoney, minorPerUnit, parseAmount, toInputString } from '../../shared/money';
import { computeShares, SplitError } from '../../shared/split';
import { CATEGORIES, type CategoryId, type Expense, type SplitInput, type SplitType, type TripDetail } from '../../shared/types';
import { CategoryIcon } from '../components/Icons';
import { hueFor } from '../components/Kitty';
import { Avatar, Button, ErrorNote, Sheet, TopBar, useAction } from '../components/ui';
import { changes } from '../data';
import { today } from '../format';
import { goBack } from '../router';
import { useToast, useTrip } from '../store';

const SPLIT_TYPES: { id: SplitType; label: string }[] = [
  { id: 'equal', label: 'Equally' },
  { id: 'exact', label: 'Amounts' },
  { id: 'shares', label: 'Shares' },
  { id: 'percent', label: 'Percent' },
];

export function ExpenseForm({ tripId, expenseId }: { tripId: string; expenseId?: string }) {
  const { trip, missing } = useTrip(tripId);
  if (!trip) {
    return (
      <main className="screen">
        <TopBar backTo={`/trips/${tripId}`} />
        {missing ? <ErrorNote>That trip is not on this phone.</ErrorNote> : <p className="loading">Loading…</p>}
      </main>
    );
  }
  const existing = expenseId ? trip.expenses.find((e) => e.id === expenseId && e.kind === 'expense') : undefined;
  if (expenseId && !existing) {
    return (
      <main className="screen">
        <TopBar backTo={`/trips/${tripId}`} />
        <ErrorNote>That expense no longer exists. Someone may have deleted it.</ErrorNote>
      </main>
    );
  }
  // Keyed so the form's state is rebuilt if you move from one expense to another.
  return <Form key={expenseId ?? 'new'} trip={trip} existing={existing} />;
}

/** Text typed into the per-person boxes, kept separately for each way of splitting. */
type Typed = Record<string, string>;

function initialTyped(trip: TripDetail, existing: Expense | undefined, type: Exclude<SplitType, 'equal'>): Typed {
  const typed: Typed = {};
  for (const member of trip.members) {
    const share = existing?.splitType === type ? existing.shares.find((s) => s.memberId === member.id) : undefined;
    if (type === 'exact') typed[member.id] = share ? toInputString(share.amountMinor, trip.currency) : '';
    else if (type === 'shares') typed[member.id] = existing?.splitType === type ? String(share?.input ?? 0) : '1';
    else typed[member.id] = share ? String(share.input ?? '') : '';
  }
  return typed;
}

function Form({ trip, existing }: { trip: TripDetail; existing?: Expense }) {
  const currency = trip.currency;
  // Only people still on the trip can pay or share; the whole list keeps everyone's colour.
  const people = useMemo(() => trip.members.filter((m) => !m.removed), [trip.members]);
  const [amountText, setAmountText] = useState(existing ? toInputString(existing.amountMinor, currency) : '');
  const [description, setDescription] = useState(existing?.description ?? '');
  const [category, setCategory] = useState<CategoryId>(existing?.category ?? 'food');
  const [paidBy, setPaidBy] = useState(existing?.paidBy ?? trip.myMemberId);
  const [splitType, setSplitType] = useState<SplitType>(existing?.splitType ?? 'equal');
  const [spentOn, setSpentOn] = useState(existing?.spentOn ?? today());
  const [included, setIncluded] = useState<Set<string>>(
    () => new Set(existing?.splitType === 'equal' ? existing.shares.map((s) => s.memberId) : people.map((m) => m.id)),
  );
  const [exact, setExact] = useState<Typed>(() => initialTyped(trip, existing, 'exact'));
  const [shares, setShares] = useState<Typed>(() => initialTyped(trip, existing, 'shares'));
  const [percent, setPercent] = useState<Typed>(() => initialTyped(trip, existing, 'percent'));
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { busy, error, run, setError } = useAction();
  const toast = useToast();

  const amountMinor = parseAmount(amountText, currency);
  const typed = splitType === 'exact' ? exact : splitType === 'shares' ? shares : percent;
  const setTyped = splitType === 'exact' ? setExact : splitType === 'shares' ? setShares : setPercent;

  const split: SplitInput[] = useMemo(() => {
    if (splitType === 'equal') return people.filter((m) => included.has(m.id)).map((m) => ({ memberId: m.id }));
    return people.map((m) => {
      const text = typed[m.id] ?? '';
      const value = splitType === 'exact' ? (parseAmount(text, currency) ?? 0) : Number(text) || 0;
      return { memberId: m.id, value };
    });
  }, [splitType, people, included, typed, currency]);

  // Live preview of each person's share, plus a plain-language note on what is still off.
  const preview = useMemo(() => {
    const byMember = new Map<string, number>();
    if (!amountMinor) return { byMember, problem: null as string | null };
    try {
      for (const s of computeShares(amountMinor, splitType, split)) byMember.set(s.memberId, s.amountMinor);
      return { byMember, problem: null };
    } catch (e) {
      return { byMember, problem: e instanceof SplitError ? e.message : 'Check the split.' };
    }
  }, [amountMinor, splitType, split]);

  const status = useMemo(() => {
    if (!amountMinor) return null;
    if (splitType === 'exact') {
      const left = amountMinor - split.reduce((sum, row) => sum + (row.value ?? 0), 0);
      if (left === 0) return { ok: true, text: 'Adds up to the total' };
      return { ok: false, text: left > 0 ? `${formatMoney(left, currency)} left to assign` : `${formatMoney(-left, currency)} over the total` };
    }
    if (splitType === 'percent') {
      const left = Math.round((100 - split.reduce((sum, row) => sum + (row.value ?? 0), 0)) * 100) / 100;
      if (left === 0) return { ok: true, text: 'Adds up to 100%' };
      return { ok: false, text: left > 0 ? `${left}% left to assign` : `${-left}% over 100` };
    }
    if (splitType === 'equal') {
      const n = split.length;
      return n === 0 ? { ok: false, text: 'Pick at least one person' } : { ok: true, text: n === 1 ? 'One person covers it all' : `Split between ${n} people` };
    }
    return preview.problem ? { ok: false, text: 'Give at least one person a share' } : { ok: true, text: 'Split by shares' };
  }, [amountMinor, splitType, split, currency, preview.problem]);

  async function save() {
    if (!amountMinor) {
      setError('Enter the amount first.');
      return;
    }
    if (description.trim() === '') {
      setError('Say what it was for.');
      return;
    }
    if (preview.problem) {
      setError(preview.problem);
      return;
    }
    const input = { description, amountMinor, paidBy, splitType, category, spentOn, split };
    const saved = await run(() =>
      (existing ? changes.updateExpense(trip.id, existing.id, input) : changes.addExpense(trip.id, input)).then(() => true),
    );
    if (!saved) return;
    toast(existing ? 'Changes saved' : 'Expense added');
    goBack(`/trips/${trip.id}`);
  }

  async function remove() {
    if (!(await run(() => changes.deleteExpense(trip.id, existing!.id).then(() => true)))) return;
    toast('Expense deleted');
    goBack(`/trips/${trip.id}`);
  }

  const unitHint = splitType === 'exact' ? currencySymbol(currency) : splitType === 'percent' ? '%' : '×';

  return (
    <main className="screen has-dock">
      <TopBar backTo={`/trips/${trip.id}`} title={existing ? 'Edit expense' : 'Add expense'} />
      <form
        className="stack expense-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className={`amount-card hue-${hueFor(trip.id)} ${amountText.length > 7 ? 'is-long' : ''}`}>
          <span className="amount-label">Amount</span>
          <span className="amount-row">
            <span className="amount-symbol" aria-hidden="true">
              {currencySymbol(currency)}
            </span>
            <input
              value={amountText}
              onChange={(e) => setAmountText(e.target.value)}
              inputMode={minorPerUnit(currency) === 1 ? 'numeric' : 'decimal'}
              placeholder="0"
              autoFocus={!existing}
              autoComplete="off"
            />
          </span>
        </label>

        <label className="field">
          <span>What was it for</span>
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Dinner, cab, tickets…" maxLength={80} autoComplete="off" />
        </label>

        <fieldset className="field">
          <legend>Category</legend>
          <div className="category-grid">
            {CATEGORIES.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`category-option ${category === c.id ? 'is-on' : ''}`}
                aria-pressed={category === c.id}
                onClick={() => setCategory(c.id)}
              >
                <CategoryIcon category={c.id} size={22} />
                {c.label}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset className="field">
          <legend>Who paid</legend>
          <div className="choice-row">
            {people.map((m) => (
              <button
                key={m.id}
                type="button"
                className={`choice has-avatar ${paidBy === m.id ? 'is-on' : ''}`}
                aria-pressed={paidBy === m.id}
                onClick={() => setPaidBy(m.id)}
              >
                <Avatar member={m} members={trip.members} size="sm" />
                {m.id === trip.myMemberId ? 'You' : m.name}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset className="field">
          <legend>Split</legend>
          <div className="segmented" role="group" aria-label="How to split">
            {SPLIT_TYPES.map((t) => (
              <button key={t.id} type="button" className={splitType === t.id ? 'is-on' : ''} aria-pressed={splitType === t.id} onClick={() => setSplitType(t.id)}>
                {t.label}
              </button>
            ))}
          </div>

          <ul className="split-rows group">
            {people.map((m) => {
              const share = preview.byMember.get(m.id);
              const label = m.id === trip.myMemberId ? `${m.name} (you)` : m.name;
              if (splitType === 'equal') {
                const on = included.has(m.id);
                return (
                  <li key={m.id}>
                    <label className="split-row">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => {
                          const next = new Set(included);
                          if (on) next.delete(m.id);
                          else next.add(m.id);
                          setIncluded(next);
                        }}
                      />
                      <Avatar member={m} members={trip.members} size="sm" />
                      <span className="split-name">{label}</span>
                      <span className="split-share">{share !== undefined ? formatMoney(share, currency) : ''}</span>
                    </label>
                  </li>
                );
              }
              return (
                <li key={m.id}>
                  <label className="split-row">
                    <Avatar member={m} members={trip.members} size="sm" />
                    <span className="split-name">
                      {label}
                      {splitType !== 'exact' && share !== undefined && <span className="split-sub">{formatMoney(share, currency)}</span>}
                    </span>
                    <span className="split-input">
                      {splitType === 'exact' && <span aria-hidden="true">{unitHint}</span>}
                      <input
                        value={typed[m.id] ?? ''}
                        onChange={(e) => setTyped({ ...typed, [m.id]: e.target.value })}
                        inputMode="decimal"
                        placeholder="0"
                        aria-label={`${m.name}: ${splitType === 'exact' ? 'amount' : splitType}`}
                      />
                      {splitType !== 'exact' && <span aria-hidden="true">{unitHint}</span>}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          {status && <p className={`split-status ${status.ok ? 'is-ok' : 'is-off'}`}>{status.text}</p>}
        </fieldset>

        <label className="field">
          <span>Date</span>
          <input type="date" value={spentOn} max="2099-12-31" onChange={(e) => setSpentOn(e.target.value)} required />
        </label>

        {existing && (
          <Button variant="quiet" className="is-danger-text" onClick={() => setConfirmDelete(true)}>
            Delete expense
          </Button>
        )}

        <ErrorNote>{error}</ErrorNote>
        <div className="dock">
          <Button type="submit" busy={busy}>
            {existing ? 'Save changes' : 'Add expense'}
          </Button>
        </div>
      </form>

      {confirmDelete && (
        <Sheet title="Delete this expense?" onClose={() => setConfirmDelete(false)}>
          <p className="sheet-lead">Everyone’s balances will change as if it never happened.</p>
          <Button variant="danger" busy={busy} onClick={remove}>
            Delete expense
          </Button>
          <Button variant="quiet" onClick={() => setConfirmDelete(false)}>
            Keep it
          </Button>
        </Sheet>
      )}
    </main>
  );
}
