import { toErrorMessage } from '../utils/dockerCliError';

const MAX_ENTRIES = 400;
const MAX_ARG_LENGTH = 600;

const entries: string[] = [];

/** Removes credentials so logs and reports are safe to share. */
export function redact(text: string): string {
  return text
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[token]')
    .replace(/(Bearer\s+)[^\s"'|]+/gi, '$1[token]')
    .replace(
      /(\\?"?(?:token|refresh_token|password|api_key)\\?"?\s*[:=]\s*\\?"?)[^\s"',}\\]+/gi,
      '$1[redacted]',
    )
    .replace(/((?:SECRET_KEY|API_KEYS?)\\?"?\s*[:=]\s*)(\[[^\]]*\]|[^\s,}]+)/g, '$1[redacted]')
    .replace(/\bsk-[\w-]{8,}/g, '[key]');
}

function formatArg(arg: unknown): string {
  if (typeof arg === 'string') {
    return arg;
  }
  if (arg instanceof Error || (arg && typeof arg === 'object' && 'stderr' in arg)) {
    return toErrorMessage(arg);
  }
  try {
    return (
      JSON.stringify(arg, (_key, value: unknown) =>
        value instanceof Error ? value.message : value,
      ) ?? String(arg)
    );
  } catch {
    return String(arg);
  }
}

export function recordLog(level: string, args: unknown[]): void {
  const text = args
    .map((arg) => {
      const value = redact(formatArg(arg));
      return value.length > MAX_ARG_LENGTH ? `${value.slice(0, MAX_ARG_LENGTH)}…` : value;
    })
    .join(' ');
  entries.push(`${new Date().toISOString()} ${level} ${text}`);
  if (entries.length > MAX_ENTRIES) {
    entries.splice(0, entries.length - MAX_ENTRIES);
  }
}

export function getLogText(): string {
  return entries.join('\n');
}

export function clearLogs(): void {
  entries.length = 0;
}
