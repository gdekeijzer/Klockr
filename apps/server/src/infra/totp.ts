import type { TotpService } from '@klockr/application';
import type { EpochMs } from '@klockr/domain';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_MS = 30_000;
const DIGITS = 6;

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET.charAt((value >>> (bits - 5)) & 31);
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET.charAt((value << (5 - bits)) & 31);
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const index = ALPHABET.indexOf(char);
    if (index < 0) throw new Error('invalid base32');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** HOTP (RFC 4226) with HMAC-SHA-1 and dynamic truncation. */
export function hotp(key: Buffer, counter: number, digits = DIGITS): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac('sha1', key).update(message).digest();
  const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/**
 * RFC 6238 TOTP as authenticator apps implement it: SHA-1, 6 digits, 30-second steps, 160-bit
 * secrets. A code is accepted for the current step and one step either side (clock drift).
 */
export class NodeTotpService implements TotpService {
  generateSecret(): string {
    return base32Encode(randomBytes(20));
  }

  verify(secret: string, code: string, now: EpochMs): number | null {
    const key = base32Decode(secret);
    const step = Math.floor(now / STEP_MS);
    const given = Buffer.from(code, 'utf8');
    for (const candidate of [step, step - 1, step + 1]) {
      const expected = Buffer.from(hotp(key, candidate), 'utf8');
      if (expected.length === given.length && timingSafeEqual(expected, given)) return candidate;
    }
    return null;
  }

  otpauthUri(secret: string, accountLabel: string): string {
    const label = encodeURIComponent(`KLOCKR:${accountLabel}`);
    return `otpauth://totp/${label}?secret=${secret}&issuer=KLOCKR&algorithm=SHA1&digits=6&period=30`;
  }
}
