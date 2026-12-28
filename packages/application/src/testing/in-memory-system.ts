import {
  DEFAULT_PLATFORM_SETTINGS,
  type BackupStatus,
  type EpochMs,
  type MaintenanceBanner,
  type PlatformAuditRecord,
} from '@klockr/domain';
import type {
  OutboxProblemRow,
  OutboxSummary,
  PlatformSettingsRepository,
  SettingChange,
  StoredPlatformSettings,
  SystemOpsRepository,
} from '../ports';
import type { InMemoryStore } from './in-memory-store';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 5;

/** V1.1 slice 11e: operational switches, backup status and outbox facts (tests). */
export class InMemorySystem implements PlatformSettingsRepository, SystemOpsRepository {
  settings: StoredPlatformSettings = {
    ...DEFAULT_PLATFORM_SETTINGS,
    changed: { maintenance: null, anonymousCreation: null, selfServiceDemos: null },
  };
  readonly backups: BackupStatus[] = [];
  /** Per outbox index: when it was last retried by staff. */
  readonly retried = new Map<number, EpochMs>();

  constructor(private readonly store: InMemoryStore) {}

  loadSettings(): Promise<StoredPlatformSettings> {
    return Promise.resolve(this.settings);
  }

  saveMaintenance(
    banner: MaintenanceBanner | null,
    change: SettingChange,
    audit: PlatformAuditRecord,
  ): Promise<void> {
    this.settings = {
      ...this.settings,
      maintenance: banner,
      changed: { ...this.settings.changed, maintenance: change },
    };
    this.store.platformAudit.push(audit);
    return Promise.resolve();
  }

  saveAnonymousCreationPaused(
    paused: boolean,
    change: SettingChange,
    audit: PlatformAuditRecord,
  ): Promise<void> {
    this.settings = {
      ...this.settings,
      anonymousCreationPaused: paused,
      changed: { ...this.settings.changed, anonymousCreation: change },
    };
    this.store.platformAudit.push(audit);
    return Promise.resolve();
  }

  saveSelfServiceDemosPaused(
    paused: boolean,
    change: SettingChange,
    audit: PlatformAuditRecord,
  ): Promise<void> {
    this.settings = {
      ...this.settings,
      selfServiceDemosPaused: paused,
      changed: { ...this.settings.changed, selfServiceDemos: change },
    };
    this.store.platformAudit.push(audit);
    return Promise.resolve();
  }

  backupStatus(): Promise<readonly BackupStatus[]> {
    return Promise.resolve(this.backups);
  }

  outboxSummary(now: EpochMs): Promise<OutboxSummary> {
    const rows = this.store.outbox;
    return Promise.resolve({
      queued: rows.filter((r) => r.sentAt === null && r.attempts === 0).length,
      retrying: rows.filter((r) => r.sentAt === null && r.attempts > 0 && r.attempts < MAX_ATTEMPTS)
        .length,
      givenUp24h: rows.filter(
        (r) => r.sentAt === null && r.attempts >= MAX_ATTEMPTS && r.email.createdAt >= now - DAY_MS,
      ).length,
      sent24h: rows.filter((r) => r.sentAt !== null && r.sentAt >= now - DAY_MS).length,
    });
  }

  outboxProblems(limit: number): Promise<readonly OutboxProblemRow[]> {
    return Promise.resolve(
      this.store.outbox
        .filter((r) => r.sentAt === null && r.attempts > 0)
        .slice(-limit)
        .reverse()
        .map((r) => ({
          id: r.email.id,
          recipient: r.email.to,
          subject: r.email.subject,
          attempts: r.attempts,
          lastError: 'failed',
          createdAt: r.email.createdAt,
          nextAttemptAt: r.email.createdAt,
          givenUp: r.attempts >= MAX_ATTEMPTS,
        })),
    );
  }

  retryEmails(id: string | null, now: EpochMs, audit: PlatformAuditRecord): Promise<number> {
    let n = 0;
    this.store.outbox.forEach((r, i) => {
      if (r.sentAt !== null || r.attempts === 0 || r.attempts >= MAX_ATTEMPTS) return;
      if (id !== null && r.email.id !== id) return;
      this.retried.set(i, now);
      n += 1;
    });
    if (n > 0) this.store.platformAudit.push(audit);
    return Promise.resolve(n);
  }
}
