import { z } from 'zod';

import type { WebhookChannelConfig } from '@uptimer/db';

const id = z.number().int().positive().safe();
const monitor = z.object({ monitor: z.object({ id }) });
const group = z.object({ monitor_ids: z.array(id) });
const incident = z.object({ incident: group });
const maintenance = z.object({ maintenance: group });

function eventMonitorIds(event: string, payload: unknown): number[] {
  switch (event) {
    case 'monitor.down':
    case 'monitor.up': {
      const parsed = monitor.safeParse(payload);
      return parsed.success ? [parsed.data.monitor.id] : [];
    }
    case 'incident.created':
    case 'incident.updated':
    case 'incident.resolved':
      return incident.safeParse(payload).data?.incident.monitor_ids ?? [];
    case 'maintenance.started':
    case 'maintenance.ended':
      return maintenance.safeParse(payload).data?.maintenance.monitor_ids ?? [];
    default:
      return [];
  }
}

// Parse at most once per fan-out. Missing or malformed scope never matches a restricted channel.
export function channelFilter(event: string, payload: unknown) {
  let ids: Set<number> | undefined;
  return ({ config }: { config: WebhookChannelConfig }): boolean => {
    if (event === 'test.ping') return true;
    const enabled = config.enabled_events;
    if (enabled?.length && !enabled.some((name) => name === event)) return false;
    if (!config.monitor_ids?.length) return true;
    const affected = (ids ??= new Set(eventMonitorIds(event, payload)));
    return config.monitor_ids.some((monitorId) => affected.has(monitorId));
  };
}
