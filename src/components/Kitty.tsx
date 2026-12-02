/**
 * The Trip Kitty character: a flat cat head with two dot eyes. It stands in for
 * people (one colour and shape each) and shows up on the big cards, where its
 * eyes say how your balance is doing.
 */

export const HUES = ['pink', 'blue', 'olive', 'orange', 'forest', 'stone', 'mustard', 'rust'] as const;
export type Hue = (typeof HUES)[number];

/** look: glancing sideways. down: reading the card below. happy: you get money back. sleepy: settled, or the trip is over. */
export type Mood = 'look' | 'down' | 'up' | 'happy' | 'sleepy';

const DARK_HUES: Hue[] = ['forest', 'rust'];

// Three head shapes on a 48 x 48 grid. The round stroke in the body colour softens the ear tips.
const SHAPES = [
  // Round head
  'M7 27L8.5 7L19.5 13.5Q24 12.5 28.5 13.5L39.5 7L41 27A17 16.5 0 0 1 7 27Z',
  // Loaf: a box with ears, sitting flat
  'M8 45V10L18.5 15.5H29.5L40 10V45Z',
  // Wide and low
  'M5 30L7.5 12L17 18Q24 16.5 31 18L40.5 12L43 30A19 13.5 0 0 1 5 30Z',
];
const EYE_Y = [28, 28, 30];

const GAZE: Record<'look' | 'down' | 'up', [number, number]> = {
  look: [1.7, 0.2],
  down: [0.5, 1.8],
  up: [0.9, -1.8],
};

export function Kitty({
  hue = 'pink',
  mood = 'look',
  shape = 0,
  className,
  title,
}: {
  hue?: Hue;
  mood?: Mood;
  shape?: number;
  className?: string;
  /** Leave out for decoration; screen readers then skip it. */
  title?: string;
}) {
  const s = shape % SHAPES.length;
  const y = EYE_Y[s];
  const lid = DARK_HUES.includes(hue) ? 'var(--kitty-eye)' : 'var(--kitty-ink)';
  return (
    <svg
      viewBox="0 0 48 48"
      className={`kitty ${className ?? ''}`}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <path d={SHAPES[s]} fill={`var(--hue-${hue})`} stroke={`var(--hue-${hue})`} strokeWidth="3" strokeLinejoin="round" />
      {mood === 'happy' || mood === 'sleepy' ? (
        <g fill="none" stroke={lid} strokeWidth="2.6" strokeLinecap="round">
          {[17.5, 30.5].map((x) =>
            mood === 'happy' ? (
              <path key={x} d={`M${x - 4.2} ${y + 1.5}Q${x} ${y - 3.5} ${x + 4.2} ${y + 1.5}`} />
            ) : (
              <path key={x} d={`M${x - 4.2} ${y - 1}Q${x} ${y + 3.5} ${x + 4.2} ${y - 1}`} />
            ),
          )}
        </g>
      ) : (
        [17.5, 30.5].map((x) => (
          <g key={x}>
            <circle cx={x} cy={y} r="5.3" fill="var(--kitty-eye)" />
            <circle cx={x + GAZE[mood][0]} cy={y + GAZE[mood][1]} r="3" fill="var(--kitty-ink)" />
          </g>
        ))
      )}
    </svg>
  );
}

/** A stable colour for something with an id, such as a trip, from the four bright hues. */
export function hueFor(id: string): Hue {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return (['pink', 'blue', 'olive', 'orange'] as const)[Math.abs(hash) % 4];
}

/** A kitty that stands out on a card of the given colour. */
export const companionHue = (card: Hue): Hue => (card === 'pink' ? 'blue' : 'pink');
