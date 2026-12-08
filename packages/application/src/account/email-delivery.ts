import type { Clock } from '@klockr/domain';
import type { EmailOutbox, MailTransport } from '../ports';

export interface DeliveryReport {
  readonly sent: number;
  readonly failed: number;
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
  for (const email of pending) {
    try {
      await deps.transport.send(email);
      await deps.outbox.markSent(email.id, deps.clock.now());
      sent += 1;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await deps.outbox.markFailed(email.id, deps.clock.now(), reason);
      failed += 1;
    }
  }
  return { sent, failed };
}
