import { useRef, type MouseEvent, type PointerEvent } from 'react';

// Sideways swipes with a finger. Vertical drags stay scrolls, and a drag that
// turns out to be a swipe never counts as a tap on the row it started on.

/** Swipes starting this close to the screen's sides are left to the phone's own back gesture. */
const EDGE = 24;

export function useSwipe({
  onSwipe,
  onDrag,
}: {
  /** 1: to the next one (the finger moved left). -1: to the one before (it moved right). */
  onSwipe: (direction: 1 | -1) => void;
  /** How far the finger has moved sideways while it is down, then 0 when it lets go. */
  onDrag?: (dx: number) => void;
}) {
  const start = useRef<{ x: number; y: number; t: number; id: number } | null>(null);
  const sideways = useRef(false);
  /** Clicks before this time came from a swipe, not a tap. */
  const swallowUntil = useRef(0);

  function end() {
    start.current = null;
    if (sideways.current) onDrag?.(0);
    sideways.current = false;
  }

  return {
    onPointerDown(event: PointerEvent) {
      if (event.pointerType !== 'touch' || !event.isPrimary) return;
      // Leave typing, the drawer and sheets alone.
      if ((event.target as Element).closest('input, textarea, select, dialog')) return;
      if (event.clientX < EDGE || event.clientX > window.innerWidth - EDGE) return;
      start.current = { x: event.clientX, y: event.clientY, t: event.timeStamp, id: event.pointerId };
      sideways.current = false;
    },

    onPointerMove(event: PointerEvent) {
      const s = start.current;
      if (!s || event.pointerId !== s.id) return;
      const dx = event.clientX - s.x;
      const dy = event.clientY - s.y;
      if (!sideways.current) {
        // Mostly up or down: a scroll. Stop watching this finger.
        if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
          start.current = null;
          return;
        }
        if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
        sideways.current = true;
      }
      onDrag?.(dx);
    },

    onPointerUp(event: PointerEvent) {
      const s = start.current;
      if (!s || event.pointerId !== s.id) return;
      const wasSideways = sideways.current;
      end();
      if (!wasSideways) return;
      swallowUntil.current = event.timeStamp + 400;
      const dx = event.clientX - s.x;
      // Far enough, or a quick flick.
      const far = Math.abs(dx) > Math.min(96, window.innerWidth * 0.25);
      const flick = Math.abs(dx) > 40 && event.timeStamp - s.t < 250;
      if (far || flick) onSwipe(dx < 0 ? 1 : -1);
    },

    // The browser took over, usually to scroll.
    onPointerCancel: end,

    onClickCapture(event: MouseEvent) {
      if (event.timeStamp < swallowUntil.current) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
  };
}
