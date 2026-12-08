import { describe, expect, it } from 'vitest';
import { AccountId } from '../ids';
import {
  consumeChallenge,
  isSessionActive,
  normalizeEmail,
  safeReturnTo,
  type MagicLinkChallenge,
} from './account';

describe('normalizeEmail', () => {
  it('trims and lower-cases', () => {
    expect(normalizeEmail('  Jan@Example.COM ')).toBe('jan@example.com');
  });
  it.each(['', 'jan', 'jan@', '@example.com', 'jan@example', 'a b@example.com'])(
    'rejects %j',
    (raw) => {
      expect(normalizeEmail(raw)).toBeNull();
    },
  );
});

describe('consumeChallenge', () => {
  const challenge: MagicLinkChallenge = {
    id: 'c1',
    email: 'jan@example.com',
    returnTo: null,
    createdAt: 0,
    expiresAt: 100,
    consumedAt: null,
  };
  it('consumes once before expiry', () => {
    const first = consumeChallenge(challenge, 50);
    expect(first).toEqual({ ok: true, value: { ...challenge, consumedAt: 50 } });
    if (!first.ok) throw new Error('unreachable');
    expect(consumeChallenge(first.value, 60)).toEqual({ ok: false, error: 'challenge_used' });
  });
  it('rejects at and after expiry', () => {
    expect(consumeChallenge(challenge, 100)).toEqual({ ok: false, error: 'challenge_expired' });
  });
});

describe('isSessionActive', () => {
  const session = {
    id: 's',
    accountId: AccountId('a'),
    createdAt: 0,
    expiresAt: 10,
    revokedAt: null,
  };
  it('is active until expiry and not after revocation', () => {
    expect(isSessionActive(session, 9)).toBe(true);
    expect(isSessionActive(session, 10)).toBe(false);
    expect(isSessionActive({ ...session, revokedAt: 5 }, 6)).toBe(false);
  });
});

describe('safeReturnTo', () => {
  it.each(['/show/abc/master', '/event/x?tab=1', '/'])('accepts %j', (path) => {
    expect(safeReturnTo(path)).toBe(path);
  });
  it.each([
    'https://evil.example',
    '//evil.example',
    '/\\evil.example',
    'javascript:alert(1)',
    'show/abc',
    '',
    null,
    undefined,
    '/a\nb',
  ])('rejects %j', (path) => {
    expect(safeReturnTo(path)).toBeNull();
  });
});
