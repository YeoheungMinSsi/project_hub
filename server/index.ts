import fs from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type {
  DockerStatus,
  EndpointHealth,
  HubSnapshot,
  ProjectCard,
} from '../shared/types.js';
import { getHubRoot, loadConfig, saveConfig, updateProjectOverride } from './config.js';
import {
  fetchDockerContainerLogs,
  inspectDockerProjects,
  runDockerContainerCommand,
} from './docker.js';
import { checkLocalEndpoint } from './health.js';
import { ProcessRunner } from './runner.js';
import { scanLocalProjects, type ResolvedCommand } from './scanner.js';
import {
  checkRateLimit,
  clearAuthFailures,
  clearSessionCookie,
  createSecurityMiddleware,
  getOrCreateAuthToken,
  recordAuthFailure,
  safeEqual,
  setSessionCookie,
  validateLocalEndpointUrl,
  validateProjectDirectory,
} from './security.js';

const PORT = Number(process.env.PORT || 4170);
const ALLOW_EXTERNAL = process.env.PROJECT_HUB_ALLOW_EXTERNAL === '1';
const HOST = ALLOW_EXTERNAL ? (process.env.HOST || '0.0.0.0') : '127.0.0.1';
const AUTH_TOKEN = getOrCreateAuthToken();

const app = new Hono();
const runner = new ProcessRunner();

let cachedProjects: ProjectCard[] = [];
let commandRegistry = new Map<string, ResolvedCommand>();
let dockerStatus: DockerStatus = { available: false, checkedAt: 0 };
const healthMap = new Map<string, EndpointHealth>();
const sseClients = new Set<(event: string, data: unknown) => void>();

function broadcast(event: string, data: unknown): void {
  for (const send of sseClients) {
    send(event, data);
  }
}

runner.on('state', (state) => broadcast('process:state', state));
runner.on('log', (payload) => broadcast('process:log', payload));
runner.on('http', (ev) => broadcast('http:event', ev));

async function refreshProjects(): Promise<HubSnapshot> {
  const config = loadConfig();
  const local = scanLocalProjects(config);
  const docker = await inspectDockerProjects();

  cachedProjects = [...local.projects, ...docker.cards];
  commandRegistry = local.commandRegistry;
  dockerStatus = docker.status;

  return getSnapshot();
}

function getSnapshot(): HubSnapshot {
  const config = loadConfig();
  return {
    projects: cachedProjects,
    processes: runner.getAllStates(),
    health: Object.fromEntries(healthMap.entries()),
    httpEvents: runner.getHttpEvents(),
    docker: dockerStatus,
    scanRoots: config.scanRoots,
  };
}

async function runHealthSweep(): Promise<void> {
  const urls = new Set<string>();
  for (const project of cachedProjects) {
    const isDockerRunning =
      project.source === 'docker' &&
      project.dockerContainers?.some((c) => c.state === 'running');
    const isLocalActive = runner.isProjectActive(project.id);
    if (isDockerRunning || isLocalActive || project.endpoints.length > 0) {
      for (const ep of project.endpoints) urls.add(ep);
    }
  }
  for (const item of runner.getActiveDetectedUrls()) {
    urls.add(item.url);
  }

  await Promise.all(
    Array.from(urls).map(async (url) => {
      const result = await checkLocalEndpoint(url);
      healthMap.set(result.url, result);
      broadcast('health:update', result);
    }),
  );
}

// Poll health only while at least one dashboard UI is actively connected via SSE.
const healthInterval = setInterval(() => {
  if (sseClients.size > 0) {
    void runHealthSweep();
  }
}, 6000);
healthInterval.unref();

// Apply security guard to all /api/* routes.
app.use('/api/*', createSecurityMiddleware(AUTH_TOKEN));

app.get('/api/auth/status', (c) => {
  return c.json({ requiresAuth: true, externalMode: ALLOW_EXTERNAL });
});

app.post('/api/auth/session', async (c) => {
  const limit = checkRateLimit(c);
  if (limit.blocked) {
    return c.json(
      { error: `인증 시도가 너무 많습니다. ${limit.retryAfterSec}초 후 다시 시도하세요.` },
      429,
    );
  }

  const body = (await c.req.json().catch(() => ({}))) as { token?: string };
  const provided = typeof body.token === 'string' ? body.token.trim() : '';
  if (!provided || !safeEqual(provided, AUTH_TOKEN)) {
    recordAuthFailure(c);
    return c.json({ error: '토큰이 올바르지 않습니다.' }, 401);
  }

  clearAuthFailures(c);
  setSessionCookie(c, AUTH_TOKEN);
  return c.json({ ok: true });
});

app.post('/api/auth/logout', (c) => {
  clearSessionCookie(c);
  return c.json({ ok: true });
});

app.get('/api/snapshot', async (c) => {
  const snapshot = await refreshProjects();
  return c.json(snapshot);
});

app.post('/api/projects/refresh', async (c) => {
  const snapshot = await refreshProjects();
  void runHealthSweep();
  return c.json(snapshot);
});

app.post('/api/projects/add-path', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { path?: string; displayName?: string };
  const validated = validateProjectDirectory(body.path ?? '');
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }

  const config = loadConfig();
  if (!config.extraPaths.includes(validated.realPath)) {
    config.extraPaths.push(validated.realPath);
    saveConfig(config);
  }

  const snapshot = await refreshProjects();
  const added = snapshot.projects.find((p) => p.path === validated.realPath);
  if (added && body.displayName?.trim()) {
    updateProjectOverride(added.id, { displayName: body.displayName.trim() });
    const updated = await refreshProjects();
    return c.json(updated);
  }
  return c.json(snapshot);
});

app.delete('/api/projects/path', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { path?: string };
  const target = body.path?.trim();
  if (!target) return c.json({ error: '경로가 필요합니다.' }, 400);

  const config = loadConfig();
  config.extraPaths = config.extraPaths.filter((p) => p !== target);
  saveConfig(config);
  const snapshot = await refreshProjects();
  return c.json(snapshot);
});

app.patch('/api/projects/:projectId/override', async (c) => {
  const projectId = c.req.param('projectId');
  const body = (await c.req.json().catch(() => ({}))) as {
    displayName?: string;
    scriptLabels?: Record<string, string>;
    scriptDescriptions?: Record<string, string>;
    endpoints?: string[];
  };

  let sanitizedEndpoints: string[] | undefined;
  if (Array.isArray(body.endpoints)) {
    sanitizedEndpoints = [];
    for (const raw of body.endpoints) {
      const checked = validateLocalEndpointUrl(String(raw));
      if (!checked.ok) {
        return c.json({ error: checked.error }, 400);
      }
      sanitizedEndpoints.push(checked.url);
    }
  }

  let sanitizedDescriptions: Record<string, string> | undefined;
  if (body.scriptDescriptions && typeof body.scriptDescriptions === 'object') {
    sanitizedDescriptions = {};
    for (const [k, v] of Object.entries(body.scriptDescriptions)) {
      if (typeof v === 'string') {
        sanitizedDescriptions[k] = v.trim().slice(0, 200);
      }
    }
  }

  updateProjectOverride(projectId, {
    ...(body.displayName !== undefined ? { displayName: body.displayName.trim() || undefined } : {}),
    ...(body.scriptLabels ? { scriptLabels: body.scriptLabels } : {}),
    ...(sanitizedDescriptions ? { scriptDescriptions: sanitizedDescriptions } : {}),
    ...(sanitizedEndpoints !== undefined ? { endpoints: sanitizedEndpoints } : {}),
  });

  const snapshot = await refreshProjects();
  if (sanitizedEndpoints && sanitizedEndpoints.length > 0) {
    void runHealthSweep();
  }
  return c.json(snapshot);
});

app.post('/api/actions/run', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    projectId?: string;
    actionId?: string;
  };
  const projectId = body.projectId?.trim() ?? '';
  const actionId = body.actionId?.trim() ?? '';
  const key = `${projectId}::${actionId}`;

  if (commandRegistry.size === 0) {
    await refreshProjects();
  }

  const resolved = commandRegistry.get(key);
  if (!resolved) {
    return c.json({ error: '허용되지 않았거나 존재하지 않는 스크립트입니다.' }, 404);
  }

  const state = runner.start(resolved);
  return c.json({ state });
});

app.post('/api/actions/stop', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    projectId?: string;
    actionId?: string;
  };
  const key = `${body.projectId ?? ''}::${body.actionId ?? ''}`;
  const state = runner.stop(key);
  if (!state) return c.json({ error: '실행 중인 프로세스를 찾을 수 없습니다.' }, 404);
  return c.json({ state });
});

app.get('/api/actions/logs', (c) => {
  const projectId = c.req.query('projectId') ?? '';
  const actionId = c.req.query('actionId') ?? '';
  const key = `${projectId}::${actionId}`;
  return c.json({ logs: runner.getLogs(key) });
});

app.post('/api/docker/container', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    containerId?: string;
    operation?: 'start' | 'stop' | 'restart';
  };
  const op = body.operation;
  if (op !== 'start' && op !== 'stop' && op !== 'restart') {
    return c.json({ error: '지원하지 않는 Docker 명령입니다.' }, 400);
  }
  const result = await runDockerContainerCommand(body.containerId ?? '', op);
  const snapshot = await refreshProjects();
  return c.json({ result, snapshot }, result.ok ? 200 : 500);
});

app.get('/api/docker/logs/:containerId', async (c) => {
  const containerId = c.req.param('containerId');
  try {
    const lines = await fetchDockerContainerLogs(containerId, 150);
    return c.json({ lines });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'Docker 로그 조회 실패' }, 400);
  }
});

app.post('/api/health/check', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { urls?: string[] };
  if (Array.isArray(body.urls) && body.urls.length > 0) {
    const results = await Promise.all(
      body.urls.slice(0, 20).map(async (u) => {
        const res = await checkLocalEndpoint(String(u));
        healthMap.set(res.url, res);
        broadcast('health:update', res);
        return res;
      }),
    );
    return c.json({ results });
  }
  await runHealthSweep();
  return c.json({ health: Object.fromEntries(healthMap.entries()) });
});

app.get('/api/events', (c) => {
  return streamSSE(c, async (stream) => {
    const send = (event: string, data: unknown) => {
      void stream.writeSSE({ event, data: JSON.stringify(data) });
    };
    sseClients.add(send);
    await stream.writeSSE({ event: 'connected', data: JSON.stringify({ ts: Date.now() }) });

    const keepAlive = setInterval(() => {
      void stream.writeSSE({ event: 'ping', data: '{}' });
    }, 20_000);

    stream.onAbort(() => {
      clearInterval(keepAlive);
      sseClients.delete(send);
    });

    // Keep SSE stream open until client disconnects.
    await new Promise<void>((resolve) => {
      stream.onAbort(resolve);
    });
  });
});

// Serve built frontend from distDir regardless of current working directory.
const distDir = path.join(getHubRoot(), 'dist');
const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

if (fs.existsSync(distDir)) {
  app.get('*', (c) => {
    const reqPath = c.req.path === '/' ? '/index.html' : c.req.path;
    const resolved = path.resolve(distDir, '.' + reqPath);
    if (resolved.startsWith(distDir + path.sep) && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      const ext = path.extname(resolved).toLowerCase();
      return c.body(fs.readFileSync(resolved), 200, {
        'content-type': MIME_TYPES[ext] || 'application/octet-stream',
      });
    }
    const indexPath = path.join(distDir, 'index.html');
    return c.html(fs.readFileSync(indexPath, 'utf8'));
  });
}

function shutdown(signal: string) {
  console.log(`\n[project-hub] ${signal} 수신 — 실행 중인 모든 자식 프로세스 그룹 종료 중...`);
  clearInterval(healthInterval);
  runner.stopAllSync();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

await refreshProjects();

serve({ fetch: app.fetch, hostname: HOST, port: PORT }, () => {
  const baseUrl = `http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`;
  console.log(`\n🚀 Project Hub Agent 실행됨: ${baseUrl}`);
  console.log(`🔐 원클릭 접속 URL: ${baseUrl}/?token=${AUTH_TOKEN}`);
  console.log(`🛡️  바인딩: ${HOST}:${PORT} (${ALLOW_EXTERNAL ? '외부 허용 모드' : '로컬 전용 보호 모드'})\n`);
});
