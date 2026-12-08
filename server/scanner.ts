import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ActionKind, HubConfig, ProjectAction, ProjectCard } from '../shared/types.js';
import { getHubRoot } from './config.js';
import { resolveDockerBinary } from './docker.js';

export interface ResolvedCommand {
  projectId: string;
  actionId: string;
  bin: string;
  args: string[];
  cwd: string;
  kind: ActionKind;
  label: string;
}

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.pnpm-store',
  'dist',
  'build',
  '.next',
  '__pycache__',
  '.venv',
  'venv',
]);

const COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'];

function makeProjectId(realPath: string): string {
  const base = path.basename(realPath).replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase();
  const hash = crypto.createHash('sha1').update(realPath).digest('hex').slice(0, 6);
  return `${base}-${hash}`;
}

function classifyScript(scriptName: string): ActionKind {
  if (/^(dev|start|serve|preview|watch|server|api|web)(:|$)/i.test(scriptName)) {
    return 'service';
  }
  return 'task';
}

function defaultKoreanLabel(scriptName: string): string {
  const lower = scriptName.toLowerCase();
  if (lower === 'dev') return '개발 서버 실행';
  if (lower === 'dev:api' || lower === 'apps/api:dev') return 'API 실행';
  if (lower === 'dev:web' || lower === 'apps/web:dev') return '웹 실행';
  if (lower === 'start') return '서버 시작';
  if (lower === 'build') return '빌드';
  if (lower === 'preview') return '미리보기 실행';
  if (lower === 'test') return '테스트 실행';
  if (lower.startsWith('dev:')) return `${scriptName.slice(4).toUpperCase()} 실행`;
  return scriptName;
}

function readGitBranch(dir: string): string | undefined {
  try {
    const head = fs.readFileSync(path.join(dir, '.git', 'HEAD'), 'utf8').trim();
    const prefix = 'ref: refs/heads/';
    return head.startsWith(prefix) ? head.slice(prefix.length) : head.slice(0, 7);
  } catch {
    return undefined;
  }
}

function readPackageJson(dir: string): { name?: string; scripts?: Record<string, string> } | null {
  try {
    const raw = fs.readFileSync(path.join(dir, 'package.json'), 'utf8');
    return JSON.parse(raw) as { name?: string; scripts?: Record<string, string> };
  } catch {
    return null;
  }
}

function findComposeFile(dir: string): string | undefined {
  for (const name of COMPOSE_FILES) {
    if (fs.existsSync(path.join(dir, name))) return name;
  }
  return undefined;
}

// Extract numeric PORT hints from .env without exposing any secret values.
function extractLocalPortsFromEnv(dir: string): number[] {
  const ports = new Set<number>();
  for (const fileName of ['.env', '.env.local', '.env.development']) {
    try {
      const content = fs.readFileSync(path.join(dir, fileName), 'utf8');
      for (const line of content.split(/\r?\n/)) {
        const match = line.match(/^\s*(?:[A-Z0-9_]*PORT)\s*=\s*["']?(\d{2,5})["']?\s*$/);
        if (match) {
          const port = Number(match[1]);
          if (port >= 1024 && port <= 65535) ports.add(port);
        }
      }
    } catch {
      // Ignore missing .env.
    }
  }
  return Array.from(ports);
}

function hasProjectMarkers(dir: string): boolean {
  return (
    fs.existsSync(path.join(dir, 'package.json')) ||
    fs.existsSync(path.join(dir, 'pyproject.toml')) ||
    fs.existsSync(path.join(dir, 'requirements.txt')) ||
    Boolean(findComposeFile(dir)) ||
    fs.existsSync(path.join(dir, '.git'))
  );
}

function inspectDirectory(
  dirPath: string,
  source: 'auto' | 'manual',
  config: HubConfig,
  commandRegistry: Map<string, ResolvedCommand>,
): ProjectCard | null {
  let realPath: string;
  let stat: fs.Stats;
  try {
    realPath = fs.realpathSync(dirPath);
    stat = fs.statSync(realPath);
  } catch {
    return null;
  }
  if (!stat.isDirectory()) return null;

  const projectId = makeProjectId(realPath);
  const override = config.overrides[projectId];
  const pkg = readPackageJson(realPath);
  const composeFile = findComposeFile(realPath);
  const hasPython =
    fs.existsSync(path.join(realPath, 'pyproject.toml')) ||
    fs.existsSync(path.join(realPath, 'requirements.txt'));

  const tags: string[] = [];
  if (pkg) tags.push('Node/pnpm');
  if (composeFile) tags.push('Compose');
  if (hasPython) tags.push('Python');
  if (tags.length === 0 && fs.existsSync(path.join(realPath, '.git'))) tags.push('Git');
  if (tags.length === 0) tags.push('Folder');

  const actions: ProjectAction[] = [];

  const registerAction = (
    actionId: string,
    name: string,
    bin: string,
    args: string[],
    cwd: string,
    kind: ActionKind,
    commandPreview: string,
  ) => {
    const label = override?.scriptLabels?.[actionId] || override?.scriptLabels?.[name] || defaultKoreanLabel(name);
    const rawDesc = override?.scriptDescriptions?.[actionId] ?? override?.scriptDescriptions?.[name];
    const description = rawDesc?.trim() || undefined;
    actions.push({ id: actionId, name, label, description, commandPreview, kind });
    commandRegistry.set(`${projectId}::${actionId}`, {
      projectId,
      actionId,
      bin,
      args,
      cwd,
      kind,
      label,
    });
  };

  if (pkg?.scripts) {
    for (const [scriptName, scriptBody] of Object.entries(pkg.scripts)) {
      if (typeof scriptBody !== 'string') continue;
      registerAction(
        `script:${scriptName}`,
        scriptName,
        'pnpm',
        ['run', scriptName],
        realPath,
        classifyScript(scriptName),
        `pnpm run ${scriptName}`,
      );
    }
  }

  // Detect monorepo apps/* sub-packages (e.g. apps/api, apps/web).
  const appsDir = path.join(realPath, 'apps');
  if (fs.existsSync(appsDir) && fs.statSync(appsDir).isDirectory()) {
    for (const entry of fs.readdirSync(appsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const subDir = path.join(appsDir, entry.name);
      const subPkg = readPackageJson(subDir);
      if (!subPkg?.scripts) continue;
      for (const scriptName of Object.keys(subPkg.scripts)) {
        if (!/^(dev|start|build|test|preview)(:|$)/i.test(scriptName)) continue;
        const compositeName = `apps/${entry.name}:${scriptName}`;
        registerAction(
          `sub:${compositeName}`,
          compositeName,
          'pnpm',
          ['--dir', subDir, 'run', scriptName],
          realPath,
          classifyScript(scriptName),
          `pnpm --dir apps/${entry.name} run ${scriptName}`,
        );
      }
    }
  }

  if (composeFile) {
    const dockerBin = resolveDockerBinary();
    registerAction(
      'compose:up',
      'compose:up',
      dockerBin,
      ['compose', '-f', composeFile, 'up', '-d'],
      realPath,
      'task',
      `docker compose -f ${composeFile} up -d`,
    );
    registerAction(
      'compose:down',
      'compose:down',
      dockerBin,
      ['compose', '-f', composeFile, 'down'],
      realPath,
      'task',
      `docker compose -f ${composeFile} down`,
    );
  }

  const autoEndpoints = extractLocalPortsFromEnv(realPath).map((p) => `http://127.0.0.1:${p}`);
  const configuredEndpoints = override?.endpoints ?? [];
  const endpoints = Array.from(new Set([...configuredEndpoints, ...autoEndpoints]));

  return {
    id: projectId,
    name: override?.displayName || pkg?.name || path.basename(realPath),
    path: realPath,
    source,
    tags,
    gitBranch: readGitBranch(realPath),
    updatedAt: stat.mtime.toISOString(),
    actions,
    endpoints,
  };
}

export function scanLocalProjects(config: HubConfig): {
  projects: ProjectCard[];
  commandRegistry: Map<string, ResolvedCommand>;
} {
  const commandRegistry = new Map<string, ResolvedCommand>();
  const seenPaths = new Set<string>();
  const projects: ProjectCard[] = [];
  const hubRealPath = fs.realpathSync(getHubRoot());

  const addCandidate = (dirPath: string, source: 'auto' | 'manual') => {
    let realPath: string;
    try {
      realPath = fs.realpathSync(dirPath);
    } catch {
      return;
    }
    if (seenPaths.has(realPath) || realPath === hubRealPath) return;
    seenPaths.add(realPath);
    const card = inspectDirectory(realPath, source, config, commandRegistry);
    if (card) projects.push(card);
  };

  for (const extraPath of config.extraPaths) {
    addCandidate(extraPath, 'manual');
  }

  for (const rootDir of config.scanRoots) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(rootDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || IGNORED_DIRS.has(entry.name)) {
        continue;
      }
      const childDir = path.join(rootDir, entry.name);
      if (hasProjectMarkers(childDir)) {
        addCandidate(childDir, 'auto');
      } else {
        // Check one level deeper for grouping folders (e.g., homepage/*, auto/*).
        let nestedFound = false;
        try {
          const subEntries = fs.readdirSync(childDir, { withFileTypes: true });
          for (const sub of subEntries) {
            if (!sub.isDirectory() || sub.name.startsWith('.') || IGNORED_DIRS.has(sub.name)) {
              continue;
            }
            const grandChild = path.join(childDir, sub.name);
            if (hasProjectMarkers(grandChild)) {
              addCandidate(grandChild, 'auto');
              nestedFound = true;
            }
          }
        } catch {
          // Ignore unreadable subdirectories.
        }
        if (!nestedFound) {
          addCandidate(childDir, 'auto');
        }
      }
    }
  }

  projects.sort((a, b) => {
    if (a.source !== b.source) return a.source === 'manual' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return { projects, commandRegistry };
}
