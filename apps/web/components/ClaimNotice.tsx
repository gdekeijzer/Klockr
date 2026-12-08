'use client';

import type { MeResponse } from '@klockr/contracts';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ApiError, claimScope, fetchMe, type Scope } from '../lib/api';
import { formatRemaining } from '../lib/format-remaining';
import styles from './ClaimNotice.module.css';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Anonymous Show/Event notice with a Claim action (FUNCTIONAL_DESIGN §32/33). Management views
 * only — never on Speaker/Public Boards. Claiming needs a signed-in Account and this browser's
 * anonymous owner credential; without a session it leads to sign-in and back.
 */
export function ClaimNotice(props: {
  scope: Scope;
  ownership: 'anonymous' | 'account';
  /** Cleanup eligibility of an anonymous Show; Events have none (browser-bound). */
  expiresAt: number | null;
  now: number;
  variant: 'bar' | 'panel';
}) {
  const pathname = usePathname();
  const [me, setMe] = useState<MeResponse | null | undefined>(undefined);
  const [claimed, setClaimed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (props.ownership !== 'anonymous') return;
    fetchMe().then(setMe, () => {
      setMe(null);
    });
  }, [props.ownership]);

  const noun = props.scope.kind === 'show' ? 'Show' : 'Event';
  if (props.ownership === 'account' || claimed) {
    return props.variant === 'panel' || claimed ? (
      <div className={styles[props.variant]} data-testid="claim-notice" data-state="claimed">
        <span>
          {claimed ? `${noun} claimed. ` : ''}Saved in{' '}
          <Link href="/account" className={styles.link}>
            your account
          </Link>
          .
        </span>
      </div>
    ) : null;
  }

  const remaining = props.expiresAt === null ? null : props.expiresAt - props.now;
  const soon = remaining !== null && remaining < DAY_MS;

  async function claim() {
    setBusy(true);
    setError(null);
    try {
      await claimScope(props.scope);
      setClaimed(true);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : `Could not claim this ${noun}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className={styles[props.variant]}
      data-testid="claim-notice"
      data-state={soon ? 'expiring' : 'anonymous'}
      role="region"
      aria-label={`Anonymous ${noun}`}
    >
      <span>
        <strong>Anonymous {noun}</strong>
        {remaining !== null ? (
          <>
            {' · '}
            <span className={soon ? styles.soon : undefined}>
              Expires in {formatRemaining(remaining)}
            </span>
          </>
        ) : (
          ' · only this browser can manage it'
        )}
      </span>
      {me === null && (
        <Link
          className={styles.action}
          href={`/login?returnTo=${encodeURIComponent(pathname)}`}
          data-testid="claim-sign-in"
        >
          Sign in to claim
        </Link>
      )}
      {me && (
        <button
          type="button"
          className={styles.action}
          disabled={busy}
          onClick={() => void claim()}
          data-testid="claim-button"
          title={`Keep this ${noun} in the account ${me.account.email}`}
        >
          {busy ? 'Claiming…' : `Claim ${noun}`}
        </button>
      )}
      {error && (
        <span role="alert" className={styles.error}>
          {error}
        </span>
      )}
    </div>
  );
}
