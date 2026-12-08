import fs from 'node:fs';
import path from 'node:path';
import type { HubConfig, ProjectOverride } from '../shared/types.js';

const HUB_ROOT = path.resolve(import.meta.dirname, '..');
const CONFIG_PATH = path.join(HUB_ROOT, 'project-hub.config.json');
const DEFAULT_SCAN_ROOT = path.resolve(HUB_ROOT, '..');

function defaultConfig(): HubConfig {
  return {
    scanRoots: [DEFAULT_SCAN_ROOT],
    extraPaths: [],
    overrides: {},
  };
}

export function loadConfig(): HubConfig {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<HubConfig>;
    return {
      scanRoots:
        Array.isArray(parsed.scanRoots) && parsed.scanRoots.length > 0
          ? parsed.scanRoots.filter((p): p is string => typeof p === 'string')
          : [DEFAULT_SCAN_ROOT],
      extraPaths: Array.isArray(parsed.extraPaths)
        ? parsed.extraPaths.filter((p): p is string => typeof p === 'string')
        : [],
      overrides:
        parsed.overrides && typeof parsed.overrides === 'object'
          ? parsed.overrides
          : {},
    };
  } catch {
    return defaultConfig();
  }
}

// Atomic write prevents config corruption if the process exits mid-save.
export function saveConfig(config: HubConfig): void {
  const tmpPath = `${CONFIG_PATH}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(config, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });
  fs.renameSync(tmpPath, CONFIG_PATH);
}

export function updateProjectOverride(
  projectId: string,
  patch: Partial<ProjectOverride>,
): HubConfig {
  const config = loadConfig();
  const prev = config.overrides[projectId] ?? {};
  config.overrides[projectId] = {
    ...prev,
    ...patch,
    scriptLabels: patch.scriptLabels
      ? { ...(prev.scriptLabels ?? {}), ...patch.scriptLabels }
      : prev.scriptLabels,
    scriptDescriptions: patch.scriptDescriptions
      ? { ...(prev.scriptDescriptions ?? {}), ...patch.scriptDescriptions }
      : prev.scriptDescriptions,
  };
  saveConfig(config);
  return config;
}

export function getHubRoot(): string {
  return HUB_ROOT;
}
