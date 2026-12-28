import type { PlatformSettingsDto, PublicNotice, SystemOpsDto } from '@klockr/contracts';
import {
  activeBanner,
  backupHealth,
  canCreateShows,
  canStartDemo,
  normalizeBannerText,
  normalizeStaffReason,
  ok,
  type BackupKind,
  type BackupStatus,
  type Clock,
  type MaintenanceBanner,
} from '@klockr/domain';
import { appError, type CommandResult } from '../errors';
import type { PlatformSettingsRepository, SettingChange, SystemOpsRepository } from '../ports';
import { platformAuditRecord } from './platform-audit';
import { requirePlatform, type StaffContext, type StaffDeps } from './staff-service';

/**
 * V1.1 slice 11e (docs/V1_1_PLATFORM_ADMIN.md §5.8–5.9): the System page's backups and e-mail
 * outbox, and the two operational switches — a maintenance banner and "pause anonymous
 * creation". Reading is `platform.read`; changing a switch or retrying e-mail is
 * `platform.settings` (Admin+) with a reason, audited. Changing a switch also needs a fresh
 * second factor (ADR-0014 step-up for settings); retrying e-mail does not.
 */

const REASON_ERROR = appError('validation_failed', 'State a reason (5–200 characters)');

// --- settings --------------------------------------------------------------------------------------

export interface SettingsDeps extends StaffDeps {
  readonly settings: PlatformSettingsRepository;
}

export async function getPlatformSettings(
  ctx: StaffContext,
  deps: SettingsDeps,
): Promise<CommandResult<PlatformSettingsDto>> {
  const refused = requirePlatform(ctx, 'platform.read', deps);
  if (refused) return appError(refused.code, refused.message);
  const s = await deps.settings.loadSettings();
  return ok({
    maintenance: s.maintenance ? { ...s.maintenance } : null,
    anonymousCreationPaused: s.anonymousCreationPaused,
    selfServiceDemosPaused: s.selfServiceDemosPaused,
    changed: {
      maintenance: s.changed.maintenance ? { ...s.changed.maintenance } : null,
      anonymousCreation: s.changed.anonymousCreation ? { ...s.changed.anonymousCreation } : null,
      selfServiceDemos: s.changed.selfServiceDemos ? { ...s.changed.selfServiceDemos } : null,
    },
  });
}

function change(ctx: StaffContext, deps: SettingsDeps): SettingChange {
  return { at: deps.clock.now(), by: ctx.account.email };
}

/** Set (or, with empty text, clear) the maintenance banner. */
export async function updateMaintenanceBanner(
  ctx: StaffContext,
  input: { readonly text: string; readonly endsAt: number | null; readonly reason: string },
  deps: SettingsDeps,
): Promise<CommandResult<PlatformSettingsDto>> {
  const refused = requirePlatform(ctx, 'platform.settings', deps, { stepUp: true });
  if (refused) return appError(refused.code, refused.message);
  const reason = normalizeStaffReason(input.reason);
  if (!reason) return REASON_ERROR;
  let banner: MaintenanceBanner | null = null;
  if (input.text.trim() !== '') {
    const text = normalizeBannerText(input.text);
    if (!text) return appError('validation_failed', 'Banner text: 1–200 characters');
    if (input.endsAt !== null && input.endsAt <= deps.clock.now()) {
      return appError('validation_failed', 'The end time must be in the future');
    }
    banner = { text, endsAt: input.endsAt };
  }
  await deps.settings.saveMaintenance(
    banner,
    change(ctx, deps),
    platformAuditRecord(
      deps,
      { id: ctx.account.id, email: ctx.account.email },
      banner ? 'settings.maintenance.set' : 'settings.maintenance.clear',
      { kind: 'setting', id: 'maintenance' },
      { reason, ...(banner ? { text: banner.text, endsAt: banner.endsAt } : {}) },
    ),
  );
  return getPlatformSettings(ctx, deps);
}

/** Pause or resume anonymous creation of Quick Timers/Events (§5.9). */
export async function setAnonymousCreationPaused(
  ctx: StaffContext,
  input: { readonly paused: boolean; readonly reason: string },
  deps: SettingsDeps,
): Promise<CommandResult<PlatformSettingsDto>> {
  const refused = requirePlatform(ctx, 'platform.settings', deps, { stepUp: true });
  if (refused) return appError(refused.code, refused.message);
  const reason = normalizeStaffReason(input.reason);
  if (!reason) return REASON_ERROR;
  await deps.settings.saveAnonymousCreationPaused(
    input.paused,
    change(ctx, deps),
    platformAuditRecord(
      deps,
      { id: ctx.account.id, email: ctx.account.email },
      input.paused ? 'settings.anonymous_creation.pause' : 'settings.anonymous_creation.resume',
      { kind: 'setting', id: 'anonymous_creation' },
      { reason },
    ),
  );
  return getPlatformSettings(ctx, deps);
}

/** Pause or resume demos that visitors start themselves; running demos continue (ADR-0015). */
export async function setSelfServiceDemosPaused(
  ctx: StaffContext,
  input: { readonly paused: boolean; readonly reason: string },
  deps: SettingsDeps,
): Promise<CommandResult<PlatformSettingsDto>> {
  const refused = requirePlatform(ctx, 'platform.settings', deps, { stepUp: true });
  if (refused) return appError(refused.code, refused.message);
  const reason = normalizeStaffReason(input.reason);
  if (!reason) return REASON_ERROR;
  await deps.settings.saveSelfServiceDemosPaused(
    input.paused,
    change(ctx, deps),
    platformAuditRecord(
      deps,
      { id: ctx.account.id, email: ctx.account.email },
      input.paused ? 'settings.self_service_demos.pause' : 'settings.self_service_demos.resume',
      { kind: 'setting', id: 'self_service_demos' },
      { reason },
    ),
  );
  return getPlatformSettings(ctx, deps);
}

/** What every visitor may know: the active banner, and what may be started here now. */
export async function getPublicNotice(deps: {
  readonly settings: PlatformSettingsRepository;
  readonly clock: Clock;
  readonly demosEnabled?: boolean;
}): Promise<PublicNotice> {
  const s = await deps.settings.loadSettings();
  const banner = activeBanner(s, deps.clock.now());
  return {
    banner: banner ? { ...banner } : null,
    anonymousCreationPaused: s.anonymousCreationPaused,
    selfServiceDemos: deps.demosEnabled === true && canStartDemo(s),
  };
}

/**
 * Gate in front of creating a Show or Event without an account (`POST /shows`, `/events`).
 * Signed-in requesters may always create; existing Shows are never affected.
 */
export async function guardShowCreation(
  signedIn: boolean,
  deps: { readonly settings: PlatformSettingsRepository },
): Promise<CommandResult<null>> {
  const s = await deps.settings.loadSettings();
  if (canCreateShows(s, signedIn)) return ok(null);
  return appError(
    'creation_paused',
    'Creating without an account is paused right now. Sign in to create a Show or Event.',
  );
}

// --- backups and e-mail outbox ----------------------------------------------------------------------

export interface SystemOpsDeps extends StaffDeps {
  readonly systemOps: SystemOpsRepository;
}

function backupDto(status: BackupStatus | undefined, now: number) {
  return {
    health: backupHealth(status ?? null, now),
    lastRunAt: status?.lastRunAt ?? null,
    lastOk: status?.lastOk ?? null,
    lastSuccessAt: status?.lastSuccessAt ?? null,
    file: status?.file ?? null,
    sizeBytes: status?.sizeBytes ?? null,
    detail: status?.detail ?? null,
  };
}

export async function getSystemOps(
  ctx: StaffContext,
  deps: SystemOpsDeps,
): Promise<CommandResult<SystemOpsDto>> {
  const refused = requirePlatform(ctx, 'platform.read', deps);
  if (refused) return appError(refused.code, refused.message);
  const now = deps.clock.now();
  const [backups, summary, problems] = await Promise.all([
    deps.systemOps.backupStatus(),
    deps.systemOps.outboxSummary(now),
    deps.systemOps.outboxProblems(50),
  ]);
  const of = (kind: BackupKind) => backups.find((b) => b.kind === kind);
  return ok({
    backups: {
      backup: backupDto(of('backup'), now),
      restoreTest: backupDto(of('restore_test'), now),
    },
    outbox: { ...summary, problems: problems.map((p) => ({ ...p })) },
  });
}

/** Make one (or every) retrying e-mail due now. Given-up messages cannot come back. */
export async function retryEmails(
  ctx: StaffContext,
  input: { readonly emailId?: string | undefined; readonly reason: string },
  deps: SystemOpsDeps,
): Promise<CommandResult<{ readonly retried: number }>> {
  const refused = requirePlatform(ctx, 'platform.settings', deps);
  if (refused) return appError(refused.code, refused.message);
  const reason = normalizeStaffReason(input.reason);
  if (!reason) return REASON_ERROR;
  const retried = await deps.systemOps.retryEmails(
    input.emailId ?? null,
    deps.clock.now(),
    platformAuditRecord(
      deps,
      { id: ctx.account.id, email: ctx.account.email },
      'support.outbox.retry',
      { kind: 'email', id: input.emailId ?? 'all' },
      { reason },
    ),
  );
  if (input.emailId && retried === 0) {
    return appError('invalid_transition', 'This message is not waiting for a retry');
  }
  return ok({ retried });
}
