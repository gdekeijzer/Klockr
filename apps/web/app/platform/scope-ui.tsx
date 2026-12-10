'use client';

import type { AccessTypeDto, PlatformScopeDto } from '@klockr/contracts';
import Link from 'next/link';
import { time } from './platform-context';
import styles from './platform.module.css';

export const ACCESS_LABEL: Record<AccessTypeDto, string> = {
  anonymous_owner: 'Owner link (anonymous Show)',
  anonymous_event_owner: 'Owner link (anonymous Event)',
  member: 'Member',
  role_link: 'Role link',
  board_share: 'Board share',
  api_credential: 'API credential',
  device: 'Device',
};

/** One Show/Event line of the list. */
export function ScopeLine(props: { readonly scope: PlatformScopeDto }) {
  const { scope } = props;
  return (
    <>
      <Link className={styles.rowLink} href={`/platform/shows/${scope.kind}/${scope.id}`}>
        {scope.title}
      </Link>
      <span className={styles.badge}>{scope.kind === 'event' ? 'Event' : 'Show'}</span>
      {scope.deletedAt !== null && <span className={styles.badgeDanger}>deleted</span>}
      <span className={styles.muted}>
        {scope.ownership === 'account' ? `owner ${scope.owners.join(', ') || '—'}` : 'anonymous'}
        {scope.eventName ? ` · in ${scope.eventName}` : ''} · last active {time(scope.lastActiveAt)}
      </span>
    </>
  );
}
