import { chipColor, type ChipSpec } from '@klockr/ui';

/** Status chip: text carries the meaning, color reinforces it (UI_COMPONENTS §2). */
export function Chip({ spec, testId }: { spec: ChipSpec; testId?: string }) {
  const color = chipColor[spec.variant];
  return (
    <span
      data-testid={testId}
      data-variant={spec.variant}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        minHeight: 24,
        padding: '2px 10px',
        borderRadius: 'var(--k-radius-pill)',
        border: `1px solid color-mix(in srgb, ${color} 45%, transparent)`,
        background: `color-mix(in srgb, ${color} 7%, transparent)`,
        color,
        fontSize: 11,
        fontWeight: 700,
        letterSpacing: '0.08em',
        whiteSpace: 'nowrap',
      }}
    >
      <span aria-hidden style={{ width: 7, height: 7, borderRadius: 999, background: color }} />
      {spec.label}
    </span>
  );
}
