import { useId, useMemo, useState } from 'react';

import type {
  AdminMonitor,
  CreateMonitorInput,
  HttpResponseMatchMode,
  MonitorType,
  PatchMonitorInput,
  StatusCodeRule,
} from '../api/types';
import { useI18n } from '../app/I18nContext';
import {
  Button,
  FIELD_HELP_CLASS,
  FIELD_LABEL_CLASS,
  INPUT_CLASS,
  SELECT_CLASS,
  TEXTAREA_CLASS,
} from './ui';

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';

type CommonProps = {
  onCancel: () => void;
  isLoading?: boolean;
  error?: string | undefined;
  groupOptions?: string[];
  cloudflareAccessAvailable?: boolean;
};

type CreateProps = CommonProps & {
  monitor?: undefined;
  onSubmit: (data: CreateMonitorInput) => void;
};

type EditProps = CommonProps & {
  monitor: AdminMonitor;
  onSubmit: (data: PatchMonitorInput) => void;
};

const inputClass = INPUT_CLASS;
const selectClass = SELECT_CLASS;
const textareaClass = TEXTAREA_CLASS;
const labelClass = FIELD_LABEL_CLASS;
type TranslateFn = ReturnType<typeof useI18n>['t'];

function normalizeHttpResponseMatchMode(
  value: HttpResponseMatchMode | null | undefined,
): HttpResponseMatchMode {
  return value ?? 'contains';
}

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return '';
  }
}

function toHttpMethod(value: string): HttpMethod {
  switch (value) {
    case 'GET':
    case 'POST':
    case 'PUT':
    case 'PATCH':
    case 'DELETE':
    case 'HEAD':
      return value;
    default:
      return 'GET';
  }
}

function hasAdvancedHttpConfig(monitor: AdminMonitor | undefined): boolean {
  if (!monitor || monitor.type !== 'http') return false;

  const hasHeaders =
    !!monitor.http_headers_json && Object.keys(monitor.http_headers_json).length > 0;
  const hasExpected = !!monitor.expected_status_json && monitor.expected_status_json.length > 0;
  const hasForbiddenStatus =
    !!monitor.forbidden_status_json && monitor.forbidden_status_json.length > 0;
  const hasBody = !!monitor.http_body && monitor.http_body.trim().length > 0;
  const hasRedirectOverride = monitor.follow_redirects === false;
  const hasKw = !!monitor.response_keyword && monitor.response_keyword.trim().length > 0;
  const hasForbiddenKw =
    !!monitor.response_forbidden_keyword && monitor.response_forbidden_keyword.trim().length > 0;

  return (
    hasHeaders ||
    hasExpected ||
    hasForbiddenStatus ||
    hasBody ||
    hasRedirectOverride ||
    hasKw ||
    hasForbiddenKw
  );
}

function formatStatusRules(rules: StatusCodeRule[] | null | undefined): string {
  if (!rules || rules.length === 0) return '';
  return rules
    .map((rule) => (typeof rule === 'number' ? String(rule) : `${rule.from}-${rule.to}`))
    .join(', ');
}

function parseStatusCodeRuleToken(
  token: string,
  t: TranslateFn,
): { ok: true; value: StatusCodeRule } | { ok: false; error: string } {
  const trimmed = token.trim();
  if (!trimmed) {
    return { ok: false as const, error: t('monitor_form.error_status_rule_empty') };
  }

  const rangeMatch = /^(\d{3})-(\d{3})$/.exec(trimmed);
  if (rangeMatch) {
    const from = Number.parseInt(rangeMatch[1]!, 10);
    const to = Number.parseInt(rangeMatch[2]!, 10);
    if (from < 100 || from > 599 || to < 100 || to > 599) {
      return {
        ok: false as const,
        error: t('monitor_form.error_status_rule_invalid', { value: trimmed }),
      };
    }
    if (from > to) {
      return {
        ok: false as const,
        error: t('monitor_form.error_status_rule_range_order', { value: trimmed }),
      };
    }
    return { ok: true as const, value: { from, to } };
  }

  if (!/^\d{3}$/.test(trimmed)) {
    return {
      ok: false as const,
      error: t('monitor_form.error_status_rule_invalid', { value: trimmed }),
    };
  }

  const n = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(n) || n < 100 || n > 599) {
    return {
      ok: false as const,
      error: t('monitor_form.error_status_rule_invalid', { value: trimmed }),
    };
  }

  return { ok: true as const, value: n };
}

function parseStatusRuleFromJsonItem(
  item: unknown,
  t: TranslateFn,
): { ok: true; value: StatusCodeRule } | { ok: false; error: string } {
  if (typeof item === 'number' && Number.isInteger(item) && item >= 100 && item <= 599) {
    return { ok: true as const, value: item };
  }

  if (item && typeof item === 'object' && !Array.isArray(item)) {
    const rec = item as Record<string, unknown>;
    const from = rec.from;
    const to = rec.to;
    if (
      typeof from === 'number' &&
      typeof to === 'number' &&
      Number.isInteger(from) &&
      Number.isInteger(to) &&
      from >= 100 &&
      from <= 599 &&
      to >= 100 &&
      to <= 599
    ) {
      if (from > to) {
        return {
          ok: false as const,
          error: t('monitor_form.error_status_rule_range_order', {
            value: `${from}-${to}`,
          }),
        };
      }
      return { ok: true as const, value: { from, to } };
    }
  }

  return {
    ok: false as const,
    error: t('monitor_form.error_status_rule_invalid', { value: String(item) }),
  };
}

function parseHeadersJson(
  text: string,
  t: TranslateFn,
): { ok: true; value: Record<string, string> } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true as const, value: {} };

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed) as unknown;
  } catch {
    return {
      ok: false as const,
      error: t('monitor_form.error_headers_invalid_json'),
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false as const, error: t('monitor_form.error_headers_must_object') };
  }

  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v !== 'string') {
      return { ok: false as const, error: t('monitor_form.error_header_value_string', { key: k }) };
    }
  }

  return { ok: true as const, value: parsed as Record<string, string> };
}

function parseStatusRulesInput(
  text: string,
  t: TranslateFn,
): { ok: true; value: StatusCodeRule[] | null } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true as const, value: null };

  const finalize = (rules: StatusCodeRule[]) => {
    if (rules.length === 0) {
      return { ok: false as const, error: t('monitor_form.error_status_rules_empty') };
    }
    if (rules.length > 50) {
      return { ok: false as const, error: t('monitor_form.error_status_rules_too_many') };
    }
    return { ok: true as const, value: rules };
  };

  // Also accept JSON array input like: [200, 204, {"from":301,"to":399}]
  if (trimmed.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed) as unknown;
    } catch {
      return {
        ok: false as const,
        error: t('monitor_form.error_status_rules_json_or_list'),
      };
    }

    if (!Array.isArray(parsed)) {
      return { ok: false as const, error: t('monitor_form.error_status_rules_must_array') };
    }

    const out: StatusCodeRule[] = [];
    for (const item of parsed) {
      const r = parseStatusRuleFromJsonItem(item, t);
      if (!r.ok) return r;
      out.push(r.value);
    }
    return finalize(out);
  }

  const parts = trimmed
    .split(/[\s,]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const out: StatusCodeRule[] = [];
  for (const p of parts) {
    const r = parseStatusCodeRuleToken(p, t);
    if (!r.ok) return r;
    out.push(r.value);
  }

  return finalize(out);
}

function parseOptionalSortOrderInput(
  text: string,
): { ok: true; value: number | undefined } | { ok: false } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true, value: undefined };
  if (!/^-?\d+$/.test(trimmed)) return { ok: false };

  const n = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(n) || n < -100000 || n > 100000) return { ok: false };

  return { ok: true, value: n };
}

function parseOptionalDisplayUrlInput(
  text: string,
  t: TranslateFn,
): { ok: true; value: string | null } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true, value: null };

  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { ok: false, error: t('monitor_form.error_display_url_protocol') };
    }
    return { ok: true, value: trimmed };
  } catch {
    return { ok: false, error: t('monitor_form.error_display_url_invalid') };
  }
}

function parseRegexPatternInput(
  pattern: string,
  mode: HttpResponseMatchMode,
  t: TranslateFn,
): { ok: true } | { ok: false; error: string } {
  if (mode !== 'regex' || pattern.trim().length === 0) {
    return { ok: true };
  }

  try {
    void new RegExp(pattern);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: t('monitor_form.error_regex_invalid', {
        message: err instanceof Error ? err.message : String(err),
      }),
    };
  }
}

export function MonitorForm(props: CreateProps | EditProps) {
  const { t } = useI18n();
  const monitor = props.monitor;
  const groupOptions = useMemo(
    () =>
      [
        ...new Set(
          (props.groupOptions ?? []).map((name) => name.trim()).filter((name) => name.length > 0),
        ),
      ].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })),
    [props.groupOptions],
  );

  const fieldId = useId();
  const [name, setName] = useState(monitor?.name ?? '');
  const [groupName, setGroupName] = useState(monitor?.group_name ?? '');
  const [groupSortOrderInput, setGroupSortOrderInput] = useState(
    monitor ? String(monitor.group_sort_order) : '',
  );
  const [groupSortOrderTouched, setGroupSortOrderTouched] = useState(false);
  const [sortOrder, setSortOrder] = useState(monitor?.sort_order ?? 0);
  const [showOnStatusPage, setShowOnStatusPage] = useState(monitor?.show_on_status_page ?? true);
  const [type, setType] = useState<MonitorType>(monitor?.type ?? 'http');
  const [target, setTarget] = useState(monitor?.target ?? '');
  const [displayUrl, setDisplayUrl] = useState(monitor?.display_url ?? '');
  const [intervalSec, setIntervalSec] = useState(monitor?.interval_sec ?? 60);
  const [timeoutMs, setTimeoutMs] = useState(monitor?.timeout_ms ?? 10000);

  const [httpMethod, setHttpMethod] = useState<HttpMethod>(
    toHttpMethod(monitor?.http_method ?? 'GET'),
  );

  const [showAdvancedHttp, setShowAdvancedHttp] = useState<boolean>(() =>
    hasAdvancedHttpConfig(monitor),
  );

  const [httpHeadersJson, setHttpHeadersJson] = useState(() => {
    if (!monitor || monitor.type !== 'http') return '';
    if (!monitor.http_headers_json || Object.keys(monitor.http_headers_json).length === 0)
      return '';
    return safeJsonStringify(monitor.http_headers_json);
  });

  const [expectedStatusInput, setExpectedStatusInput] = useState(() => {
    if (!monitor || monitor.type !== 'http') return '';
    return formatStatusRules(monitor.expected_status_json);
  });

  const [forbiddenStatusInput, setForbiddenStatusInput] = useState(() => {
    if (!monitor || monitor.type !== 'http') return '';
    return formatStatusRules(monitor.forbidden_status_json);
  });

  const [httpBody, setHttpBody] = useState(() =>
    monitor?.type === 'http' ? (monitor.http_body ?? '') : '',
  );
  const [followRedirects, setFollowRedirects] = useState(() =>
    monitor?.type === 'http' ? monitor.follow_redirects : true,
  );
  const [responseKeyword, setResponseKeyword] = useState(() =>
    monitor?.type === 'http' ? (monitor.response_keyword ?? '') : '',
  );
  const [responseKeywordMode, setResponseKeywordMode] = useState<HttpResponseMatchMode>(() =>
    monitor?.type === 'http'
      ? normalizeHttpResponseMatchMode(monitor.response_keyword_mode)
      : 'contains',
  );
  const [responseForbiddenKeyword, setResponseForbiddenKeyword] = useState(() =>
    monitor?.type === 'http' ? (monitor.response_forbidden_keyword ?? '') : '',
  );
  const [responseForbiddenKeywordMode, setResponseForbiddenKeywordMode] =
    useState<HttpResponseMatchMode>(() =>
      monitor?.type === 'http'
        ? normalizeHttpResponseMatchMode(monitor.response_forbidden_keyword_mode)
        : 'contains',
    );

  const [useCloudflareAccess, setUseCloudflareAccess] = useState(
    monitor?.http_auth_mode === 'cloudflare_access',
  );
  const headersParse = useMemo(() => parseHeadersJson(httpHeadersJson, t), [httpHeadersJson, t]);
  const displayUrlParse = useMemo(
    () => parseOptionalDisplayUrlInput(displayUrl, t),
    [displayUrl, t],
  );
  const expectedStatusParse = useMemo(
    () => parseStatusRulesInput(expectedStatusInput, t),
    [expectedStatusInput, t],
  );
  const forbiddenStatusParse = useMemo(
    () => parseStatusRulesInput(forbiddenStatusInput, t),
    [forbiddenStatusInput, t],
  );
  const responseKeywordRegexParse = useMemo(
    () => parseRegexPatternInput(responseKeyword, responseKeywordMode, t),
    [responseKeyword, responseKeywordMode, t],
  );
  const responseForbiddenKeywordRegexParse = useMemo(
    () => parseRegexPatternInput(responseForbiddenKeyword, responseForbiddenKeywordMode, t),
    [responseForbiddenKeyword, responseForbiddenKeywordMode, t],
  );
  const groupSortOrderParse = useMemo(
    () => parseOptionalSortOrderInput(groupSortOrderInput),
    [groupSortOrderInput],
  );

  const canSubmit =
    name.trim().length > 0 &&
    target.trim().length > 0 &&
    displayUrlParse.ok &&
    groupSortOrderParse.ok &&
    (type !== 'http' || !useCloudflareAccess || props.cloudflareAccessAvailable === true) &&
    (type !== 'http' ||
      !showAdvancedHttp ||
      (headersParse.ok &&
        expectedStatusParse.ok &&
        forbiddenStatusParse.ok &&
        responseKeywordRegexParse.ok &&
        responseForbiddenKeywordRegexParse.ok));

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;

    const normalizedGroupName = groupName.trim();
    const base = {
      name: name.trim(),
      target: target.trim(),
      sort_order: sortOrder,
      show_on_status_page: showOnStatusPage,
      interval_sec: intervalSec,
      timeout_ms: timeoutMs,
      display_url: displayUrlParse.ok ? displayUrlParse.value : null,
    };

    if (monitor) {
      const data: PatchMonitorInput = {
        ...base,
        group_name: normalizedGroupName.length > 0 ? normalizedGroupName : null,
      };
      if (
        groupSortOrderTouched &&
        groupSortOrderParse.ok &&
        groupSortOrderParse.value !== undefined
      ) {
        data.group_sort_order = groupSortOrderParse.value;
      }

      if (type === 'http') {
        data.http_method = useCloudflareAccess && httpMethod !== 'HEAD' ? 'GET' : httpMethod;
        data.http_auth_mode = useCloudflareAccess ? 'cloudflare_access' : 'none';

        if (showAdvancedHttp) {
          data.follow_redirects = useCloudflareAccess ? false : followRedirects;

          if (headersParse.ok) {
            data.http_headers_json =
              Object.keys(headersParse.value).length > 0 ? headersParse.value : null;
          }

          if (expectedStatusParse.ok) {
            data.expected_status_json = expectedStatusParse.value;
          }

          if (forbiddenStatusParse.ok) {
            data.forbidden_status_json = forbiddenStatusParse.value;
          }

          data.http_body = !useCloudflareAccess && httpBody.trim().length > 0 ? httpBody : null;
          data.response_keyword = responseKeyword.trim().length > 0 ? responseKeyword.trim() : null;
          data.response_keyword_mode =
            responseKeyword.trim().length > 0 ? responseKeywordMode : null;
          data.response_forbidden_keyword =
            responseForbiddenKeyword.trim().length > 0 ? responseForbiddenKeyword.trim() : null;
          data.response_forbidden_keyword_mode =
            responseForbiddenKeyword.trim().length > 0 ? responseForbiddenKeywordMode : null;
        } else {
          // In edit mode, hiding advanced options means reset all persisted advanced HTTP settings.
          data.http_headers_json = null;
          data.expected_status_json = null;
          data.forbidden_status_json = null;
          data.http_body = null;
          data.follow_redirects = !useCloudflareAccess;
          data.response_keyword = null;
          data.response_keyword_mode = null;
          data.response_forbidden_keyword = null;
          data.response_forbidden_keyword_mode = null;
        }
      }

      props.onSubmit(data);
      return;
    }

    const data: CreateMonitorInput = { ...base, type };
    if (normalizedGroupName.length > 0) data.group_name = normalizedGroupName;
    if (groupSortOrderParse.ok && groupSortOrderParse.value !== undefined) {
      data.group_sort_order = groupSortOrderParse.value;
    }

    if (type === 'http') {
      data.http_method = useCloudflareAccess && httpMethod !== 'HEAD' ? 'GET' : httpMethod;
      data.http_auth_mode = useCloudflareAccess ? 'cloudflare_access' : 'none';
      if (useCloudflareAccess) data.follow_redirects = false;

      if (showAdvancedHttp) {
        data.follow_redirects = useCloudflareAccess ? false : followRedirects;

        if (headersParse.ok && Object.keys(headersParse.value).length > 0) {
          data.http_headers_json = headersParse.value;
        }

        if (expectedStatusParse.ok && expectedStatusParse.value !== null) {
          data.expected_status_json = expectedStatusParse.value;
        }

        if (forbiddenStatusParse.ok && forbiddenStatusParse.value !== null) {
          data.forbidden_status_json = forbiddenStatusParse.value;
        }

        if (!useCloudflareAccess && httpBody.trim().length > 0) {
          data.http_body = httpBody;
        }

        if (responseKeyword.trim().length > 0) {
          data.response_keyword = responseKeyword.trim();
          data.response_keyword_mode = responseKeywordMode;
        }

        if (responseForbiddenKeyword.trim().length > 0) {
          data.response_forbidden_keyword = responseForbiddenKeyword.trim();
          data.response_forbidden_keyword_mode = responseForbiddenKeywordMode;
        }
      }
    }

    props.onSubmit(data);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      {props.error && (
        <div className="rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 px-3 py-2 text-sm text-red-700 dark:text-red-400">
          {props.error}
        </div>
      )}
      <div>
        <div className="mb-1 flex items-center justify-between gap-2">
          <label htmlFor={fieldId + '-0'} className={labelClass}>
            {t('monitor_form.name')}
          </label>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            {monitor
              ? t('monitor_form.id_inline_edit', { id: `#${monitor.id}` })
              : t('monitor_form.id_inline_create')}
          </span>
        </div>
        <input
          id={fieldId + '-0'}
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={inputClass}
          required
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div>
          <label htmlFor={fieldId + '-1'} className={labelClass}>
            {t('monitor_form.group_optional')}
          </label>
          <input
            id={fieldId + '-1'}
            type="text"
            value={groupName}
            onChange={(e) => setGroupName(e.target.value)}
            className={inputClass}
            placeholder={t('monitor_form.group_placeholder')}
            list="monitor-group-options"
          />
          {groupOptions.length > 0 && (
            <datalist id="monitor-group-options">
              {groupOptions.map((group) => (
                <option key={group} value={group} />
              ))}
            </datalist>
          )}
        </div>
        <div>
          <label htmlFor={fieldId + '-2'} className={labelClass}>
            {t('monitor_form.group_order')}
          </label>
          <input
            id={fieldId + '-2'}
            type="number"
            value={groupSortOrderInput}
            onChange={(e) => {
              setGroupSortOrderInput(e.target.value);
              setGroupSortOrderTouched(true);
            }}
            min={-100000}
            max={100000}
            className={inputClass}
          />
          <div className={FIELD_HELP_CLASS}>{t('monitor_form.group_order_help')}</div>
        </div>
        <div>
          <label htmlFor={fieldId + '-3'} className={labelClass}>
            {t('monitor_form.sort_order')}
          </label>
          <input
            id={fieldId + '-3'}
            type="number"
            value={sortOrder}
            onChange={(e) => {
              const n = Number.parseInt(e.target.value, 10);
              setSortOrder(Number.isFinite(n) ? n : 0);
            }}
            min={-100000}
            max={100000}
            className={inputClass}
          />
          <div className={FIELD_HELP_CLASS}>{t('monitor_form.sort_order_help')}</div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-700 dark:bg-slate-800/40">
        <label className="flex items-start gap-3 text-sm text-slate-700 dark:text-slate-300">
          <input
            type="checkbox"
            checked={showOnStatusPage}
            onChange={(e) => setShowOnStatusPage(e.target.checked)}
            className="mt-1"
          />
          <span>
            <span className="font-medium text-slate-900 dark:text-slate-100">
              {t('monitor_form.show_on_status_page')}
            </span>
            <span className={`mt-1 block ${FIELD_HELP_CLASS}`}>
              {t('monitor_form.show_on_status_page_help')}
            </span>
          </span>
        </label>
      </div>

      <div>
        <label htmlFor={fieldId + '-4'} className={labelClass}>
          {t('monitor_form.type')}
        </label>
        <select
          id={fieldId + '-4'}
          value={type}
          onChange={(e) => setType(e.target.value as MonitorType)}
          className={selectClass}
          disabled={!!monitor}
        >
          <option value="http">{t('monitor_form.type_http')}</option>
          <option value="tcp">{t('monitor_form.type_tcp')}</option>
        </select>
      </div>

      <div>
        <label htmlFor={fieldId + '-5'} className={labelClass}>
          {type === 'http' ? t('monitor_form.target_url') : t('monitor_form.target_host_port')}
        </label>
        <input
          id={fieldId + '-5'}
          type="text"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          placeholder={
            type === 'http'
              ? t('monitor_form.target_url_placeholder')
              : t('monitor_form.target_host_port_placeholder')
          }
          className={inputClass}
          required
        />
      </div>

      <div>
        <label htmlFor={fieldId + '-6'} className={labelClass}>
          {t('monitor_form.display_url_optional')}
        </label>
        <input
          id={fieldId + '-6'}
          type="url"
          value={displayUrl}
          onChange={(e) => setDisplayUrl(e.target.value)}
          placeholder={t('monitor_form.display_url_placeholder')}
          className={inputClass}
        />
        {!displayUrlParse.ok && (
          <div className="mt-1 text-xs text-red-600 dark:text-red-400">{displayUrlParse.error}</div>
        )}
        <div className={FIELD_HELP_CLASS}>{t('monitor_form.display_url_help')}</div>
      </div>

      {type === 'http' && (
        <div>
          <label htmlFor={fieldId + '-7'} className={labelClass}>
            {t('monitor_form.method')}
          </label>
          <select
            id={fieldId + '-7'}
            value={httpMethod}
            onChange={(e) => setHttpMethod(toHttpMethod(e.target.value))}
            className={selectClass}
          >
            <option value="GET">GET</option>
            <option value="POST" disabled={useCloudflareAccess}>
              POST
            </option>
            <option value="PUT" disabled={useCloudflareAccess}>
              PUT
            </option>
            <option value="PATCH" disabled={useCloudflareAccess}>
              PATCH
            </option>
            <option value="DELETE" disabled={useCloudflareAccess}>
              DELETE
            </option>
            <option value="HEAD">HEAD</option>
          </select>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor={fieldId + '-8'} className={labelClass}>
            {t('monitor_form.interval_sec')}
          </label>
          <input
            id={fieldId + '-8'}
            type="number"
            value={intervalSec}
            onChange={(e) => setIntervalSec(Number(e.target.value))}
            min={60}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor={fieldId + '-9'} className={labelClass}>
            {t('monitor_form.timeout_ms')}
          </label>
          <input
            id={fieldId + '-9'}
            type="number"
            value={timeoutMs}
            onChange={(e) => setTimeoutMs(Number(e.target.value))}
            min={1000}
            className={inputClass}
          />
        </div>
      </div>

      {type === 'http' && (
        <div className="border-t border-slate-200 dark:border-slate-700 pt-4">
          {(props.cloudflareAccessAvailable || useCloudflareAccess) && (
            <label className="mb-3 flex items-start gap-3 text-sm text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                className="mt-1"
                checked={useCloudflareAccess}
                disabled={!props.cloudflareAccessAvailable && !useCloudflareAccess}
                onChange={(e) => {
                  setUseCloudflareAccess(e.target.checked);
                  if (e.target.checked) {
                    if (httpMethod !== 'HEAD') setHttpMethod('GET');
                    setFollowRedirects(false);
                    setHttpBody('');
                  }
                }}
              />
              <span>
                <span className="font-medium">{t('monitor_form.cloudflare_access')}</span>
                <span className={`mt-1 block ${FIELD_HELP_CLASS}`}>
                  {t('monitor_form.cloudflare_access_help')}
                </span>
              </span>
            </label>
          )}
          <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={showAdvancedHttp}
              onChange={(e) => setShowAdvancedHttp(e.target.checked)}
            />
            <span>{t('monitor_form.advanced_http_options')}</span>
          </label>

          {showAdvancedHttp && (
            <div className="mt-4 space-y-4">
              <label className="flex items-start gap-3 text-sm text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={followRedirects}
                  disabled={useCloudflareAccess}
                  onChange={(e) => setFollowRedirects(e.target.checked)}
                  className="mt-1"
                />
                <span>
                  <span className="font-medium text-slate-900 dark:text-slate-100">
                    {t('monitor_form.follow_redirects')}
                  </span>
                  <span className={`mt-1 block ${FIELD_HELP_CLASS}`}>
                    {t('monitor_form.follow_redirects_help')}
                  </span>
                </span>
              </label>

              <div>
                <label htmlFor={fieldId + '-10'} className={labelClass}>
                  {t('monitor_form.headers_optional')}
                </label>
                <textarea
                  id={fieldId + '-10'}
                  value={httpHeadersJson}
                  onChange={(e) => setHttpHeadersJson(e.target.value)}
                  className={`${textareaClass} font-mono`}
                  rows={4}
                  placeholder={t('monitor_form.headers_placeholder')}
                />
                {!headersParse.ok && (
                  <div className="mt-1 text-xs text-red-600 dark:text-red-400">
                    {headersParse.error}
                  </div>
                )}
                <div className={FIELD_HELP_CLASS}>{t('monitor_form.headers_help')}</div>
              </div>

              <div>
                <label htmlFor={fieldId + '-11'} className={labelClass}>
                  {t('monitor_form.expected_status_optional')}
                </label>
                <input
                  id={fieldId + '-11'}
                  type="text"
                  value={expectedStatusInput}
                  onChange={(e) => setExpectedStatusInput(e.target.value)}
                  className={inputClass}
                  placeholder={t('monitor_form.expected_status_placeholder')}
                />
                {!expectedStatusParse.ok && (
                  <div className="mt-1 text-xs text-red-600 dark:text-red-400">
                    {expectedStatusParse.error}
                  </div>
                )}
                <div className={FIELD_HELP_CLASS}>{t('monitor_form.expected_status_help')}</div>
              </div>

              <div>
                <label htmlFor={fieldId + '-12'} className={labelClass}>
                  {t('monitor_form.forbidden_status_optional')}
                </label>
                <input
                  id={fieldId + '-12'}
                  type="text"
                  value={forbiddenStatusInput}
                  onChange={(e) => setForbiddenStatusInput(e.target.value)}
                  className={inputClass}
                  placeholder={t('monitor_form.forbidden_status_placeholder')}
                />
                {!forbiddenStatusParse.ok && (
                  <div className="mt-1 text-xs text-red-600 dark:text-red-400">
                    {forbiddenStatusParse.error}
                  </div>
                )}
                <div className={FIELD_HELP_CLASS}>{t('monitor_form.forbidden_status_help')}</div>
              </div>

              <div>
                <label htmlFor={fieldId + '-13'} className={labelClass}>
                  {t('monitor_form.body_optional')}
                </label>
                <textarea
                  id={fieldId + '-13'}
                  value={httpBody}
                  disabled={useCloudflareAccess}
                  onChange={(e) => setHttpBody(e.target.value)}
                  className={`${textareaClass} font-mono`}
                  rows={4}
                  placeholder={
                    httpMethod === 'GET' || httpMethod === 'HEAD'
                      ? t('monitor_form.body_placeholder_get_head')
                      : t('monitor_form.body_placeholder_default')
                  }
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label htmlFor={fieldId + '-14'} className={labelClass}>
                    {t('monitor_form.response_must_contain_optional')}
                  </label>
                  <input
                    id={fieldId + '-14'}
                    type="text"
                    value={responseKeyword}
                    onChange={(e) => setResponseKeyword(e.target.value)}
                    className={inputClass}
                    placeholder={t('monitor_form.response_must_contain_placeholder')}
                  />
                  {!responseKeywordRegexParse.ok && (
                    <div className="mt-1 text-xs text-red-600 dark:text-red-400">
                      {responseKeywordRegexParse.error}
                    </div>
                  )}
                  {responseKeywordMode === 'regex' && (
                    <div className={FIELD_HELP_CLASS}>{t('monitor_form.response_regex_help')}</div>
                  )}
                </div>
                <div>
                  <label htmlFor={fieldId + '-15'} className={labelClass}>
                    {t('monitor_form.match_mode')}
                  </label>
                  <select
                    id={fieldId + '-15'}
                    value={responseKeywordMode}
                    onChange={(e) =>
                      setResponseKeywordMode(e.target.value as HttpResponseMatchMode)
                    }
                    className={selectClass}
                  >
                    <option value="contains">{t('monitor_form.match_mode_contains')}</option>
                    <option value="regex">{t('monitor_form.match_mode_regex')}</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label htmlFor={fieldId + '-16'} className={labelClass}>
                    {t('monitor_form.response_must_not_contain_optional')}
                  </label>
                  <input
                    id={fieldId + '-16'}
                    type="text"
                    value={responseForbiddenKeyword}
                    onChange={(e) => setResponseForbiddenKeyword(e.target.value)}
                    className={inputClass}
                    placeholder={t('monitor_form.response_must_not_contain_placeholder')}
                  />
                  {!responseForbiddenKeywordRegexParse.ok && (
                    <div className="mt-1 text-xs text-red-600 dark:text-red-400">
                      {responseForbiddenKeywordRegexParse.error}
                    </div>
                  )}
                  {responseForbiddenKeywordMode === 'regex' && (
                    <div className={FIELD_HELP_CLASS}>{t('monitor_form.response_regex_help')}</div>
                  )}
                </div>
                <div>
                  <label htmlFor={fieldId + '-17'} className={labelClass}>
                    {t('monitor_form.match_mode')}
                  </label>
                  <select
                    id={fieldId + '-17'}
                    value={responseForbiddenKeywordMode}
                    onChange={(e) =>
                      setResponseForbiddenKeywordMode(e.target.value as HttpResponseMatchMode)
                    }
                    className={selectClass}
                  >
                    <option value="contains">{t('monitor_form.match_mode_contains')}</option>
                    <option value="regex">{t('monitor_form.match_mode_regex')}</option>
                  </select>
                </div>
              </div>

              {monitor && <div className={FIELD_HELP_CLASS}>{t('monitor_form.clear_help')}</div>}
            </div>
          )}
        </div>
      )}

      <div className="flex gap-3 pt-2">
        <Button type="button" variant="secondary" onClick={props.onCancel} className="flex-1">
          {t('common.cancel')}
        </Button>
        <Button type="submit" disabled={props.isLoading || !canSubmit} className="flex-1">
          {props.isLoading ? t('common.saving') : monitor ? t('common.update') : t('common.create')}
        </Button>
      </div>
    </form>
  );
}
