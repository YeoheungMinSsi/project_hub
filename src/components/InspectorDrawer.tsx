import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ExternalLink,
  Play,
  Plus,
  RefreshCw,
  Settings,
  Square,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  EndpointHealth,
  HttpLogEvent,
  LogEntry,
  ProcessState,
  ProjectCard,
} from '../../shared/types';
import { api } from '../api';
import { healthBadgeStyle } from './ProjectCardItem';

interface Props {
  project: ProjectCard;
  initialTab: 'logs' | 'network' | 'settings';
  initialActionId?: string;
  initialDockerContainerId?: string;
  processes: Record<string, ProcessState>;
  logsByKey: Record<string, LogEntry[]>;
  health: Record<string, EndpointHealth>;
  httpEvents: HttpLogEvent[];
  onClose: () => void;
  onRunAction: (projectId: string, actionId: string) => void;
  onStopAction: (projectId: string, actionId: string) => void;
  onCheckHealth: (urls: string[]) => void;
  onUpdateProject: (
    projectId: string,
    payload: {
      displayName?: string;
      scriptLabels?: Record<string, string>;
      scriptDescriptions?: Record<string, string>;
      endpoints?: string[];
    },
  ) => Promise<void>;
  onRemoveExternalPath: (path: string) => Promise<void>;
  onLoadLogs: (projectId: string, actionId: string) => void;
}

export function InspectorDrawer({
  project,
  initialTab,
  initialActionId,
  initialDockerContainerId,
  processes,
  logsByKey,
  health,
  httpEvents,
  onClose,
  onRunAction,
  onStopAction,
  onCheckHealth,
  onUpdateProject,
  onRemoveExternalPath,
  onLoadLogs,
}: Props) {
  const [tab, setTab] = useState<'logs' | 'network' | 'settings'>(initialTab);
  const [selectedActionId, setSelectedActionId] = useState<string>(
    initialActionId || project.actions[0]?.id || '',
  );
  const [selectedContainerId, setSelectedContainerId] = useState<string>(
    initialDockerContainerId || project.dockerContainers?.[0]?.id || '',
  );
  const [dockerLogLines, setDockerLogLines] = useState<string[]>([]);
  const [dockerLogError, setDockerLogError] = useState<string | null>(null);
  const [newUrl, setNewUrl] = useState('http://127.0.0.1:3000');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [onlyHttpErrors, setOnlyHttpErrors] = useState(false);

  // Settings form state
  const [displayName, setDisplayName] = useState(project.name);
  const [scriptLabels, setScriptLabels] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const a of project.actions) map[a.id] = a.label;
    return map;
  });
  const [scriptDescriptions, setScriptDescriptions] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const a of project.actions) map[a.id] = a.description ?? '';
    return map;
  });
  const [savingSettings, setSavingSettings] = useState(false);

  const logEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, project.id]);

  useEffect(() => {
    if (initialActionId) setSelectedActionId(initialActionId);
    else if (project.actions[0]) setSelectedActionId(project.actions[0].id);
  }, [initialActionId, project.id]);

  useEffect(() => {
    if (initialDockerContainerId) setSelectedContainerId(initialDockerContainerId);
    else if (project.dockerContainers?.[0]) setSelectedContainerId(project.dockerContainers[0].id);
  }, [initialDockerContainerId, project.id]);

  useEffect(() => {
    if (project.source !== 'docker' && selectedActionId) {
      onLoadLogs(project.id, selectedActionId);
    }
  }, [project.id, project.source, selectedActionId]);

  const loadDockerLogs = async (cid: string) => {
    if (!cid) return;
    setDockerLogError(null);
    try {
      const res = await api.getDockerLogs(cid);
      setDockerLogLines(res.lines);
    } catch (err) {
      setDockerLogError(err instanceof Error ? err.message : 'Docker 로그 조회 실패');
    }
  };

  useEffect(() => {
    if (project.source === 'docker' && selectedContainerId && tab === 'logs') {
      void loadDockerLogs(selectedContainerId);
    }
  }, [project.source, selectedContainerId, tab]);

  const processKey = `${project.id}::${selectedActionId}`;
  const activeProcess = processes[processKey];
  const logs = logsByKey[processKey] ?? [];

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs.length, dockerLogLines.length]);

  const projectUrls = Array.from(
    new Set([
      ...project.endpoints,
      ...project.actions.flatMap((a) => processes[`${project.id}::${a.id}`]?.detectedUrls ?? []),
    ]),
  );

  const projectHttpEvents = httpEvents.filter(
    (e) => e.projectId === project.id && (!onlyHttpErrors || e.status >= 400),
  );

  const handleAddEndpoint = async (e: React.FormEvent) => {
    e.preventDefault();
    setUrlError(null);
    const cleaned = newUrl.trim();
    if (!cleaned) return;
    try {
      const next = Array.from(new Set([...project.endpoints, cleaned]));
      await onUpdateProject(project.id, { endpoints: next });
      onCheckHealth([cleaned]);
      setNewUrl('http://127.0.0.1:');
    } catch (err) {
      setUrlError(err instanceof Error ? err.message : 'URL 추가 실패');
    }
  };

  const handleDeleteEndpoint = async (target: string) => {
    const next = project.endpoints.filter((u) => u !== target);
    await onUpdateProject(project.id, { endpoints: next });
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      await onUpdateProject(project.id, {
        displayName: displayName.trim(),
        scriptLabels,
        scriptDescriptions,
      });
    } finally {
      setSavingSettings(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs">
      <div className="flex h-full w-full max-w-2xl flex-col border-l border-slate-800 bg-slate-950 shadow-2xl">
        {/* Drawer Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="min-w-0">
            <h3 className="theme-heading truncate text-base font-semibold text-white">{project.name}</h3>
            <p className="truncate font-mono text-xs text-slate-400">{project.path}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-800 p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
            aria-label="닫기"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-slate-800 px-5">
          {[
            { id: 'logs' as const, label: '실시간 로그 & 진행률', icon: Terminal },
            { id: 'network' as const, label: '네트워크 (200/404/500)', icon: Activity },
            ...(project.source !== 'docker'
              ? [{ id: 'settings' as const, label: '버튼 이름 & 설정', icon: Settings }]
              : []),
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-3 text-xs font-medium transition cursor-pointer ${
                  active
                    ? 'border-sky-400 text-sky-300'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {tab === 'logs' && (
            <div className="flex h-full flex-col gap-3">
              {project.source === 'docker' && project.dockerContainers ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-1.5">
                      {project.dockerContainers.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => setSelectedContainerId(c.id)}
                          className={`rounded-lg border px-2.5 py-1 text-xs cursor-pointer ${
                            selectedContainerId === c.id
                              ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300'
                              : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {c.name} ({c.state})
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadDockerLogs(selectedContainerId)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700 cursor-pointer"
                    >
                      <RefreshCw className="h-3 w-3" />
                      새로고침
                    </button>
                  </div>
                  {dockerLogError && (
                    <div className="rounded-lg border border-rose-500/30 bg-rose-950/50 p-3 text-xs text-rose-300">
                      {dockerLogError}
                    </div>
                  )}
                  <div className="theme-terminal flex-1 overflow-y-auto rounded-xl border border-slate-800 bg-black/70 p-3 font-mono text-xs leading-relaxed text-slate-300">
                    {dockerLogLines.length > 0 ? (
                      dockerLogLines.map((line, i) => (
                        <div key={i} className="whitespace-pre-wrap break-all py-0.5">
                          {line}
                        </div>
                      ))
                    ) : (
                      <p className="text-slate-500">표시할 Docker 컨테이너 로그가 없습니다.</p>
                    )}
                    <div ref={logEndRef} />
                  </div>
                </>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-1.5">
                      {project.actions.map((a) => (
                        <button
                          key={a.id}
                          type="button"
                          onClick={() => setSelectedActionId(a.id)}
                          className={`rounded-lg border px-2.5 py-1 text-xs cursor-pointer ${
                            selectedActionId === a.id
                              ? 'border-sky-500/40 bg-sky-500/15 text-sky-300'
                              : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {a.label}
                        </button>
                      ))}
                    </div>

                    {selectedActionId && (
                      <div className="flex items-center gap-1.5">
                        {activeProcess?.status === 'running' || activeProcess?.status === 'starting' ? (
                          <button
                            type="button"
                            onClick={() => onStopAction(project.id, selectedActionId)}
                            className="inline-flex items-center gap-1 rounded-lg bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-300 border border-rose-500/30 hover:bg-rose-500/25 cursor-pointer"
                          >
                            <Square className="h-3 w-3 fill-current" />
                            중지
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onRunAction(project.id, selectedActionId)}
                            className="inline-flex items-center gap-1 rounded-lg bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-300 border border-sky-500/30 hover:bg-sky-500/25 cursor-pointer"
                          >
                            <Play className="h-3 w-3 fill-current" />
                            실행
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {activeProcess?.progress && (
                    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-3">
                      <div className="mb-1.5 flex items-center justify-between text-xs">
                        <span className="text-slate-300">작업 진행률 ({activeProcess.progress.label})</span>
                        <span className="font-mono text-sky-300">{activeProcess.progress.percent}%</span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                        <div
                          className="h-full rounded-full bg-sky-400 transition-all duration-300"
                          style={{ width: `${activeProcess.progress.percent}%` }}
                        />
                      </div>
                    </div>
                  )}

                  <div className="theme-terminal flex-1 overflow-y-auto rounded-xl border border-slate-800 bg-black/70 p-3 font-mono text-xs leading-relaxed">
                    {logs.length > 0 ? (
                      logs.map((l) => (
                        <div
                          key={l.id}
                          className={`whitespace-pre-wrap break-all py-0.5 ${
                            l.stream === 'stderr'
                              ? 'text-rose-300'
                              : l.stream === 'system'
                                ? 'text-sky-300'
                                : 'text-slate-200'
                          }`}
                        >
                          <span className="mr-2 select-none text-slate-600">
                            {new Date(l.ts).toLocaleTimeString('ko-KR', { hour12: false })}
                          </span>
                          {l.text}
                        </div>
                      ))
                    ) : (
                      <p className="text-slate-500">
                        아직 실행 로그가 없습니다. 상단의 [실행] 버튼을 눌러 시작하세요.
                      </p>
                    )}
                    <div ref={logEndRef} />
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'network' && (
            <div className="space-y-5">
              {/* Endpoint Checker */}
              <section>
                <div className="mb-2 flex items-center justify-between">
                  <h4 className="text-sm font-semibold text-slate-200">엔드포인트 헬스체크 (로컬 전용)</h4>
                  {projectUrls.length > 0 && (
                    <button
                      type="button"
                      onClick={() => onCheckHealth(projectUrls)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700 cursor-pointer"
                    >
                      <RefreshCw className="h-3 w-3" />
                      전체 다시 체크
                    </button>
                  )}
                </div>

                {project.source !== 'docker' && (
                  <form onSubmit={handleAddEndpoint} className="mb-3 flex gap-2">
                    <input
                      type="url"
                      value={newUrl}
                      onChange={(e) => setNewUrl(e.target.value)}
                      placeholder="http://127.0.0.1:8080/health"
                      className="theme-input flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      URL 추가
                    </button>
                  </form>
                )}
                {urlError && <p className="mb-2 text-xs text-rose-400">{urlError}</p>}

                <div className="space-y-2">
                  {projectUrls.length > 0 ? (
                    projectUrls.map((url) => {
                      const h = health[url];
                      const isConfigured = project.endpoints.includes(url);
                      return (
                        <div
                          key={url}
                          className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/70 p-3"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span
                                className={`rounded-md border px-2 py-0.5 font-mono text-xs font-semibold ${healthBadgeStyle(h)}`}
                              >
                                {h ? (h.status !== null ? `${h.status} ${h.statusText}` : h.statusText) : '대기'}
                              </span>
                              <a
                                href={url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 truncate font-mono text-xs text-slate-200 hover:text-sky-300"
                              >
                                {url}
                                <ExternalLink className="h-3 w-3 shrink-0 opacity-60" />
                              </a>
                            </div>
                            {h?.error && <p className="mt-1 text-xs text-rose-400">{h.error}</p>}
                            {h && h.status !== null && (
                              <p className="mt-1 text-[11px] text-slate-500">
                                응답 시간: {h.latencyMs}ms · 마지막 체크:{' '}
                                {new Date(h.checkedAt).toLocaleTimeString('ko-KR', { hour12: false })}
                              </p>
                            )}
                          </div>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => onCheckHealth([url])}
                              className="rounded-lg border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:text-white cursor-pointer"
                              title="지금 체크"
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                            </button>
                            {isConfigured && project.source !== 'docker' && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteEndpoint(url)}
                                className="rounded-lg border border-slate-700 bg-slate-800 p-1.5 text-slate-400 hover:text-rose-400 cursor-pointer"
                                title="삭제"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })
                  ) : (
                    <p className="rounded-xl border border-dashed border-slate-800 p-4 text-center text-xs text-slate-500">
                      등록되거나 감지된 로컬 엔드포인트가 없습니다. 위에서 URL을 추가해 200/404/500 상태를 확인해 보세요.
                    </p>
                  )}
                </div>
              </section>

              {/* Console-sniffer HTTP Log Events */}
              <section>
                <div className="mb-2 flex items-center justify-between">
                  <h4 className="text-sm font-semibold text-slate-200">실시간 서버 HTTP 요청 감지 로그</h4>
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-400 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={onlyHttpErrors}
                      onChange={(e) => setOnlyHttpErrors(e.target.checked)}
                      className="rounded border-slate-700 bg-slate-900 text-sky-500"
                    />
                    4xx/5xx 에러만 보기
                  </label>
                </div>

                <div className="space-y-1.5">
                  {projectHttpEvents.length > 0 ? (
                    projectHttpEvents.map((ev) => {
                      const badgeCls =
                        ev.status >= 500
                          ? 'bg-rose-500/20 text-rose-300 border-rose-500/30'
                          : ev.status >= 400
                            ? 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                            : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30';
                      return (
                        <div
                          key={ev.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-900/60 px-3 py-2 font-mono text-xs"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span className={`rounded border px-1.5 py-0.5 text-[11px] font-bold ${badgeCls}`}>
                              {ev.status}
                            </span>
                            <span className="font-semibold text-sky-300">{ev.method}</span>
                            <span className="truncate text-slate-200">{ev.path}</span>
                          </div>
                          <div className="shrink-0 text-[11px] text-slate-500">
                            {ev.durationMs !== undefined ? `${ev.durationMs}ms · ` : ''}
                            {new Date(ev.ts).toLocaleTimeString('ko-KR', { hour12: false })}
                          </div>
                        </div>
                      );
                    })
                  ) : (
                    <p className="rounded-xl border border-dashed border-slate-800 p-4 text-center text-xs text-slate-500">
                      감지된 HTTP 요청 로그가 아직 없습니다. API/웹 서버가 실행 중일 때 200·404·500 로그가 자동으로 수집됩니다.
                    </p>
                  )}
                </div>
              </section>
            </div>
          )}

          {tab === 'settings' && project.source !== 'docker' && (
            <form onSubmit={handleSaveSettings} className="space-y-5">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">프로젝트 표시 이름</label>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="theme-input w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
                />
              </div>

              {project.actions.length > 0 && (
                <div>
                  <label className="mb-2 block text-xs font-medium text-slate-300">
                    실행 버튼 이름 및 설명 커스터마이징 (예: dev:api → API 실행)
                  </label>
                  <div className="space-y-3">
                    {project.actions.map((a) => (
                      <div key={a.id} className="space-y-1.5 rounded-xl border border-slate-800/80 bg-slate-900/50 p-2.5">
                        <div className="flex items-center gap-2">
                          <code className="w-36 shrink-0 truncate rounded bg-slate-900 px-2 py-1.5 font-mono text-xs text-slate-400">
                            {a.name}
                          </code>
                          <input
                            type="text"
                            value={scriptLabels[a.id] ?? a.label}
                            onChange={(e) =>
                              setScriptLabels((prev) => ({ ...prev, [a.id]: e.target.value }))
                            }
                            placeholder="버튼 이름"
                            className="theme-input flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white focus:border-sky-500 focus:outline-none"
                          />
                        </div>
                        <input
                          type="text"
                          maxLength={200}
                          value={scriptDescriptions[a.id] ?? a.description ?? ''}
                          onChange={(e) =>
                            setScriptDescriptions((prev) => ({ ...prev, [a.id]: e.target.value }))
                          }
                          placeholder="버튼 설명 (예: 백엔드 API 서버를 8080 포트로 실행)"
                          className="theme-input w-full rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between pt-2">
                {project.source === 'manual' ? (
                  <button
                    type="button"
                    onClick={async () => {
                      await onRemoveExternalPath(project.path);
                      onClose();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    외부 등록 경로 해제
                  </button>
                ) : (
                  <span />
                )}

                <button
                  type="submit"
                  disabled={savingSettings}
                  className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50 cursor-pointer"
                >
                  {savingSettings ? '저장 중...' : '변경 사항 저장'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
