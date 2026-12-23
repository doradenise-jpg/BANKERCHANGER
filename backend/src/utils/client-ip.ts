import { isIP } from 'net';

export function normalizeIp(ip: string | undefined): string | undefined {
  if (!ip) return undefined;
  const value = ip.trim().replace(/^\[|\]$/g, '');
  const normalized = value.startsWith('::ffff:') ? value.slice(7) : value;
  return isIP(normalized) ? normalized : undefined;
}

export function resolveForwardedIp(
  remoteAddress: string | undefined,
  forwardedFor: string | string[] | undefined,
  trustedProxyIps: string[],
): string {
  const remoteIp = normalizeIp(remoteAddress);
  const trusted = new Set(trustedProxyIps.map(normalizeIp).filter((ip): ip is string => Boolean(ip)));

  if (!remoteIp || !trusted.has(remoteIp)) return remoteIp ?? 'unknown';

  const forwarded = Array.isArray(forwardedFor) ? forwardedFor.join(',') : forwardedFor;
  if (!forwarded) return remoteIp;

  const addresses = forwarded
    .split(',')
    .map(normalizeIp)
    .filter((ip): ip is string => Boolean(ip));

  for (let i = addresses.length - 1; i >= 0; i--) {
    if (!trusted.has(addresses[i]!)) return addresses[i]!;
  }

  return remoteIp;
}
