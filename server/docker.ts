import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import type { DockerContainerInfo, DockerStatus, ProjectAction, ProjectCard } from '../shared/types.js';

const execFileAsync = promisify(execFile);
const CONTAINER_ID_RE = /^[a-f0-9]{12,64}$/i;

const DOCKER_CANDIDATES = [
  process.env.DOCKER_BIN,
  ...(process.platform === 'win32'
    ? ['C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe']
    : [
        '/opt/homebrew/bin/docker',
        '/usr/local/bin/docker',
        '/Applications/Docker.app/Contents/Resources/bin/docker',
      ]),
].filter((p): p is string => Boolean(p));

export function resolveDockerBinary(): string {
  for (const candidate of DOCKER_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'docker';
}

interface RawDockerPs {
  ID?: string;
  Names?: string;
  Image?: string;
  State?: string;
  Status?: string;
  Ports?: string;
  Labels?: string;
}

function parseLabels(raw: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!raw) return result;
  for (const pair of raw.split(',')) {
    const idx = pair.indexOf('=');
    if (idx > 0) {
      result[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
    }
  }
  return result;
}

function parsePublishedPorts(raw: string | undefined): { hostPort: number; containerPort: string; url: string }[] {
  if (!raw) return [];
  const seen = new Set<number>();
  const ports: { hostPort: number; containerPort: string; url: string }[] = [];
  const regex = /(?:[\d.:[\]]+):(\d+)->(\d+\/\w+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw)) !== null) {
    const hostPort = Number(match[1]);
    if (!Number.isFinite(hostPort) || seen.has(hostPort)) continue;
    seen.add(hostPort);
    ports.push({
      hostPort,
      containerPort: match[2],
      url: `http://127.0.0.1:${hostPort}`,
    });
  }
  return ports;
}

export async function inspectDockerProjects(): Promise<{
  status: DockerStatus;
  cards: ProjectCard[];
  containersById: Map<string, DockerContainerInfo>;
}> {
  const checkedAt = Date.now();
  const dockerBin = resolveDockerBinary();
  const containersById = new Map<string, DockerContainerInfo>();

  try {
    const { stdout } = await execFileAsync(
      dockerBin,
      ['ps', '-a', '--no-trunc', '--format', '{{json .}}'],
      { timeout: 4000, maxBuffer: 4 * 1024 * 1024 },
    );

    const groups = new Map<string, { workingDir?: string; containers: DockerContainerInfo[] }>();

    for (const line of stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let raw: RawDockerPs;
      try {
        raw = JSON.parse(trimmed) as RawDockerPs;
      } catch {
        continue;
      }

      const fullId = (raw.ID ?? '').trim();
      if (!CONTAINER_ID_RE.test(fullId)) continue;
      const shortId = fullId.slice(0, 12);
      const labels = parseLabels(raw.Labels);
      const composeProject = labels['com.docker.compose.project'] || '';
      const workingDir = labels['com.docker.compose.project.working_dir'];
      const name = (raw.Names ?? shortId).replace(/^\//, '');
      const projectGroup = composeProject || name;

      const info: DockerContainerInfo = {
        id: shortId,
        name,
        image: raw.Image ?? 'unknown',
        state: (raw.State ?? 'unknown').toLowerCase(),
        status: raw.Status ?? '',
        project: projectGroup,
        ports: parsePublishedPorts(raw.Ports),
      };
      containersById.set(shortId, info);

      const existing = groups.get(projectGroup) ?? { workingDir, containers: [] };
      if (!existing.workingDir && workingDir) existing.workingDir = workingDir;
      existing.containers.push(info);
      groups.set(projectGroup, existing);
    }

    const cards: ProjectCard[] = [];
    for (const [groupName, group] of groups.entries()) {
      const endpoints = Array.from(
        new Set(group.containers.flatMap((c) => c.ports.map((p) => p.url))),
      );

      const actions: ProjectAction[] = group.containers.map((c) => {
        const isRunning = c.state === 'running';
        return {
          id: `docker:toggle:${c.id}`,
          name: c.name,
          label: isRunning ? `${c.name} 중지` : `${c.name} 시작`,
          commandPreview: `docker ${isRunning ? 'stop' : 'start'} ${c.name}`,
          kind: 'docker',
        };
      });

      cards.push({
        id: `docker:${groupName}`,
        name: groupName,
        path: group.workingDir || 'Docker Engine',
        source: 'docker',
        tags: ['Docker', `${group.containers.length} 컨테이너`],
        actions,
        endpoints,
        dockerContainers: group.containers,
      });
    }

    cards.sort((a, b) => a.name.localeCompare(b.name));
    return { status: { available: true, checkedAt }, cards, containersById };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const friendly = msg.includes('ENOENT')
      ? 'Docker CLI를 찾을 수 없습니다.'
      : msg.includes('Cannot connect') || msg.includes('daemon') || msg.includes('EPERM') || msg.includes('connect: operation not permitted')
        ? 'Docker 데몬이 꺼져 있거나 접근할 수 없습니다.'
        : `Docker 조회 실패: ${msg.split('\n')[0]}`;
    return {
      status: { available: false, message: friendly, checkedAt },
      cards: [],
      containersById,
    };
  }
}

export async function runDockerContainerCommand(
  containerId: string,
  operation: 'start' | 'stop' | 'restart',
): Promise<{ ok: boolean; output: string }> {
  if (!CONTAINER_ID_RE.test(containerId)) {
    return { ok: false, output: '잘못된 컨테이너 ID입니다.' };
  }
  const dockerBin = resolveDockerBinary();
  try {
    const { stdout, stderr } = await execFileAsync(dockerBin, [operation, containerId], {
      timeout: 15_000,
    });
    return { ok: true, output: (stdout || stderr || '완료').trim() };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, output: msg };
  }
}

export async function fetchDockerContainerLogs(containerId: string, tail = 150): Promise<string[]> {
  if (!CONTAINER_ID_RE.test(containerId)) {
    throw new Error('잘못된 컨테이너 ID입니다.');
  }
  const safeTail = Math.min(Math.max(tail, 20), 500);
  const dockerBin = resolveDockerBinary();
  const { stdout, stderr } = await execFileAsync(
    dockerBin,
    ['logs', '--tail', String(safeTail), '--timestamps', containerId],
    { timeout: 6000, maxBuffer: 2 * 1024 * 1024 },
  );
  return `${stdout}\n${stderr}`
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter(Boolean);
}
