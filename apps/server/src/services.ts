import {
  createAbuseRecorder,
  GrantAuthorizer,
  type AbuseRecorder,
  type AbuseSignalDeps,
  type AbuseSignalRepository,
  type AuditSearchDeps,
  type AuditSearchRepository,
  type PlatformSettingsRepository,
  type SettingsDeps,
  type SystemOpsDeps,
  type SystemOpsRepository,
  type PlatformStaffRepository,
  type PlatformSupportRepository,
  type SecretBox,
  type SupportDeps,
  type AccountAdminDeps,
  type AccountAdminRepository,
  type ScopeAdminDeps,
  type ScopeAdminRepository,
  type AccountRepository,
  type ClaimRepository,
  type InvitationRepository,
  type AuditRepository,
  type DemoDeps,
  type DemoRepository,
  type DevicePresence,
  type DeviceRepository,
  type EventPublisher,
  type EventRepository,
  type GrantRepository,
  type IdempotencyStore,
  type LifecycleRepository,
  type ShowRepository,
  type ShowStateRepository,
  type TimerRepository,
} from '@klockr/application';
import type { Clock } from '@klockr/domain';
import { randomUUID } from 'node:crypto';
import { NodeTokenService } from './infra/tokens';
import { NodeTotpService } from './infra/totp';

export interface Persistence {
  readonly store: ShowRepository &
    ShowStateRepository &
    TimerRepository &
    GrantRepository &
    AuditRepository &
    EventRepository &
    DeviceRepository;
  readonly idempotency: IdempotencyStore;
  /** M6: Accounts, sessions, magic links, claiming (and the e-mail outbox they write). */
  readonly accounts: AccountRepository & ClaimRepository & InvitationRepository;
  /** M6: platform support read models and audit trail. */
  readonly platform: PlatformSupportRepository;
  /** M7: anonymous lifecycle (activity, cleanup queue, restore). */
  readonly lifecycle: LifecycleRepository;
  /** V1.1: platform staff and platform sessions (ADR-0014). */
  readonly staff: PlatformStaffRepository;
  /** V1.1 slice 11b: account administration (block, sign out everywhere, e-mail change). */
  readonly accountAdmin: AccountAdminRepository;
  /** V1.1 slice 11c: Shows/Events administration and the access view. */
  readonly scopeAdmin: ScopeAdminRepository;
  /** V1.1 slice 11d: abuse day counters and the platform-wide audit search. */
  readonly signals: AbuseSignalRepository & AuditSearchRepository;
  /** V1.1 slice 11e: operational switches, backup status and outbox facts. */
  readonly system: PlatformSettingsRepository & SystemOpsRepository;
  /** ADR-0015: demo Events. */
  readonly demos: DemoRepository;
}

/** Everything the HTTP API and realtime layer use. */
export type ServerServices = SupportDeps &
  AccountAdminDeps &
  ScopeAdminDeps &
  AbuseSignalDeps &
  AuditSearchDeps &
  SettingsDeps &
  SystemOpsDeps &
  DemoDeps & {
    /** ADR-0015: demo Events are offered here (KLOCKR_DEMOS). */
    readonly demosEnabled: boolean;
    /** V1.1 slice 11d: counts abuse signals per hashed client; never fails a request. */
    readonly abuseRecorder: AbuseRecorder;
  };

/** Composition root for the application layer. Adapters in, use-case dependencies out. */
export function createServices(options: {
  readonly persistence: Persistence;
  readonly clock: Clock;
  readonly events: EventPublisher;
  /** Live Device presence (the realtime hub); defaults to "nobody connected". */
  readonly presence?: DevicePresence;
  readonly onPublishError?: (error: unknown) => void;
  /** V1.1 slice 11d: an abuse counter could not be written (logged; the request goes on). */
  readonly onSignalError?: (error: unknown) => void;
  /** Public origin for links in e-mails (`KLOCKR_PUBLIC_URL`); never the request Host. */
  readonly publicUrl?: string | null;
  /** V1.1 bootstrap list (`KLOCKR_PLATFORM_ADMINS`, normalized). */
  readonly bootstrapAdmins?: readonly string[];
  /** V1.1: seals staff TOTP secrets (`KLOCKR_SECRET_KEY`); null = platform login unavailable. */
  readonly secretBox?: SecretBox | null;
  /** ADR-0015: offer demo Events; default off. */
  readonly demosEnabled?: boolean;
}): ServerServices {
  const {
    store,
    idempotency,
    accounts,
    platform,
    lifecycle,
    staff,
    accountAdmin,
    scopeAdmin,
    signals,
    system,
    demos,
  } = options.persistence;
  const tokens = new NodeTokenService();
  return {
    clock: options.clock,
    shows: store,
    timers: store,
    state: store,
    grants: store,
    audit: store,
    locator: store,
    eventStore: store,
    deviceStore: store,
    presence: options.presence ?? { isConnected: () => false },
    idempotency,
    events: options.events,
    tokens,
    ids: { uuid: () => randomUUID() },
    authorizer: new GrantAuthorizer({ grants: store, locator: store, clock: options.clock }),
    accounts,
    claims: accounts,
    invitations: accounts,
    publicUrl: options.publicUrl ?? null,
    platform,
    lifecycle,
    staff,
    accountAdmin,
    scopeAdmin,
    abuse: signals,
    auditSearch: signals,
    settings: system,
    systemOps: system,
    demos,
    demosEnabled: options.demosEnabled ?? false,
    abuseRecorder: createAbuseRecorder(
      { abuse: signals, tokens, clock: options.clock },
      options.onSignalError,
    ),
    totp: new NodeTotpService(),
    secretBox: options.secretBox ?? null,
    bootstrapAdmins: options.bootstrapAdmins ?? [],
    ...(options.onPublishError ? { onPublishError: options.onPublishError } : {}),
  };
}
