'use client';

import type { ReactNode } from 'react';
import { usePreference, writePreference } from '../../../../lib/storage';
import editor from './editor.module.css';

const KEY = 'klockr.master.section.';

/**
 * GUI pass (2026-12-10): a foldable Master inspector section. Folded, the summary line still
 * shows the effective value and its source, so nothing inherited or overridden becomes invisible
 * (CLAUDE.md §6). Native `<details>` (keyboard and screen-reader friendly); the open state is
 * remembered per section in this browser.
 */
export function InspectorSection(props: {
  readonly id: string;
  readonly label: string;
  readonly summary: ReactNode;
  readonly defaultOpen?: boolean;
  readonly testId?: string;
  readonly children: ReactNode;
}) {
  const stored = usePreference(KEY + props.id);
  const open = stored === null ? (props.defaultOpen ?? false) : stored === 'open';

  return (
    <details
      className={editor.disclosure}
      open={open}
      data-testid={props.testId}
      onToggle={(e) => {
        const next = e.currentTarget.open;
        if (next !== open) writePreference(KEY + props.id, next ? 'open' : 'closed');
      }}
    >
      <summary className={editor.disclosureSummary}>
        <span className="label">{props.label}</span>
        <span className={editor.disclosureValue}>{props.summary}</span>
      </summary>
      <div className={editor.disclosureBody}>{props.children}</div>
    </details>
  );
}
