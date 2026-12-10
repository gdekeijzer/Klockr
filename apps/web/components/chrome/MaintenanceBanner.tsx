'use client';

import type { PublicNotice } from '@klockr/contracts';
import { useEffect, useState } from 'react';
import { fetchNotice } from '../../lib/api';
import { Icon } from '../Icon';
import styles from './chrome.module.css';

/** How often an open view checks for a changed banner. Never on the live timing path. */
const POLL_MS = 5 * 60 * 1000;

/**
 * V1.1 slice 11e: the platform maintenance banner (§5.9) in the Operator/Master/Event frames —
 * never on Speaker or Public Boards. Plain text only. Failures to load are silent: the notice is
 * informational and must not disturb a live view.
 */
export function MaintenanceBanner() {
  const [notice, setNotice] = useState<PublicNotice | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let alive = true;
    const load = () => {
      fetchNotice().then(
        (n) => {
          if (alive) setNotice(n);
        },
        () => undefined,
      );
    };
    load();
    const poll = setInterval(load, POLL_MS);
    const tick = setInterval(() => {
      setNow(Date.now());
    }, 30_000);
    return () => {
      alive = false;
      clearInterval(poll);
      clearInterval(tick);
    };
  }, []);

  const banner = notice?.banner;
  if (!banner || (banner.endsAt !== null && banner.endsAt <= now)) return null;
  return (
    <div role="status" className={styles.maintenance} data-testid="maintenance-banner">
      <Icon name="message" />
      <span>{banner.text}</span>
    </div>
  );
}
