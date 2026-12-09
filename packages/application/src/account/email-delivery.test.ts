import { ManualClock } from '@klockr/domain';
import { describe, expect, it } from 'vitest';
import { InMemoryStore } from '../testing';
import { deliverPendingEmails } from './email-delivery';

const email = (id: string) => ({
  id,
  to: `${id}@example.com`,
  subject: 'Sign in',
  text: 'secret link',
  createdAt: 0,
});

describe('deliverPendingEmails', () => {
  it('sends pending e-mail once, erases the body and retries failures', async () => {
    const store = new InMemoryStore();
    store.outbox.push(
      { email: email('a'), sentAt: null, attempts: 0 },
      { email: email('b'), sentAt: null, attempts: 0 },
    );
    const sent: string[] = [];
    const transport = {
      send: (m: { id: string }) => {
        if (m.id === 'b') return Promise.reject(new Error('smtp down'));
        sent.push(m.id);
        return Promise.resolve();
      },
    };
    const clock = new ManualClock(1_000);
    expect(await deliverPendingEmails({ outbox: store, transport, clock })).toEqual({
      sent: 1,
      failed: 1,
      errors: ['smtp down'],
    });
    expect(sent).toEqual(['a']);
    expect(store.outbox[0]).toMatchObject({ sentAt: 1_000, email: { text: '' } });
    expect(store.outbox[1]).toMatchObject({ sentAt: null, attempts: 1 });
    // A delivered message is never sent again.
    await deliverPendingEmails({ outbox: store, transport, clock });
    expect(sent).toEqual(['a']);
  });
});
