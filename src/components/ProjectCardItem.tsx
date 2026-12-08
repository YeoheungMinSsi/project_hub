import { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Box,
  Check,
  CheckCircle2,
  ExternalLink,
  FolderGit2,
  GitBranch,
  Loader2,
  Pencil,
  Play,
  RefreshCw,
  RotateCw,
  Square,
  Terminal,
  X,
  XCircle,
} from 'lucide-react';
import type {
  EndpointHealth,
  HttpLogEvent,
  ProcessState,
  ProjectAction,
  ProjectCard,
} from '../../shared/types';

interface Props {
  project: ProjectCard;
  processes: Record<string, ProcessState>;
  health: Record<string, EndpointHealth>;
  recentErrors: HttpLogEvent[];
  dockerBusyId: string | null;
  onRunAction: (projectId: string, actionId: string) => void;
  onStopAction: (projectId: string, actionId: string) => void;
  onDockerOp: (containerId: string, op: 'start' | 'stop' | 'restart') => void;
  onCheckHealth: (urls: string[]) => void;
  onSaveDescription: (projectId: string, actionId: string, description: string) => Promise<void>;
  onInspect: (project: ProjectCard, tab?: 'logs' | 'network' | 'settings', actionId?: string, dockerContainerId?: string) => void;
}

function statusPillMeta(status: ProcessState['status'] | undefined) {
  switch (status) {
    case 'running':
      return { text: '동작 중', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30', dot: 'bg-emerald-400 animate-pulse' };
    case 'starting':
      return { text: '시작 중', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30', dot: 'bg-amber-400 animate-pulse' };
    case 'succeeded':
      return { text: '성공', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30', dot: 'bg-sky-400' };
    case 'failed':
      return { text: '실패', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30', dot: 'bg-rose-400' };
    case 'stopped':
      return { text: '중지됨', cls: 'bg-slate-700/60 text-slate-300 border-slate-600/50', dot: 'bg-slate-400' };
    default:
      return { text: '대기', cls: 'bg-slate-800/80 text-slate-400 border-slate-700/70', dot: 'bg-slate-500' };
  }
}

export function healthBadgeStyle(h: EndpointHealth | undefined) {
  if (!h) return 'bg-slate-800/80 text-slate-400 border-slate-700/60';
  if (h.status !== null && h.status >= 200 && h.status < 300) {
    return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
  }
  if (h.status !== null && h.status >= 300 && h.status < 400) {
    return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
  }
  if (h.status !== null && h.status >= 400 && h.status < 500) {
    return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  }
  return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
}

function formatDuration(startedAt?: number, endedAt?: number): string {
  if (!startedAt) return '';
  const sec = Math.max(0, Math.floor(((endedAt ?? Date.now()) - startedAt) / 1000));
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

export function ProjectCardItem({
  project,
  processes,
  health,
  recentErrors,
  dockerBusyId,
  onRunAction,
  onStopAction,
  onDockerOp,
  onCheckHealth,
  onSaveDescription,
  onInspect,
}: Props) {
  const [editingActionId, setEditingActionId] = useState<string | null>(null);
  const [draftDesc, setDraftDesc] = useState('');
  const [savingDesc, setSavingDesc] = useState(false);

  const projectProcesses = project.actions.map((a) => processes[`${project.id}::${a.id}`]).filter(Boolean);
  const runningCount =
    project.source === 'docker'
      ? (project.dockerContainers?.filter((c) => c.state === 'running').length ?? 0)
      : projectProcesses.filter((p) => p.status === 'running' || p.status === 'starting').length;
  const failedCount = projectProcesses.filter((p) => p.status === 'failed').length;

  const detectedUrls = Array.from(
    new Set([
      ...project.endpoints,
      ...projectProcesses.flatMap((p) => p.detectedUrls),
    ]),
  );

  const renderLocalAction = (action: ProjectAction) => {
    const key = `${project.id}::${action.id}`;
    const state = processes[key];
    const isActive = state?.status === 'running' || state?.status === 'starting';
    const meta = statusPillMeta(state?.status);
    const showProgress =
      state &&
      (state.progress !== undefined ||
        (action.kind === 'task' && (state.status === 'starting' || state.status === 'running')));

    return (
      <div
        key={action.id}
        className="rounded-xl border border-slate-800/90 bg-slate-900/70 p-2.5 transition hover:border-slate-700"
      >
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onInspect(project, 'logs', action.id)}
            className="min-w-0 flex-1 text-left group"
            title={action.commandPreview}
          >
            <div className="flex items-center gap-1.5">
              <span className={`h-2 w-2 shrink-0 rounded-full ${meta.dot}`} />
              <span className="truncate text-sm font-medium text-slate-100 group-hover:text-sky-300">
                {action.label}
              </span>
              <span className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${meta.cls}`}>
                {meta.text}
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-2 text-[11px] text-slate-400">
              <code className="truncate font-mono text-slate-500">{action.commandPreview}</code>
              {state?.startedAt && (
                <span className="shrink-0 text-slate-500">{formatDuration(state.startedAt, state.endedAt)}</span>
              )}
            </div>
            {action.description && editingActionId !== action.id && (
              <p className="mt-1 line-clamp-2 text-[11px] text-slate-400">{action.description}</p>
            )}
          </button>

          <div className="flex shrink-0 items-center gap-1">
            {isActive ? (
              <button
                type="button"
                onClick={() => onStopAction(project.id, action.id)}
                className="inline-flex items-center gap-1 rounded-lg bg-rose-500/15 px-2.5 py-1.5 text-xs font-medium text-rose-300 border border-rose-500/30 hover:bg-rose-500/25 cursor-pointer"
                aria-label={`${action.label} 중지`}
              >
                <Square className="h-3 w-3 fill-current" />
                중지
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onRunAction(project.id, action.id)}
                className="inline-flex items-center gap-1 rounded-lg bg-sky-500/15 px-2.5 py-1.5 text-xs font-medium text-sky-300 border border-sky-500/30 hover:bg-sky-500/25 cursor-pointer"
                aria-label={`${action.label} 실행`}
              >
                <Play className="h-3 w-3 fill-current" />
                실행
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (editingActionId === action.id) {
                  setEditingActionId(null);
                } else {
                  setEditingActionId(action.id);
                  setDraftDesc(action.description ?? '');
                }
              }}
              className="rounded-lg border border-slate-700/70 bg-slate-800/70 p-1.5 text-slate-400 hover:text-slate-100 hover:border-slate-600 cursor-pointer"
              title={action.description ? '설명 수정' : '설명 추가'}
              aria-label={`${action.label} 설명 ${action.description ? '수정' : '추가'}`}
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onInspect(project, 'logs', action.id)}
              className="rounded-lg border border-slate-700/70 bg-slate-800/70 p-1.5 text-slate-400 hover:text-slate-100 hover:border-slate-600 cursor-pointer"
              title="실시간 로그 보기"
              aria-label={`${action.label} 로그 보기`}
            >
              <Terminal className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {editingActionId === action.id && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setSavingDesc(true);
              try {
                await onSaveDescription(project.id, action.id, draftDesc);
                setEditingActionId(null);
              } finally {
                setSavingDesc(false);
              }
            }}
            className="mt-2 flex items-center gap-1.5"
          >
            <input
              type="text"
              autoFocus
              maxLength={200}
              value={draftDesc}
              onChange={(e) => setDraftDesc(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setEditingActionId(null);
              }}
              placeholder="이 버튼의 실행 설명을 입력하세요 (비우면 삭제)"
              className="theme-input flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={savingDesc}
              className="inline-flex items-center rounded-lg bg-sky-600 p-1.5 text-white hover:bg-sky-500 disabled:opacity-50 cursor-pointer"
              title="저장"
              aria-label="설명 저장"
            >
              <Check className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setEditingActionId(null)}
              className="inline-flex items-center rounded-lg border border-slate-700 bg-slate-800 p-1.5 text-slate-400 hover:text-white cursor-pointer"
              title="취소"
              aria-label="설명 편집 취소"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </form>
        )}

        {showProgress && (
          <div className="mt-2">
            <div className="mb-1 flex items-center justify-between text-[11px]">
              <span className="text-slate-400">
                {state.progress ? `진행률 ${state.progress.label}` : '작업 수행 중...'}
              </span>
              {state.progress && (
                <span className="font-mono text-sky-300">{state.progress.percent}%</span>
              )}
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              {state.progress ? (
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    state.status === 'failed'
                      ? 'bg-rose-500'
                      : state.status === 'succeeded'
                        ? 'bg-emerald-500'
                        : 'bg-sky-400'
                  }`}
                  style={{ width: `${state.progress.percent}%` }}
                />
              ) : (
                <div className="h-full w-1/3 rounded-full bg-sky-400 animate-indeterminate" />
              )}
            </div>
          </div>
        )}

        {state?.status === 'failed' && state.lastError && (
          <div className="mt-2 flex items-start gap-1.5 rounded-lg bg-rose-950/50 border border-rose-500/20 px-2 py-1.5 text-[11px] text-rose-300">
            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="line-clamp-2 font-mono">{state.lastError}</span>
          </div>
        )}
      </div>
    );
  };

  return (
    <article className="flex flex-col rounded-2xl border border-slate-800 bg-slate-900/50 p-4 shadow-lg shadow-black/20 transition hover:border-slate-700/90">
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            {project.source === 'docker' ? (
              <Box className="h-4 w-4 shrink-0 text-cyan-400" />
            ) : (
              <FolderGit2 className="h-4 w-4 shrink-0 text-sky-400" />
            )}
            <h2 className="truncate text-base font-semibold text-slate-100">{project.name}</h2>
            {runningCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300 border border-emerald-500/30">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                {runningCount} 실행 중
              </span>
            )}
            {failedCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-300 border border-rose-500/30">
                오류 {failedCount}
              </span>
            )}
          </div>

          <p className="mt-1 truncate font-mono text-[11px] text-slate-500" title={project.path}>
            {project.path}
          </p>

          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {project.source === 'manual' && (
              <span className="rounded-md bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-medium text-violet-300 border border-violet-500/25">
                외부 등록
              </span>
            )}
            {project.tags.map((tag) => (
              <span
                key={tag}
                className="rounded-md bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-300 border border-slate-700/70"
              >
                {tag}
              </span>
            ))}
            {project.gitBranch && (
              <span className="inline-flex items-center gap-1 rounded-md bg-slate-800/70 px-1.5 py-0.5 text-[10px] text-slate-400 border border-slate-700/50">
                <GitBranch className="h-2.5 w-2.5" />
                {project.gitBranch}
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={() => onInspect(project, 'network')}
          className="shrink-0 rounded-lg border border-slate-700/80 bg-slate-800/70 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer"
        >
          상세
        </button>
      </div>

      {/* Actions / Docker Containers */}
      <div className="mt-3.5 flex-1 space-y-2">
        {project.source === 'docker' && project.dockerContainers ? (
          project.dockerContainers.map((c) => {
            const running = c.state === 'running';
            const busy = dockerBusyId === c.id;
            return (
              <div
                key={c.id}
                className="rounded-xl border border-slate-800/90 bg-slate-900/70 p-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          running ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'
                        }`}
                      />
                      <span className="truncate text-sm font-medium text-slate-100">{c.name}</span>
                      <span
                        className={`rounded-md border px-1.5 py-0.5 text-[10px] ${
                          running
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                            : 'bg-slate-800 text-slate-400 border-slate-700'
                        }`}
                      >
                        {c.state}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate font-mono text-[11px] text-slate-500">
                      {c.image} · {c.status}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {running ? (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onDockerOp(c.id, 'restart')}
                          className="rounded-lg border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:text-white disabled:opacity-50 cursor-pointer"
                          title="재시작"
                        >
                          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCw className="h-3.5 w-3.5" />}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onDockerOp(c.id, 'stop')}
                          className="inline-flex items-center gap-1 rounded-lg bg-rose-500/15 px-2 py-1.5 text-xs font-medium text-rose-300 border border-rose-500/30 hover:bg-rose-500/25 disabled:opacity-50 cursor-pointer"
                        >
                          <Square className="h-3 w-3 fill-current" />
                          중지
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onDockerOp(c.id, 'start')}
                        className="inline-flex items-center gap-1 rounded-lg bg-cyan-500/15 px-2.5 py-1.5 text-xs font-medium text-cyan-300 border border-cyan-500/30 hover:bg-cyan-500/25 disabled:opacity-50 cursor-pointer"
                      >
                        {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3 fill-current" />}
                        시작
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onInspect(project, 'logs', undefined, c.id)}
                      className="rounded-lg border border-slate-700/70 bg-slate-800/70 p-1.5 text-slate-400 hover:text-slate-100 cursor-pointer"
                      title="컨테이너 로그"
                    >
                      <Terminal className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        ) : project.actions.length > 0 ? (
          project.actions.map(renderLocalAction)
        ) : (
          <div className="rounded-xl border border-dashed border-slate-800 px-3 py-4 text-center text-xs text-slate-500">
            실행 가능한 package.json / compose 스크립트가 감지되지 않았습니다.
          </div>
        )}
      </div>

      {/* Network Health Footer */}
      <div className="mt-3.5 border-t border-slate-800/80 pt-3">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-400">
            <Activity className="h-3.5 w-3.5 text-sky-400" />
            네트워크 상태
          </span>
          <div className="flex items-center gap-1.5">
            {recentErrors.length > 0 && (
              <button
                type="button"
                onClick={() => onInspect(project, 'network')}
                className="inline-flex items-center gap-1 rounded-md bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-300 border border-rose-500/30 hover:bg-rose-500/25 cursor-pointer"
              >
                <AlertTriangle className="h-3 w-3" />
                HTTP 에러 {recentErrors.length}
              </button>
            )}
            {detectedUrls.length > 0 && (
              <button
                type="button"
                onClick={() => onCheckHealth(detectedUrls)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-700/70 bg-slate-800/70 px-2 py-0.5 text-[11px] text-slate-300 hover:text-white cursor-pointer"
              >
                <RefreshCw className="h-2.5 w-2.5" />
                체크
              </button>
            )}
            <button
              type="button"
              onClick={() => onInspect(project, 'network')}
              className="rounded-md border border-slate-700/70 bg-slate-800/70 px-2 py-0.5 text-[11px] text-slate-300 hover:text-white cursor-pointer"
            >
              + URL
            </button>
          </div>
        </div>

        {detectedUrls.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {detectedUrls.map((url) => {
              const h = health[url];
              const shortUrl = url.replace(/^https?:\/\/(127\.0\.0\.1|localhost)/, '');
              return (
                <a
                  key={url}
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-mono transition hover:brightness-110 ${healthBadgeStyle(h)}`}
                  title={h?.error ? `${url} — ${h.error}` : url}
                >
                  {h?.ok ? (
                    <CheckCircle2 className="h-3 w-3 shrink-0" />
                  ) : h ? (
                    <XCircle className="h-3 w-3 shrink-0" />
                  ) : (
                    <span className="h-2 w-2 rounded-full bg-slate-500" />
                  )}
                  <span>{shortUrl || url}</span>
                  <span className="font-semibold">
                    {h ? (h.status !== null ? `${h.status}` : h.statusText) : '미확인'}
                  </span>
                  {h && h.status !== null && (
                    <span className="opacity-70">{h.latencyMs}ms</span>
                  )}
                  <ExternalLink className="h-2.5 w-2.5 opacity-60" />
                </a>
              );
            })}
          </div>
        ) : (
          <p className="mt-1.5 text-[11px] text-slate-500">
            서버 실행 시 포트가 자동 감지되거나, [+ URL]로 체크 주소를 추가할 수 있습니다.
          </p>
        )}
      </div>
    </article>
  );
}
