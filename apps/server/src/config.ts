import { z } from 'zod';

const envSchema = z.object({
  SERVER_HOST: z.string().default('127.0.0.1'),
  SERVER_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.url().optional(),
  KLOCKR_VERSION: z.string().default('0.0.0-dev'),
  /** Secure attribute on credential cookies; enable whenever served over HTTPS. */
  COOKIE_SECURE: z.stringbool().default(false),
  /** Apply pending migrations at startup (local dev/test convenience; ACC/PRD migrate explicitly). */
  MIGRATE_ON_START: z.stringbool().default(false),
  /**
   * Public origin of this environment (ACC `https://acc.klockr.live`, PRD `https://klockr.live`)
   * for absolute links built without a request (e.g. future e-mails). Never hardcoded; browser
   * traffic stays same-origin and does not depend on it.
   */
  KLOCKR_PUBLIC_URL: z.url().optional(),
  /**
   * V1.1 bootstrap list (ADR-0014): comma-separated e-mail addresses that may enrol themselves
   * as the first platform Owner while no active Owner exists. No effect afterwards.
   */
  KLOCKR_PLATFORM_ADMINS: z.string().optional(),
  /**
   * V1.1: 32-byte key (base64 or hex) that seals platform staff TOTP secrets at rest. One per
   * environment, never in the repository. Without it nobody can enrol or sign in to /platform.
   */
  KLOCKR_SECRET_KEY: z.string().optional(),
  /**
   * ADR-0015: offer demo Events (portal page, demo links). Off unless explicitly on: ACC and PRD
   * run the same images. Without it the demo routes do not exist.
   */
  KLOCKR_DEMOS: z.stringbool().default(false),
});

export type ServerConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  return envSchema.parse(env);
}
