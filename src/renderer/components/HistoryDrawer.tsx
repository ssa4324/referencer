import { useEffect } from 'react';
import { History, RotateCcw, X } from 'lucide-react';
import type { TransactionBatch } from '../../core/types';

interface HistoryDrawerProps {
  isOpen: boolean;
  batches: TransactionBatch[];
  isUndoingId: string | null;
  onClose: () => void;
  onUndoBatch: (batchId: string) => void;
}

export function HistoryDrawer({
  isOpen,
  batches,
  isUndoingId,
  onClose,
  onUndoBatch,
}: HistoryDrawerProps) {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      data-keytip-modal="true"
      onClick={onClose}
      className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-xl flex-col border-l border-slate-800 bg-slate-950 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-indigo-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              Rename History &amp; Undo Log
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            data-keytip="C"
            data-keytip-label="Close History"
            className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {batches.length === 0 ? (
            <div className="mt-12 text-center text-xs text-slate-500">
              No rename batches have been applied in this workspace yet.
            </div>
          ) : (
            batches.map((batch) => (
              <div
                key={batch.id}
                className={`rounded-lg border p-3 ${
                  batch.reverted
                    ? 'border-slate-800/80 bg-slate-900/30 opacity-70'
                    : 'border-slate-800 bg-slate-900/70'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] uppercase text-slate-300">
                      {batch.mode}
                    </span>
                    <span className="text-xs font-semibold text-slate-100">
                      {batch.summary}
                    </span>
                  </div>

                  {batch.reverted ? (
                    <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-400">
                      Reverted
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={isUndoingId !== null}
                      onClick={() => onUndoBatch(batch.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-300 hover:bg-amber-500/20 disabled:opacity-40"
                    >
                      <RotateCcw className="h-3 w-3" />
                      {isUndoingId === batch.id ? 'Undoing...' : 'Undo Batch'}
                    </button>
                  )}
                </div>

                <div className="mt-1 text-[11px] text-slate-500">
                  {new Date(batch.timestampIso).toLocaleString()}
                  {batch.createdDirs.length > 0 &&
                    ` · ${batch.createdDirs.length} folder(s) created`}
                </div>

                <div className="mt-2 max-h-40 space-y-1 overflow-y-auto rounded bg-slate-950/70 p-2 font-mono text-[10px]">
                  {batch.items.map((item, idx) => (
                    <div key={idx} className="truncate text-slate-300" title={`${item.sourcePath} -> ${item.targetPath}`}>
                      <span className="text-slate-500">{item.sourcePath}</span>{' '}
                      <span className="text-indigo-400">→</span>{' '}
                      <span className="text-emerald-300">{item.targetPath}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
