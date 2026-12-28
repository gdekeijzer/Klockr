import type {
  OutboxProblemRow,
  OutboxSummary,
  PlatformSettingsRepository,
  SettingChange,
  StoredPlatformSettings,
  SystemOpsRepository,
} from '@klockr/application';
import {
  DEFAULT_PLATFORM_SETTINGS,
  type BackupKind,
  type BackupStatus,
  type EpochMs,
  type MaintenanceBanner,
  type PlatformAuditRecord,
} from '@klockr/domain';
import { and, desc, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import { MAX_EMAIL_ATTEMPTS, platformAuditRow } from './account-store';
import type { Database } from './client';
import { backupStatus, emailOutbox, platformAuditEvents, platformSettings } from './schema';

const DAY_MS = 24 * 60 * 60 * 1000;
const ms = (d: Date | null): EpochMs | null => (d === null ? null : d.getTime());

const MAINTENANCE = 'maintenance';
const ANONYMOUS_CREATION = 'anonymous_creation';
const SELF_SERVICE_DEMOS = 'self_service_demos';

function readBanner(value: Record<string, unknown> | undefined): MaintenanceBanner | null {
  const text = value?.text;
  const endsAt = value?.endsAt;
  if (typeof text !== 'string' || text === '') return null;
  return { text, endsAt: typeof endsAt === 'number' ? endsAt : null };
}

/**
 * V1.1 slice 11e: operational switches (`platform_settings`), the backup service's last results
 * (`backup_status`) and the e-mail outbox facts for the System page.
 */
export class PgSystemStore implements PlatformSettingsRepository, SystemOpsRepository {
  constructor(private readonly db: Database) {}

  async loadSettings(): Promise<StoredPlatformSettings> {
    const rows = await this.db.select().from(platformSettings);
    const of = (key: string) => rows.find((r) => r.key === key);
    const maintenance = of(MAINTENANCE);
    const anonymous = of(ANONYMOUS_CREATION);
    const selfService = of(SELF_SERVICE_DEMOS);
    const changed = (row: typeof maintenance): SettingChange | null =>
      row ? { at: row.updatedAt.getTime(), by: row.updatedBy } : null;
    return {
      maintenance: readBanner(maintenance?.value),
      anonymousCreationPaused:
        anonymous?.value.paused === true || DEFAULT_PLATFORM_SETTINGS.anonymousCreationPaused,
      selfServiceDemosPaused:
        selfService?.value.paused === true || DEFAULT_PLATFORM_SETTINGS.selfServiceDemosPaused,
      changed: {
        maintenance: changed(maintenance),
        anonymousCreation: changed(anonymous),
        selfServiceDemos: changed(selfService),
      },
    };
  }

  private async save(
    key: string,
    value: Record<string, unknown>,
    change: SettingChange,
    audit: PlatformAuditRecord,
  ): Promise<void> {
    const row = { key, value, updatedBy: change.by, updatedAt: new Date(change.at) };
    await this.db.transaction(async (tx) => {
      await tx
        .insert(platformSettings)
        .values(row)
        .onConflictDoUpdate({ target: platformSettings.key, set: row });
      await tx.insert(platformAuditEvents).values(platformAuditRow(audit));
    });
  }

  saveMaintenance(
    banner: MaintenanceBanner | null,
    change: SettingChange,
    audit: PlatformAuditRecord,
  ): Promise<void> {
    return this.save(
      MAINTENANCE,
      banner ? { text: banner.text, endsAt: banner.endsAt } : {},
      change,
      audit,
    );
  }

  saveAnonymousCreationPaused(
    paused: boolean,
    change: SettingChange,
    audit: PlatformAuditRecord,
  ): Promise<void> {
    return this.save(ANONYMOUS_CREATION, { paused }, change, audit);
  }

  saveSelfServiceDemosPaused(
    paused: boolean,
    change: SettingChange,
    audit: PlatformAuditRecord,
  ): Promise<void> {
    return this.save(SELF_SERVICE_DEMOS, { paused }, change, audit);
  }

  async backupStatus(): Promise<readonly BackupStatus[]> {
    const rows = await this.db.select().from(backupStatus);
    return rows
      .filter((r) => r.kind === 'backup' || r.kind === 'restore_test')
      .map((r) => ({
        kind: r.kind as BackupKind,
        lastRunAt: r.lastRunAt.getTime(),
        lastOk: r.lastOk,
        lastSuccessAt: ms(r.lastSuccessAt),
        file: r.file,
        sizeBytes: r.sizeBytes,
        detail: r.detail,
      }));
  }

  async outboxSummary(now: EpochMs): Promise<OutboxSummary> {
    const since = new Date(now - DAY_MS);
    const rows = await this.db.execute<{
      queued: number;
      retrying: number;
      given_up: number;
      sent: number;
    }>(sql`select
        count(*) filter (where sent_at is null and attempts = 0)::int as queued,
        count(*) filter (where sent_at is null and attempts > 0
          and attempts < ${MAX_EMAIL_ATTEMPTS})::int as retrying,
        count(*) filter (where sent_at is null and attempts >= ${MAX_EMAIL_ATTEMPTS}
          and created_at >= ${since})::int as given_up,
        count(*) filter (where sent_at >= ${since})::int as sent
      from ${emailOutbox}`);
    const r = rows.rows[0];
    return {
      queued: r?.queued ?? 0,
      retrying: r?.retrying ?? 0,
      givenUp24h: r?.given_up ?? 0,
      sent24h: r?.sent ?? 0,
    };
  }

  async outboxProblems(limit: number): Promise<readonly OutboxProblemRow[]> {
    const rows = await this.db
      .select({
        id: emailOutbox.id,
        recipient: emailOutbox.recipient,
        subject: emailOutbox.subject,
        attempts: emailOutbox.attempts,
        lastError: emailOutbox.lastError,
        createdAt: emailOutbox.createdAt,
        nextAttemptAt: emailOutbox.nextAttemptAt,
      })
      .from(emailOutbox)
      .where(and(isNull(emailOutbox.sentAt), gt(emailOutbox.attempts, 0)))
      .orderBy(desc(emailOutbox.createdAt))
      .limit(limit);
    return rows.map((r) => ({
      id: r.id,
      recipient: r.recipient,
      subject: r.subject,
      attempts: r.attempts,
      lastError: r.lastError,
      createdAt: r.createdAt.getTime(),
      nextAttemptAt: r.nextAttemptAt.getTime(),
      givenUp: r.attempts >= MAX_EMAIL_ATTEMPTS,
    }));
  }

  async retryEmails(id: string | null, now: EpochMs, audit: PlatformAuditRecord): Promise<number> {
    return this.db.transaction(async (tx) => {
      const updated = await tx
        .update(emailOutbox)
        .set({ nextAttemptAt: new Date(now) })
        .where(
          and(
            isNull(emailOutbox.sentAt),
            gt(emailOutbox.attempts, 0),
            lt(emailOutbox.attempts, MAX_EMAIL_ATTEMPTS),
            sql`${emailOutbox.body} is not null`,
            ...(id === null ? [] : [eq(emailOutbox.id, id)]),
          ),
        )
        .returning({ id: emailOutbox.id });
      if (updated.length > 0) await tx.insert(platformAuditEvents).values(platformAuditRow(audit));
      return updated.length;
    });
  }
}
