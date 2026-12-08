import { useState } from 'react';
import { FolderPlus, X } from 'lucide-react';

interface Props {
  onClose: () => void;
  onAdd: (path: string, displayName?: string) => Promise<void>;
}

export function AddPathModal({ onClose, onAdd }: Props) {
  const [dirPath, setDirPath] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await onAdd(dirPath.trim(), displayName.trim() || undefined);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '경로 등록에 실패했습니다.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-950 p-5 shadow-2xl">
        <div className="flex items-center justify-between">
          <div className="theme-heading flex items-center gap-2 text-white">
            <FolderPlus className="h-5 w-5 text-sky-400" />
            <h3 className="text-base font-semibold">외부 프로젝트 경로 추가</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
            aria-label="닫기"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-2 text-xs text-slate-400">
          기본 스캔 폴더 밖의 프로젝트(예: <code className="text-slate-300">~/Desktop/woodri</code>)를 추가하면
          카드로 표시되고 스크립트를 버튼으로 실행할 수 있습니다.
        </p>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">프로젝트 폴더 경로 *</label>
            <input
              type="text"
              required
              autoFocus
              value={dirPath}
              onChange={(e) => setDirPath(e.target.value)}
              placeholder="/Users/jihong/Desktop/woodri"
              className="theme-input w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">표시 이름 (선택)</label>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="예: 우드리 (woodri)"
              className="theme-input w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-950/50 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              취소
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50 cursor-pointer"
            >
              {submitting ? '등록 중...' : '프로젝트 추가'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
