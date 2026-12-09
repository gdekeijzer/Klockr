/**
 * KLOCKR brand mark and wordmark (vector; docs/DESIGN_SYSTEM.md §4 "Logo"). The same artwork is
 * shipped as static files in public/brand/ for the landing page, favicon and external use.
 * The mark is KLOCKR blue; the wordmark follows the surrounding text color.
 */
const MARK = (
  <>
    <path d="M6.4 3h6l-3.2 26h-6z" fill="var(--k-accent-blue)" />
    <path d="M12.3 13.4 24.2 3H31L15.9 17.3z" fill="var(--k-accent-blue)" />
    <path d="M13.4 16.6l3.9-3.1L28.6 29h-6.9z" fill="#93C5FD" />
  </>
);

const WORD_WIDTH = 129.5;
const WORD =
  'M2.2 0V24 M17 0L4.4 14.87 M7.5 11.04L17.6 24 M24.4 0V21.8H36.2 M41.59 12.0a9.8 9.8 0 1 0 19.6 0a9.8 9.8 0 1 0 -19.6 0Z M83.66 4.72A9.8 9.8 0 1 0 83.66 19.28 M92.0 0V24 M106.8 0L94.2 14.87 M97.3 11.04L107.4 24 M114.2 24V2.2H122.0a6.4 6.4 0 0 1 0 12.8H114.2 M121.5 15.0L129.0 24';

/** The K mark alone (Board corners, compact chrome, favicon). */
export function LogoMark({ size = 24, title }: { size?: number; title?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      width={size}
      height={size}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      {MARK}
    </svg>
  );
}

/** Mark + wordmark. `height` is the rendered height in px; the accessible name is "KLOCKR". */
export function Logo({ height = 24, mark = true }: { height?: number; mark?: boolean }) {
  const offset = mark ? 42 : 0;
  const width = offset + WORD_WIDTH;
  return (
    <svg
      viewBox={`0 0 ${String(width)} 32`}
      height={height}
      width={(height * width) / 32}
      role="img"
      aria-label="KLOCKR"
      focusable="false"
    >
      {mark && MARK}
      <path
        transform={`translate(${String(offset)} 4)`}
        d={WORD}
        fill="none"
        stroke="currentColor"
        strokeWidth={4.4}
        strokeLinejoin="miter"
      />
    </svg>
  );
}
