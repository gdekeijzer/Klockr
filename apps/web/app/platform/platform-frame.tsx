'use client';

import type { PlatformCapabilityDto, PlatformMeResponse } from '@klockr/contracts';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { Logo } from '../../components/brand/Logo';
import { platformSignOut, regenerateRecoveryCodes } from '../../lib/api';
import home from '../home.module.css';
import { PlatformContext, type Can } from './platform-context';
import styles from './platform.module.css';
import { useStepUp } from './step-up';

interface NavItem {
  readonly href: string;
  readonly label: string;
  /** Shown only with this capability (the server checks regardless). */
  readonly needs: PlatformCapabilityDto;
  /** Only where this environment offers demo Events (KLOCKR_DEMOS). */
  readonly demosOnly?: boolean;
}

/** Portal sections (docs/V1_1_PLATFORM_ADMIN.md §5). */
const NAV: readonly NavItem[] = [
  { href: '/platform', label: 'Dashboard', needs: 'platform.read' },
  { href: '/platform/accounts', label: 'Accounts', needs: 'platform.read' },
  { href: '/platform/shows', label: 'Shows & Events', needs: 'platform.read' },
  { href: '/platform/demos', label: 'Demos', needs: 'platform.read', demosOnly: true },
  { href: '/platform/access', label: 'Access', needs: 'platform.read' },
  { href: '/platform/lifecycle', label: 'Lifecycle', needs: 'platform.read' },
  { href: '/platform/abuse', label: 'Abuse', needs: 'platform.read' },
  { href: '/platform/audit', label: 'Audit', needs: 'platform.read' },
  { href: '/platform/system', label: 'System', needs: 'platform.read' },
  { href: '/platform/settings', label: 'Settings', needs: 'platform.read' },
  { href: '/platform/staff', label: 'Staff', needs: 'platform.staff.manage' },
];

const isActive = (pathname: string, href: string) =>
  href === '/platform' ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);

/**
 * V1.1 slice 11b: the platform portal frame — header (brand, role, account, recovery codes,
 * leave), left navigation rail and the section content. Opens only inside a platform session.
 */
export function PlatformFrame(props: {
  readonly me: PlatformMeResponse;
  readonly onSessionEnded: () => void;
  readonly children: ReactNode;
}) {
  const { me, onSessionEnded } = props;
  const pathname = usePathname();
  const [version, setVersion] = useState(0);
  const [codes, setCodes] = useState<readonly string[] | null>(null);
  const { withStepUp, dialog } = useStepUp();
  const refresh = useCallback(() => {
    setVersion((v) => v + 1);
  }, []);
  const value = useMemo(() => {
    const capabilities = me.staff?.capabilities ?? [];
    const can: Can = (c) => capabilities.includes(c);
    return { me, can, version, refresh, sessionEnded: onSessionEnded };
  }, [me, version, refresh, onSessionEnded]);

  return (
    <PlatformContext.Provider value={value}>
      <div className={styles.frame}>
        <header className={styles.frameHeader}>
          <Link href="/" className={`${home.brand} ${styles.brand}`}>
            <Logo height={20} />
          </Link>
          <span className={styles.frameTitle}>Platform</span>
          <span className={styles.roleChip} data-testid="staff-role">
            {me.staff?.role}
          </span>
          <span className={styles.muted}>{me.account?.email}</span>
          <span className={styles.headerActions}>
            <button
              type="button"
              className={home.secondary}
              onClick={() => {
                withStepUp(regenerateRecoveryCodes).then(
                  (r) => {
                    setCodes(r.recoveryCodes);
                  },
                  () => undefined,
                );
              }}
            >
              New recovery codes
            </button>
            <button
              type="button"
              className={home.secondary}
              data-testid="platform-sign-out"
              onClick={() => {
                void platformSignOut().finally(onSessionEnded);
              }}
            >
              Leave platform
            </button>
          </span>
        </header>
        <nav className={styles.rail} aria-label="Platform sections">
          {NAV.filter((n) => value.can(n.needs) && (!n.demosOnly || me.demos)).map((n) => (
            <Link
              key={n.href}
              href={n.href}
              className={styles.railLink}
              aria-current={isActive(pathname, n.href) ? 'page' : undefined}
            >
              {n.label}
            </Link>
          ))}
        </nav>
        <main className={styles.content}>
          {dialog}
          {codes && (
            <section className={styles.confirm} aria-label="New recovery codes">
              <p>
                <strong>Your new recovery codes</strong> (the old ones no longer work). They are
                shown only now: store them in your password manager.
              </p>
              <ul className={styles.codes} data-testid="recovery-codes">
                {codes.map((c) => (
                  <li key={c}>
                    <code>{c}</code>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                className={home.secondary}
                onClick={() => {
                  setCodes(null);
                }}
              >
                I have stored them
              </button>
            </section>
          )}
          {props.children}
        </main>
      </div>
    </PlatformContext.Provider>
  );
}
