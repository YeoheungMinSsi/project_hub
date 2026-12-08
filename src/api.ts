import type { EndpointHealth, HubSnapshot, LogEntry, ProcessState } from '../shared/types';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, data.error || `요청 실패 (${res.status})`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  createSession: (token: string) =>
    request<{ ok: boolean }>('/api/auth/session', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),

  logout: () =>
    request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  getSnapshot: () => request<HubSnapshot>('/api/snapshot'),

  refreshProjects: () =>
    request<HubSnapshot>('/api/projects/refresh', { method: 'POST' }),

  addPath: (path: string, displayName?: string) =>
    request<HubSnapshot>('/api/projects/add-path', {
      method: 'POST',
      body: JSON.stringify({ path, displayName }),
    }),

  removePath: (path: string) =>
    request<HubSnapshot>('/api/projects/path', {
      method: 'DELETE',
      body: JSON.stringify({ path }),
    }),

  updateOverride: (
    projectId: string,
    payload: {
      displayName?: string;
      scriptLabels?: Record<string, string>;
      scriptDescriptions?: Record<string, string>;
      endpoints?: string[];
    },
  ) =>
    request<HubSnapshot>(`/api/projects/${encodeURIComponent(projectId)}/override`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  runAction: (projectId: string, actionId: string) =>
    request<{ state: ProcessState }>('/api/actions/run', {
      method: 'POST',
      body: JSON.stringify({ projectId, actionId }),
    }),

  stopAction: (projectId: string, actionId: string) =>
    request<{ state: ProcessState }>('/api/actions/stop', {
      method: 'POST',
      body: JSON.stringify({ projectId, actionId }),
    }),

  getLogs: (projectId: string, actionId: string) =>
    request<{ logs: LogEntry[] }>(
      `/api/actions/logs?projectId=${encodeURIComponent(projectId)}&actionId=${encodeURIComponent(actionId)}`,
    ),

  dockerAction: (containerId: string, operation: 'start' | 'stop' | 'restart') =>
    request<{ result: { ok: boolean; output: string }; snapshot: HubSnapshot }>(
      '/api/docker/container',
      {
        method: 'POST',
        body: JSON.stringify({ containerId, operation }),
      },
    ),

  getDockerLogs: (containerId: string) =>
    request<{ lines: string[] }>(`/api/docker/logs/${encodeURIComponent(containerId)}`),

  checkHealth: (urls?: string[]) =>
    request<{ results?: EndpointHealth[]; health?: Record<string, EndpointHealth> }>(
      '/api/health/check',
      {
        method: 'POST',
        body: JSON.stringify(urls ? { urls } : {}),
      },
    ),
};
