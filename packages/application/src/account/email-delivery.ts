import type { Clock } from '@klockr/domain';
import type { EmailOutbox, MailTransport } from '../ports';

export interface DeliveryReport {
  readonly sent: number;
  readonly failed: number;
  /**
   * M7: transport error messages of the failures (e.g. an SMTP/TLS error), for the worker log.
   * Never the message body: a magic link body contains a login secret.
   */
  readonly errors: readonly string[];
}

/**
 * Worker job (ADR-0010, ADR-0012): deliver pending outbox e-mail. Each message is leased by
 * `takePending`, so two workers never send the same message; a failure is counted and retried
 * later. Delivery never touches live Show state.
 */
export async function deliverPendingEmails(
  deps: { readonly outbox: EmailOutbox; readonly transport: MailTransport; readonly clock: Clock },
  limit = 20,
): Promise<DeliveryReport> {
  const pending = await deps.outbox.takePending(limit, deps.clock.now());
  let sent = 0;
  let failed = 0;
  const errors: string[] = [];
  for (const email of pending) {
    try {
      await deps.transport.send(email);
      await deps.outbox.markSent(email.id, deps.clock.now());
      sent += 1;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await deps.outbox.markFailed(email.id, deps.clock.now(), reason);
      errors.push(reason.slice(0, 300));
      failed += 1;
    }
  }
  return { sent, failed, errors };
}
