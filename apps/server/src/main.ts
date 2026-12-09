import {
  createDatabase,
  PgAccountStore,
  PgIdempotencyStore,
  PgLifecycleStore,
  PgPlatformStore,
  PgShowStore,
  pingDatabase,
  runMigrations,
} from '@klockr/db';
import { parsePlatformAdmins, systemClock } from '@klockr/domain';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app';
import { ServerMetrics } from './infra/metrics';
import { loadConfig } from './config';
import { startActivityHeartbeat } from './realtime/activity';
import { RealtimeHub } from './realtime/hub';
import { attachRealtime } from './realtime/socket';
import { createServices } from './services';

const config = loadConfig();
if (!config.DATABASE_URL) {
  console.error('DATABASE_URL is required: Shows must survive a server restart.');
  process.exit(1);
}

const database = createDatabase(config.DATABASE_URL);
// The build copies packages/db/migrations next to the bundle (see tsup.config.ts).
if (config.MIGRATE_ON_START) {
  await runMigrations(database, fileURLToPath(new URL('./migrations', import.meta.url)));
}

const hub = new RealtimeHub(systemClock);
const platformAdmins = parsePlatformAdmins(config.KLOCKR_PLATFORM_ADMINS);
const services = createServices({
  clock: systemClock,
  events: hub,
  presence: hub,
  persistence: {
    store: new PgShowStore(database.db),
    idempotency: new PgIdempotencyStore(database.db),
    accounts: new PgAccountStore(database.db),
    platform: new PgPlatformStore(database.db),
    lifecycle: new PgLifecycleStore(database.db),
  },
  publicUrl: config.KLOCKR_PUBLIC_URL ?? null,
  platformAdmins,
});

const metrics = new ServerMetrics(systemClock.now());
let realtimeReady = false;
const app = await buildApp({
  metrics,
  checkRealtime: () => realtimeReady,
  version: config.KLOCKR_VERSION,
  logLevel: config.LOG_LEVEL,
  services,
  secureCookies: config.COOKIE_SECURE,
  checkDatabase: () => pingDatabase(database),
});
// M7: open connections protect anonymous Shows/Events from cleanup (sparse activity writes).
const activity = startActivityHeartbeat(
  () => [...io.of('/').sockets.values()].map((socket) => socket.data.subscription),
  services,
  (error) => {
    app.log.error({ err: error }, 'activity heartbeat failed');
  },
);
const io = attachRealtime(app.server, services, hub, app.log, { activity, metrics });
realtimeReady = true;

async function shutdown(signal: string): Promise<void> {
  app.log.info({ signal }, 'shutting down');
  activity.stop();
  realtimeReady = false;
  await io.close();
  await app.close();
  await database.close();
  process.exit(0);
}

process.once('SIGINT', (s) => void shutdown(s));
process.once('SIGTERM', (s) => void shutdown(s));

try {
  await app.listen({ host: config.SERVER_HOST, port: config.SERVER_PORT });
} catch (error) {
  app.log.fatal(error, 'failed to start');
  process.exit(1);
}
app.log.info(
  {
    publicUrl: config.KLOCKR_PUBLIC_URL ?? null,
    secureCookies: config.COOKIE_SECURE,
    platformAdmins: platformAdmins.length,
  },
  'configuration',
);
