import { describe, expect, it } from 'vitest';
import { clientAddress } from './client-address';

describe('clientAddress', () => {
  it('uses CF-Connecting-IP (set by Cloudflare) and ignores X-Forwarded-For', () => {
    expect(
      clientAddress(
        { 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '1.2.3.4' },
        '10.0.0.2',
      ),
    ).toBe('203.0.113.7');
  });
  it('falls back without the header or with a malformed one', () => {
    expect(clientAddress({ 'x-forwarded-for': '1.2.3.4' }, '10.0.0.2')).toBe('10.0.0.2');
    expect(clientAddress({ 'cf-connecting-ip': ' ' }, '10.0.0.2')).toBe('10.0.0.2');
    expect(clientAddress({ 'cf-connecting-ip': 'x'.repeat(65) }, '10.0.0.2')).toBe('10.0.0.2');
  });
});
