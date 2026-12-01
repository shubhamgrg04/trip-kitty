import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from 'react';

// A handful of screens does not need a routing library: this is the History API
// plus a pattern matcher.

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

/** How many screens deep we are since the app opened, so Back knows if it has somewhere to go. */
let depth = 0;
window.addEventListener('popstate', () => {
  depth = Math.max(0, depth - 1);
  notify();
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function navigate(to: string, options: { replace?: boolean } = {}) {
  if (options.replace) history.replaceState(null, '', to);
  else {
    history.pushState(null, '', to);
    depth++;
  }
  window.scrollTo(0, 0);
  notify();
}

/** Go back one screen, or to `fallback` when the app was opened directly on this screen. */
export function goBack(fallback: string) {
  if (depth > 0) history.back();
  else navigate(fallback, { replace: true });
}

export function usePath(): string {
  return useSyncExternalStore(subscribe, () => location.pathname);
}

export function useSearch(): URLSearchParams {
  const search = useSyncExternalStore(subscribe, () => location.search);
  return new URLSearchParams(search);
}

/** match('/trips/:id', '/trips/abc') -> { id: 'abc' } */
export function match(pattern: string, path: string): Record<string, string> | null {
  const want = pattern.split('/');
  const got = path.replace(/\/+$/, '').split('/');
  if (want.length !== got.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < want.length; i++) {
    if (want[i].startsWith(':')) params[want[i].slice(1)] = decodeURIComponent(got[i]);
    else if (want[i] !== got[i]) return null;
  }
  return params;
}

export function Link({ to, replace, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string; replace?: boolean }) {
  function handle(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event);
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    navigate(to, { replace });
  }
  return <a href={to} onClick={handle} {...rest} />;
}
