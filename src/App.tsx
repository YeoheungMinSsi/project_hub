import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Box,
  FolderPlus,
  KeyRound,
  Layers,
  LogOut,
  Moon,
  RefreshCw,
  Search,
  ShieldCheck,
  Sun,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type {
  DockerStatus,
  EndpointHealth,
  HttpLogEvent,
  LogEntry,
  ProcessState,
  ProjectCard,
} from '../shared/types';
import { api, ApiError } from './api';
import { AddPathModal } from './components/AddPathModal';
import { InspectorDrawer } from './components/InspectorDrawer';
import { ProjectCardItem } from './components/ProjectCardItem';

type FilterTab = 'all' | 'local' | 'docker' | 'running';

export function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [tokenInput, setTokenInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  const [projects, setProjects] = useState<ProjectCard[]>([]);
  const [processes, setProcesses] = useState<Record<string, ProcessState>>({});
  const [logsByKey, setLogsByKey] = useState<Record<string, LogEntry[]>>({});
  const [health, setHealth] = useState<Record<string, EndpointHealth>>({});
  const [httpEvents, setHttpEvents] = useState<HttpLogEvent[]>([]);
  const [dockerStatus, setDockerStatus] = useState<DockerStatus>({ available: false, checkedAt: 0 });
  const [sseConnected, setSseConnected] = useState(false);

  const [filter, setFilter] = useState<FilterTab>('all');
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const saved = window.localStorage.getItem('project-hub-theme');
    return saved === 'light' ? 'light' : 'dark';
  });
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [dockerBusyId, setDockerBusyId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [showAddModal, setShowAddModal] = useState(false);
  const [inspector, setInspector] = useState<{
    projectId: string;
    tab: 'logs' | 'network' | 'settings';
    actionId?: string;
    dockerContainerId?: string;
  } | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.classList.toggle('dark', theme === 'dark');
    window.localStorage.setItem('project-hub-theme', theme);
  }, [theme]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((curr) => (curr === msg ? null : curr)), 3500);
  }, []);

  const applySnapshot = useCallback((snap: Awaited<ReturnType<typeof api.getSnapshot>>) => {
    setProjects(snap.projects);
    setProcesses(snap.processes);
    setHealth(snap.health);
    setHttpEvents(snap.httpEvents);
    setDockerStatus(snap.docker);
  }, []);

  const loadSnapshot = useCallback(async () => {
    try {
      const snap = await api.getSnapshot();
      applySnapshot(snap);
      setAuthed(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthed(false);
      } else {
        showToast(err instanceof Error ? err.message : '상태 불러오기 실패');
      }
    }
  }, [applySnapshot, showToast]);

  // Support one-click token exchange from startup URL (?token=...) then strip token from browser URL.
  useEffect(() => {
    const boot = async () => {
      const params = new URLSearchParams(window.location.search);
      const urlToken = params.get('token');
      if (urlToken) {
        try {
          await api.createSession(urlToken);
          window.history.replaceState({}, '', window.location.pathname);
        } catch (err) {
          setAuthError(err instanceof Error ? err.message : '토큰 인증 실패');
          setAuthed(false);
          return;
        }
      }
      await loadSnapshot();
    };
    void boot();
  }, [loadSnapshot]);

  // Connect to live SSE stream once authenticated.
  useEffect(() => {
    if (!authed) return;

    const es = new EventSource('/api/events', { withCredentials: true });

    es.addEventListener('connected', () => setSseConnected(true));
    es.onerror = () => setSseConnected(false);

    es.addEventListener('process:state', (ev) => {
      const state = JSON.parse((ev as MessageEvent).data) as ProcessState;
      setProcesses((prev) => ({ ...prev, [state.key]: state }));
    });

    es.addEventListener('process:log', (ev) => {
      const { key, entry } = JSON.parse((ev as MessageEvent).data) as {
        key: string;
        entry: LogEntry;
      };
      setLogsByKey((prev) => {
        const list = prev[key] ? [...prev[key], entry] : [entry];
        if (list.length > 500) list.splice(0, list.length - 500);
        return { ...prev, [key]: list };
      });
    });

    es.addEventListener('health:update', (ev) => {
      const item = JSON.parse((ev as MessageEvent).data) as EndpointHealth;
      setHealth((prev) => ({ ...prev, [item.url]: item }));
    });

    es.addEventListener('http:event', (ev) => {
      const item = JSON.parse((ev as MessageEvent).data) as HttpLogEvent;
      setHttpEvents((prev) => [item, ...prev].slice(0, 80));
    });

    return () => {
      es.close();
      setSseConnected(false);
    };
  }, [authed]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      await api.createSession(tokenInput.trim());
      setTokenInput('');
      await loadSnapshot();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : '인증 실패');
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      const snap = await api.refreshProjects();
      applySnapshot(snap);
      showToast('프로젝트 및 Docker 목록을 새로고침했습니다.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '새로고침 실패');
    } finally {
      setRefreshing(false);
    }
  };

  const handleRunAction = async (projectId: string, actionId: string) => {
    try {
      const { state } = await api.runAction(projectId, actionId);
      setProcesses((prev) => ({ ...prev, [state.key]: state }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : '실행 실패');
    }
  };

  const handleStopAction = async (projectId: string, actionId: string) => {
    try {
      const { state } = await api.stopAction(projectId, actionId);
      setProcesses((prev) => ({ ...prev, [state.key]: state }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : '중지 실패');
    }
  };

  const handleDockerOp = async (containerId: string, op: 'start' | 'stop' | 'restart') => {
    setDockerBusyId(containerId);
    try {
      const res = await api.dockerAction(containerId, op);
      applySnapshot(res.snapshot);
      showToast(`Docker 컨테이너 ${op} 완료`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : `Docker ${op} 실패`);
    } finally {
      setDockerBusyId(null);
    }
  };

  const handleCheckHealth = async (urls: string[]) => {
    try {
      const res = await api.checkHealth(urls);
      if (res.results) {
        setHealth((prev) => {
          const next = { ...prev };
          for (const item of res.results!) next[item.url] = item;
          return next;
        });
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '헬스체크 실패');
    }
  };

  const handleLoadLogs = useCallback(async (projectId: string, actionId: string) => {
    const key = `${projectId}::${actionId}`;
    try {
      const res = await api.getLogs(projectId, actionId);
      setLogsByKey((prev) => ({ ...prev, [key]: res.logs }));
    } catch {
      // Ignore missing log history.
    }
  }, []);

  const runningProjectIds = useMemo(() => {
    const set = new Set<string>();
    for (const p of Object.values(processes)) {
      if (p.status === 'running' || p.status === 'starting') set.add(p.projectId);
    }
    for (const proj of projects) {
      if (proj.dockerContainers?.some((c) => c.state === 'running')) set.add(proj.id);
    }
    return set;
  }, [processes, projects]);

  const filteredProjects = useMemo(() => {
    const q = query.trim().toLowerCase();
    return projects.filter((p) => {
      if (filter === 'local' && p.source === 'docker') return false;
      if (filter === 'docker' && p.source !== 'docker') return false;
      if (filter === 'running' && !runningProjectIds.has(p.id)) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.path.toLowerCase().includes(q) ||
        p.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [projects, filter, query, runningProjectIds]);

  const networkErrorCount = useMemo(() => {
    const endpointFails = Object.values(health).filter((h) => !h.ok).length;
    const httpFails = httpEvents.filter((e) => e.status >= 400).length;
    return endpointFails + httpFails;
  }, [health, httpEvents]);

  const inspectedProject = inspector
    ? projects.find((p) => p.id === inspector.projectId) ?? null
    : null;

  if (authed === null) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-400">
        Project Hub 연결 확인 중...
      </div>
    );
  }

  if (!authed) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 p-4">
        <div className="w-full max-w-sm rounded-2xl border border-slate-800 bg-slate-900/70 p-6 shadow-2xl">
            <div className="flex items-center gap-2.5 theme-heading text-white">
              <div className="rounded-xl bg-sky-500/15 p-2 text-sky-400 border border-sky-500/30">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-lg font-bold">Project Hub 잠금 해제</h1>
                <p className="text-xs text-slate-400">서버 실행 터미널에 표시된 액세스 토큰을 입력하세요.</p>
              </div>
            </div>

          <form onSubmit={handleLogin} className="mt-5 space-y-3">
            <div className="relative">
              <KeyRound className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
              <input
                type="password"
                required
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="액세스 토큰 입력"
                className="theme-input w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pl-9 pr-3 font-mono text-sm text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
            </div>
            {authError && (
              <p className="rounded-lg border border-rose-500/30 bg-rose-950/40 px-3 py-2 text-xs text-rose-300">
                {authError}
              </p>
            )}
            <button
              type="submit"
              className="w-full rounded-xl bg-sky-600 py-2.5 text-sm font-semibold text-white hover:bg-sky-500 cursor-pointer"
            >
              인증하고 대시보드 열기
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Top Navbar */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-500/15 border border-sky-500/30 text-sky-400">
              <Layers className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="theme-heading text-base font-bold tracking-tight text-white">Project Hub</h1>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium border ${
                    sseConnected
                      ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                      : 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                  }`}
                >
                  {sseConnected ? <Wifi className="h-2.5 w-2.5" /> : <WifiOff className="h-2.5 w-2.5" />}
                  {sseConnected ? '실시간 연결' : '재연결 중'}
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                로컬 · 외부 경로 · Docker 프로젝트 통합 실행 & 네트워크 모니터
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAddModal(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3 py-2 text-xs font-semibold text-white hover:bg-sky-500 cursor-pointer"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              경로 추가
            </button>
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              새로고침
            </button>
            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 cursor-pointer"
              title={theme === 'dark' ? '라이트 테마로 전환' : '다크 테마로 전환'}
              aria-label="테마 변경"
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5 text-amber-400" /> : <Moon className="h-3.5 w-3.5 text-sky-500" />}
              {theme === 'dark' ? '라이트' : '다크'}
            </button>
            <button
              type="button"
              onClick={async () => {
                await api.logout();
                setAuthed(false);
              }}
              className="rounded-xl border border-slate-800 bg-slate-900 p-2 text-slate-400 hover:text-white cursor-pointer"
              title="잠그기 (로그아웃)"
              aria-label="잠그기"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        {/* Summary & Filters */}
        <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'all', label: `전체 (${projects.length})` },
                {
                  id: 'local',
                  label: `로컬 (${projects.filter((p) => p.source !== 'docker').length})`,
                },
                {
                  id: 'docker',
                  label: `Docker (${projects.filter((p) => p.source === 'docker').length})`,
                },
                { id: 'running', label: `실행 중 (${runningProjectIds.size})` },
              ] as { id: FilterTab; label: string }[]
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setFilter(t.id)}
                className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                  filter === t.id
                    ? 'border-sky-500/40 bg-sky-500/15 text-sky-300'
                    : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200'
                }`}
              >
                {t.label}
              </button>
            ))}

            {networkErrorCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300">
                <Activity className="h-3.5 w-3.5" />
                네트워크 이슈 {networkErrorCount}건
              </span>
            )}
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="프로젝트 이름, 경로, 태그 검색..."
              className="theme-input w-full rounded-xl border border-slate-800 bg-slate-900/80 py-2 pl-9 pr-3 text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
            />
          </div>
        </div>

        {/* Docker Status Notice when Docker tab is selected or offline */}
        {!dockerStatus.available && (filter === 'docker' || filter === 'all') && (
          <div className="mb-5 flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-2.5 text-xs text-slate-400">
            <div className="flex items-center gap-2">
              <Box className="h-4 w-4 text-cyan-400/70" />
              <span>
                <strong className="text-slate-300">Docker 연동 안내:</strong>{' '}
                {dockerStatus.message || 'Docker Desktop이 실행되면 컨테이너 프로젝트가 자동으로 표시됩니다.'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleRefresh()}
              className="shrink-0 text-sky-400 hover:underline cursor-pointer"
            >
              다시 확인
            </button>
          </div>
        )}

        {/* Project Cards Grid */}
        {filteredProjects.length > 0 ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {filteredProjects.map((project) => (
              <ProjectCardItem
                key={project.id}
                project={project}
                processes={processes}
                health={health}
                recentErrors={httpEvents.filter((e) => e.projectId === project.id && e.status >= 400)}
                dockerBusyId={dockerBusyId}
                onRunAction={(pid, aid) => void handleRunAction(pid, aid)}
                onStopAction={(pid, aid) => void handleStopAction(pid, aid)}
                onDockerOp={(cid, op) => void handleDockerOp(cid, op)}
                onCheckHealth={(urls) => void handleCheckHealth(urls)}
                onSaveDescription={async (projectId, actionId, description) => {
                  const snap = await api.updateOverride(projectId, {
                    scriptDescriptions: { [actionId]: description },
                  });
                  applySnapshot(snap);
                  showToast(description.trim() ? '버튼 설명이 저장되었습니다.' : '버튼 설명이 삭제되었습니다.');
                }}
                onInspect={(proj, tab = 'logs', actionId, dockerContainerId) =>
                  setInspector({ projectId: proj.id, tab, actionId, dockerContainerId })
                }
              />
            ))}
          </div>
        ) : (
          <div className="rounded-2xl border border-dashed border-slate-800 py-16 text-center text-sm text-slate-500">
            표시할 프로젝트가 없습니다. 필터를 변경하거나 [+ 경로 추가]로 프로젝트를 등록해 보세요.
          </div>
        )}
      </main>

      {showAddModal && (
        <AddPathModal
          onClose={() => setShowAddModal(false)}
          onAdd={async (path, displayName) => {
            const snap = await api.addPath(path, displayName);
            applySnapshot(snap);
            showToast('외부 프로젝트 경로가 등록되었습니다.');
          }}
        />
      )}

      {inspectedProject && inspector && (
        <InspectorDrawer
          project={inspectedProject}
          initialTab={inspector.tab}
          initialActionId={inspector.actionId}
          initialDockerContainerId={inspector.dockerContainerId}
          processes={processes}
          logsByKey={logsByKey}
          health={health}
          httpEvents={httpEvents}
          onClose={() => setInspector(null)}
          onRunAction={(pid, aid) => void handleRunAction(pid, aid)}
          onStopAction={(pid, aid) => void handleStopAction(pid, aid)}
          onCheckHealth={(urls) => void handleCheckHealth(urls)}
          onUpdateProject={async (projectId, payload) => {
            const snap = await api.updateOverride(projectId, payload);
            applySnapshot(snap);
            showToast('설정이 저장되었습니다.');
          }}
          onRemoveExternalPath={async (path) => {
            const snap = await api.removePath(path);
            applySnapshot(snap);
            showToast('외부 경로 등록이 해제되었습니다.');
          }}
          onLoadLogs={(pid, aid) => void handleLoadLogs(pid, aid)}
        />
      )}

      {toast && (
        <div className="fixed bottom-5 right-5 z-50 rounded-xl border border-slate-700 bg-slate-900/95 px-4 py-2.5 text-xs font-medium text-slate-100 shadow-xl">
          {toast}
        </div>
      )}
    </div>
  );
}
