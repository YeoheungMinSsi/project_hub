import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import type { HttpLogEvent, LogEntry, ProcessProgress, ProcessState } from '../shared/types.js';
import type { ResolvedCommand } from './scanner.js';
import { loadProjectSecrets, maskSecrets } from './security.js';

const MAX_LOGS_PER_PROCESS = 500;
const MAX_HTTP_EVENTS = 80;

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;]*[a-zA-Z]/g;
const LOCAL_URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{2,5})(\/[^\s'"<>)]*)?/gi;
const READY_SIGNAL_RE = /\b(ready|listening|started server|local:|running on|compiled successfully)\b/i;

function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '');
}

function parseProgress(line: string): ProcessProgress | null {
  const ratioMatch = line.match(/(?:\[|\(|\b)(\d{1,5})\s*\/\s*(\d{1,5})(?:\]|\)|\b)/);
  if (ratioMatch) {
    const current = Number(ratioMatch[1]);
    const total = Number(ratioMatch[2]);
    if (total > 0 && current >= 0 && current <= total) {
      return {
        percent: Math.min(100, Math.round((current / total) * 100)),
        label: `${current}/${total}`,
      };
    }
  }

  const pctMatch = line.match(/\b(\d{1,3}(?:\.\d+)?)\s*%/);
  if (pctMatch) {
    const pct = Math.round(Number(pctMatch[1]));
    if (pct >= 0 && pct <= 100) {
      return { percent: pct, label: `${pct}%` };
    }
  }

  return null;
}

function parseHttpLog(
  line: string,
  projectId: string,
  actionId: string,
  id: number,
): HttpLogEvent | null {
  // Matches common HTTP server logs: Express/Morgan, Fastify, Hono, Uvicorn, Vite, Next.js.
  const patterns = [
    /"?(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/[^\s"?]*)(?:\?[^\s"]*)?(?:\s+HTTP\/[\d.]+)?"?\s+(?:->\s*)?([1-5]\d{2})(?:\s+(\d+(?:\.\d+)?)\s*ms)?/i,
    /\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/[^\s]*)\s+([1-5]\d{2})\b(?:\s+.*?(\d+(?:\.\d+)?)\s*ms)?/i,
  ];

  for (const re of patterns) {
    const m = line.match(re);
    if (m) {
      const status = Number(m[3]);
      if (status < 100 || status > 599) continue;
      return {
        id,
        ts: Date.now(),
        projectId,
        actionId,
        method: m[1].toUpperCase(),
        path: m[2],
        status,
        durationMs: m[4] ? Math.round(Number(m[4])) : undefined,
        raw: line.slice(0, 220),
      };
    }
  }
  return null;
}

function extractLocalUrls(line: string): string[] {
  const urls: string[] = [];
  let match: RegExpExecArray | null;
  LOCAL_URL_RE.lastIndex = 0;
  while ((match = LOCAL_URL_RE.exec(line)) !== null) {
    const port = match[1];
    const pathname = match[2] && match[2] !== '/' ? match[2] : '';
    urls.push(`http://127.0.0.1:${port}${pathname}`);
  }
  return urls;
}

interface ManagedProcess {
  child: ChildProcess | null;
  state: ProcessState;
  logs: LogEntry[];
  secrets: string[];
  stopRequested: boolean;
  startupTimer?: NodeJS.Timeout;
  killTimer?: NodeJS.Timeout;
}

export class ProcessRunner extends EventEmitter {
  private managed = new Map<string, ManagedProcess>();
  private httpEvents: HttpLogEvent[] = [];
  private logSeq = 1;
  private httpSeq = 1;

  getAllStates(): Record<string, ProcessState> {
    const out: Record<string, ProcessState> = {};
    for (const [k, v] of this.managed.entries()) {
      out[k] = v.state;
    }
    return out;
  }

  getLogs(key: string): LogEntry[] {
    return this.managed.get(key)?.logs ?? [];
  }

  getHttpEvents(): HttpLogEvent[] {
    return this.httpEvents;
  }

  getActiveDetectedUrls(): { projectId: string; url: string }[] {
    const out: { projectId: string; url: string }[] = [];
    for (const entry of this.managed.values()) {
      if (entry.state.status === 'running' || entry.state.status === 'starting') {
        for (const url of entry.state.detectedUrls) {
          out.push({ projectId: entry.state.projectId, url });
        }
      }
    }
    return out;
  }

  isProjectActive(projectId: string): boolean {
    for (const entry of this.managed.values()) {
      if (
        entry.state.projectId === projectId &&
        (entry.state.status === 'running' || entry.state.status === 'starting')
      ) {
        return true;
      }
    }
    return false;
  }

  private pushLog(entry: ManagedProcess, stream: LogEntry['stream'], rawText: string): void {
    const clean = maskSecrets(stripAnsi(rawText), entry.secrets);
    const logItem: LogEntry = {
      id: this.logSeq++,
      ts: Date.now(),
      stream,
      text: clean,
    };
    entry.logs.push(logItem);
    if (entry.logs.length > MAX_LOGS_PER_PROCESS) {
      entry.logs.splice(0, entry.logs.length - MAX_LOGS_PER_PROCESS);
    }
    this.emit('log', { key: entry.state.key, entry: logItem });

    const progress = parseProgress(clean);
    let stateChanged = false;
    if (progress) {
      entry.state.progress = progress;
      stateChanged = true;
    }

    const foundUrls = extractLocalUrls(clean);
    for (const url of foundUrls) {
      if (!entry.state.detectedUrls.includes(url)) {
        entry.state.detectedUrls.push(url);
        stateChanged = true;
      }
    }

    if (entry.state.status === 'starting' && (foundUrls.length > 0 || READY_SIGNAL_RE.test(clean))) {
      entry.state.status = 'running';
      stateChanged = true;
    }

    if (stream === 'stderr' && clean.trim().length > 0) {
      entry.state.lastError = clean.trim().slice(0, 200);
      stateChanged = true;
    }

    const httpEv = parseHttpLog(clean, entry.state.projectId, entry.state.actionId, this.httpSeq);
    if (httpEv) {
      this.httpSeq++;
      this.httpEvents.unshift(httpEv);
      if (this.httpEvents.length > MAX_HTTP_EVENTS) {
        this.httpEvents.length = MAX_HTTP_EVENTS;
      }
      this.emit('http', httpEv);
    }

    if (stateChanged) {
      this.emit('state', { ...entry.state });
    }
  }

  start(cmd: ResolvedCommand): ProcessState {
    const key = `${cmd.projectId}::${cmd.actionId}`;
    const existing = this.managed.get(key);
    if (existing?.child && (existing.state.status === 'running' || existing.state.status === 'starting')) {
      return existing.state;
    }

    const secrets = loadProjectSecrets(cmd.cwd);
    const state: ProcessState = {
      key,
      projectId: cmd.projectId,
      actionId: cmd.actionId,
      status: 'starting',
      startedAt: Date.now(),
      detectedUrls: [],
    };

    const isWin = process.platform === 'win32';
    let spawnBin = cmd.bin;
    let spawnArgs = cmd.args;
    let useShell = false;

    if (isWin && cmd.bin === 'pnpm') {
      const npmExec = process.env.npm_execpath;
      if (npmExec && /\.[cm]?js$/i.test(npmExec)) {
        spawnBin = process.execPath;
        spawnArgs = [npmExec, ...cmd.args];
      } else {
        // Fallback when not launched via pnpm; reject shell metacharacters before using cmd shim.
        if (cmd.args.some((a) => /[&|;<>^%!\r\n]/.test(a))) {
          throw new Error('허용되지 않은 문자가 포함된 인자입니다.');
        }
        spawnBin = 'pnpm.cmd';
        useShell = true;
      }
    }

    // POSIX uses detached process groups; Windows uses taskkill /T /F for tree cleanup.
    const child = spawn(spawnBin, spawnArgs, {
      cwd: cmd.cwd,
      shell: useShell,
      detached: !isWin,
      windowsHide: isWin,
      env: { ...process.env, FORCE_COLOR: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    state.pid = child.pid;
    const entry: ManagedProcess = {
      child,
      state,
      logs: [],
      secrets,
      stopRequested: false,
    };
    this.managed.set(key, entry);

    this.pushLog(entry, 'system', `▶ 실행 시작: ${cmd.bin} ${cmd.args.join(' ')} (cwd: ${cmd.cwd})`);
    this.emit('state', { ...state });

    // For long-running services that don't print standard "listening" banners, promote after 2s.
    if (cmd.kind === 'service') {
      entry.startupTimer = setTimeout(() => {
        if (entry.state.status === 'starting' && entry.child) {
          entry.state.status = 'running';
          this.emit('state', { ...entry.state });
        }
      }, 2000);
    }

    const handleStream = (stream: 'stdout' | 'stderr', chunk: Buffer) => {
      const lines = chunk.toString('utf8').split(/\r?\n/);
      for (const line of lines) {
        if (line.length > 0) this.pushLog(entry, stream, line);
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => handleStream('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => handleStream('stderr', chunk));

    child.on('error', (err) => {
      if (entry.startupTimer) clearTimeout(entry.startupTimer);
      entry.child = null;
      entry.state.status = 'failed';
      entry.state.endedAt = Date.now();
      entry.state.lastError = err.message;
      this.pushLog(entry, 'system', `✖ 프로세스 실행 실패: ${err.message}`);
      this.emit('state', { ...entry.state });
    });

    child.on('exit', (code, signal) => {
      if (entry.startupTimer) clearTimeout(entry.startupTimer);
      if (entry.killTimer) clearTimeout(entry.killTimer);
      entry.child = null;
      entry.state.endedAt = Date.now();
      entry.state.exitCode = code;

      if (entry.stopRequested) {
        entry.state.status = 'stopped';
        this.pushLog(entry, 'system', `■ 사용자 요청으로 중지됨 (${signal ?? `code ${code ?? 0}`})`);
      } else if (code === 0) {
        entry.state.status = 'succeeded';
        if (cmd.kind === 'task') {
          entry.state.progress = { percent: 100, label: '완료' };
        }
        this.pushLog(entry, 'system', '✔ 정상 종료 (exit 0)');
      } else {
        entry.state.status = 'failed';
        entry.state.lastError = entry.state.lastError || `비정상 종료 (exit ${code ?? signal ?? 'unknown'})`;
        this.pushLog(entry, 'system', `✖ 비정상 종료 (code=${code ?? 'null'}, signal=${signal ?? 'none'})`);
      }
      this.emit('state', { ...entry.state });
    });

    return state;
  }

  private signalProcessGroup(pid: number, signal: NodeJS.Signals, sync = false): void {
    if (process.platform === 'win32') {
      const args = ['/PID', String(pid), '/T', ...(signal === 'SIGKILL' ? ['/F'] : [])];
      try {
        if (sync) {
          spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
            shell: false,
            windowsHide: true,
            stdio: 'ignore',
          });
        } else {
          spawn('taskkill', args, {
            shell: false,
            windowsHide: true,
            stdio: 'ignore',
          });
        }
      } catch {
        // Process already exited.
      }
      return;
    }

    try {
      process.kill(-pid, signal);
    } catch {
      try {
        process.kill(pid, signal);
      } catch {
        // Process already exited.
      }
    }
  }

  stop(key: string): ProcessState | null {
    const entry = this.managed.get(key);
    if (!entry) return null;
    if (!entry.child || !entry.child.pid) return entry.state;

    entry.stopRequested = true;
    const pid = entry.child.pid;
    this.signalProcessGroup(pid, 'SIGTERM');

    entry.killTimer = setTimeout(() => {
      if (entry.child && entry.child.pid) {
        this.signalProcessGroup(entry.child.pid, 'SIGKILL');
      }
    }, 3000);

    return entry.state;
  }

  stopAllSync(): void {
    for (const entry of this.managed.values()) {
      if (entry.child?.pid) {
        entry.stopRequested = true;
        this.signalProcessGroup(entry.child.pid, 'SIGTERM', true);
      }
    }
  }
}
