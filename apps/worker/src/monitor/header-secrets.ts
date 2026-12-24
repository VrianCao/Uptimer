import { z } from 'zod';
import type { HttpHeadersJson } from '@uptimer/db/json';

import type { Env } from '../env';

const targetSchema = z.array(z.string().url()).min(1).max(100);
export type MonitorHeaderSecrets = {
  targets?: string | undefined;
  clientId?: string | undefined;
  clientSecret?: string | undefined;
};
export function monitorHeaderSecrets(env: Env): MonitorHeaderSecrets | undefined {
  if (
    !env.UPTIMER_MONITOR_HEADER_TARGETS &&
    !env.CLOUDFLARE_CLIENT_ID &&
    !env.CLOUDFLARE_CLIENT_SECRET
  ) {
    return undefined;
  }
  return {
    targets: env.UPTIMER_MONITOR_HEADER_TARGETS,
    clientId: env.CLOUDFLARE_CLIENT_ID,
    clientSecret: env.CLOUDFLARE_CLIENT_SECRET,
  };
}

type Input = {
  url: string;
  method: string;
  body: string | null;
  followRedirects: boolean;
  headers: HttpHeadersJson | null;
  headerSecrets?: MonitorHeaderSecrets | undefined;
};

type Resolution =
  | { ok: true; headers: Record<string, string> | null; usesSecrets: boolean }
  | { ok: false; error: string };

const INVALID = {
  ok: false,
  error: 'Invalid or unavailable monitor header secret configuration',
} as const;

export function resolveMonitorHeaders(input: Input): Resolution {
  const entries = Object.entries(input.headers ?? {});
  if (entries.every(([, value]) => typeof value === 'string')) {
    return {
      ok: true,
      headers: input.headers as Record<string, string> | null,
      usesSecrets: false,
    };
  }

  // Read-only probes only. A secret-bearing request must never follow a
  // redirect or permit a caller-supplied routing/authority override.
  if (input.followRedirects || !['GET', 'HEAD'].includes(input.method) || input.body !== null) {
    return INVALID;
  }

  try {
    const target = new URL(input.url);
    if (target.protocol !== 'https:' || target.username || target.password || target.hash) {
      return INVALID;
    }
    const approvedTargets = targetSchema.safeParse(JSON.parse(input.headerSecrets?.targets ?? ''));
    if (!approvedTargets.success || !approvedTargets.data.includes(target.href)) return INVALID;
    const clientId = input.headerSecrets?.clientId;
    const clientSecret = input.headerSecrets?.clientSecret;
    if (!clientId?.trim() || !clientSecret?.trim()) return INVALID;

    const headers: Record<string, string> = Object.create(null);
    const used = new Set<string>();
    for (const [key, value] of entries) {
      const name = key.toLowerCase();
      if (used.has(name)) return INVALID;
      used.add(name);
      if (typeof value === 'string') {
        if (name !== 'accept' && name !== 'user-agent') return INVALID;
        headers[name] = value;
        continue;
      }
      // Explicit static binding references; arbitrary environment lookup is
      // intentionally impossible, even with a manipulated monitor row.
      if (name === 'cf-access-client-id' && value.secret_ref === 'CLOUDFLARE_CLIENT_ID') {
        headers[name] = clientId;
      } else if (
        name === 'cf-access-client-secret' &&
        value.secret_ref === 'CLOUDFLARE_CLIENT_SECRET'
      ) {
        headers[name] = clientSecret;
      } else {
        return INVALID;
      }
    }
    if (!headers['cf-access-client-id'] || !headers['cf-access-client-secret']) return INVALID;
    // Validate before the request, without ever exposing a parser error that
    // might contain a resolved value.
    new Headers(headers);
    return { ok: true, headers, usesSecrets: true };
  } catch {
    return INVALID;
  }
}
