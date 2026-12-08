import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HUB_DIR = path.resolve(import.meta.dirname, '..');
const TEST_PORT = 4179;
const TEST_TOKEN = 'test-secret-token-1234567890abcdef';
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const IS_WIN = process.platform === 'win32';

// Place temp project under user home (avoiding /private/var on macOS which is intentionally blocked).
const tmpProj = path.join(os.homedir(), `.project-hub-smoke-${process.pid}`);
fs.rmSync(tmpProj, { recursive: true, force: true });
fs.mkdirSync(tmpProj, { recursive: true });

fs.writeFileSync(
  path.join(tmpProj, '.env'),
  'API_SECRET_KEY=super-secret-value-9999\nPORT=4179\n',
);
fs.writeFileSync(
  path.join(tmpProj, 'package.json'),
  JSON.stringify({
    name: 'smoke-demo',
    scripts: {
      'job:demo':
        "node -e \"console.log('[1/3] init'); console.log('token=super-secret-value-9999'); console.log('GET /api/missing 404 12ms'); console.log('[3/3] done');\"",
      'dev:sleep':
        "node -e \"console.log('ready on http://127.0.0.1:4199'); setInterval(() => {}, 1000);\"",
    },
  }),
);

// Preserve existing config if present so smoke test leaves workspace clean.
const configPath = path.join(HUB_DIR, 'project-hub.config.json');
const prevConfig = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : null;

const tsxCli = path.join(HUB_DIR, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const server = spawn(process.execPath, [tsxCli, path.join(HUB_DIR, 'server', 'index.ts')], {
  cwd: HUB_DIR,
  env: { ...process.env, PORT: String(TEST_PORT), PROJECT_HUB_TOKEN: TEST_TOKEN },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let serverLogs = '';
server.stdout.on('data', (d) => (serverLogs += d.toString()));
server.stderr.on('data', (d) => (serverLogs += d.toString()));

async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${BASE}/api/auth/status`);
      if (r.ok) return;
    } catch {
      // Wait for boot.
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Server did not start:\n${serverLogs}`);
}

try {
  await waitForServer();

  // 1. Auth required
  const unauth = await fetch(`${BASE}/api/snapshot`);
  assert.equal(unauth.status, 401, 'Unauthenticated /api/snapshot must be 401');

  // 2. CSRF Origin block
  const csrf = await fetch(`${BASE}/api/auth/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example.com' },
    body: JSON.stringify({ token: TEST_TOKEN }),
  });
  assert.equal(csrf.status, 403, 'Cross-origin POST must be blocked');

  // 3. Valid session login
  const login = await fetch(`${BASE}/api/auth/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: TEST_TOKEN }),
  });
  assert.equal(login.status, 200);
  const setCookie = login.headers.get('set-cookie') || '';
  assert.ok(setCookie.includes('HttpOnly') && setCookie.includes('SameSite=Strict'));

  const authHeaders = {
    'content-type': 'application/json',
    authorization: `Bearer ${TEST_TOKEN}`,
  };

  // 4. OS-specific sensitive path block
  const blockedSystemDir = IS_WIN ? 'C:\\Windows' : '/etc';
  const badPath = await fetch(`${BASE}/api/projects/add-path`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ path: blockedSystemDir }),
  });
  assert.equal(badPath.status, 400, `${blockedSystemDir} must be rejected`);

  // 5. Add external project
  const addRes = await fetch(`${BASE}/api/projects/add-path`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ path: tmpProj, displayName: 'Smoke Demo' }),
  });
  assert.equal(addRes.status, 200);
  const snap2 = await addRes.json();
  const demo = snap2.projects.find((p) => p.name === 'Smoke Demo');
  assert.ok(demo, 'Added external project must appear');

  // 6. Save & verify action description
  const descRes = await fetch(`${BASE}/api/projects/${encodeURIComponent(demo.id)}/override`, {
    method: 'PATCH',
    headers: authHeaders,
    body: JSON.stringify({
      scriptDescriptions: { 'script:job:demo': '테스트 작업 설명' },
    }),
  });
  assert.equal(descRes.status, 200);
  const snapDesc = await descRes.json();
  const demoAfterDesc = snapDesc.projects.find((p) => p.id === demo.id);
  const jobAction = demoAfterDesc.actions.find((a) => a.id === 'script:job:demo');
  assert.equal(jobAction.description, '테스트 작업 설명');

  // 7. Reject unwhitelisted action
  const badAction = await fetch(`${BASE}/api/actions/run`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ projectId: demo.id, actionId: 'script:rm -rf /' }),
  });
  assert.equal(badAction.status, 404);

  // 8. Run task, verify progress + secret masking + HTTP 404 log parsing
  const runRes = await fetch(`${BASE}/api/actions/run`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ projectId: demo.id, actionId: 'script:job:demo' }),
  });
  assert.equal(runRes.status, 200);

  let procState;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 200));
    const snapPoll = await (await fetch(`${BASE}/api/snapshot`, { headers: authHeaders })).json();
    procState = snapPoll.processes[`${demo.id}::script:job:demo`];
    if (procState?.status === 'succeeded' || procState?.status === 'failed') break;
  }
  assert.equal(procState?.status, 'succeeded', `Expected succeeded, got ${procState?.status}`);
  assert.equal(procState?.progress?.percent, 100);

  const logsRes = await fetch(
    `${BASE}/api/actions/logs?projectId=${encodeURIComponent(demo.id)}&actionId=${encodeURIComponent('script:job:demo')}`,
    { headers: authHeaders },
  );
  const { logs } = await logsRes.json();
  const joinedLogs = logs.map((l) => l.text).join('\n');
  assert.ok(!joinedLogs.includes('super-secret-value-9999'), 'Secret from .env must be masked');
  assert.ok(joinedLogs.includes('token=***'));

  const snapAfter = await (await fetch(`${BASE}/api/snapshot`, { headers: authHeaders })).json();
  assert.ok(snapAfter.httpEvents.some((e) => e.path === '/api/missing' && e.status === 404));

  // 9. Start & stop long-running service (tests OS-aware process tree stop on macOS/Linux/Windows)
  const startSvc = await fetch(`${BASE}/api/actions/run`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ projectId: demo.id, actionId: 'script:dev:sleep' }),
  });
  assert.equal(startSvc.status, 200);
  await new Promise((r) => setTimeout(r, 800));

  const stopSvc = await fetch(`${BASE}/api/actions/stop`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ projectId: demo.id, actionId: 'script:dev:sleep' }),
  });
  assert.equal(stopSvc.status, 200);

  let svcState;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 200));
    const snapPoll = await (await fetch(`${BASE}/api/snapshot`, { headers: authHeaders })).json();
    svcState = snapPoll.processes[`${demo.id}::script:dev:sleep`];
    if (svcState?.status === 'stopped') break;
  }
  assert.equal(svcState?.status, 'stopped', `Expected stopped, got ${svcState?.status}`);

  // 10. Healthcheck (200 local, closed port error, SSRF blocked)
  const hcRes = await fetch(`${BASE}/api/health/check`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      urls: [`${BASE}/`, 'http://127.0.0.1:41999/health', 'https://example.com'],
    }),
  });
  const { results } = await hcRes.json();
  assert.equal(results[0].status, 200);
  assert.equal(results[1].ok, false);
  assert.equal(results[2].statusText, 'BLOCKED');

  console.log(JSON.stringify({ ok: true, platform: process.platform }, null, 2));
} finally {
  if (IS_WIN && server.pid) {
    spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    server.kill('SIGTERM');
  }
  fs.rmSync(tmpProj, { recursive: true, force: true });
  if (prevConfig !== null) {
    fs.writeFileSync(configPath, prevConfig, 'utf8');
  } else if (fs.existsSync(configPath)) {
    fs.rmSync(configPath, { force: true });
  }
}
