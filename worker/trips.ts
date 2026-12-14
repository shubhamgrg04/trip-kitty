import { Hono } from 'hono';
import { MAX_MEMBERS } from '../shared/sync';
import type { Expense, InvitePreview, Member, TripDetail } from '../shared/types';
import { currentUser, requireUser } from './auth';
import { type AppEnv, type Ctx, fail, randomId, readJson } from './util';

// Changes to trips arrive through /api/sync (worker/sync.ts). This file reads
// trips, and handles invite links, which need the server.

interface MemberRow {
  id: string;
  name: string;
  user_id: string | null;
  removed_at: number | null;
}

/** The signed-in person's membership of this trip. 404 if they are not on it, so trip ids leak nothing. */
async function myMembership(c: Ctx, tripId: string): Promise<{ id: string }> {
  const row = await c.env.DB.prepare('SELECT id FROM trip_members WHERE trip_id = ? AND user_id = ? AND removed_at IS NULL')
    .bind(tripId, c.var.user.id)
    .first<{ id: string }>();
  if (!row) fail(404, 'That trip does not exist, or you are not on it.');
  return row;
}

async function activeMembers(db: D1Database, tripId: string): Promise<MemberRow[]> {
  const rows = await db
    .prepare('SELECT id, name, user_id, removed_at FROM trip_members WHERE trip_id = ? AND removed_at IS NULL ORDER BY created_at, id')
    .bind(tripId)
    .all<MemberRow>();
  return rows.results;
}

/** The whole trip as the app sees it, including people taken off it (marked removed). */
export async function loadTrip(db: D1Database, tripId: string, myMemberId: string): Promise<TripDetail> {
  const [trip, members, expenses, shares] = await db.batch([
    db.prepare('SELECT id, name, emoji, currency, invite_token, archived_at, start_date, end_date, created_at, version FROM trips WHERE id = ?').bind(tripId),
    // Each person's UPI ID comes from the account that joined as them, and is shared only while they are on the trip.
    db
      .prepare(
        `SELECT m.id, m.name, m.user_id, m.removed_at, CASE WHEN m.removed_at IS NULL THEN u.upi_id END AS upi_id
         FROM trip_members m LEFT JOIN users u ON u.id = m.user_id WHERE m.trip_id = ? ORDER BY m.created_at, m.id`,
      )
      .bind(tripId),
    db
      .prepare(
        `SELECT id, kind, description, amount_minor, paid_by, split_type, category, spent_on, created_by, created_at
         FROM expenses WHERE trip_id = ? AND deleted_at IS NULL ORDER BY spent_on DESC, created_at DESC, id DESC`,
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

  const t = trip.results[0] as {
    id: string;
    name: string;
    emoji: string;
    currency: string;
    invite_token: string;
    archived_at: number | null;
    start_date: string | null;
    end_date: string | null;
    created_at: number;
    version: number;
  };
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
    startDate: t.start_date,
    endDate: t.end_date,
    createdAt: t.created_at,
    inviteToken: t.invite_token,
    myMemberId,
    members: (members.results as (MemberRow & { upi_id: string | null })[]).map(
      (m): Member => ({ id: m.id, name: m.name, joined: m.user_id !== null, removed: m.removed_at !== null, upiId: m.upi_id }),
    ),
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
    version: t.version,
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
  // Everyone else's phone sees the new person on its next sync.
  const bump = db.prepare('UPDATE trips SET version = version + 1 WHERE id = ?').bind(trip.id);

  if (!members.some((m) => m.user_id === user.id)) {
    if (typeof body.memberId === 'string') {
      // "That's me": attach this account to a person who was added by name.
      const [claimed] = await db.batch([
        db
          .prepare('UPDATE trip_members SET user_id = ? WHERE id = ? AND trip_id = ? AND user_id IS NULL AND removed_at IS NULL')
          .bind(user.id, body.memberId, trip.id),
        bump,
      ]);
      if (claimed.meta.changes !== 1) fail(409, 'Someone else already joined as that person. Pick another, or join as someone new.');
    } else {
      if (members.length >= MAX_MEMBERS) fail(400, `A trip can have up to ${MAX_MEMBERS} people.`);
      await db.batch([
        db
          .prepare('INSERT INTO trip_members (id, trip_id, name, user_id, created_at) VALUES (?, ?, ?, ?, ?)')
          .bind(randomId(), trip.id, user.name, user.id, Date.now()),
        bump,
      ]);
    }
  }
  return c.json({ tripId: trip.id });
});

// Reading one trip ------------------------------------------------------------

trips.get('/trips/:id', requireUser, async (c) => {
  const me = await myMembership(c, c.req.param('id'));
  return c.json(await loadTrip(c.env.DB, c.req.param('id'), me.id));
});
