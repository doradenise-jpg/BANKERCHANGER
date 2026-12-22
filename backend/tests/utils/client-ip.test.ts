import { normalizeIp, resolveForwardedIp } from '../../src/utils/client-ip';

describe('client IP resolution', () => {
  it('ignores X-Forwarded-For from an untrusted peer', () => {
    expect(
      resolveForwardedIp('203.0.113.10', '198.51.100.20', ['10.0.0.1']),
    ).toBe('203.0.113.10');
  });

  it('uses the first untrusted address from the right for a trusted proxy', () => {
    expect(
      resolveForwardedIp('10.0.0.1', '198.51.100.20, 203.0.113.10', ['10.0.0.1']),
    ).toBe('203.0.113.10');
  });

  it('rejects invalid forwarded addresses', () => {
    expect(
      resolveForwardedIp('10.0.0.1', 'not-an-ip, 198.51.100.20', ['10.0.0.1']),
    ).toBe('198.51.100.20');
  });

  it('normalizes IPv4-mapped IPv6 addresses', () => {
    expect(normalizeIp('::ffff:203.0.113.10')).toBe('203.0.113.10');
  });
});
