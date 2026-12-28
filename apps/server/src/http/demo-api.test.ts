import {
  createDemo,
  createEvent,
  extendDemo,
  listDemos,
  renewDemoLink,
  restartDemo,
  withdrawDemo,
} from '@klockr/application';
import { ManualClock } from '@klockr/domain';
import { afterEach, describe, expect, it } from 'vitest';
import { runDemoFlow, runDemoOffer, staffContext } from '../testing/demo-flow';
import { startTestServer } from '../testing/harness';

const START = Date.UTC(2026, 11, 28, 9, 42);
let server: Awaited<ReturnType<typeof startTestServer>> | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe('demo Events (ADR-0015)', () => {
  it('open, look, break, start the day again, expire', async () => {
    const clock = new ManualClock(START);
    server = await startTestServer({ clock, demos: true });
    await runDemoFlow(server, clock);
  });

  it('mail, new link, 48 hours, extend, withdraw', async () => {
    const clock = new ManualClock(START);
    const s = (server = await startTestServer({ clock, demos: true }));
    await runDemoOffer(s, clock, (to) =>
      Promise.resolve(s.store.outbox.filter((o) => o.email.to === to).map((o) => o.email.text)),
    );
    // The customer's address is not kept in the audit trail.
    expect(JSON.stringify(s.store.platformAudit)).not.toContain('dekade.example');
    expect(s.store.platformAudit.map((a) => a.action)).toEqual([
      'demo.create',
      'demo.link',
      'demo.extend',
      'demo.withdraw',
    ]);
  });

  it('refuses a bad address, mail without a public URL, and staff without the capability', async () => {
    server = await startTestServer({ demos: true, publicUrl: null });
    const { services, store } = server;
    const now = services.clock.now();
    for (const email of ['geen adres', 'a@dekade.example']) {
      expect(await createDemo(staffContext(now), { customer: 'X', email }, services)).toMatchObject(
        { ok: false, error: { code: 'validation_failed' } },
      );
    }
    expect(store.outbox).toHaveLength(0);
    const made = await createDemo(staffContext(now), { customer: 'X' }, services);
    if (!made.ok) throw new Error('setup failed');
    const support = staffContext(now, 'support');
    const { id } = made.value.demo;
    for (const result of [
      await extendDemo(support, id, services),
      await renewDemoLink(support, id, {}, services),
      await withdrawDemo(support, id, services),
    ]) {
      expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    }
  });

  it('does not exist where demos are off', async () => {
    server = await startTestServer();
    for (const [method, url] of [
      ['GET', '/api/v1/platform/demos'],
      ['POST', '/api/v1/platform/demos'],
      ['POST', '/api/v1/platform/demos/00000000-0000-4000-8000-000000000001/extend'],
      ['POST', '/api/v1/platform/demos/00000000-0000-4000-8000-000000000001/link'],
      ['POST', '/api/v1/platform/demos/00000000-0000-4000-8000-000000000001/withdraw'],
      ['POST', '/api/v1/demos/open'],
      ['GET', '/api/v1/demos/00000000-0000-4000-8000-000000000001'],
      ['POST', '/api/v1/demos/00000000-0000-4000-8000-000000000001/restart'],
    ] as const) {
      expect((await server.app.inject({ method, url })).statusCode).toBe(404);
    }
    const me = await server.app.inject({ method: 'GET', url: '/api/v1/platform/me' });
    expect(me.json()).toMatchObject({ demos: false });
  });

  it('needs platform staff with the capability, and is audited', async () => {
    server = await startTestServer({ demos: true });
    const { app, services, store } = server;
    const anonymous = await app.inject({
      method: 'POST',
      url: '/api/v1/platform/demos',
      payload: { customer: 'Iemand' },
    });
    expect(anonymous.statusCode).toBe(401);
    const now = services.clock.now();
    const support = await createDemo(staffContext(now, 'support'), { customer: 'X' }, services);
    expect(support).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const made = await createDemo(staffContext(now), { customer: ' De  Kade ' }, services);
    expect(made).toMatchObject({ ok: true, value: { demo: { customer: 'De Kade' } } });
    expect(store.platformAudit.at(-1)).toMatchObject({ action: 'demo.create' });
    const list = await listDemos(staffContext(now, 'support'), services);
    expect(list).toMatchObject({ ok: true, value: { demos: [{ customer: 'De Kade' }] } });
  });

  it('never restarts a real Event, nor a demo through another role link', async () => {
    server = await startTestServer({ demos: true });
    const { services, store } = server;
    const real = await createEvent({ name: 'Echt', timeZone: 'UTC' }, services);
    const made = await createDemo(
      staffContext(services.clock.now()),
      { customer: 'De Kade' },
      services,
    );
    if (!real.ok || !made.ok) throw new Error('setup failed');
    const demoGrant = [...store.grants.values()].find((g) => g.grant.kind === 'role_link');
    if (!demoGrant) throw new Error('no demo grant');
    for (const eventId of [real.value.eventId, made.value.demo.eventId]) {
      const other = services.tokens.issue('role');
      const id = services.ids.uuid() as typeof demoGrant.grant.id;
      store.grants.set(id, {
        tokenHash: other.hash,
        grant: { ...demoGrant.grant, id, eventId: eventId as typeof demoGrant.grant.eventId },
      });
      expect(await restartDemo(eventId, other.token, services)).toMatchObject({
        ok: false,
        error: { code: 'not_found' },
      });
    }
    expect(await restartDemo(real.value.eventId, made.value.token, services)).toMatchObject({
      ok: false,
    });
  });
});
