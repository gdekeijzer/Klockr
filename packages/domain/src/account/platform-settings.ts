import type { EpochMs } from '../time';

/**
 * V1.1 slice 11e (docs/V1_1_PLATFORM_ADMIN.md §5.8–5.9): the operational switches and the
 * operational facts of the System page. Not a feature-flag framework (decision D9).
 */

export const MAINTENANCE_TEXT_MAX = 200;

/** A short notice in Operator/Master/Event views; never on Speaker or Public Boards. */
export interface MaintenanceBanner {
  readonly text: string;
  /** Hidden from this moment on; null = until cleared. */
  readonly endsAt: EpochMs | null;
}

export interface PlatformSettings {
  readonly maintenance: MaintenanceBanner | null;
  /** Abuse emergency: refuse new anonymous Quick Timers/Events (signed-in users still create). */
  readonly anonymousCreationPaused: boolean;
  /** Hides and refuses demos that visitors start themselves (ADR-0015, step 3). */
  readonly selfServiceDemosPaused: boolean;
}

export const DEFAULT_PLATFORM_SETTINGS: PlatformSettings = {
  maintenance: null,
  anonymousCreationPaused: false,
  selfServiceDemosPaused: false,
};

/**
 * Banner text as stored and shown: control characters removed, whitespace collapsed, trimmed.
 * Null when empty or too long (it is rendered as plain text, never as HTML).
 */
export function normalizeBannerText(raw: string): string | null {
  const text = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length === 0 || text.length > MAINTENANCE_TEXT_MAX) return null;
  return text;
}

/** The banner to show at `now`, or null (none set, or its end time passed). */
export function activeBanner(settings: PlatformSettings, now: EpochMs): MaintenanceBanner | null {
  const banner = settings.maintenance;
  if (!banner) return null;
  if (banner.endsAt !== null && banner.endsAt <= now) return null;
  return banner;
}

/** Whether a new Show/Event may be created by this requester. */
export function canCreateShows(settings: PlatformSettings, signedIn: boolean): boolean {
  return signedIn || !settings.anonymousCreationPaused;
}

/** Whether a visitor may start a demo: neither switch may be paused, signed in or not. */
export const canStartDemo = (settings: PlatformSettings): boolean =>
  !settings.anonymousCreationPaused && !settings.selfServiceDemosPaused;

// --- backups -------------------------------------------------------------------------------------

/** Without a successful backup for this long the backup is stale (the container's health too). */
export const BACKUP_STALE_MS = 26 * 60 * 60 * 1000;
/** The restore test runs weekly (Sundays); stale after eight days. */
export const RESTORE_TEST_STALE_MS = 8 * 24 * 60 * 60 * 1000;

export type BackupKind = 'backup' | 'restore_test';
export type BackupHealth = 'ok' | 'failed' | 'stale' | 'unknown';

export interface BackupStatus {
  readonly kind: BackupKind;
  readonly lastRunAt: EpochMs;
  readonly lastOk: boolean;
  readonly lastSuccessAt: EpochMs | null;
  readonly file: string | null;
  readonly sizeBytes: number | null;
  readonly detail: string | null;
}

/** Health of the last backup or restore test, as written by the backup service. */
export function backupHealth(status: BackupStatus | null, now: EpochMs): BackupHealth {
  if (!status || status.lastSuccessAt === null) return status ? 'failed' : 'unknown';
  if (!status.lastOk) return 'failed';
  const limit = status.kind === 'backup' ? BACKUP_STALE_MS : RESTORE_TEST_STALE_MS;
  return now - status.lastSuccessAt > limit ? 'stale' : 'ok';
}
