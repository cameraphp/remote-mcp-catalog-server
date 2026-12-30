import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../../apps/mcp/config.ts';
import { ConfigError } from '../../packages/runtime/env.ts';
import { encodeLocalTokens } from '../support/lab.ts';

const credential = 'f'.repeat(64);
const publicEnv = {
  AUTH_MODE: 'oauth',
  HOST: '0.0.0.0',
  BACKEND_URL: 'http://backend:3001',
  SERVICE_CREDENTIAL: credential,
  ALLOWED_HOSTS: 'mcp.example.test',
  MCP_RESOURCE_URL: 'https://mcp.example.test/mcp',
  OAUTH_ISSUER: 'https://issuer.example.test/',
  OAUTH_ALGORITHMS: 'RS256',
};
const localEnv = {
  DEPLOYMENT: 'local',
  AUTH_MODE: 'local_bearer',
  BACKEND_URL: 'http://127.0.0.1:3001',
  SERVICE_CREDENTIAL: credential,
  ALLOWED_HOSTS: 'localhost,127.0.0.1',
  LOCAL_TOKENS: encodeLocalTokens([{ token: 'a'.repeat(64), sub: 'designer-a', scopes: ['catalog:read'] }]),
};

test('R-SEC-4 complete public and local configurations load', () => {
  const config = loadConfig(publicEnv);
  assert.equal(config.deployment, 'public', 'public is the default');
  assert.equal(loadConfig(localEnv).auth.mode, 'local_bearer');
  assert.equal(loadConfig({ ...localEnv, HOST: '0.0.0.0', LOCAL_CONTAINER_BIND: 'true' }).host, '0.0.0.0');
});

test('R-SEC-4 unsafe or incomplete configurations are refused', () => {
  const cases: [string, Record<string, string | undefined>][] = [
    ['no auth mode', { ...publicEnv, AUTH_MODE: undefined }],
    ['auth disabled', { ...publicEnv, AUTH_MODE: 'none' }],
    ['local tokens in public', { ...localEnv, DEPLOYMENT: 'public' }],
    ['local tokens with the default profile', { ...localEnv, DEPLOYMENT: undefined }],
    ['no issuer', { ...publicEnv, OAUTH_ISSUER: undefined }],
    ['http issuer', { ...publicEnv, OAUTH_ISSUER: 'http://issuer.example.test/' }],
    ['no resource', { ...publicEnv, MCP_RESOURCE_URL: undefined }],
    ['http resource', { ...publicEnv, MCP_RESOURCE_URL: 'http://mcp.example.test/mcp' }],
    ['resource without /mcp', { ...publicEnv, MCP_RESOURCE_URL: 'https://mcp.example.test/' }],
    ['resource with a query', { ...publicEnv, MCP_RESOURCE_URL: 'https://mcp.example.test/mcp?a=1' }],
    ['loopback resource', { ...publicEnv, MCP_RESOURCE_URL: 'https://localhost/mcp', ALLOWED_HOSTS: 'localhost' }],
    ['resource host not allowed', { ...publicEnv, ALLOWED_HOSTS: 'other.example.test' }],
    ['no allowed hosts', { ...publicEnv, ALLOWED_HOSTS: '' }],
    ['wildcard host', { ...publicEnv, ALLOWED_HOSTS: '*' }],
    ['wildcard origin', { ...publicEnv, ALLOWED_ORIGINS: '*' }],
    ['origin with a path', { ...publicEnv, ALLOWED_ORIGINS: 'https://a.example.test/x' }],
    ['http origin in public', { ...publicEnv, ALLOWED_ORIGINS: 'http://a.example.test' }],
    ['symmetric algorithm', { ...publicEnv, OAUTH_ALGORITHMS: 'RS256,HS256' }],
    ['no algorithm', { ...publicEnv, OAUTH_ALGORITHMS: '' }],
    ['placeholder credential', { ...publicEnv, SERVICE_CREDENTIAL: 'replace-me-replace-me-replace-me-replace-me' }],
    ['short credential', { ...publicEnv, SERVICE_CREDENTIAL: 'short' }],
    ['public host with local tokens', { ...localEnv, ALLOWED_HOSTS: 'mcp.example.test' }],
    ['all interfaces with local tokens', { ...localEnv, HOST: '0.0.0.0' }],
    ['broken tokens', { ...localEnv, LOCAL_TOKENS: 'replace-me' }],
    ['bad port', { ...publicEnv, PORT: '99999' }],
  ];
  for (const [name, env] of cases) assert.throws(() => loadConfig(env), ConfigError, name);
});
