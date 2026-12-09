import { Hono } from 'hono';
import { involved, messageFor, type ExpenseEvent, type TripFacts } from '../shared/notify';
import { requireUser } from './auth';
import { type AppEnv, type Ctx, fail, fromBase64Url, readJson } from './util';
import { generateVapidKeys, importVapidKeys, isPushEndpoint, sendPush, type PushSubscriptionKeys, type VapidKeys } from './webpush';

// Notifications on phones. A device turns them on in Account: the browser makes a
// push subscription with our public key, and the app sends it here. After each
// sync, worker/sync.ts hands over what changed and notifyExpenseChanges tells
// the people each change involves.

/** A phone that is off keeps its notifications this long before the push service gives up. */
const TTL_SECONDS = 2 * 24 * 3600;
/** Devices with notifications on, per account. Past this, the oldest goes. */
const MAX_DEVICES = 10;
/** Pushes sent after one sync, to stay well inside a Worker's limit on outgoing requests. */
const MAX_PUSHES = 40;

// Keys -------------------------------------------------------------------------

let cachedKeys: Promise<VapidKeys> | null = null;

/** The server's VAPID key pair, made and saved the first time it is needed. */
export function vapidKeys(db: D1Database): Promise<VapidKeys> {
  cachedKeys ??= (async () => {
    const read = () => db.prepare("SELECT value FROM server_keys WHERE name = 'vapid'").first<{ value: string }>();
    let row = await read();
    if (!row) {
      // Two requests may get here at once; the first insert wins and both read it back.
      const made = await generateVapidKeys();
      await db.prepare("INSERT OR IGNORE INTO server_keys (name, value, created_at) VALUES ('vapid', ?, ?)").bind(JSON.stringify(made), Date.now()).run();
      row = await read();
      if (!row) throw new Error('Could not save the push keys.');
    }
    return importVapidKeys(JSON.parse(row.value));
  })().catch((error) => {
    cachedKeys = null;
    throw error;
  });
  return cachedKeys;
}

/**
 * How the push services can reach whoever runs the app: its own address. Apple turns
 * down anything but a mailto: or https: URL, which only matters once deployed.
 */
function subject(origin: string) {
  return origin.startsWith('https:') ? origin : 'mailto:notifications@localhost';
}

// Routes -------------------------------------------------------------------------

function readSubscription(body: Record<string, unknown>): PushSubscriptionKeys {
  const keys = (body.keys ?? {}) as Record<string, unknown>;
  const valid = (value: unknown, bytes: number) => {
    try {
      return typeof value === 'string' && fromBase64Url(value).length === bytes;
    } catch {
      return false;
    }
  };
  if (!isPushEndpoint(body.endpoint)) fail(400, 'This browser’s notification service is not supported.');
  if (!valid(keys.p256dh, 65) || !valid(keys.auth, 16)) fail(400, 'The request was not valid.');
  return { endpoint: body.endpoint, p256dh: keys.p256dh as string, auth: keys.auth as string };
}

export const push = new Hono<AppEnv>();

push.get('/push/key', requireUser, async (c) => c.json({ publicKey: (await vapidKeys(c.env.DB)).publicKey }));

/** Save this device's subscription for the signed-in account. Sent again each time the app opens, which keeps it current. */
push.put('/push/subscription', requireUser, async (c) => {
  const body = await readJson(c);
  const sub = readSubscription(body);
  const db = c.env.DB;
  const userId = c.var.user.id;
  const now = Date.now();
  const statements = [
    db
      .prepare(
        `INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, updated_at = excluded.updated_at`,
      )
      .bind(sub.endpoint, userId, sub.p256dh, sub.auth, now, now),
    db
      .prepare(
        `DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint NOT IN
         (SELECT endpoint FROM push_subscriptions WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?)`,
      )
      .bind(userId, userId, MAX_DEVICES),
  ];
  // The browser swapped its subscription for a new one: forget the old.
  if (typeof body.replaces === 'string' && body.replaces !== sub.endpoint) {
    statements.unshift(db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').bind(body.replaces, userId));
  }
  await db.batch(statements);
  // The phone checks it subscribed with this key; if the server's changed, it subscribes again.
  return c.json({ publicKey: (await vapidKeys(db)).publicKey });
});

push.delete('/push/subscription', requireUser, async (c) => {
  const body = await readJson(c);
  if (typeof body.endpoint !== 'string') fail(400, 'The request was not valid.');
  await c.env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').bind(body.endpoint, c.var.user.id).run();
  return c.json({ ok: true });
});

// Sending -------------------------------------------------------------------------

interface MemberRow {
  id: string;
  name: string;
  user_id: string | null;
  removed_at: number | null;
}

interface SubscriptionRow {
  endpoint: string;
  user_id: string;
  p256dh: string;
  auth: string;
}

/**
 * Tell everyone the changes involve, on every device where they turned notifications
 * on. Runs after the sync has answered, so a slow push service never holds up the app.
 */
export async function notifyExpenseChanges(c: Ctx, events: ExpenseEvent[]) {
  if (events.length === 0) return;
  const db = c.env.DB;
  const origin = new URL(c.req.url).origin;

  const byTrip = new Map<string, ExpenseEvent[]>();
  for (const e of events) byTrip.set(e.tripId, [...(byTrip.get(e.tripId) ?? []), e]);

  const outgoing: { sub: SubscriptionRow; message: ReturnType<typeof messageFor> }[] = [];
  for (const [tripId, tripEvents] of byTrip) {
    const [tripRows, memberRows, subRows] = await db.batch([
      db.prepare('SELECT id, name, emoji, currency FROM trips WHERE id = ?').bind(tripId),
      db.prepare('SELECT id, name, user_id, removed_at FROM trip_members WHERE trip_id = ?').bind(tripId),
      db
        .prepare(
          `SELECT s.endpoint, s.user_id, s.p256dh, s.auth FROM push_subscriptions s
           JOIN trip_members m ON m.user_id = s.user_id WHERE m.trip_id = ? AND m.removed_at IS NULL`,
        )
        .bind(tripId),
    ]);
    const tripRow = tripRows.results[0] as Omit<TripFacts, 'members'> | undefined;
    if (!tripRow || subRows.results.length === 0) continue;
    const members = memberRows.results as MemberRow[];
    const trip: TripFacts = { ...tripRow, members: members.map((m) => ({ id: m.id, name: m.name })) };

    // Each person on the trip who has a device to tell, and the changes that involve them.
    const forMember = new Map<string, ExpenseEvent[]>();
    for (const e of tripEvents) {
      for (const memberId of involved(e)) forMember.set(memberId, [...(forMember.get(memberId) ?? []), e]);
    }
    for (const [memberId, theirs] of forMember) {
      const member = members.find((m) => m.id === memberId);
      if (!member?.user_id || member.removed_at !== null) continue;
      const message = messageFor(theirs, memberId, trip);
      for (const sub of subRows.results as SubscriptionRow[]) if (sub.user_id === member.user_id) outgoing.push({ sub, message });
    }
  }
  if (outgoing.length === 0) return;
  if (outgoing.length > MAX_PUSHES) console.warn(`Sending ${MAX_PUSHES} of ${outgoing.length} notifications; the rest were dropped.`);

  const keys = await vapidKeys(db);
  const results = await Promise.allSettled(
    outgoing.slice(0, MAX_PUSHES).map(async ({ sub, message }) => {
      const result = await sendPush(sub, JSON.stringify(message), keys, subject(origin), { ttl: TTL_SECONDS, topic: message.tag });
      return { sub, result };
    }),
  );

  const gone: string[] = [];
  for (const r of results) {
    if (r.status === 'rejected') console.error('A notification could not be sent.', r.reason);
    else if (r.value.result === 'gone') gone.push(r.value.sub.endpoint);
  }
  // Uninstalled, or notifications turned off in the phone's settings: stop trying.
  if (gone.length) await db.batch(gone.map((endpoint) => db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(endpoint)));
}
