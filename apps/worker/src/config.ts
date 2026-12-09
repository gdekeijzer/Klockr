import { z } from 'zod';

const envSchema = z
  .object({
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    WORKER_INTERVAL_MS: z.coerce.number().int().min(1_000).default(60_000),
    DATABASE_URL: z.url().optional(),
    KLOCKR_VERSION: z.string().default('0.0.0-dev'),
    /** M7: touched after every job cycle; the container healthcheck checks its age. */
    HEARTBEAT_FILE: z.string().min(1).default('/tmp/klockr-worker-heartbeat'),
    /**
     * M6 e-mail delivery (ADR-0012): `smtp` (ACC/PRD, own SMTP server), `log` (local
     * development only: prints the message, including login links, to the log) or `disabled`.
     */
    MAIL_TRANSPORT: z.enum(['smtp', 'log', 'disabled']).default('disabled'),
    MAIL_POLL_INTERVAL_MS: z.coerce.number().int().min(250).default(2_000),
    MAIL_FROM: z.string().min(3).optional(),
    SMTP_HOST: z.string().min(1).optional(),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    /** true = implicit TLS (port 465); false = STARTTLS, which is then required. */
    // Tolerant of copy/paste in Compose UIs: surrounding spaces are ignored, empty = default.
    SMTP_SECURE: z.preprocess(
      (v) => (typeof v === 'string' ? v.trim() || undefined : v),
      z.stringbool().default(false),
    ),
    SMTP_USER: z.string().optional(),
    SMTP_PASSWORD: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    if (env.MAIL_TRANSPORT !== 'disabled' && !env.DATABASE_URL) {
      ctx.addIssue({ code: 'custom', path: ['DATABASE_URL'], message: 'required for e-mail' });
    }
    if (env.MAIL_TRANSPORT === 'smtp') {
      if (!env.SMTP_HOST)
        ctx.addIssue({ code: 'custom', path: ['SMTP_HOST'], message: 'required' });
      if (!env.MAIL_FROM)
        ctx.addIssue({ code: 'custom', path: ['MAIL_FROM'], message: 'required' });
    }
  });

export type WorkerConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  return envSchema.parse(env);
}
