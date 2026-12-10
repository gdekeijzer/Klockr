'use client';

import home from '../home.module.css';
import styles from './platform.module.css';

export const PAGE_SIZE = 50;

/** Previous/next paging of a portal list (50 per page); hidden for a single page. */
export function Pager(props: {
  readonly offset: number;
  readonly total: number;
  readonly onChange: (offset: number) => void;
}) {
  const { offset, total } = props;
  if (total <= PAGE_SIZE) return null;
  return (
    <div className={styles.pager}>
      <button
        type="button"
        className={home.secondary}
        disabled={offset === 0}
        onClick={() => {
          props.onChange(Math.max(0, offset - PAGE_SIZE));
        }}
      >
        Previous
      </button>
      <span className={styles.muted}>
        {offset + 1}–{Math.min(offset + PAGE_SIZE, total)} of {total}
      </span>
      <button
        type="button"
        className={home.secondary}
        disabled={offset + PAGE_SIZE >= total}
        onClick={() => {
          props.onChange(offset + PAGE_SIZE);
        }}
      >
        Next
      </button>
    </div>
  );
}
