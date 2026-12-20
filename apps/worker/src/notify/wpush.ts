import { z } from 'zod';
import { wpushSecretRefSchema, type WpushChannelConfig } from '@uptimer/db/json';

import { readTextUpTo } from '../http-body';
import { renderStringTemplate } from './template';
import type { WebhookDispatchResult } from './webhook';
import { decryptWpushApiKey } from './wpush-token';

const responseSchema = z.object({
  code: z.number().int().min(-999999).max(999999),
  success: z.boolean().optional(),
});

function failed(error: string, httpStatus: number | null = null): WebhookDispatchResult {
  return { status: 'failed', httpStatus, error };
}

export async function sendWpush(
  env: Record<string, unknown>,
  config: WpushChannelConfig,
  context: { vars: Record<string, unknown>; message: string; defaultMessage: string },
  event: string,
): Promise<WebhookDispatchResult> {
  let key: string;
  if (config.api_key_encrypted) {
    if (typeof env.ADMIN_TOKEN !== 'string') return failed('WPush decryption unavailable');
    try {
      key = await decryptWpushApiKey(env.ADMIN_TOKEN, config.api_key_encrypted);
    } catch {
      return failed('WPush API key could not be decrypted');
    }
  } else {
    // Enforce the provider namespace even for callers outside the admin routes.
    const ref = wpushSecretRefSchema.safeParse(config.api_key_secret_ref);
    if (!ref.success) return failed('Invalid WPush secret reference');
    const secret = env[ref.data];
    if (typeof secret !== 'string' || !secret.trim()) return failed('WPush API key not configured');
    key = secret.trim();
  }

  const title = config.title_template
    ? renderStringTemplate(config.title_template, context.vars).trim()
    : '';
  const content = context.message.trim() ? context.message : context.defaultMessage;
  const form = new URLSearchParams({
    apikey: key,
    title: Array.from(title || 'Uptimer · ' + event)
      .slice(0, 255)
      .join(''),
    content: Array.from(content).slice(0, 10000).join(''),
    channel: config.channel,
  });
  if (config.option) form.set('option', config.option);
  if (config.url) form.set('url', config.url);

  const timeout = config.timeout_ms ?? 5000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch('https://api.wpush.cn/api/v1/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: form.toString(),
      cache: 'no-store',
      // Never forward the form (including the key) to a redirect target.
      redirect: 'manual',
      signal: controller.signal,
    });
    // Never store provider messages or exception text. Both may echo submitted credentials.
    if (!response.ok) {
      await response.body?.cancel();
      return failed('WPush HTTP ' + response.status, response.status);
    }
    if (!response.body) return failed('Invalid WPush response', response.status);
    const { text, truncated } = await readTextUpTo(response.body, 16 * 1024);
    if (truncated) return failed('WPush response too large', response.status);
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return failed('Invalid WPush response', response.status);
    }
    const result = responseSchema.safeParse(raw);
    if (controller.signal.aborted) return failed(`Timeout after ${timeout}ms`);
    if (!result.success) return failed('Invalid WPush response', response.status);
    if (result.data.code !== 0 || result.data.success === false) {
      return failed('WPush rejected request (code ' + result.data.code + ')', response.status);
    }
    return { status: 'success', httpStatus: response.status, error: null };
  } catch {
    return failed(
      controller.signal.aborted ? `Timeout after ${timeout}ms` : 'WPush request failed',
    );
  } finally {
    clearTimeout(timer);
  }
}
