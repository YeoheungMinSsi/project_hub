import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Context, Next } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { getHubRoot } from './config.js';

const TOKEN_FILE = path.join(getHubRoot(), '.project-hub-token');
const SESSION_COOKIE = 'project_hub_session';

const BLOCKED_PATH_PREFIXES =
  process.platform === 'win32'
    ? [
        'C:\\Windows',
        'C:\\Program Files',
        'C:\\Program Files (x86)',
        'C:\\ProgramData',
        path.join(os.homedir(), '.ssh'),
        path.join(os.homedir(), '.gnupg'),
        path.join(os.homedir(), '.aws'),
      ]
    : [
        '/System',
        '/etc',
        '/private/etc',
        '/usr',
        '/bin',
        '/sbin',
        '/var',
        '/private/var',
        '/Library',
        path.join(os.homedir(), '.ssh'),
        path.join(os.homedir(), '.gnupg'),
        path.join(os.homedir(), '.aws'),
      ];

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

const failedAttempts = new Map<string, { count: number; blockedUntil: number }>();

export function getOrCreateAuthToken(): string {
  const envToken = process.env.PROJECT_HUB_TOKEN?.trim();
  if (envToken && envToken.length >= 16) return envToken;

  try {
    const existing = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    if (existing.length >= 32) return existing;
  } catch {
    // Generate fresh token below.
  }

  const token = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(TOKEN_FILE, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  return token;
}

export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getClientKey(c: Context): string {
  return c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
}

export function checkRateLimit(c: Context): { blocked: boolean; retryAfterSec: number } {
  const key = getClientKey(c);
  const entry = failedAttempts.get(key);
  if (!entry) return { blocked: false, retryAfterSec: 0 };
  const now = Date.now();
  if (entry.blockedUntil > now) {
    return { blocked: true, retryAfterSec: Math.ceil((entry.blockedUntil - now) / 1000) };
  }
  if (entry.blockedUntil !== 0 && entry.blockedUntil <= now) {
    failedAttempts.delete(key);
  }
  return { blocked: false, retryAfterSec: 0 };
}

export function recordAuthFailure(c: Context): void {
  const key = getClientKey(c);
  const prev = failedAttempts.get(key) ?? { count: 0, blockedUntil: 0 };
  const count = prev.count + 1;
  failedAttempts.set(key, {
    count,
    blockedUntil: count >= 5 ? Date.now() + 60_000 : 0,
  });
}

export function clearAuthFailures(c: Context): void {
  failedAttempts.delete(getClientKey(c));
}

export function setSessionCookie(c: Context, token: string): void {
  const isHttps = c.req.header('x-forwarded-proto') === 'https';
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'Strict',
    secure: isHttps,
    path: '/',
    maxAge: 60 * 60 * 24 * 7,
  });
}

export function clearSessionCookie(c: Context): void {
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
}

function getAllowedHosts(): Set<string> {
  const allowed = new Set(LOCAL_HOSTS);
  const extra = process.env.PROJECT_HUB_ALLOWED_HOSTS?.split(',') ?? [];
  for (const h of extra) {
    const clean = h.trim().toLowerCase();
    if (clean) allowed.add(clean);
  }
  return allowed;
}

function extractHostname(hostHeader: string): string {
  if (hostHeader.startsWith('[')) {
    const end = hostHeader.indexOf(']');
    return end !== -1 ? hostHeader.slice(0, end + 1).toLowerCase() : hostHeader.toLowerCase();
  }
  return hostHeader.split(':')[0].toLowerCase();
}

function isAllowedHost(hostname: string): boolean {
  const allowed = getAllowedHosts();
  if (allowed.has(hostname)) return true;
  // Support Tailscale MagicDNS (*.ts.net) and CGNAT (100.64.0.0/10) only when external mode is explicitly enabled.
  if (process.env.PROJECT_HUB_ALLOW_EXTERNAL === '1') {
    if (hostname.endsWith('.ts.net') || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(hostname)) {
      return true;
    }
  }
  return false;
}

export function createSecurityMiddleware(authToken: string) {
  return async (c: Context, next: Next) => {
    const hostHeader = c.req.header('host');
    if (hostHeader && !isAllowedHost(extractHostname(hostHeader))) {
      return c.json({ error: 'Blocked Host header (DNS rebinding protection)' }, 403);
    }

    const method = c.req.method.toUpperCase();
    const origin = c.req.header('origin');
    if (origin && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      try {
        const originUrl = new URL(origin);
        if (!isAllowedHost(originUrl.hostname.toLowerCase())) {
          return c.json({ error: 'Blocked cross-origin request' }, 403);
        }
      } catch {
        return c.json({ error: 'Invalid Origin header' }, 403);
      }
    }

    if (c.req.path === '/api/auth/session' || c.req.path === '/api/auth/status') {
      return next();
    }

    const authHeader = c.req.header('authorization');
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const cookieToken = getCookie(c, SESSION_COOKIE) ?? '';

    const valid =
      (bearer.length > 0 && safeEqual(bearer, authToken)) ||
      (cookieToken.length > 0 && safeEqual(cookieToken, authToken));

    if (!valid) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    return next();
  };
}

export function validateProjectDirectory(inputPath: string): { ok: true; realPath: string } | { ok: false; error: string } {
  const trimmed = inputPath.trim();
  if (!trimmed) return { ok: false, error: '경로를 입력해 주세요.' };

  const expanded = trimmed.startsWith('~/')
    ? path.join(os.homedir(), trimmed.slice(2))
    : trimmed;

  if (!path.isAbsolute(expanded)) {
    return { ok: false, error: '절대 경로(예: /Users/... 또는 ~/...)를 입력해 주세요.' };
  }

  let realPath: string;
  try {
    realPath = fs.realpathSync(expanded);
  } catch {
    return { ok: false, error: '존재하지 않는 경로입니다.' };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(realPath);
  } catch {
    return { ok: false, error: '경로에 접근할 수 없습니다.' };
  }

  if (!stat.isDirectory()) {
    return { ok: false, error: '폴더 경로만 등록할 수 있습니다.' };
  }

  const isWin = process.platform === 'win32';
  const normalizedReal = isWin ? realPath.toLowerCase() : realPath;
  const normalizedHome = isWin ? os.homedir().toLowerCase() : os.homedir();
  if (realPath === path.parse(realPath).root || normalizedReal === normalizedHome) {
    return { ok: false, error: '루트 또는 홈 디렉토리 전체는 등록할 수 없습니다.' };
  }

  for (const blocked of BLOCKED_PATH_PREFIXES) {
    const normalizedBlocked = isWin ? blocked.toLowerCase() : blocked;
    if (normalizedReal === normalizedBlocked || normalizedReal.startsWith(normalizedBlocked + path.sep)) {
      return { ok: false, error: '시스템 또는 보안 민감 경로는 등록할 수 없습니다.' };
    }
  }

  return { ok: true, realPath };
}

// Restrict healthchecks to local loopback to prevent SSRF.
export function validateLocalEndpointUrl(rawUrl: string): { ok: true; url: string } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: '올바른 URL 형식이 아닙니다. (예: http://127.0.0.1:3000/health)' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'http 또는 https URL만 허용됩니다.' };
  }

  if (!LOCAL_HOSTS.has(parsed.hostname.toLowerCase())) {
    return { ok: false, error: '보안상 localhost 또는 127.0.0.1 주소만 헬스체크할 수 있습니다.' };
  }

  return { ok: true, url: parsed.toString() };
}

export function loadProjectSecrets(projectDir: string): string[] {
  const secrets = new Set<string>();
  for (const fileName of ['.env', '.env.local', '.env.development']) {
    const filePath = path.join(projectDir, fileName);
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx === -1) continue;
        const key = trimmed.slice(0, eqIdx).trim();
        const rawVal = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
        if (
          rawVal.length >= 8 &&
          /(KEY|SECRET|TOKEN|PASS|PWD|AUTH|DATABASE_URL|MONGO|REDIS|URI)/i.test(key)
        ) {
          secrets.add(rawVal);
        }
      }
    } catch {
      // Ignore missing .env files.
    }
  }
  return Array.from(secrets);
}

const TOKEN_PATTERNS: RegExp[] = [
  /(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi,
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g,
  /((?:postgres|postgresql|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/]+:)([^@\s]+)(@)/gi,
];

export function maskSecrets(line: string, projectSecrets: string[]): string {
  let masked = line;
  for (const secret of projectSecrets) {
    if (secret && masked.includes(secret)) {
      masked = masked.split(secret).join('***');
    }
  }
  masked = masked
    .replace(TOKEN_PATTERNS[0], '$1***')
    .replace(TOKEN_PATTERNS[1], 'sk-***')
    .replace(TOKEN_PATTERNS[2], 'gh_***')
    .replace(TOKEN_PATTERNS[3], '$1***$3');
  return masked;
}
