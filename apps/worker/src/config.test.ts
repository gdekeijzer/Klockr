import { describe, expect, it } from 'vitest';
import { loadConfig } from './config';

describe('worker config', () => {
  it('defaults to no e-mail delivery', () => {
    expect(loadConfig({}).MAIL_TRANSPORT).toBe('disabled');
  });
  it('requires a database for e-mail and host + sender for SMTP', () => {
    expect(() => loadConfig({ MAIL_TRANSPORT: 'log' })).toThrow();
    expect(() =>
      loadConfig({ MAIL_TRANSPORT: 'smtp', DATABASE_URL: 'postgres://x@localhost/db' }),
    ).toThrow();
    const smtp = loadConfig({
      MAIL_TRANSPORT: 'smtp',
      DATABASE_URL: 'postgres://x@localhost/db',
      SMTP_HOST: 'mail.example.com',
      MAIL_FROM: 'KLOCKR <noreply@example.com>',
    });
    expect(smtp).toMatchObject({ SMTP_PORT: 587, SMTP_SECURE: false });
  });

  it('reads SMTP_SECURE tolerantly (spaces, case, empty) but rejects nonsense', () => {
    const base = {
      MAIL_TRANSPORT: 'smtp',
      DATABASE_URL: 'postgres://x@localhost/db',
      SMTP_HOST: 'mail.example.com',
      MAIL_FROM: 'KLOCKR <noreply@example.com>',
    };
    expect(loadConfig({ ...base, SMTP_SECURE: ' true ' }).SMTP_SECURE).toBe(true);
    expect(loadConfig({ ...base, SMTP_SECURE: 'False' }).SMTP_SECURE).toBe(false);
    expect(loadConfig({ ...base, SMTP_SECURE: '' }).SMTP_SECURE).toBe(false);
    expect(() => loadConfig({ ...base, SMTP_SECURE: "'false'" })).toThrow();
  });
});
