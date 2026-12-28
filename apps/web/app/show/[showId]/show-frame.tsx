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
import { accessChip, can, viewAllowed, type ManagementView } from '../../../lib/access';
import type { ShowRealtime } from '../../../lib/use-realtime';
import styles from './show.module.css';

/**
 * Shared frame of the management views of one Show: brand, view tabs, connection state, clock
 * and the explicit offline banner. Both views share one realtime subscription model and the
 * same application command layer; they differ only in what they let the user do.
 */
export function ShowFrame(props: {
  showId: string;
  view: ManagementView;
  rt: ShowRealtime;
  now: number;
  children: ReactNode;
}) {
  const { showId, view, rt, now } = props;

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
      <AccessNotice title="No control access in this browser">
        An anonymous Show can only be operated from the browser that created it, or with a role link
        from its production. If it was saved to an account,{' '}
        <Link href={`/login?returnTo=/show/${showId}/master`}>sign in</Link>. Otherwise ask for a
        role link or the Speaker Board link, or <Link href="/">create a new Quick Timer</Link>.
      </AccessNotice>
    );
  }

  const live = rt.status === 'connected';
  const access = rt.access;
  const chip = accessChip(access, now);
  const tabs: { view: ManagementView; label: string; href: string }[] = [
    { view: 'operator', label: 'Operator', href: `/show/${showId}` },
    { view: 'master', label: 'Master', href: `/show/${showId}/master` },
    { view: 'boards', label: 'Boards', href: `/show/${showId}/boards` },
    { view: 'people', label: 'People', href: `/show/${showId}/people` },
  ];
  // Request Unlock reaches everyone who may unlock (OPEN_QUESTIONS #39): in-app, live.
  // A Show-level lock appears in every Queue's projection: count each request once.
  const unlockRequests = can(access, 'lock.manage')
    ? new Set(rt.state?.queues.flatMap((q) => q.unlockRequests.map((r) => r.id)) ?? []).size
    : 0;
  // Until the access snapshot arrives, keep the current view (no flash of a refusal).
  const refusedRole = access !== null && !viewAllowed(view, access) ? access.role : undefined;
  const refused = refusedRole !== undefined;
  return (
    <div className={styles.shell}>
      <AppHeader
        tabsLabel="Show views"
        active={view}
        tabs={tabs
          .filter((t) => t.view === view || access === null || viewAllowed(t.view, access))
          .map((t) => ({ key: t.view, label: t.label, href: t.href }))}
        context={
          <>
            {rt.show?.context && (
              <span className={chromeStyles.crumbs} data-testid="show-context">
                <Link href={`/event/${rt.show.context.eventId}`}>{rt.show.context.eventName}</Link>
                {rt.show.context.roomId && (
                  <>
                    <span className={chromeStyles.sep}>{' / '}</span>
                    <Link href={`/event/${rt.show.context.eventId}/room/${rt.show.context.roomId}`}>
                      {rt.show.context.roomName}
                    </Link>
                  </>
                )}
                <span className={chromeStyles.sep}>{' / '}</span>
              </span>
            )}
            <span className={chromeStyles.title}>{rt.show?.title ?? 'Quick Timer'}</span>
            <span className={`${chromeStyles.id} mono`} title={showId} data-testid="show-id">
              {showId.slice(0, 8)}
            </span>
          </>
        }
        status={
          <>
            {unlockRequests > 0 && (
              <Link
                href={`/show/${showId}/master`}
                data-testid="unlock-requests"
                title="Open unlock requests"
              >
                <Chip
                  spec={{
                    label: `${String(unlockRequests)} UNLOCK ${unlockRequests === 1 ? 'REQUEST' : 'REQUESTS'}`,
                    variant: 'warning',
                  }}
                />
              </Link>
            )}
            {chip && (
              <span
                title={
                  access?.via === 'role_link'
                    ? `Temporary access${access.label ? ` (${access.label})` : ''}`
                    : 'Your role'
                }
              >
                <Chip spec={chip} testId="access-chip" />
              </span>
            )}
            <Chip spec={connectionChip(rt.status)} testId="connection-status" />
          </>
        }
        clock={new Date(now).toLocaleTimeString([], { hour12: false })}
      />

      <MaintenanceBanner />
      {rt.show?.context && <DemoBar eventId={rt.show.context.eventId} />}
      {!live && rt.status !== 'connecting' && (
        <OfflineBanner>
          <strong>Connection to the KLOCKR server lost.</strong> Controls are disabled until the
          connection is restored. Timers shown continue from the last confirmed state.
        </OfflineBanner>
      )}

      {view === 'master' &&
        rt.show &&
        (can(access, 'show.claim') || rt.show.ownership === 'account') && (
          <ClaimNotice
            scope={{ kind: 'show', id: showId }}
            ownership={rt.show.ownership}
            expiresAt={rt.show.expiresAt}
            now={now}
            variant="bar"
          />
        )}

      {refused ? (
        <AccessNotice title="Not part of your access" testId="view-refused" bare>
          Your access{refusedRole ? ` (${refusedRole})` : ''} does not include this view.{' '}
          <Link href={`/show/${showId}`}>Open the Operator view</Link>.
        </AccessNotice>
      ) : (
        props.children
      )}
    </div>
  );
}
