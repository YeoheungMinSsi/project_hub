export type ActionKind = 'service' | 'task' | 'docker';

export interface ProjectAction {
  id: string;
  name: string;
  label: string;
  description?: string;
  commandPreview: string;
  kind: ActionKind;
}

export interface DockerContainerInfo {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  project: string;
  ports: { hostPort: number; containerPort: string; url: string }[];
}

export interface ProjectCard {
  id: string;
  name: string;
  path: string;
  source: 'auto' | 'manual' | 'docker';
  tags: string[];
  gitBranch?: string;
  updatedAt?: string;
  actions: ProjectAction[];
  endpoints: string[];
  dockerContainers?: DockerContainerInfo[];
}

export type ProcessStatus =
  | 'idle'
  | 'starting'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'stopped';

export interface ProcessProgress {
  percent: number;
  label: string;
}

export interface ProcessState {
  key: string;
  projectId: string;
  actionId: string;
  status: ProcessStatus;
  pid?: number;
  startedAt?: number;
  endedAt?: number;
  exitCode?: number | null;
  progress?: ProcessProgress;
  detectedUrls: string[];
  lastError?: string;
}

export interface LogEntry {
  id: number;
  ts: number;
  stream: 'stdout' | 'stderr' | 'system';
  text: string;
}

export interface HttpLogEvent {
  id: number;
  ts: number;
  projectId: string;
  actionId: string;
  method: string;
  path: string;
  status: number;
  durationMs?: number;
  raw: string;
}

export interface EndpointHealth {
  url: string;
  ok: boolean;
  status: number | null;
  statusText: string;
  latencyMs: number;
  checkedAt: number;
  error?: string;
}

export interface DockerStatus {
  available: boolean;
  message?: string;
  checkedAt: number;
}

export interface ProjectOverride {
  displayName?: string;
  scriptLabels?: Record<string, string>;
  scriptDescriptions?: Record<string, string>;
  endpoints?: string[];
}

export interface HubConfig {
  scanRoots: string[];
  extraPaths: string[];
  overrides: Record<string, ProjectOverride>;
}

export interface HubSnapshot {
  projects: ProjectCard[];
  processes: Record<string, ProcessState>;
  health: Record<string, EndpointHealth>;
  httpEvents: HttpLogEvent[];
  docker: DockerStatus;
  scanRoots: string[];
}
