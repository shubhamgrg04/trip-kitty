// The phone's own copy of every trip, and the loop that keeps it in step with
// the server. See shared/sync.ts for how the two sides fit together.
//
// Saved on the device, per account (IndexedDB):
//   meta     this device's sync id, the next change number, when it last synced
//   server   the newest copy of each trip the server sent
//   pending  changes made here that the server has not confirmed, oldest first
//
// Screens read the server copy with the pending changes replayed on top, so a
// change shows the moment it is made, online or not. Tabs of the app open on the
// same device share the saved copy and tell each other when it changes.

import { applyMutation, rebase, type Trips } from '../shared/apply';
import { MAX_MUTATIONS_PER_SYNC, MutationError, newId, type Mutation, type MutationBody } from '../shared/sync';
import type { ExpenseInput, TripDetail, User } from '../shared/types';
import { api, ApiError } from './api';
import { deleteKV, openKV, type KV } from './local/idb';

interface Meta {
  clientId: string;
  nextId: number;
  lastSyncedAt: number | null;
}

export interface SyncStatus {
  /**
   * idle: in step with the server as of lastSyncedAt. offline: the server could not be
   * reached; changes wait on the phone. error: the server had a problem; it tries again.
   * signed-out: the server no longer knows this session.
   */
  state: 'idle' | 'syncing' | 'offline' | 'error' | 'signed-out';
  /** Changes made here that the server has not confirmed yet. */
  pending: number;
  lastSyncedAt: number | null;
}

export interface LocalSnapshot {
  /** False until the saved copy has been read from the device. */
  ready: boolean;
  trips: Trips;
  /** Expenses and payments with a change not yet confirmed by the server. */
  unsynced: Set<string>;
  status: SyncStatus;
}

const dbName = (userId: string) => `trip-kitty-${userId}`;
const POLL_MS = 20_000;

let user: User | null = null;
let kv: KV | null = null;
let channel: BroadcastChannel | null = null;
/** Bumped on every sign-in and sign-out, so work started for one account never lands in another's. */
let generation = 0;

let meta: Meta | null = null;
let server: Record<string, TripDetail> = {};
let pending: Mutation[] = [];

const EMPTY: LocalSnapshot = { ready: false, trips: new Map(), unsynced: new Set(), status: { state: 'idle', pending: 0, lastSyncedAt: null } };
let snapshot = EMPTY;
const listeners = new Set<() => void>();

export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const getSnapshot = () => snapshot;

function publish(next: Partial<LocalSnapshot>) {
  snapshot = { ...snapshot, ...next };
  listeners.forEach((listener) => listener());
}

function unsyncedIds(queue: Mutation[]): Set<string> {
  const ids = new Set<string>();
  for (const m of queue) if ('expenseId' in m.args) ids.add(m.args.expenseId);
  return ids;
}

/** Work out what the screens show from what is saved. */
function rebuild() {
  if (!user) return;
  publish({
    trips: rebase(server, pending, user),
    unsynced: unsyncedIds(pending),
    status: { ...snapshot.status, pending: pending.length, lastSyncedAt: meta?.lastSyncedAt ?? null },
  });
}

function setState(state: SyncStatus['state']) {
  if (snapshot.status.state !== state) publish({ status: { ...snapshot.status, state } });
}

async function reload() {
  if (!kv) return;
  const [m, s, p] = await kv.get<unknown>(['meta', 'server', 'pending']);
  meta = m as Meta;
  server = (s as Record<string, TripDetail>) ?? {};
  pending = (p as Mutation[]) ?? [];
  rebuild();
}

// Callbacks for the signed-in session ------------------------------------------

let onSignedOut: () => void = () => {};
let onUserChanged: (user: User) => void = () => {};
export function setSessionHandlers(handlers: { signedOut: () => void; userChanged: (user: User) => void }) {
  onSignedOut = handlers.signedOut;
  onUserChanged = handlers.userChanged;
}

/** Changes the server turned down, with the reason to show. */
const rejectedListeners = new Set<(messages: string[]) => void>();
export function onRejectedChanges(listener: (messages: string[]) => void) {
  rejectedListeners.add(listener);
  return () => {
    rejectedListeners.delete(listener);
  };
}

// Opening and closing an account's copy -----------------------------------------

/** Open this account's saved trips and start syncing. Safe to call again for the same account. */
export async function startLocal(next: User) {
  if (user?.id === next.id && kv) {
    user = next;
    rebuild();
    return;
  }
  stopLocal();
  const gen = generation;
  user = next;
  let db: KV;
  try {
    db = await openKV(dbName(next.id));
  } catch {
    // Private browsing in some browsers has no IndexedDB. The app still works online; nothing is kept.
    return;
  }
  if (gen !== generation) return db.close();
  kv = db;
  await kv.update<[Meta | undefined]>(['meta'], ([m]) => [m ?? { clientId: newId(), nextId: 1, lastSyncedAt: null }]);
  await reload();
  if (gen !== generation) return;
  channel = new BroadcastChannel(dbName(next.id));
  channel.onmessage = () => void reload();
  publish({ ready: true });
  startTriggers();
  syncSoon(0);
  // Ask the browser not to clear the saved trips when the phone is short of space.
  void navigator.storage?.persist?.().catch(() => {});
}

/** Stop syncing and close the saved copy. Everything stays on the device for next time. */
export function stopLocal() {
  generation++;
  stopTriggers();
  channel?.close();
  channel = null;
  kv?.close();
  kv = null;
  user = null;
  meta = null;
  server = {};
  pending = [];
  publish(EMPTY);
}

/** Remove everything this account saved on the device. */
export async function eraseLocal(userId: string) {
  stopLocal();
  await deleteKV(dbName(userId));
  try {
    localStorage.removeItem(lastTripKey(userId));
  } catch {
    // Storage blocked: nothing to remove.
  }
}

// The trip to open first ---------------------------------------------------------

const lastTripKey = (userId: string) => `trip-kitty:last-trip:${userId}`;

export function rememberTrip(tripId: string) {
  if (!user) return;
  try {
    localStorage.setItem(lastTripKey(user.id), tripId);
  } catch {
    // Storage blocked: the newest trip opens instead.
  }
}

/** The trip you had open last, if it is still on the go; otherwise the newest one on the go. */
export function latestTrip(trips: Trips): TripDetail | undefined {
  let last: string | null = null;
  try {
    last = user ? localStorage.getItem(lastTripKey(user.id)) : null;
  } catch {
    // Storage blocked.
  }
  const current = [...trips.values()].filter((t) => !t.archived);
  return current.find((t) => t.id === last) ?? current.sort((a, b) => b.createdAt - a.createdAt)[0];
}

// Making changes ---------------------------------------------------------------------

/**
 * Save a change on the phone and queue it for the server. It is tried on a copy
 * first, so a problem (a split that does not add up) shows as an error at once.
 */
async function commit(body: MutationBody): Promise<void> {
  if (!kv || !user) throw new MutationError('Your trips are still opening. Try again in a moment.');
  const m = { ...body, id: 0, at: Date.now() } as Mutation;
  applyMutation(structuredClone(snapshot.trips), m, user);
  const [nextMeta, nextPending] = await kv.update<[Meta, Mutation[] | undefined]>(['meta', 'pending'], ([mt, queue]) => {
    m.id = mt.nextId;
    return [{ ...mt, nextId: mt.nextId + 1 }, [...(queue ?? []), m]];
  });
  meta = nextMeta;
  pending = nextPending ?? [];
  rebuild();
  channel?.postMessage('changed');
  syncSoon(250);
}

function tripNow(tripId: string): TripDetail {
  const trip = snapshot.trips.get(tripId);
  if (!trip) throw new MutationError('That trip is not on this phone any more.');
  return trip;
}

function assertNameFree(trip: TripDetail, name: string, exceptId?: string) {
  const clean = name.trim().replace(/\s+/g, ' ').toLowerCase();
  if (trip.members.some((m) => !m.removed && m.id !== exceptId && m.name.toLowerCase() === clean)) {
    throw new MutationError(`${name.trim()} is already on this trip.`);
  }
}

export const changes = {
  /** Returns the new trip's id. */
  async createTrip(input: { name: string; emoji: string; currency: string; people: string[] }): Promise<string> {
    const tripId = newId();
    const people = input.people.map((name) => ({ id: newId(), name }));
    await commit({ name: 'createTrip', args: { tripId, myMemberId: newId(), name: input.name, emoji: input.emoji, currency: input.currency, people } });
    return tripId;
  },
  updateTrip: (tripId: string, patch: { name?: string; emoji?: string; archived?: boolean; startDate?: string | null; endDate?: string | null }) => commit({ name: 'updateTrip', args: { tripId, ...patch } }),

  async addMember(tripId: string, name: string) {
    assertNameFree(tripNow(tripId), name);
    await commit({ name: 'addMember', args: { tripId, memberId: newId(), name } });
  },
  renameMember: (tripId: string, memberId: string, name: string) => commit({ name: 'renameMember', args: { tripId, memberId, name } }),
  removeMember: (tripId: string, memberId: string) => commit({ name: 'removeMember', args: { tripId, memberId } }),
  unlinkMember: (tripId: string, memberId: string) => commit({ name: 'unlinkMember', args: { tripId, memberId } }),

  addExpense: (tripId: string, input: ExpenseInput) => commit({ name: 'addExpense', args: { tripId, expenseId: newId(), input } }),
  updateExpense: (tripId: string, expenseId: string, input: ExpenseInput) => commit({ name: 'updateExpense', args: { tripId, expenseId, input } }),
  deleteExpense: (tripId: string, expenseId: string) => commit({ name: 'deleteExpense', args: { tripId, expenseId } }),
  settle: (tripId: string, input: { from: string; to: string; amountMinor: number; spentOn: string }) =>
    commit({ name: 'settle', args: { tripId, expenseId: newId(), ...input } }),
};

// Syncing ---------------------------------------------------------------------------

let current: Promise<boolean> | null = null;
let queued: Promise<boolean> | null = null;
let timer: number | undefined;
let retryDelay = 0;

/** Sync after `delay` ms, replacing any sync already scheduled. */
export function syncSoon(delay = 0) {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => void syncNow(), delay);
}

/** Sync now. If a sync is running, one more runs after it. Resolves true if it reached the server. */
export function syncNow(): Promise<boolean> {
  if (!current) {
    current = runSync().finally(() => {
      current = null;
    });
    return current;
  }
  queued ??= current.then(() => {
    queued = null;
    return syncNow();
  });
  return queued;
}

/** Only one tab syncs at a time, so two tabs never send the same changes together. */
function withLock<T>(userId: string, work: () => Promise<T>): Promise<T> {
  return navigator.locks ? navigator.locks.request(`${dbName(userId)}:sync`, work) : work();
}

async function runSync(): Promise<boolean> {
  const gen = generation;
  if (!kv || !user) return false;
  const store = kv;
  setState('syncing');
  try {
    await withLock(user.id, async () => {
      // Keep going while there is more to send: a long queue, or changes made while the last request was out.
      for (let round = 0; round < 50 && gen === generation; round++) {
        const [m, s, p] = await store.get<unknown>(['meta', 'server', 'pending']);
        const sent = ((p as Mutation[]) ?? []).slice(0, MAX_MUTATIONS_PER_SYNC);
        const versions = Object.fromEntries(Object.values((s as Record<string, TripDetail>) ?? {}).map((t) => [t.id, t.version]));
        const reply = await api.sync({ clientId: (m as Meta).clientId, mutations: sent, versions });
        if (gen !== generation) return;

        const [nextMeta, nextServer, nextPending] = await store.update<[Meta, Record<string, TripDetail> | undefined, Mutation[] | undefined]>(
          ['meta', 'server', 'pending'],
          ([mt, sv, queue]) => {
            const fresh = new Map(reply.trips.map((t) => [t.id, t]));
            const kept: Record<string, TripDetail> = {};
            for (const id of reply.tripIds) {
              const trip = fresh.get(id) ?? sv?.[id];
              if (trip) kept[id] = trip;
            }
            return [{ ...mt, lastSyncedAt: Date.now() }, kept, (queue ?? []).filter((x) => x.id > reply.lastMutationId)];
          },
        );
        meta = nextMeta;
        server = nextServer ?? {};
        pending = nextPending ?? [];
        rebuild();
        channel?.postMessage('changed');
        if (reply.user.name !== user?.name || reply.user.email !== user?.email) onUserChanged(reply.user);
        if (reply.rejected.length > 0) rejectedListeners.forEach((listener) => listener(reply.rejected.map((r) => r.message)));

        const progressed = sent.length === 0 || reply.lastMutationId >= sent[0].id;
        if (pending.length === 0 || !progressed) break;
      }
    });
    if (gen !== generation) return false;
    retryDelay = 0;
    setState('idle');
    return true;
  } catch (error) {
    if (gen !== generation) return false;
    if (error instanceof ApiError && error.status === 401) {
      // Keep everything on the phone: signing back in carries on from here.
      setState('signed-out');
      onSignedOut();
      return false;
    }
    if (error instanceof ApiError && error.status === 409) {
      // This device id is taken by another account: pick a new one and send again.
      await store.update<[Meta]>(['meta'], ([mt]) => [{ ...mt, clientId: newId() }]);
      syncSoon(0);
      return false;
    }
    setState(error instanceof ApiError && error.status === 0 ? 'offline' : 'error');
    retryDelay = Math.min(60_000, retryDelay ? retryDelay * 2 : 2_000);
    syncSoon(retryDelay);
    return false;
  }
}

// When to sync: on opening, after each change, when the phone comes back online or
// the app comes back to the front, and every 20 seconds while it is on screen.

let poll: number | undefined;
const visible = () => document.visibilityState === 'visible';
const onOnline = () => syncSoon(0);
const onOffline = () => setState('offline');
const onVisibility = () => visible() && syncSoon(0);

function startTriggers() {
  window.addEventListener('online', onOnline);
  window.addEventListener('focus', onOnline);
  window.addEventListener('offline', onOffline);
  document.addEventListener('visibilitychange', onVisibility);
  poll = window.setInterval(() => visible() && syncSoon(0), POLL_MS);
}

function stopTriggers() {
  window.removeEventListener('online', onOnline);
  window.removeEventListener('focus', onOnline);
  window.removeEventListener('offline', onOffline);
  document.removeEventListener('visibilitychange', onVisibility);
  window.clearInterval(poll);
  window.clearTimeout(timer);
}
