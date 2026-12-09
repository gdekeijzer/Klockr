import { resetSecondFactorFromCli } from '@klockr/application';
import { createDatabase, PgAccountStore, PgPlatformStaffStore } from '@klockr/db';
import { systemClock } from '@klockr/domain';
import { randomUUID } from 'node:crypto';

/**
 * V1.1 break-glass (ADR-0014): run on the server with database access when a staff member (e.g.
 * the last Owner) lost their authenticator:
 *
 *   node dist/platform-cli.js reset-2fa <email>
 *
 * Ends the member's platform sessions and impersonations; they set up two-factor sign-in again
 * on their next visit to /platform. Recorded in the platform audit trail as `system:cli`.
 */
const [command, email] = process.argv.slice(2);
const url = process.env.DATABASE_URL;
if (command !== 'reset-2fa' || !email) {
  console.error('Usage: node dist/platform-cli.js reset-2fa <email>');
  process.exit(2);
}
if (!url) {
  console.error('DATABASE_URL is required.');
  process.exit(1);
}

const handle = createDatabase(url);
try {
  const result = await resetSecondFactorFromCli(email, {
    staff: new PgPlatformStaffStore(handle.db),
    accounts: new PgAccountStore(handle.db),
    clock: systemClock,
    ids: { uuid: () => randomUUID() },
  });
  const messages = {
    reset: `Two-factor sign-in of ${email} was reset. They set it up again at /platform.`,
    not_staff: `${email} is not platform staff; nothing changed.`,
    suspended: `${email} is suspended; reactivate them first.`,
  } as const;
  console.log(messages[result]);
  process.exitCode = result === 'reset' ? 0 : 3;
} catch (error) {
  console.error('Reset failed:', error);
  process.exitCode = 1;
} finally {
  await handle.close();
}
