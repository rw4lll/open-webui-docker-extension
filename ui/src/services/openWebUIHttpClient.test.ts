import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ExtensionConfig } from '../types';
import { AuthTokenStore } from './authTokenStore';
import { OpenWebUIHttpClient } from './openWebUIHttpClient';
import { createInMemoryStorageAdapter } from './storage';

const config: ExtensionConfig = {
  image: 'img:main',
  port: '8090',
  autoStart: true,
  provisioner: 'openai',
  enableDockerMcpToolkit: true,
};

function createClient(exec: (...args: unknown[]) => Promise<{ stdout: string }>) {
  return new OpenWebUIHttpClient({
    config,
    retryCount: 2,
    authTokenStore: new AuthTokenStore(createInMemoryStorageAdapter()),
    containerName: 'svc',
    dockerClientProvider: () => ({ docker: { cli: { exec } } }) as never,
  });
}

describe('OpenWebUIHttpClient', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    global.fetch = vi.fn(async () => new Response('{"status":true}', { status: 200 }));
  });

  afterEach(() => {
    vi.useRealTimers();
    global.fetch = originalFetch;
  });

  it('signs in from inside the container and not through the browser', async () => {
    const exec = vi.fn(async () => ({ stdout: '{"token":"tkn"}' }));
    const client = createClient(exec);

    await expect(client.ensureAuthToken()).resolves.toBe(true);
    expect(client.signInFailed).toBe(false);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('gives up quickly when Open WebUI is healthy but sign-in fails', async () => {
    const client = createClient(async () => {
      throw new Error('curl: (22) 400');
    });
    let result: boolean | undefined;
    void client.waitUntilOpenWebUIReady().then((value) => (result = value));

    await vi.advanceTimersByTimeAsync(30_000);
    expect(result).toBe(false);
    expect(client.signInFailed).toBe(true);
  });

  it('keeps waiting while Open WebUI is still starting', async () => {
    global.fetch = vi.fn(async () => {
      throw new Error('connection refused');
    });
    const client = createClient(async () => {
      throw new Error('connection refused');
    });
    let settled = false;
    void client.waitUntilOpenWebUIReady().then(() => (settled = true));

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(settled).toBe(false);
  });

  it('times out a docker exec that never returns', async () => {
    const client = createClient(() => new Promise(() => {}));
    const outcome = client
      .containerCurl({ url: 'http://x', maxTimeSeconds: 10, maxRetries: 1 })
      .catch((err: Error) => err.message);

    await vi.advanceTimersByTimeAsync(15_000);
    await expect(outcome).resolves.toContain('timed out');
  });

  it('shares one sign-in between parallel checks', async () => {
    const exec = vi.fn(async () => ({ stdout: '{"token":"tkn"}' }));
    const client = createClient(exec);
    await Promise.all([client.ensureAuthToken(), client.ensureAuthToken()]);
    expect(exec).toHaveBeenCalledTimes(1);
  });
});

// Runs real curl, because mocks cannot show how a shell changes the arguments.
describe.skipIf(process.platform === 'win32')('OpenWebUIHttpClient sign-in arguments', () => {
  const run = (file: string, args: string[]) =>
    new Promise<{ stdout: string }>((resolve, reject) => {
      execFile(file, args, (error, stdout) => (error ? reject(error) : resolve({ stdout })));
    });

  it.each([
    ['through a shell', (args: string[]) => run('sh', ['-c', args.join(' ')])],
    ['unchanged', (args: string[]) => run(args[0], args.slice(1))],
  ])('sends valid JSON when arguments are passed %s', async (_name, runArgs) => {
    const accepted: unknown[] = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        try {
          if (req.headers['content-type'] !== 'application/json') throw new Error('type');
          const parsed: unknown = JSON.parse(body);
          // Like Open WebUI, reject a JSON string; only an object is valid.
          if (typeof parsed !== 'object') throw new Error('body');
          accepted.push(parsed);
          res.end('{"token":"tkn"}');
        } catch {
          res.writeHead(422).end();
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const client = createClient((_cmd, args) =>
        runArgs(
          (args as string[])
            .slice(1)
            .map((arg) => arg.replace('localhost:8080', `127.0.0.1:${port}`)),
        ),
      );
      await expect(client.ensureAuthToken()).resolves.toBe(true);
      expect(accepted).toEqual([{ email: '', password: '' }]);
    } finally {
      server.close();
    }
  });
});
