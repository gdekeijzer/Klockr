import { z } from 'zod';

/**
 * Shared primitives for external boundaries (HTTP, realtime, worker inputs).
 * Contracts describe what crosses a boundary; they are not database models.
 */
export const idSchema = z.uuid();

/** Client-generated identifier of one command attempt (UUID). */
export const commandIdSchema = z.uuid();

/** Optional caller-supplied key; retrying with the same key never applies a command twice. */
export const idempotencyKeySchema = z.string().min(8).max(128);

export const revisionSchema = z.int().nonnegative();

/** Epoch milliseconds (UTC). */
export const epochMsSchema = z.int().nonnegative();

export const durationMsSchema = z.int();

/**
 * Common envelope for every state-changing command.
 * `expectedRevision` enables optimistic concurrency; a mismatch yields `revision_conflict`.
 */
export function commandSchema<TType extends string, TPayload extends z.ZodType>(
  type: TType,
  payload: TPayload,
) {
  return z.object({
    commandId: commandIdSchema,
    type: z.literal(type),
    idempotencyKey: idempotencyKeySchema.optional(),
    expectedRevision: revisionSchema.optional(),
    /**
     * Emergency Override: explicitly perform this command although its target is locked.
     * Requires the `lock.override` capability; always audited (actor, time, resource, reason,
     * command). Never implicit.
     */
    override: z.object({ reason: z.string().trim().min(1).max(500) }).optional(),
    payload,
  });
}

export const errorCodeSchema = z.enum([
  'validation_failed',
  'not_found',
  /** M6: no (valid) credential presented. */
  'unauthenticated',
  'forbidden',
  /** M6: the link/credential existed but has expired or was already used (magic link). */
  'expired',
  /** M6: too many requests (magic links per e-mail address). */
  'rate_limited',
  /** M6: the feature needs configuration this environment lacks (e.g. KLOCKR_PUBLIC_URL). */
  'not_configured',
  /** V1.1: the action needs a fresh second-factor confirmation (platform step-up). */
  'step_up_required',
  /** V1.1 slice 11e: creating without an account is paused (abuse emergency); sign in to create. */
  'creation_paused',
  'revision_conflict',
  'invalid_transition',
  'idempotency_conflict',
  /** The target (or a parent) is locked; details name the lock. */
  'locked',
  'internal',
]);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

export const errorResponseSchema = z.object({
  error: z.object({
    code: errorCodeSchema,
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});
export type ErrorResponse = z.infer<typeof errorResponseSchema>;
