import { Hono } from 'hono';
import { computeShares, SplitError } from '../shared/split';
import { CURRENCY_CODES } from '../shared/money';
import {
  CATEGORIES,
  TRIP_EMOJI,
  type CategoryId,
  type Expense,
  type InvitePreview,
  type SplitInput,
  type SplitType,
  type TripDetail,
  type TripSummary,
} from '../shared/types';
import { currentUser, requireUser } from './auth';
import { type AppEnv, type Ctx, cleanName, fail, randomId, readJson } from './util';

const MAX_AMOUNT_MINOR = 100_000_000_000; // 1 billion in a two-decimal currency
const MAX_MEMBERS = 50;
const SPLIT_TYPES: readonly string[] = ['equal', 'exact', 'shares', 'percent'];
const CATEGORY_IDS: readonly string[] = CATEGORIES.map((c) => c.id);

interface MemberRow {
  id: string;
  name: string;
  user_id: string | null;
}

/** The signed-in person's membership of this trip. 404 if they are not on it, so trip ids leak nothing. */
async function myMembership(c: Ctx, tripId: string): Promise<MemberRow> {
  const row = await c.env.DB.prepare(
    'SELECT id, name, user_id FROM trip_members WHERE trip_id = ? AND user_id = ? AND removed_at IS NULL',
  )
    .bind(tripId, c.var.user.id)
    .first<MemberRow>();
  if (!row) fail(404, 'That trip does not exist, or you are not on it.');
  return row;
}

async function activeMembers(db: D1Database, tripId: string): Promise<MemberRow[]> {
  const rows = await db
    .prepare('SELECT id, name, user_id FROM trip_members WHERE trip_id = ? AND removed_at IS NULL ORDER BY created_at, id')
    .bind(tripId)
    .all<MemberRow>();
  return rows.results;
}

async function loadTrip(db: D1Database, tripId: string, myMemberId: string): Promise<TripDetail> {
  const [trip, members, expenses, shares] = await db.batch([
    db.prepare('SELECT id, name, emoji, currency, invite_token, archived_at FROM trips WHERE id = ?').bind(tripId),
    db.prepare('SELECT id, name, user_id FROM trip_members WHERE trip_id = ? AND removed_at IS NULL ORDER BY created_at, id').bind(tripId),
    db
      .prepare(
        `SELECT id, kind, description, amount_minor, paid_by, split_type, category, spent_on, created_by, created_at
         FROM expenses WHERE trip_id = ? AND deleted_at IS NULL ORDER BY spent_on DESC, created_at DESC`,
      )
      .bind(tripId),
    db
      .prepare(
        `SELECT s.expense_id, s.member_id, s.amount_minor, s.input_value
         FROM expense_shares s JOIN expenses e ON e.id = s.expense_id
         WHERE e.trip_id = ? AND e.deleted_at IS NULL ORDER BY s.rowid`,
      )
      .bind(tripId),
  ]);

  const t = trip.results[0] as { id: string; name: string; emoji: string; currency: string; invite_token: string; archived_at: number | null };
  const sharesByExpense = new Map<string, Expense['shares']>();
  for (const s of shares.results as { expense_id: string; member_id: string; amount_minor: number; input_value: number | null }[]) {
    const list = sharesByExpense.get(s.expense_id) ?? [];
    list.push({ memberId: s.member_id, amountMinor: s.amount_minor, input: s.input_value });
    sharesByExpense.set(s.expense_id, list);
  }

  return {
    id: t.id,
    name: t.name,
    emoji: t.emoji,
    currency: t.currency,
    archived: t.archived_at !== null,
    inviteToken: t.invite_token,
    myMemberId,
    members: (members.results as MemberRow[]).map((m) => ({ id: m.id, name: m.name, joined: m.user_id !== null })),
    expenses: (expenses.results as Record<string, never>[]).map((e) => ({
      id: e.id,
      kind: e.kind,
      description: e.description,
      amountMinor: e.amount_minor,
      paidBy: e.paid_by,
      splitType: e.split_type,
      category: e.category,
      spentOn: e.spent_on,
      shares: sharesByExpense.get(e.id) ?? [],
      createdBy: e.created_by,
      createdAt: e.created_at,
    })),
  };
}

function parseDate(value: unknown): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))) return value;
  fail(400, 'Pick a valid date.');
}

function parseAmount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) fail(400, 'Enter an amount above zero.');
  if (value > MAX_AMOUNT_MINOR) fail(400, 'That amount is too large.');
  return value;
}

function assertNameFree(members: MemberRow[], name: string, exceptId?: string) {
  const taken = members.some((m) => m.id !== exceptId && m.name.toLowerCase() === name.toLowerCase());
  if (taken) fail(409, `Someone on this trip is already called ${name}.`);
}

/** Statements that write an expense and its shares; the caller runs them in one batch. */
function expenseStatements(
  db: D1Database,
  expenseId: string,
  memberIds: Set<string>,
  body: Record<string, unknown>,
) {
  const description = cleanName(body.description, 'what it was for', 80);
  const amountMinor = parseAmount(body.amountMinor);
  const spentOn = parseDate(body.spentOn);
  const paidBy = body.paidBy;
  if (typeof paidBy !== 'string' || !memberIds.has(paidBy)) fail(400, 'Pick who paid.');
  const splitType = body.splitType;
  if (typeof splitType !== 'string' || !SPLIT_TYPES.includes(splitType)) fail(400, 'Pick how to split it.');
  const category = typeof body.category === 'string' && CATEGORY_IDS.includes(body.category) ? (body.category as CategoryId) : 'other';

  if (!Array.isArray(body.split)) fail(400, 'Pick who shared it.');
  const split: SplitInput[] = body.split.map((row: unknown) => {
    const r = row as { memberId?: unknown; value?: unknown };
    if (typeof r?.memberId !== 'string' || !memberIds.has(r.memberId)) fail(400, 'Someone in the split is not on this trip.');
    if (r.value !== undefined && typeof r.value !== 'number') fail(400, 'One of the split values is not a number.');
    return { memberId: r.memberId, value: r.value as number | undefined };
  });

  let shares;
  try {
    shares = computeShares(amountMinor, splitType as SplitType, split);
  } catch (error) {
    if (error instanceof SplitError) fail(400, error.message);
    throw error;
  }

  return {
    fields: { description, amountMinor, paidBy, splitType, category, spentOn },
    shareStatements: shares.map((s) =>
      db
        .prepare('INSERT INTO expense_shares (expense_id, member_id, amount_minor, input_value) VALUES (?, ?, ?, ?)')
        .bind(expenseId, s.memberId, s.amountMinor, s.input),
    ),
  };
}

export const trips = new Hono<AppEnv>();

// Invites --------------------------------------------------------------------
// The preview is readable without an account so the join page can greet people
// before asking them to sign in. The token is the secret.

async function tripByInvite(c: Ctx, token: string) {
  const trip = await c.env.DB.prepare('SELECT id, name, emoji FROM trips WHERE invite_token = ?')
    .bind(token)
    .first<{ id: string; name: string; emoji: string }>();
  if (!trip) fail(404, 'This invite link is not valid. Ask for a new one.');
  return trip;
}

trips.get('/invites/:token', async (c) => {
  const trip = await tripByInvite(c, c.req.param('token'));
  const members = await activeMembers(c.env.DB, trip.id);
  // Signed-in visitors learn whether they are already on the trip.
  const userId = (await currentUser(c))?.id ?? null;
  return c.json({
    tripId: trip.id,
    name: trip.name,
    emoji: trip.emoji,
    memberNames: members.map((m) => m.name),
    unclaimed: members.filter((m) => m.user_id === null).map((m) => ({ id: m.id, name: m.name })),
    alreadyMember: userId !== null && members.some((m) => m.user_id === userId),
  } satisfies InvitePreview);
});

trips.post('/invites/:token/join', requireUser, async (c) => {
  const trip = await tripByInvite(c, c.req.param('token'));
  const body = await readJson(c);
  const db = c.env.DB;
  const members = await activeMembers(db, trip.id);
  const user = c.var.user;

  if (!members.some((m) => m.user_id === user.id)) {
    if (typeof body.memberId === 'string') {
      // "That's me": attach this account to a person who was added by name.
      const claimed = await db
        .prepare('UPDATE trip_members SET user_id = ? WHERE id = ? AND trip_id = ? AND user_id IS NULL AND removed_at IS NULL')
        .bind(user.id, body.memberId, trip.id)
        .run();
      if (claimed.meta.changes !== 1) fail(409, 'Someone else already joined as that person. Pick another, or join as someone new.');
    } else {
      if (members.length >= MAX_MEMBERS) fail(400, `A trip can have up to ${MAX_MEMBERS} people.`);
      await db
        .prepare('INSERT INTO trip_members (id, trip_id, name, user_id, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(randomId(), trip.id, user.name, user.id, Date.now())
        .run();
    }
  }
  return c.json({ tripId: trip.id });
});

// Everything below needs an account ------------------------------------------

trips.use('/trips/*', requireUser);
trips.use('/trips', requireUser);

trips.get('/trips', async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT t.id, t.name, t.emoji, t.currency, t.archived_at, t.created_at,
       (SELECT COUNT(*) FROM trip_members WHERE trip_id = t.id AND removed_at IS NULL) AS member_count,
       (SELECT COALESCE(SUM(amount_minor), 0) FROM expenses
          WHERE trip_id = t.id AND deleted_at IS NULL AND kind = 'expense') AS total_minor,
       (SELECT COALESCE(SUM(amount_minor), 0) FROM expenses
          WHERE trip_id = t.id AND deleted_at IS NULL AND paid_by = m.id) AS paid_minor,
       (SELECT COALESCE(SUM(s.amount_minor), 0) FROM expense_shares s JOIN expenses e ON e.id = s.expense_id
          WHERE e.trip_id = t.id AND e.deleted_at IS NULL AND s.member_id = m.id) AS share_minor
     FROM trip_members m JOIN trips t ON t.id = m.trip_id
     WHERE m.user_id = ? AND m.removed_at IS NULL
     ORDER BY t.created_at DESC`,
  )
    .bind(c.var.user.id)
    .all<Record<string, never>>();

  return c.json({
    trips: rows.results.map(
      (r): TripSummary => ({
        id: r.id,
        name: r.name,
        emoji: r.emoji,
        currency: r.currency,
        archived: r.archived_at !== null,
        createdAt: r.created_at,
        memberCount: r.member_count,
        totalMinor: r.total_minor,
        myBalanceMinor: r.paid_minor - r.share_minor,
      }),
    ),
  });
});

trips.post('/trips', async (c) => {
  const body = await readJson(c);
  const name = cleanName(body.name, 'a trip name', 60);
  const emoji = typeof body.emoji === 'string' && (TRIP_EMOJI as readonly string[]).includes(body.emoji) ? body.emoji : TRIP_EMOJI[0];
  if (typeof body.currency !== 'string' || !CURRENCY_CODES.includes(body.currency)) fail(400, 'Pick a currency.');

  const user = c.var.user;
  const people = Array.isArray(body.people) ? body.people.map((p) => cleanName(p, 'each person’s name')) : [];
  if (people.length + 1 > MAX_MEMBERS) fail(400, `A trip can have up to ${MAX_MEMBERS} people.`);
  const names = [user.name, ...people].map((n) => n.toLowerCase());
  if (new Set(names).size !== names.length) fail(409, 'Two people have the same name. Change one so you can tell them apart.');

  const db = c.env.DB;
  const tripId = randomId();
  const myMemberId = randomId();
  const now = Date.now();
  await db.batch([
    db
      .prepare('INSERT INTO trips (id, name, emoji, currency, invite_token, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(tripId, name, emoji, body.currency, randomId(24), user.id, now),
    db
      .prepare('INSERT INTO trip_members (id, trip_id, name, user_id, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(myMemberId, tripId, user.name, user.id, now),
    ...people.map((person, i) =>
      db
        .prepare('INSERT INTO trip_members (id, trip_id, name, user_id, created_at) VALUES (?, ?, ?, NULL, ?)')
        .bind(randomId(), tripId, person, now + 1 + i),
    ),
  ]);
  return c.json(await loadTrip(db, tripId, myMemberId));
});

trips.get('/trips/:id', async (c) => {
  const me = await myMembership(c, c.req.param('id'));
  return c.json(await loadTrip(c.env.DB, c.req.param('id'), me.id));
});

trips.patch('/trips/:id', async (c) => {
  const tripId = c.req.param('id');
  const me = await myMembership(c, tripId);
  const body = await readJson(c);
  const db = c.env.DB;
  const statements: D1PreparedStatement[] = [];

  if (body.name !== undefined) {
    statements.push(db.prepare('UPDATE trips SET name = ? WHERE id = ?').bind(cleanName(body.name, 'a trip name', 60), tripId));
  }
  if (typeof body.emoji === 'string' && (TRIP_EMOJI as readonly string[]).includes(body.emoji)) {
    statements.push(db.prepare('UPDATE trips SET emoji = ? WHERE id = ?').bind(body.emoji, tripId));
  }
  if (typeof body.archived === 'boolean') {
    statements.push(db.prepare('UPDATE trips SET archived_at = ? WHERE id = ?').bind(body.archived ? Date.now() : null, tripId));
  }
  if (statements.length > 0) await db.batch(statements);
  return c.json(await loadTrip(db, tripId, me.id));
});

// People ---------------------------------------------------------------------

trips.post('/trips/:id/members', async (c) => {
  const tripId = c.req.param('id');
  const me = await myMembership(c, tripId);
  const name = cleanName((await readJson(c)).name, 'a name');
  const db = c.env.DB;
  const members = await activeMembers(db, tripId);
  if (members.length >= MAX_MEMBERS) fail(400, `A trip can have up to ${MAX_MEMBERS} people.`);
  assertNameFree(members, name);
  await db
    .prepare('INSERT INTO trip_members (id, trip_id, name, user_id, created_at) VALUES (?, ?, ?, NULL, ?)')
    .bind(randomId(), tripId, name, Date.now())
    .run();
  return c.json(await loadTrip(db, tripId, me.id));
});

trips.patch('/trips/:id/members/:memberId', async (c) => {
  const tripId = c.req.param('id');
  const memberId = c.req.param('memberId');
  const me = await myMembership(c, tripId);
  const name = cleanName((await readJson(c)).name, 'a name');
  const db = c.env.DB;
  const members = await activeMembers(db, tripId);
  if (!members.some((m) => m.id === memberId)) fail(404, 'That person is not on this trip.');
  assertNameFree(members, name, memberId);
  await db.prepare('UPDATE trip_members SET name = ? WHERE id = ? AND trip_id = ?').bind(name, memberId, tripId).run();
  return c.json(await loadTrip(db, tripId, me.id));
});

trips.delete('/trips/:id/members/:memberId', async (c) => {
  const tripId = c.req.param('id');
  const memberId = c.req.param('memberId');
  const me = await myMembership(c, tripId);
  if (memberId === me.id) fail(400, 'You cannot remove yourself from a trip.');
  const db = c.env.DB;
  const used = await db
    .prepare(
      `SELECT 1 FROM expenses e LEFT JOIN expense_shares s ON s.expense_id = e.id
       WHERE e.trip_id = ? AND e.deleted_at IS NULL AND (e.paid_by = ? OR s.member_id = ?) LIMIT 1`,
    )
    .bind(tripId, memberId, memberId)
    .first();
  if (used) fail(409, 'This person is part of some expenses. Delete or edit those first.');
  await db
    .prepare('UPDATE trip_members SET removed_at = ? WHERE id = ? AND trip_id = ? AND removed_at IS NULL')
    .bind(Date.now(), memberId, tripId)
    .run();
  return c.json(await loadTrip(db, tripId, me.id));
});

/**
 * Detach an account from a person on the trip. Used when a friend loses their
 * passkey: they make a new account, open the invite link and pick themselves
 * again. Their expenses stay attached to the person, not the account.
 */
trips.post('/trips/:id/members/:memberId/unlink', async (c) => {
  const tripId = c.req.param('id');
  const memberId = c.req.param('memberId');
  const me = await myMembership(c, tripId);
  if (memberId === me.id) fail(400, 'You cannot unlink yourself.');
  await c.env.DB.prepare('UPDATE trip_members SET user_id = NULL WHERE id = ? AND trip_id = ? AND removed_at IS NULL')
    .bind(memberId, tripId)
    .run();
  return c.json(await loadTrip(c.env.DB, tripId, me.id));
});

// Expenses -------------------------------------------------------------------

trips.post('/trips/:id/expenses', async (c) => {
  const tripId = c.req.param('id');
  const me = await myMembership(c, tripId);
  const db = c.env.DB;
  const memberIds = new Set((await activeMembers(db, tripId)).map((m) => m.id));
  const expenseId = randomId();
  const { fields: f, shareStatements } = expenseStatements(db, expenseId, memberIds, await readJson(c));
  const now = Date.now();
  await db.batch([
    db
      .prepare(
        `INSERT INTO expenses (id, trip_id, kind, description, amount_minor, paid_by, split_type, category, spent_on, created_by, created_at, updated_at)
         VALUES (?, ?, 'expense', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(expenseId, tripId, f.description, f.amountMinor, f.paidBy, f.splitType, f.category, f.spentOn, me.id, now, now),
    ...shareStatements,
  ]);
  return c.json(await loadTrip(db, tripId, me.id));
});

trips.put('/trips/:id/expenses/:expenseId', async (c) => {
  const tripId = c.req.param('id');
  const expenseId = c.req.param('expenseId');
  const me = await myMembership(c, tripId);
  const db = c.env.DB;
  const existing = await db
    .prepare("SELECT id FROM expenses WHERE id = ? AND trip_id = ? AND kind = 'expense' AND deleted_at IS NULL")
    .bind(expenseId, tripId)
    .first();
  if (!existing) fail(404, 'That expense no longer exists.');
  const memberIds = new Set((await activeMembers(db, tripId)).map((m) => m.id));
  const { fields: f, shareStatements } = expenseStatements(db, expenseId, memberIds, await readJson(c));
  await db.batch([
    db
      .prepare(
        `UPDATE expenses SET description = ?, amount_minor = ?, paid_by = ?, split_type = ?, category = ?, spent_on = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(f.description, f.amountMinor, f.paidBy, f.splitType, f.category, f.spentOn, Date.now(), expenseId),
    db.prepare('DELETE FROM expense_shares WHERE expense_id = ?').bind(expenseId),
    ...shareStatements,
  ]);
  return c.json(await loadTrip(db, tripId, me.id));
});

/** Deletes an expense or a settle-up payment. Kept in the database, hidden from the app. */
trips.delete('/trips/:id/expenses/:expenseId', async (c) => {
  const tripId = c.req.param('id');
  const me = await myMembership(c, tripId);
  await c.env.DB.prepare('UPDATE expenses SET deleted_at = ? WHERE id = ? AND trip_id = ? AND deleted_at IS NULL')
    .bind(Date.now(), c.req.param('expenseId'), tripId)
    .run();
  return c.json(await loadTrip(c.env.DB, tripId, me.id));
});

/** Record that one person paid another back. */
trips.post('/trips/:id/settlements', async (c) => {
  const tripId = c.req.param('id');
  const me = await myMembership(c, tripId);
  const body = await readJson(c);
  const db = c.env.DB;
  const memberIds = new Set((await activeMembers(db, tripId)).map((m) => m.id));
  const { from, to } = body;
  if (typeof from !== 'string' || typeof to !== 'string' || !memberIds.has(from) || !memberIds.has(to)) {
    fail(400, 'Pick who paid and who received.');
  }
  if (from === to) fail(400, 'Pick two different people.');
  const amountMinor = parseAmount(body.amountMinor);
  const spentOn = parseDate(body.spentOn);
  const expenseId = randomId();
  const now = Date.now();
  await db.batch([
    db
      .prepare(
        `INSERT INTO expenses (id, trip_id, kind, description, amount_minor, paid_by, split_type, category, spent_on, created_by, created_at, updated_at)
         VALUES (?, ?, 'settlement', 'Payment', ?, ?, 'exact', 'other', ?, ?, ?, ?)`,
      )
      .bind(expenseId, tripId, amountMinor, from, spentOn, me.id, now, now),
    db.prepare('INSERT INTO expense_shares (expense_id, member_id, amount_minor, input_value) VALUES (?, ?, ?, NULL)').bind(expenseId, to, amountMinor),
  ]);
  return c.json(await loadTrip(db, tripId, me.id));
});
