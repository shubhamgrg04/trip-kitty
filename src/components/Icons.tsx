import type { ReactNode } from 'react';
import type { CategoryId } from '../../shared/types';

/** 24 x 24 line icons, drawn in the current text colour. Always decorative: the label next to them says what they mean. */
function Icon({ children, size = 24 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export const BackIcon = () => (
  <Icon>
    <path d="M19 12H5M11 6l-6 6 6 6" />
  </Icon>
);
export const CloseIcon = () => (
  <Icon size={20}>
    <path d="M6 6l12 12M18 6L6 18" />
  </Icon>
);
export const MenuIcon = () => (
  <Icon>
    <path d="M4 7h16M4 12h16M4 17h10" />
  </Icon>
);
export const LinkIcon = () => (
  <Icon size={22}>
    <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1.4 1.4M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1.4-1.4" />
  </Icon>
);
export const MailIcon = () => (
  <Icon size={22}>
    <rect x="3.5" y="5.5" width="17" height="13" rx="2.5" />
    <path d="M4 7l8 6 8-6" />
  </Icon>
);
export const KeyIcon = () => (
  <Icon size={22}>
    <circle cx="8" cy="15" r="4" />
    <path d="M11 12l8-8M16 7l2.5 2.5M14 9l2 2" />
  </Icon>
);
export const DevicesIcon = () => (
  <Icon size={22}>
    <rect x="3" y="5" width="12" height="9" rx="1.5" />
    <path d="M1.5 17h15" />
    <rect x="16.5" y="9" width="6" height="11" rx="1.5" />
  </Icon>
);
export const HomeScreenIcon = () => (
  <Icon size={22}>
    <rect x="6" y="2.5" width="12" height="19" rx="2.5" />
    <path d="M12 8.5v6M9 11.5h6" />
  </Icon>
);
export const SignOutIcon = () => (
  <Icon size={22}>
    <path d="M14 4H6.5A1.5 1.5 0 0 0 5 5.5v13A1.5 1.5 0 0 0 6.5 20H14M10 12h10M16.5 8.5 20 12l-3.5 3.5" />
  </Icon>
);
export const SettingsIcon = () => (
  <Icon>
    <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
    <circle cx="15" cy="7" r="2.2" />
    <circle cx="9" cy="17" r="2.2" />
  </Icon>
);
export const PaymentIcon = () => (
  <Icon size={22}>
    <path d="M4 8h15l-3.5-3.5M20 16H5l3.5 3.5" />
  </Icon>
);

const CATEGORY_PATHS: Record<CategoryId, ReactNode> = {
  food: (
    <>
      <path d="M3.5 12h17a8.5 8.5 0 0 1-17 0z" />
      <path d="M9 3.5c-1 1.3 1 2.4 0 4M14.5 3.5c-1 1.3 1 2.4 0 4" />
    </>
  ),
  transport: (
    <>
      <path d="M5 17H3.5v-4.5L6 7h12l2.5 5.5V17H19M9 17h6M3.5 12.5h17" />
      <circle cx="7" cy="17" r="2" />
      <circle cx="17" cy="17" r="2" />
    </>
  ),
  stay: (
    <>
      <path d="M3 19V6M3 15h18v4M21 15v-2a3 3 0 0 0-3-3h-7v5" />
      <circle cx="7" cy="11.5" r="1.8" />
    </>
  ),
  activities: (
    <>
      <path d="M3.5 7h17v3a2 2 0 0 0 0 4v3h-17v-3a2 2 0 0 0 0-4z" />
      <path d="M14 7.5v1.5M14 11.2v1.6M14 15v1.5" />
    </>
  ),
  shopping: (
    <>
      <path d="M5 8h14l-1.2 12H6.2z" />
      <path d="M9 10.5V7a3 3 0 0 1 6 0v3.5" />
    </>
  ),
  other: (
    <>
      <path d="M6 3h12v18l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4L6 21z" />
      <path d="M9.5 8h5M9.5 12h5M9.5 16h2.5" />
    </>
  ),
};

/** Each category's colour, used behind its icon. */
export const CATEGORY_HUE: Record<CategoryId, string> = {
  food: 'pink',
  transport: 'blue',
  stay: 'olive',
  activities: 'orange',
  shopping: 'mustard',
  other: 'stone',
};

const isCategory = (id: string): id is CategoryId => id in CATEGORY_PATHS;

/** Anything not recognised draws as "other". */
export function CategoryIcon({ category, size }: { category: string; size?: number }) {
  return <Icon size={size}>{CATEGORY_PATHS[isCategory(category) ? category : 'other']}</Icon>;
}

/** The category icon on its colour, as a round badge. */
export function CategoryBadge({ category, small }: { category: string; small?: boolean }) {
  const hue = CATEGORY_HUE[isCategory(category) ? category : 'other'];
  return (
    <span className={`badge hue-${hue} ${small ? 'badge-sm' : ''}`} aria-hidden="true">
      <CategoryIcon category={category} size={small ? 18 : 22} />
    </span>
  );
}
