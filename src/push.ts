// Notifications on this device: turning them on and off, and keeping the server's
// copy of this device's subscription current. The service worker shows them
// (public/push-sw.js); the server decides who hears about what (worker/push.ts).

import { api } from './api';

export type PushState =
  /** This browser cannot get notifications at all. */
  | 'unsupported'
  /** iPhone or iPad in a browser tab: notifications only work from the home-screen app. */
  | 'install-first'
  /** No service worker, as when running `npm run dev`. */
  | 'no-worker'
  /** Notifications were refused for this site; only the phone's settings can undo that. */
  | 'blocked'
  | 'off'
  | 'on';

const isApple = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const installed = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

/** The service worker, once it is running. Gives up after a few seconds: in development there is none. */
async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  const timeout = new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 4000));
  return Promise.race([navigator.serviceWorker.ready, timeout]);
}

/** This device's subscription, if it has one. Answers at once, with no waiting for a service worker to start. */
async function currentSubscription() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return { reg: undefined, sub: null };
  const reg = await navigator.serviceWorker.getRegistration();
  return { reg, sub: (await reg?.pushManager.getSubscription()) ?? null };
}

export async function pushState(): Promise<PushState> {
  if (!('PushManager' in window) || !('Notification' in window)) return isApple() && !installed() ? 'install-first' : 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  const reg = await registration();
  if (!reg) return 'no-worker';
  const sub = await reg.pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

function sameKey(sub: PushSubscription, publicKey: string): boolean {
  const current = sub.options.applicationServerKey;
  if (!current) return false;
  const a = new Uint8Array(current);
  const b = fromBase64Url(publicKey);
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

async function subscribe(reg: ServiceWorkerRegistration, publicKey: string): Promise<PushSubscription> {
  try {
    return await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromBase64Url(publicKey) });
  } catch {
    // The browser's own message ("push service error") would mean nothing to anyone.
    throw new Error('This device could not sign up for notifications. Check your connection and try again.');
  }
}

/** Ask for permission, subscribe, and tell the server. Resolves to the state afterwards. */
export async function turnOnPush(): Promise<PushState> {
  // Asked first, straight from the tap: Safari only shows the prompt in answer to one.
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'blocked' : 'off';
  const reg = await registration();
  if (!reg) return 'no-worker';

  const publicKey = await api.pushKey();
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, publicKey)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await subscribe(reg, publicKey);
  try {
    await api.savePushSubscription(sub.toJSON());
  } catch (error) {
    // Not saved, so nothing would arrive: leave it off rather than look on.
    await sub.unsubscribe().catch(() => {});
    throw error;
  }
  return 'on';
}

/** Stop notifications on this device. */
export async function turnOffPush(): Promise<PushState> {
  const { sub } = await currentSubscription();
  if (sub) {
    // If the server is out of reach it still learns: its next push here bounces, and it forgets the device.
    await api.removePushSubscription(sub.endpoint).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  }
  return pushState();
}

/**
 * Send this device's subscription to the server again. Run when the app opens, so
 * that a device that signed in to a different account, or whose subscription the
 * server dropped, is put right; and if the server's key changed, subscribe again.
 */
export async function refreshPush(): Promise<void> {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const { reg, sub } = await currentSubscription();
  if (!reg || !sub) return;
  const publicKey = await api.savePushSubscription(sub.toJSON());
  if (sameKey(sub, publicKey)) return;
  await sub.unsubscribe();
  const fresh = await subscribe(reg, publicKey);
  await api.savePushSubscription(fresh.toJSON(), sub.endpoint);
}

/** What the service worker asks of an open copy of the app. */
export function listenToServiceWorker(handlers: { open: (path: string) => void; sync: () => void }) {
  if (!('serviceWorker' in navigator)) return () => {};
  const onMessage = (event: MessageEvent) => {
    const data = event.data as { type?: string; path?: unknown } | null;
    if (data?.type === 'trip-kitty:open' && typeof data.path === 'string' && data.path.startsWith('/')) handlers.open(data.path);
    if (data?.type === 'trip-kitty:sync') handlers.sync();
  };
  navigator.serviceWorker.addEventListener('message', onMessage);
  return () => navigator.serviceWorker.removeEventListener('message', onMessage);
}
