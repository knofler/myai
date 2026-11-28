// BrandMark — the myAI logo lockup used in the shell.
//
// WHY this exists (operator, 2026-09-12: "myAI icon can be made better more
// prominent"): the app shell rendered the brand as bare text — `myAI`, or a
// lone lowercase `m` when the rail was collapsed — while a real mark sat unused
// in public/icon.svg. A text-only brand reads as a heading, not an identity,
// and the collapsed rail's solitary `m` was unrecognisable as a logo at all.
//
// The badge deliberately mirrors public/icon.svg (same squircle, same coral
// gradient, same wordmark treatment) so the favicon, the installed-PWA icon and
// the in-app mark are visibly the SAME object rather than three near-misses.
// Inline SVG, not <img>: it needs no extra request, scales crisply at any DPR,
// and inherits the page's colour transitions.

import { PWA_ICONS } from '@/lib/pwa';

interface BrandMarkProps {
  /** Badge edge length in px. The wordmark scales with it. */
  size?: number;
  /** Render the "myAI" wordmark beside the badge. */
  withWordmark?: boolean;
  className?: string;
}

export function BrandMark({ size = 28, withWordmark = false, className }: BrandMarkProps) {
  return (
    <span className={`inline-flex items-center gap-2 ${className ?? ''}`}>
      {/* The vermilion myAI mark: the SAME image as the home-screen icon (operator, 10 Nov 2026:
          the old coral "m" tile read as a different app). Decorative: every call site wraps this
          in a link that already carries an accessible name. */}
      {/* eslint-disable-next-line @next/next/no-img-element -- a 180px PNG shown at 26-30px; next/image adds nothing */}
      <img
        src={PWA_ICONS.touch}
        width={size}
        height={size}
        alt=""
        aria-hidden="true"
        decoding="async"
        className="shrink-0 rounded-[22%]"
      />
      {withWordmark && (
        <span
          className="text-lg font-bold leading-none tracking-tight text-brand-orange"
          style={{ fontSize: Math.round(size * 0.64) }}
        >
          myAI
        </span>
      )}
    </span>
  );
}
