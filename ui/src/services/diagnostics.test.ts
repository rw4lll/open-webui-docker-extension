import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runDiagnostics } from './diagnostics';
import { clearLogs, getLogText, recordLog, redact } from './logBuffer';

const JWT = 'eyJhbGciOi.eyJpZCI6IjEi.c2lnbmF0dXJl';
const config = { image: 'img:main', port: '8090', provisioner: 'openai' as const };

describe('diagnostics', () => {
  const originalFetch = global.fetch;
  beforeEach(() => clearLogs());
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('removes credentials from logs', () => {
    recordLog('WARN', [
      'failed',
      { message: 'boom', stderr: '', cmd: `docker exec x curl -H Authorization: Bearer ${JWT}` },
      { token: 'opaque-token-value' },
      '-e WEBUI_SECRET_KEY=topsecret',
    ]);
    const text = getLogText();
    expect(text).toContain('boom');
    expect(text).not.toMatch(/eyJ|opaque-token-value|topsecret/);
    expect(redact('OPENAI_API_KEYS: ["sk-abcdefghijk"]')).not.toContain('sk-');
  });

  it('tells a blocked browser apart from a healthy container and never leaks the token', async () => {
    global.fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const exec = vi.fn(async (cmd: string, args: string[]) => {
      if (cmd === 'model') return { stdout: 'Docker Model Runner is running\n' };
      if (args.includes('echo')) return { stdout: 'quoted' };
      if (args.some((arg) => arg.endsWith('/signin'))) {
        return { stdout: `{"token":"${JWT}"}200` };
      }
      return { stdout: '200' };
    });
    const report = await runDiagnostics({
      config,
      client: { docker: { cli: { exec } } } as never,
    });

    expect(report).toContain('Container: Open WebUI /health: HTTP 200');
    expect(report).toContain('Container: sign-in (quoted body): HTTP 200, token received');
    expect(report).toContain('Browser: Open WebUI /health: FAILED: Failed to fetch');
    expect(report).not.toContain(JWT);
  });
});
