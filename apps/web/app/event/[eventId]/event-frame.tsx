'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { Chip } from '../../../components/Chip';
import { ClaimNotice } from '../../../components/ClaimNotice';
import {
  AccessNotice,
  AppHeader,
  OfflineBanner,
  chromeStyles,
} from '../../../components/chrome/AppHeader';
import { DemoBar } from '../../../components/demo/DemoBar';
import { MaintenanceBanner } from '../../../components/chrome/MaintenanceBanner';
import { connectionChip } from '../../../components/connection';
import { accessChip, can } from '../../../lib/access';
import type { EventRealtime } from '../../../lib/use-realtime';
import styles from '../../show/[showId]/show.module.css';
import ev from './event.module.css';

/**
 * Frame of the Event views (Dashboard, Room View, Devices & Boards): brand, Event context,
 * connection state and clock. Event → Room → Show Master is the navigation path; the Show
 * Master stays the Show's own editor.
 */
export function EventFrame(props: {
  eventId: string;
  view: 'dashboard' | 'timeline' | 'devices' | 'room' | 'people';
  rt: EventRealtime;
  now: number;
  roomName?: string | undefined;
  children: ReactNode;
}) {
  const { eventId, rt, now } = props;
  const access = rt.access;
  const chip = accessChip(access, now);
  if (rt.revoked) {
    return (
      <AccessNotice title="Access ended" testId="access-revoked">
        The link or membership that gave this browser access was revoked. Ask the production for a
        new link.
      </AccessNotice>
    );
  }
  if (rt.denied) {
    return (
      <AccessNotice title="No access to this Event in this browser">
        An anonymous Event can only be managed from the browser that created it, or with a role link
        from its production. If it was saved to an account,{' '}
        <Link href={`/login?returnTo=/event/${eventId}`}>sign in</Link>. Or{' '}
        <Link href="/">create a Quick Timer</Link> or <Link href="/event/new">plan an Event</Link>.
      </AccessNotice>
    );
  }
  const live = rt.status === 'connected';
  return (
    <div className={styles.shell}>
      <AppHeader
        tabsLabel="Event views"
        active={props.view === 'room' ? 'dashboard' : props.view}
        tabs={[
          { key: 'dashboard', label: 'Event Dashboard', href: `/event/${eventId}` },
          { key: 'timeline', label: 'Timeline', href: `/event/${eventId}/timeline` },
          { key: 'devices', label: 'Devices & Boards', href: `/event/${eventId}/devices` },
          ...(access === null ||
          can(access, 'role_link.manage') ||
          can(access, 'member.manage') ||
          props.view === 'people'
            ? [{ key: 'people', label: 'People', href: `/event/${eventId}/people` }]
            : []),
        ]}
        context={
          <span className={chromeStyles.title} data-testid="event-context">
            {props.roomName ? (
              <>
                <span className={chromeStyles.crumbs}>
                  <Link href={`/event/${eventId}`}>{rt.state?.event.name ?? 'Event'}</Link>
                </span>
                <span className={chromeStyles.sep}>{' / '}</span>
                <span>{props.roomName}</span>
              </>
            ) : (
              <Link href={`/event/${eventId}`} className={ev.crumb}>
                {rt.state?.event.name ?? 'Event'}
              </Link>
            )}
          </span>
        }
        status={
          <>
            {chip && <Chip spec={chip} testId="access-chip" />}
            <Chip spec={connectionChip(rt.status)} testId="connection-status" />
          </>
        }
        clock={new Date(now).toLocaleTimeString([], {
          hour12: false,
          ...(rt.state ? { timeZone: rt.state.event.timeZone } : {}),
        })}
      />
      <MaintenanceBanner />
      <DemoBar eventId={eventId} />
      {!live && rt.status !== 'connecting' && (
        <OfflineBanner>
          <strong>Connection to the KLOCKR server lost.</strong> Changes are disabled until the
          connection is restored. Live values continue from the last confirmed state.
        </OfflineBanner>
      )}
      {props.view === 'dashboard' &&
        rt.state &&
        (can(access, 'event.claim') || rt.state.event.ownership === 'account') && (
          <ClaimNotice
            scope={{ kind: 'event', id: eventId }}
            ownership={rt.state.event.ownership}
            expiresAt={null}
            now={now}
            variant="bar"
          />
        )}
      {props.children}
    </div>
  );
}
