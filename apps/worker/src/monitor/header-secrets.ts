import { parse } from 'tldts';
import type { HttpHeadersJson } from '@uptimer/db/json';
import type { Env } from '../env';

// Only dedicated static bindings, never arbitrary environment lookup.
export type MonitorHeaderSecrets = {
  trustedZone?: string | undefined;
  trustedOrigins?: string | undefined;
  clientId?: string | undefined;
  clientSecret?: string | undefined;
};
export function monitorHeaderSecrets(env: Env): MonitorHeaderSecrets | undefined {
  if (
    !env.CLOUDFLARE_ACCESS_TRUSTED_ZONE &&
    !env.CLOUDFLARE_ACCESS_TRUSTED_ORIGINS &&
    !env.CLOUDFLARE_CLIENT_ID &&
    !env.CLOUDFLARE_CLIENT_SECRET
  )
    return undefined;
  return {
    trustedZone: env.CLOUDFLARE_ACCESS_TRUSTED_ZONE,
    trustedOrigins: env.CLOUDFLARE_ACCESS_TRUSTED_ORIGINS,
    clientId: env.CLOUDFLARE_CLIENT_ID,
    clientSecret: env.CLOUDFLARE_CLIENT_SECRET,
  };
}

function validDnsName(host: string): boolean {
  if (
    host.length > 253 ||
    !host.includes('.') ||
    !host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  )
    return false;
  const parsed = parse(host, { allowPrivateDomains: true, detectSpecialUse: true });
  return (
    !!parsed.domain &&
    !parsed.isIp &&
    !parsed.isSpecialUse &&
    (parsed.isIcann === true || parsed.isPrivate === true)
  );
}

function validHttpsUrl(value: string): URL | null {
  try {
    const u = new URL(value);
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.hash ||
      u.port ||
      !validDnsName(u.hostname)
    )
      return null;
    return u;
  } catch {
    return null;
  }
}

type TrustScope = { zone: string | null; origins: Set<string> };

function configuredScope(secrets: MonitorHeaderSecrets | undefined): TrustScope | null {
  if (!secrets?.clientId?.trim() || !secrets.clientSecret?.trim()) return null;
  const scope: TrustScope = { zone: null, origins: new Set() };
  if (secrets.trustedZone !== undefined) {
    const zone = secrets.trustedZone;
    if (!validDnsName(zone)) return null;
    const parsed = parse(zone, { allowPrivateDomains: true, detectSpecialUse: true });
    // A shared/private suffix, public registry, or subdomain cannot act as
    // a trusted zone. The deployment owner must control the entire zone.
    if (parsed.domain !== zone || !parsed.isIcann || parsed.isPrivate) return null;
    scope.zone = zone;
  }
  if (secrets.trustedOrigins !== undefined) {
    try {
      const origins: unknown = JSON.parse(secrets.trustedOrigins);
      if (!Array.isArray(origins) || origins.length < 1 || origins.length > 100) return null;
      for (const origin of origins) {
        if (typeof origin !== 'string') return null;
        const u = validHttpsUrl(origin);
        if (!u || u.origin !== origin) return null;
        scope.origins.add(origin);
      }
    } catch {
      return null;
    }
  }
  return scope.zone || scope.origins.size ? scope : null;
}

export function cloudflareAccessAvailable(secrets: MonitorHeaderSecrets | undefined): boolean {
  return configuredScope(secrets) !== null;
}

type Input = {
  url: string;
  method: string;
  body: string | null;
  followRedirects: boolean;
  headers: HttpHeadersJson | null;
  authMode?: 'none' | 'cloudflare_access';
  headerSecrets?: MonitorHeaderSecrets | undefined;
};
type Resolution =
  | { ok: true; headers: Record<string, string> | null; usesSecrets: boolean }
  | { ok: false; error: string };

const INVALID = {
  ok: false,
  error: 'Invalid or unavailable Cloudflare Access monitor configuration',
} as const;

export function validCloudflareAccessMonitor(input: Input): boolean {
  if (
    input.authMode !== 'cloudflare_access' ||
    input.followRedirects ||
    !['GET', 'HEAD'].includes(input.method) ||
    input.body !== null
  )
    return false;
  try {
    const target = validHttpsUrl(input.url);
    const scope = configuredScope(input.headerSecrets);
    if (!target || !scope) return false;
    const zoneMatches =
      !!scope.zone &&
      (target.hostname === scope.zone || target.hostname.endsWith('.' + scope.zone)) &&
      parse(target.hostname, { allowPrivateDomains: true, detectSpecialUse: true }).domain ===
        scope.zone;
    if (!zoneMatches && !scope.origins.has(target.origin)) return false;
    const used = new Set<string>();
    for (const key of Object.keys(input.headers ?? {})) {
      const name = key.toLowerCase();
      if (used.has(name) || (name !== 'accept' && name !== 'user-agent')) return false;
      used.add(name);
    }
    return true;
  } catch {
    return false;
  }
}

export function resolveMonitorHeaders(input: Input): Resolution {
  if (!input.authMode || input.authMode === 'none') {
    return { ok: true, headers: input.headers, usesSecrets: false };
  }
  if (!validCloudflareAccessMonitor(input) || !input.headerSecrets) return INVALID;
  try {
    const headers: Record<string, string> = Object.create(null);
    for (const [key, value] of Object.entries(input.headers ?? {}))
      headers[key.toLowerCase()] = value;
    headers['cf-access-client-id'] = input.headerSecrets.clientId!;
    headers['cf-access-client-secret'] = input.headerSecrets.clientSecret!;
    new Headers(headers);
    return { ok: true, headers, usesSecrets: true };
  } catch {
    return INVALID;
  }
}
