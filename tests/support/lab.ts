import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import {
  encodePrincipal,
  PRINCIPAL_HEADER,
  projectViewSchema,
  type ProjectView,
} from '../../packages/contracts/internal.ts';
import { LOCAL_ISSUER, tempDbPath } from './store.ts';

const secret = () => randomBytes(32).toString('hex');

export interface Service {
  url: string;
  port: number;
  /** Everything the process wrote to stdout and stderr. */
  logs: () => string;
  stop: (signal?: NodeJS.Signals) => Promise<number | null>;
}

/** Starts a service as its own OS process and waits until it reports its port. */
export async function startService(entry: string, env: Record<string, string>): Promise<Service> {
  const child: ChildProcess = spawn(process.execPath, [fileURLToPath(new URL(`../../${entry}`, import.meta.url))], {
    env: { PATH: process.env.PATH ?? '', HOST: '127.0.0.1', PORT: '0', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${entry} did not start in time:\n${output}`)), 15_000);
    const onData = (chunk: Buffer) => {
      output += chunk.toString('utf8');
      const match = /"event":"listening".*?"port":(\d+)/.exec(output);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`${entry} exited with ${code}:\n${output}`));
    });
  });
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    logs: () => output,
    stop: async (signal = 'SIGTERM') => {
      if (child.exitCode !== null || child.signalCode !== null) return child.exitCode;
      const exited = once(child, 'exit') as Promise<[number | null]>;
      child.kill(signal);
      return (await exited)[0];
    },
  };
}

export interface Lab {
  gateway: Service;
  backend: Service;
  serviceCredential: string;
  backendEnv: Record<string, string>;
  gatewayEnv: Record<string, string>;
  tokens: { writerA: string; readerA: string; writerB: string };
  connect: (token: string, extraHeaders?: Record<string, string>) => Promise<Client>;
  readProject: (sub: string, projectId?: string) => Promise<ProjectView>;
}

export interface LabOptions {
  gatewayEnv?: Record<string, string>;
  /** Lets a test place a proxy between the gateway and the backend. */
  wrapBackend?: (backendUrl: string) => Promise<string>;
}

export async function startLab(t: TestContext, options: LabOptions = {}): Promise<Lab> {
  const serviceCredential = secret();
  const tokens = { writerA: secret(), readerA: secret(), writerB: secret() };
  const backendEnv = {
    DB_PATH: tempDbPath(t),
    SERVICE_CREDENTIAL: serviceCredential,
    CURSOR_SECRET: secret(),
    SEED_FIXTURE_PROJECTS: 'true',
  };
  const backend = await startService('apps/mock-backend/main.ts', backendEnv);
  t.after(() => backend.stop());

  const gatewayEnv = {
    DEPLOYMENT: 'local',
    AUTH_MODE: 'local_bearer',
    BACKEND_URL: options.wrapBackend ? await options.wrapBackend(backend.url) : backend.url,
    SERVICE_CREDENTIAL: serviceCredential,
    ALLOWED_HOSTS: 'localhost,127.0.0.1',
    LOCAL_TOKENS: encodeLocalTokens([
      { token: tokens.writerA, sub: 'designer-a', scopes: ['catalog:read', 'projects:write'] },
      { token: tokens.readerA, sub: 'designer-a', scopes: ['catalog:read'] },
      { token: tokens.writerB, sub: 'designer-b', scopes: ['catalog:read', 'projects:write'] },
    ]),
    ...options.gatewayEnv,
  };
  const gateway = await startService('apps/mcp/main.ts', gatewayEnv);
  t.after(() => gateway.stop());

  return {
    gateway,
    backend,
    serviceCredential,
    backendEnv,
    gatewayEnv,
    tokens,
    connect: (token, extraHeaders) => connectModern(t, `${gateway.url}/mcp`, token, extraHeaders),
    readProject: async (sub, projectId = 'default') => {
      const response = await fetch(`${backend.url}/internal/projects/${projectId}`, {
        headers: internalHeaders(serviceCredential, sub, ['projects:read']),
      });
      if (!response.ok) throw new Error(`project read failed with ${response.status}`);
      return projectViewSchema.parse(await response.json());
    },
  };
}

export function encodeLocalTokens(tokens: { token: string; sub: string; scopes: string[] }[]): string {
  return Buffer.from(JSON.stringify(tokens)).toString('base64url');
}

export function internalHeaders(credential: string, sub: string, scopes: string[]): Record<string, string> {
  return {
    authorization: `Bearer ${credential}`,
    [PRINCIPAL_HEADER]: encodePrincipal({ iss: LOCAL_ISSUER, sub, scopes }),
  };
}

export async function connectModern(
  t: TestContext,
  url: string,
  token: string,
  extraHeaders: Record<string, string> = {},
): Promise<Client> {
  const client = new Client(
    { name: 'lab-test', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { ...extraHeaders, Authorization: `Bearer ${token}` } },
    }),
  );
  t.after(() => client.close());
  return client;
}

interface ToolResultLike {
  [key: string]: unknown;
  isError?: boolean | undefined;
  content?: unknown;
  structuredContent?: unknown;
}

/** The structured result of a successful call. */
export function structured(result: ToolResultLike): Record<string, unknown> {
  if (result.isError) throw new Error(`tool failed: ${JSON.stringify(result.content)}`);
  return result.structuredContent as Record<string, unknown>;
}

/** The error body of a failed call. */
export function toolError(result: ToolResultLike): {
  code: string;
  message: string;
  guidance: string;
  retryable: boolean;
} {
  if (!result.isError) throw new Error('the tool call unexpectedly succeeded');
  const [first] = result.content as { type: string; text: string }[];
  const parsed = JSON.parse(first?.text ?? '') as { error: ReturnType<typeof toolError> };
  return parsed.error;
}
