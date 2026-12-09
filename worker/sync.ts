import { Hono } from 'hono';
import {
  MAX_MEMBERS,
  MAX_MUTATIONS_PER_SYNC,
  MutationError,
  checkCurrency,
  checkExpense,
  checkSettlement,
  cleanName,
  isId,
  isTripEmoji,
  parseMutation,
  uniqueName,
  type Mutation,
  type SyncResponse,
} from '../shared/sync';
import { editWorthTelling, type ExpenseEvent, type ExpenseFacts } from '../shared/notify';
import { TRIP_EMOJI, type User } from '../shared/types';
import { requireUser } from './auth';
import { notifyExpenseChanges } from './push';
import { loadTrip } from './trips';
import { type AppEnv, fail, randomId, readJson } from './util';

// POST /api/sync: apply a phone's queued changes, then send back what changed.
//
// Applying a mutation is safe to repeat. Everything a phone creates carries an id
// it made, so a second "add this expense" finds the expense already there and does
// nothing; edits set values rather than add to them. That matters because a reply
// can be lost after the server has applied the changes, and the phone will send
// them again. last_mutation_id lets the server skip those without even looking.
//
// When two phones change the same thing, whichever reaches the server last wins,
// with two exceptions that protect money: an edit to an expense someone deleted is
// turned down (deleting wins), and an expense that involves someone who was taken
// off the trip puts them back on it rather than being lost.

interface MemberRow {
  id: string;
  name: string;
  user_id: string | null;
  removed_at: number | null;
}

async function allMembers(db: D1Database, tripId: string): Promise<MemberRow[]> {
  return (await db.prepare('SELECT id, name, user_id, removed_at FROM trip_members WHERE trip_id = ?').bind(tripId).all<MemberRow>()).results;
}

/** Your person on the trip. Turns the change down if you are no longer on it. */
async function myMemberId(db: D1Database, tripId: string, userId: string): Promise<string> {
  const row = await db
    .prepare('SELECT id FROM trip_members WHERE trip_id = ? AND user_id = ? AND removed_at IS NULL')
    .bind(tripId, userId)
    .first<{ id: string }>();
  if (!row) throw new MutationError('You are no longer on that trip, so a change you made to it was not saved.');
  return row.id;
}

const active = (members: MemberRow[]) => members.filter((m) => m.removed_at === null);

/** When the phone says it made the change, but never in the future. */
const madeAt = (m: Mutation, now: number) => Math.max(0, Math.min(Math.round(m.at), now));

/** Put back anyone an expense involves who was taken off the trip. */
function restore(db: D1Database, members: MemberRow[], ids: string[]) {
  return members
    .filter((m) => m.removed_at !== null && ids.includes(m.id))
    .map((m) => db.prepare('UPDATE trip_members SET removed_at = NULL WHERE id = ?').bind(m.id));
}

function shareStatements(db: D1Database, expenseId: string, shares: { memberId: string; amountMinor: number; input: number | null }[]) {
  return shares.map((s) =>
    db
      .prepare('INSERT INTO expense_shares (expense_id, member_id, amount_minor, input_value) VALUES (?, ?, ?, ?)')
      .bind(expenseId, s.memberId, s.amountMinor, s.input),
  );
}

/**
 * Where an id made on a phone already exists: nowhere (null), in this trip (the
 * mutation was applied before), or somewhere else (it cannot be used).
 */
async function existing(db: D1Database, table: 'expenses' | 'trip_members', id: string, tripId: string): Promise<'here' | 'elsewhere' | null> {
  const row = await db.prepare(`SELECT trip_id FROM ${table} WHERE id = ?`).bind(id).first<{ trip_id: string }>();
  return row ? (row.trip_id === tripId ? 'here' : 'elsewhere') : null;
}

const unreadable = () => new MutationError('A change could not be read.');

/** An expense or payment as it is saved now, for telling people what changed. */
async function expenseFacts(db: D1Database, expenseId: string, tripId: string) {
  const [row, shares] = await db.batch([
    db.prepare('SELECT kind, description, amount_minor, paid_by, deleted_at FROM expenses WHERE id = ? AND trip_id = ?').bind(expenseId, tripId),
    db.prepare('SELECT member_id, amount_minor FROM expense_shares WHERE expense_id = ? ORDER BY rowid').bind(expenseId),
  ]);
  const e = row.results[0] as { kind: ExpenseFacts['kind']; description: string; amount_minor: number; paid_by: string; deleted_at: number | null } | undefined;
  if (!e) return null;
  const facts: ExpenseFacts = {
    id: expenseId,
    kind: e.kind,
    description: e.description,
    amountMinor: e.amount_minor,
    paidBy: e.paid_by,
    shares: (shares.results as { member_id: string; amount_minor: number }[]).map((s) => ({ memberId: s.member_id, amountMinor: s.amount_minor })),
  };
  return { facts, deleted: e.deleted_at !== null };
}

/**
 * Check one mutation and return the statements that apply it. Throws MutationError to turn it down.
 * A change people should hear about goes to `tell`; it is sent only once the statements are saved.
 */
async function statementsFor(db: D1Database, user: User, m: Mutation, now: number, tell: (event: ExpenseEvent) => void): Promise<D1PreparedStatement[]> {
  const tripId = m.args.tripId;

  if (m.name === 'createTrip') {
    const a = m.args;
    if (!isId(a.myMemberId) || !Array.isArray(a.people) || a.people.some((p) => !isId(p?.id))) throw unreadable();
    const trip = await db.prepare('SELECT created_by FROM trips WHERE id = ?').bind(tripId).first<{ created_by: string }>();
    if (trip) {
      if (trip.created_by === user.id) return [];
      throw new MutationError('This trip could not be saved. Start it again.');
    }
    const name = cleanName(a.name, 'a trip name', 60);
    const currency = checkCurrency(a.currency);
    const people = a.people.map((p) => ({ id: p.id, name: cleanName(p.name, 'each person’s name') }));
    if (people.length + 1 > MAX_MEMBERS) throw new MutationError(`A trip can have up to ${MAX_MEMBERS} people.`);
    const names = [user.name, ...people.map((p) => p.name)].map((n) => n.toLowerCase());
    if (new Set(names).size !== names.length) throw new MutationError('Two people have the same name. Change one so you can tell them apart.');
    return [
      db
        .prepare('INSERT INTO trips (id, name, emoji, currency, invite_token, created_by, created_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, 0)')
        .bind(tripId, name, isTripEmoji(a.emoji) ? a.emoji : TRIP_EMOJI[0], currency, randomId(24), user.id, madeAt(m, now)),
      db
        .prepare('INSERT INTO trip_members (id, trip_id, name, user_id, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(a.myMemberId, tripId, user.name, user.id, now),
      ...people.map((person, i) =>
        db
          .prepare('INSERT INTO trip_members (id, trip_id, name, user_id, created_at) VALUES (?, ?, ?, NULL, ?)')
          .bind(person.id, tripId, person.name, now + 1 + i),
      ),
    ];
  }

  const me = await myMemberId(db, tripId, user.id);

  switch (m.name) {
    case 'updateTrip': {
      const statements: D1PreparedStatement[] = [];
      if (m.args.name !== undefined) {
        statements.push(db.prepare('UPDATE trips SET name = ? WHERE id = ?').bind(cleanName(m.args.name, 'a trip name', 60), tripId));
      }
      if (isTripEmoji(m.args.emoji)) statements.push(db.prepare('UPDATE trips SET emoji = ? WHERE id = ?').bind(m.args.emoji, tripId));
      if (typeof m.args.archived === 'boolean') {
        statements.push(db.prepare('UPDATE trips SET archived_at = ? WHERE id = ?').bind(m.args.archived ? now : null, tripId));
      }
      return statements;
    }

    case 'addMember': {
      if (!isId(m.args.memberId)) throw unreadable();
      const where = await existing(db, 'trip_members', m.args.memberId, tripId);
      if (where === 'here') return [];
      if (where === 'elsewhere') throw new MutationError('This person could not be added. Add them again.');
      const members = active(await allMembers(db, tripId));
      if (members.length >= MAX_MEMBERS) throw new MutationError(`A trip can have up to ${MAX_MEMBERS} people.`);
      // Two phones may have added the same name while offline. Both people are kept,
      // since expenses may already name them; the second gets a number.
      const name = uniqueName(
        cleanName(m.args.name, 'a name'),
        members.map((x) => x.name),
      );
      return [
        db
          .prepare('INSERT INTO trip_members (id, trip_id, name, user_id, created_at) VALUES (?, ?, ?, NULL, ?)')
          .bind(m.args.memberId, tripId, name, now),
      ];
    }

    case 'renameMember': {
      const members = active(await allMembers(db, tripId));
      if (!members.some((x) => x.id === m.args.memberId)) throw new MutationError('That person is no longer on the trip, so their new name was not saved.');
      const name = cleanName(m.args.name, 'a name');
      if (members.some((x) => x.id !== m.args.memberId && x.name.toLowerCase() === name.toLowerCase())) {
        throw new MutationError(`Someone on this trip is already called ${name}, so the new name was not saved.`);
      }
      return [db.prepare('UPDATE trip_members SET name = ? WHERE id = ? AND trip_id = ?').bind(name, m.args.memberId, tripId)];
    }

    case 'removeMember': {
      if (m.args.memberId === me) throw new MutationError('You cannot remove yourself from a trip.');
      const member = (await allMembers(db, tripId)).find((x) => x.id === m.args.memberId);
      if (!member || member.removed_at !== null) return [];
      const used = await db
        .prepare(
          `SELECT 1 FROM expenses e LEFT JOIN expense_shares s ON s.expense_id = e.id
           WHERE e.trip_id = ? AND e.deleted_at IS NULL AND (e.paid_by = ? OR s.member_id = ?) LIMIT 1`,
        )
        .bind(tripId, member.id, member.id)
        .first();
      if (used) throw new MutationError(`${member.name} was kept on the trip: they are part of expenses added on another phone.`);
      return [db.prepare('UPDATE trip_members SET removed_at = ? WHERE id = ? AND trip_id = ?').bind(now, member.id, tripId)];
    }

    case 'unlinkMember': {
      if (m.args.memberId === me) throw new MutationError('You cannot unlink yourself.');
      return [db.prepare('UPDATE trip_members SET user_id = NULL WHERE id = ? AND trip_id = ? AND removed_at IS NULL').bind(m.args.memberId, tripId)];
    }

    case 'addExpense':
    case 'settle': {
      const expenseId = m.args.expenseId;
      if (!isId(expenseId)) throw unreadable();
      const where = await existing(db, 'expenses', expenseId, tripId);
      if (where === 'here') return [];
      if (where === 'elsewhere') throw new MutationError('This expense could not be saved. Add it again.');
      const members = await allMembers(db, tripId);
      const ids = new Set(members.map((x) => x.id));
      const insert = `INSERT INTO expenses (id, trip_id, kind, description, amount_minor, paid_by, split_type, category, spent_on, created_by, created_at, updated_at)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
      if (m.name === 'settle') {
        const s = checkSettlement(m.args, ids);
        tell({
          tripId,
          by: me,
          change: 'added',
          expense: { id: expenseId, kind: 'settlement', description: 'Payment', amountMinor: s.amountMinor, paidBy: s.from, shares: [{ memberId: s.to, amountMinor: s.amountMinor }] },
        });
        return [
          ...restore(db, members, [s.from, s.to]),
          db.prepare(insert).bind(expenseId, tripId, 'settlement', 'Payment', s.amountMinor, s.from, 'exact', 'other', s.spentOn, me, madeAt(m, now), now),
          ...shareStatements(db, expenseId, [{ memberId: s.to, amountMinor: s.amountMinor, input: null }]),
        ];
      }
      const f = checkExpense(m.args.input, ids);
      tell({ tripId, by: me, change: 'added', expense: { id: expenseId, kind: 'expense', ...f } });
      return [
        ...restore(db, members, [f.paidBy, ...f.shares.map((s) => s.memberId)]),
        db
          .prepare(insert)
          .bind(expenseId, tripId, 'expense', f.description, f.amountMinor, f.paidBy, f.splitType, f.category, f.spentOn, me, madeAt(m, now), now),
        ...shareStatements(db, expenseId, f.shares),
      ];
    }

    case 'updateExpense': {
      const expenseId = m.args.expenseId;
      const saved = await expenseFacts(db, expenseId, tripId);
      if (!saved || saved.facts.kind !== 'expense') throw new MutationError('That expense no longer exists, so the changes to it were not saved.');
      if (saved.deleted) throw new MutationError(`Someone deleted “${saved.facts.description}”, so your changes to it were not kept.`);
      const members = await allMembers(db, tripId);
      const f = checkExpense(m.args.input, new Set(members.map((x) => x.id)));
      const after: ExpenseFacts = { id: expenseId, kind: 'expense', ...f };
      if (editWorthTelling(saved.facts, after)) tell({ tripId, by: me, change: 'edited', expense: after, before: saved.facts });
      return [
        ...restore(db, members, [f.paidBy, ...f.shares.map((s) => s.memberId)]),
        db
          .prepare(
            `UPDATE expenses SET description = ?, amount_minor = ?, paid_by = ?, split_type = ?, category = ?, spent_on = ?, updated_at = ?
             WHERE id = ? AND trip_id = ?`,
          )
          .bind(f.description, f.amountMinor, f.paidBy, f.splitType, f.category, f.spentOn, now, expenseId, tripId),
        db.prepare('DELETE FROM expense_shares WHERE expense_id = ?').bind(expenseId),
        ...shareStatements(db, expenseId, f.shares),
      ];
    }

    case 'deleteExpense': {
      const saved = await expenseFacts(db, m.args.expenseId, tripId);
      if (saved && !saved.deleted) tell({ tripId, by: me, change: 'deleted', expense: saved.facts });
      // Kept in the database, hidden from the app. Deleting twice is fine.
      return [db.prepare('UPDATE expenses SET deleted_at = ? WHERE id = ? AND trip_id = ? AND deleted_at IS NULL').bind(now, m.args.expenseId, tripId)];
    }
  }
}

export const sync = new Hono<AppEnv>();

sync.post('/sync', requireUser, async (c) => {
  const body = await readJson(c);
  const user = c.var.user;
  const db = c.env.DB;

  const clientId = body.clientId;
  if (!isId(clientId)) fail(400, 'This device could not be recognised. Reload the app.');
  const raw = Array.isArray(body.mutations) ? body.mutations : [];
  if (raw.length > MAX_MUTATIONS_PER_SYNC) fail(400, 'Too many changes in one go.');
  const versions = body.versions && typeof body.versions === 'object' ? (body.versions as Record<string, unknown>) : {};

  const now = Date.now();
  const client = await db
    .prepare('SELECT user_id, last_mutation_id FROM sync_clients WHERE id = ?')
    .bind(clientId)
    .first<{ user_id: string; last_mutation_id: number }>();
  // The phone picks a new id and sends its changes again.
  if (client && client.user_id !== user.id) fail(409, 'This device id belongs to another account.');
  if (!client) {
    await db
      .prepare('INSERT INTO sync_clients (id, user_id, last_mutation_id, created_at, updated_at) VALUES (?, ?, 0, ?, ?) ON CONFLICT(id) DO NOTHING')
      .bind(clientId, user.id, now, now)
      .run();
  }

  let last = client?.last_mutation_id ?? 0;
  const rejected: SyncResponse['rejected'] = [];
  const events: ExpenseEvent[] = [];
  const done = (id: number) =>
    db.prepare('UPDATE sync_clients SET last_mutation_id = MAX(last_mutation_id, ?), updated_at = ? WHERE id = ?').bind(id, now, clientId);

  for (const item of raw) {
    const id = (item as { id?: unknown })?.id;
    if (typeof id !== 'number' || !Number.isSafeInteger(id)) fail(400, 'A change could not be read.');
    if (id <= last) continue; // Applied before; the reply must have been lost.

    try {
      const m = parseMutation(item);
      const found: ExpenseEvent[] = [];
      const statements = await statementsFor(db, user, m, now, (event) => found.push(event));
      // The change, the trip's new version and the record that it was applied land together or not at all.
      await db.batch([...statements, db.prepare('UPDATE trips SET version = version + 1 WHERE id = ?').bind(m.args.tripId), done(id)]);
      events.push(...found);
    } catch (error) {
      // Anything else (the database is unreachable, say) stops here, and the phone sends the rest again later.
      if (!(error instanceof MutationError)) throw error;
      rejected.push({ id, message: error.message });
      await done(id).run();
    }
    last = id;
  }

  // Every trip this account is on, and the full copy of each one the phone does not have the latest of.
  const mine = await db
    .prepare(
      `SELECT t.id, t.version, m.id AS member_id FROM trip_members m JOIN trips t ON t.id = m.trip_id
       WHERE m.user_id = ? AND m.removed_at IS NULL`,
    )
    .bind(user.id)
    .all<{ id: string; version: number; member_id: string }>();
  const byTrip = new Map(mine.results.map((r) => [r.id, r]));
  const changed = [...byTrip.values()].filter((r) => versions[r.id] !== r.version);
  const trips = await Promise.all(changed.map((r) => loadTrip(db, r.id, r.member_id)));

  // Told after the reply goes back, so the phone that made the changes never waits on it.
  if (events.length) {
    c.executionCtx.waitUntil(notifyExpenseChanges(c, events).catch((error) => console.error('Notifications failed.', error)));
  }

  return c.json({ lastMutationId: last, rejected, trips, tripIds: [...byTrip.keys()], user } satisfies SyncResponse);
});
