'use strict';

/**
 * Shared secret redaction helpers (Core Layer — zero DOM or vendor dependencies).
 *
 * Masks provider API keys, Authorization Bearer/Basic headers (quoted or unquoted),
 * x-api-key / x-goog-api-key headers (quoted or unquoted), and sensitive URL query
 * parameters (`key`, `api_key`, `apikey`, `token`, `access_token`, `secret`, `auth`).
 */

const REDACT_SECRET_QUERY_RE =
  /([?&#](?:key|api_key|apikey|token|access_token|secret|auth)=)[^&\s#"'<>]+/gi;

const REDACT_SECRET_RE =
  /(?:\b(?:sk-[A-Za-z0-9._/+:=-]{8,}|AIza[A-Za-z0-9._/+:=-]{12,}|gsk_[A-Za-z0-9._/+:=-]{8,}|xai-[A-Za-z0-9._/+:=-]{8,}|(?:Bearer|Basic)\s+(?:\\"(?:[^"\\\r\n]|\\(?!")){4,}(?:\\")?|"[^"\r\n]{4,}"?|'[^'\r\n]{4,}'?|[A-Za-z0-9._/+:=-]{6,}))|(?:\\?["'])?\b(?:(?:proxy-)?authorization|(?:x-)?api-key|x-goog-api-key|x-auth-token|x-access-token|x-secret)\b(?:\\?["'])?\s*[:=]\s*(?:\\"(?:[^"\\\r\n]|\\(?!")){4,}(?:\\")?|\\'(?:[^'\\\r\n]|\\(?!')){4,}(?:\\')?|"[^"\r\n]{4,}"?|'[^'\r\n]{4,}'?|(?:Bearer|Basic)\s+[A-Za-z0-9._/+:=-]{6,}|[A-Za-z0-9._/+:=-]{6,}))/gi;

function redactSensitiveText(text, hostRedactFn = null) {
  const raw = String(text == null ? '' : text);
  if (!raw) return '';
  const base = raw
    .replace(REDACT_SECRET_QUERY_RE, '$1[REDACTED]')
    .replace(REDACT_SECRET_RE, '[REDACTED]');
  if (!base || typeof hostRedactFn !== 'function') return base;
  try {
    const out = hostRedactFn(base);
    return typeof out === 'string' ? out : base;
  } catch (_err) {
    return base;
  }
}

module.exports = {
  REDACT_SECRET_QUERY_RE,
  REDACT_SECRET_RE,
  redactSensitiveText,
};
