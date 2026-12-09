import { describe, expect, it } from 'vitest';
import { AesGcmSecretBox, parseSecretKey } from './secret-box';
import { base32Decode, base32Encode, hotp, NodeTotpService } from './totp';

// RFC 6238 appendix B (SHA-1 seed "12345678901234567890"); 8-digit vectors, last 6 digits.
const SEED = Buffer.from('12345678901234567890', 'ascii');
const VECTORS: [number, string][] = [
  [59, '94287082'],
  [1111111109, '07081804'],
  [1111111111, '14050471'],
  [1234567890, '89005924'],
  [2000000000, '69279037'],
];

describe('TOTP (RFC 6238)', () => {
  it('matches the RFC test vectors', () => {
    for (const [seconds, code] of VECTORS) {
      expect(hotp(SEED, Math.floor(seconds / 30), 8)).toBe(code);
    }
  });

  it('round-trips base32 (RFC 4648)', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Decode('MZXW6YTBOI').toString()).toBe('foobar');
    expect(base32Decode(base32Encode(SEED))).toEqual(SEED);
  });

  it('verifies the current step ±1 and returns the matched step', () => {
    const totp = new NodeTotpService();
    const secret = base32Encode(SEED);
    expect(totp.verify(secret, '287082', 59_000)).toBe(1);
    expect(totp.verify(secret, '287082', 89_000)).toBe(1);
    expect(totp.verify(secret, '287082', 120_000)).toBeNull();
    expect(totp.verify(secret, '000000', 59_000)).toBeNull();
    expect(totp.generateSecret()).toMatch(/^[A-Z2-7]{32}$/);
    expect(totp.otpauthUri(secret, 'ana@klockr.example')).toBe(
      `otpauth://totp/KLOCKR%3Aana%40klockr.example?secret=${secret}&issuer=KLOCKR&algorithm=SHA1&digits=6&period=30`,
    );
  });
});

describe('secret box (AES-256-GCM)', () => {
  const key = parseSecretKey(Buffer.alloc(32, 7).toString('base64'));

  it('seals with a fresh nonce and opens only with the same key, untampered', () => {
    const box = new AesGcmSecretBox(key);
    const a = box.seal('JBSWY3DPEHPK3PXP');
    expect(a).not.toBe(box.seal('JBSWY3DPEHPK3PXP'));
    expect(a).not.toContain('JBSWY3DPEHPK3PXP');
    expect(box.open(a)).toBe('JBSWY3DPEHPK3PXP');
    expect(new AesGcmSecretBox(parseSecretKey('ab'.repeat(32))).open(a)).toBeNull();
    const parts = a.split('.');
    const tampered = [...parts.slice(0, 3), `${parts[3] ?? ''}A`].join('.');
    expect(box.open(tampered)).toBeNull();
    expect(box.open('garbage')).toBeNull();
  });

  it('accepts 32-byte keys as base64 or hex only', () => {
    expect(parseSecretKey('ab'.repeat(32))).toHaveLength(32);
    expect(() => parseSecretKey('too-short')).toThrow();
  });
});
