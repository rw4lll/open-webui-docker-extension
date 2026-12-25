import {
  CONTAINER_NAME,
  DOCKER_MCP_TOOLKIT_GATEWAY_CONTAINER_NAME,
  DOCKER_MCP_TOOLKIT_GATEWAY_HOST,
  DOCKER_MCP_TOOLKIT_GATEWAY_PORT,
  OPENAI_PROVIDER_DEFAULTS,
} from '../constants';
import type { ExtensionConfig } from '../types';
import { toErrorMessage } from '../utils/dockerCliError';
import type { DockerDesktopClient } from './dockerDesktopClient';
import { getLogText, redact } from './logBuffer';
import { SIGNIN_BODIES } from './openWebUIHttpClient';

const PROBE_TIMEOUT_MS = 20_000;
const CONTAINER_BASE_URL = 'http://localhost:8080';

interface DiagnosticsOptions {
  config: Pick<ExtensionConfig, 'image' | 'port' | 'provisioner'>;
  client: DockerDesktopClient;
  /** Current status as shown in the UI, included for comparison. */
  shownStatus?: unknown;
}

async function withTimeout<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`no answer after ${PROBE_TIMEOUT_MS / 1000}s`)),
          PROBE_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Checks each link between the extension, Open WebUI and Docker Model Runner on its own. */
export async function runDiagnostics({
  config,
  client,
  shownStatus,
}: DiagnosticsOptions): Promise<string> {
  const lines: string[] = [];
  const hostBaseUrl = `http://localhost:${config.port}`;
  let token = '';

  const probe = async (name: string, operation: () => Promise<string>) => {
    const startedAt = Date.now();
    let outcome: string;
    try {
      outcome = await withTimeout(operation());
    } catch (error) {
      outcome = `FAILED: ${toErrorMessage(error)}`;
    }
    lines.push(`${name}: ${redact(outcome).slice(0, 600)} (${Date.now() - startedAt}ms)`);
  };
  const browser = async (path: string, init?: RequestInit) => {
    const response = await fetch(`${hostBaseUrl}${path}`, init);
    return response.type === 'opaque' ? 'reachable (opaque)' : `HTTP ${response.status}`;
  };
  const inContainer = async (...args: string[]) => {
    const result = await client.docker.cli.exec('exec', [CONTAINER_NAME, ...args]);
    return (result.stdout ?? '').trim();
  };
  const containerStatus = async (url: string) =>
    `HTTP ${await inContainer('curl', '-s', '-m', '15', '-o', '/dev/null', '-w', '%{http_code}', url)}`;

  await probe('Docker Model Runner status', async () => {
    const result = await client.docker.cli.exec('model', ['status']);
    return (result.stdout || result.stderr || '').trim().replace(/\s*\n\s*/g, ' | ');
  });
  await probe('Container: Open WebUI /health', () =>
    containerStatus(`${CONTAINER_BASE_URL}/health`),
  );
  await probe('Container: Docker Model Runner /models', () =>
    containerStatus(`${OPENAI_PROVIDER_DEFAULTS.baseUrl}/models`),
  );
  const mcpBaseUrl = `http://${DOCKER_MCP_TOOLKIT_GATEWAY_HOST}:${DOCKER_MCP_TOOLKIT_GATEWAY_PORT}`;
  await probe('Container: MCP gateway /health', () => containerStatus(`${mcpBaseUrl}/health`));
  // 401 is expected: this request deliberately has no token.
  await probe('Container: MCP gateway without token', () => containerStatus(`${mcpBaseUrl}/mcp`));
  await probe('MCP gateway log', async () => {
    const result = await client.docker.cli.exec('logs', [
      ...['--tail', '15'],
      DOCKER_MCP_TOOLKIT_GATEWAY_CONTAINER_NAME,
    ]);
    return `${result.stdout ?? ''}${result.stderr ?? ''}`.trim().replace(/\s*\n\s*/g, ' | ');
  });
  // `quoted` means Docker Desktop uses a shell; `"quoted"` means arguments arrive unchanged.
  await probe('Container: argument quoting', () => inContainer('echo', '"quoted"'));
  for (const [index, data] of SIGNIN_BODIES.entries()) {
    if (token) {
      break;
    }
    await probe(`Container: sign-in (${index === 0 ? 'quoted' : 'literal'} body)`, async () => {
      const output = await inContainer(
        ...['curl', '-s', '-m', '15', '-w', '%{http_code}'],
        ...['-H', 'Content-Type:application/json', '-d', data],
        `${CONTAINER_BASE_URL}/api/v1/auths/signin`,
      );
      const body = output.slice(0, -3);
      try {
        token = (JSON.parse(body) as { token?: string }).token ?? '';
      } catch {
        // Not JSON; the excerpt below shows what came back.
      }
      const detail = token ? 'token received' : `no token, response: ${body.slice(0, 200)}`;
      return `HTTP ${output.slice(-3)}, ${detail}`;
    });
  }
  await probe('Browser: Open WebUI /health', () => browser('/health'));
  // Succeeding here but not above means the browser blocked the reply (CORS), not the connection.
  await probe('Browser: /health without CORS', () => browser('/health', { mode: 'no-cors' }));
  if (token) {
    const init = { headers: { Authorization: `Bearer ${token}` } };
    await probe('Browser: Open WebUI model settings', () => browser('/openai/config', init));
    await probe('Browser: Open WebUI models', () => browser('/api/models', init));
  } else {
    lines.push('Browser: settings and models: SKIPPED (no token)');
  }

  return [
    '== Open WebUI extension diagnostics ==',
    `Time: ${new Date().toISOString()}`,
    `Image: ${config.image} | Port: ${config.port} | Mode: ${config.provisioner}`,
    `Page origin: ${globalThis.location?.origin ?? 'unknown'} | ${globalThis.navigator?.userAgent ?? ''}`,
    `Shown status: ${redact(JSON.stringify(shownStatus ?? null))}`,
    '',
    '== Checks ==',
    ...lines,
    '',
    '== Recent log ==',
    getLogText() || '(empty)',
  ].join('\n');
}
