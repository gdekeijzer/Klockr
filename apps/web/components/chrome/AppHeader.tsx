import Link from 'next/link';
import type { ReactNode } from 'react';
import { Logo } from '../brand/Logo';
import { Icon } from '../Icon';
import styles from './chrome.module.css';

export interface HeaderTab {
  readonly key: string;
  readonly label: string;
  readonly href: string;
}

/**
 * Shared header of the operational/management views (Show and Event frames): brand, view tabs,
 * context path, status chips and the clock. Purely presentational; callers decide which tabs
 * the current access may see.
 */
export function AppHeader(props: {
  tabs: readonly HeaderTab[];
  active: string;
  tabsLabel: string;
  context: ReactNode;
  status: ReactNode;
  clock: string;
}) {
  return (
    <header className={styles.header}>
      <span className={styles.brand}>
        <Logo height={20} />
      </span>
      <nav className={styles.tabs} aria-label={props.tabsLabel}>
        {props.tabs.map((t) => (
          <Link
            key={t.key}
            className={styles.tab}
            href={t.href}
            aria-current={props.active === t.key ? 'page' : undefined}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      <div className={styles.context}>{props.context}</div>
      <div className={styles.right}>
        {props.status}
        <div className={styles.clock}>
          <Icon name="clock" size={16} />
          <span className="visually-hidden">Current time</span>
          <span className={`${styles.time} mono`}>{props.clock}</span>
        </div>
      </div>
    </header>
  );
}

/** Explicit connection-loss banner (operational views): what is disabled and what continues. */
export function OfflineBanner({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className={styles.offline} data-testid="offline-banner">
      <Icon name="offline" />
      <span>{children}</span>
    </div>
  );
}

/** Full-page access notice (revoked, no access, refused view) with the brand. */
export function AccessNotice(props: {
  title: string;
  children: ReactNode;
  testId?: string;
  bare?: boolean;
}) {
  return (
    <main className={styles.notice} data-testid={props.testId}>
      {!props.bare && (
        <span className={styles.brand}>
          <Logo height={22} />
        </span>
      )}
      <h1>{props.title}</h1>
      <p>{props.children}</p>
    </main>
  );
}

export { styles as chromeStyles };
