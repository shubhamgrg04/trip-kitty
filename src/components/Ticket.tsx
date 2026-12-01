import type { ReactNode } from 'react';

/**
 * The one decorative shape in the app: a ticket with a tear line between its
 * two halves. Used for the trip header, the invite and the welcome example.
 */
export function Ticket({ top, bottom, label }: { top: ReactNode; bottom: ReactNode; label?: string }) {
  return (
    <section className="ticket" aria-label={label}>
      <div className="ticket-top">{top}</div>
      <div className="ticket-tear" aria-hidden="true" />
      <div className="ticket-bottom">{bottom}</div>
    </section>
  );
}
