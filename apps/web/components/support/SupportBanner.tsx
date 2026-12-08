'use client';

import type { SupportState } from '@klockr/contracts';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { endImpersonation, fetchMe } from '../../lib/api';
import styles from './support.module.css';

const MARKER = 'klockr_support_active=1';

/**
 * Persistent SUPPORT / IMPERSONATING banner (docs/ADMIN_PORTAL.md): visible on every page while a
 * Platform Admin acts as someone else, with the target, the end time and an Exit back to the
 * support portal. Only checks with the server when the (secret-free) marker cookie is present,
 * so ordinary visitors and display Boards make no extra request.
 */
export function SupportBanner() {
  const pathname = usePathname();
  const [state, setState] = useState<{
    email: string;
    impersonation: NonNullable<SupportState['impersonation']>;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    // No marker, no impersonation: nothing to ask (a banner left from an impersonation that
    // just expired stays until the next full page load, which errs on the visible side).
    if (!document.cookie.split('; ').includes(MARKER)) return;
    fetchMe().then(
      (me) => {
        if (cancelled) return;
        setState(
          me?.support.impersonation
            ? { email: me.account.email, impersonation: me.support.impersonation }
            : null,
        );
      },
      () => {
        if (!cancelled) setState(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [pathname]);

  if (!state) return null;
  const ends = new Date(state.impersonation.expiresAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
  return (
    <div className={styles.banner} role="status" data-testid="support-banner">
      <strong className={styles.badge}>SUPPORT · IMPERSONATING</strong>
      <span>
        Acting as <strong data-testid="support-target">{state.email}</strong> — every action is
        recorded as {state.impersonation.adminEmail}. Ends at {ends}.
      </span>
      <button
        type="button"
        className={styles.exit}
        onClick={() => {
          void endImpersonation()
            .catch(() => undefined)
            .then(() => {
              // A full page load on purpose: every open connection of the impersonated user
              // closes and no client state survives the exit.
              // eslint-disable-next-line @next/next/no-location-assign-relative-destination
              window.location.assign('/platform');
            });
        }}
      >
        Exit support
      </button>
    </div>
  );
}
