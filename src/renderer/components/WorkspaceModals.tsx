import { X } from 'lucide-react';
import { sanitizeWindowsName } from '../../core/pattern';
import type {
  FinalizeProgress,
  FinalizeSkippedItem,
  WorkspaceConfig,
} from '../../core/types';

interface FinalizeProgressModalProps {
  baseFolderName?: string;
  progress: FinalizeProgress | null;
}

export function FinalizeProgressModal({
  baseFolderName,
  progress,
}: FinalizeProgressModalProps) {
  if (!progress || progress.total <= 0) return null;
  const pct = Math.round(
    (progress.processed / Math.max(progress.total, 1)) * 100
  );

  return (
    <div
      data-keytip-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
    >
      <div className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-950 p-5 shadow-2xl">
        <div className="flex items-center justify-between text-xs font-semibold text-slate-100">
          <span>Finalizing to {baseFolderName}</span>
          <span className="font-mono text-emerald-300">
            {progress.processed} / {progress.total}
          </span>
        </div>
        <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-800">
          <div
            className="h-full bg-emerald-500 transition-all duration-150"
            style={{ width: `${pct}%` }}
          />
        </div>
        {progress.currentFile && (
          <p className="mt-2 truncate font-mono text-[11px] text-slate-400">
            {progress.currentFile}
          </p>
        )}
      </div>
    </div>
  );
}

interface SkippedFilesModalProps {
  skipped: FinalizeSkippedItem[] | null;
  onClose: () => void;
}

export function SkippedFilesModal({ skipped, onClose }: SkippedFilesModalProps) {
  if (!skipped || skipped.length === 0) return null;

  return (
    <div
      data-keytip-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
    >
      <div className="w-full max-w-lg rounded-xl border border-rose-500/40 bg-slate-950 p-5 shadow-2xl">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-rose-200">
            Skipped Files ({skipped.length})
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="mt-1 text-xs text-slate-400">
          These files could not be transferred (locked or missing) and remain staged in your draft preview so you can close locks and retry.
        </p>
        <div className="mt-3 max-h-60 space-y-2 overflow-y-auto pr-1 text-xs">
          {skipped.map((item) => (
            <div
              key={item.relPath}
              className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5"
            >
              <p className="truncate font-mono text-slate-200">{item.relPath}</p>
              <p className="mt-0.5 text-[11px] text-rose-300">{item.reason}</p>
            </div>
          ))}
        </div>
        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            data-keytip="C"
            data-keytip-label="Close"
            className="rounded-md bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

interface WorkspaceSettingsModalProps {
  isOpen: boolean;
  workspace: WorkspaceConfig;
  baseDraft: string;
  onChangeBaseDraft: (val: string) => void;
  onPersistWorkspace: (
    updater: WorkspaceConfig | ((prev: WorkspaceConfig) => WorkspaceConfig)
  ) => void;
  onClose: () => void;
}

function sanitizeBaseFolderDraft(raw: string, fallback: string): string {
  let safe = sanitizeWindowsName(raw, fallback || 'Vault');
  if (safe.toLowerCase() === '.referencer') {
    safe = `${safe}_Vault`;
  }
  return safe;
}

export function WorkspaceSettingsModal({
  isOpen,
  workspace,
  baseDraft,
  onChangeBaseDraft,
  onPersistWorkspace,
  onClose,
}: WorkspaceSettingsModalProps) {
  if (!isOpen) return null;

  const commitBaseName = () => {
    const safe = sanitizeBaseFolderDraft(
      baseDraft,
      workspace.baseFolderName || 'Vault'
    );
    onChangeBaseDraft(safe);
    if (safe !== workspace.baseFolderName) {
      onPersistWorkspace((prev) => ({ ...prev, baseFolderName: safe }));
    }
  };

  return (
    <div
      data-keytip-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
    >
      <div className="w-full max-w-sm rounded-xl border border-slate-800 bg-slate-950 p-5 shadow-2xl">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">
            Workspace Settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            data-keytip="C"
            data-keytip-label="Close Settings"
            className="rounded p-1 text-slate-400 hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-3 text-xs">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-300">
              Base Folder Name
            </label>
            <input
              type="text"
              value={baseDraft}
              data-keytip="B"
              data-keytip-action="focus"
              data-keytip-label="Base Folder Name"
              onChange={(e) => onChangeBaseDraft(e.target.value)}
              onBlur={commitBaseName}
              className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-slate-100 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-300">
              Default Schema for New Top-Level Classes
            </label>
            <select
              value={workspace.defaultSchemaId}
              data-keytip="S"
              data-keytip-label="Default Schema"
              onChange={(e) =>
                onPersistWorkspace({
                  ...workspace,
                  defaultSchemaId: e.target.value,
                })
              }
              className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-slate-100 focus:border-indigo-500 focus:outline-none"
            >
              {workspace.schemas.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-300">
              Sub-level Number Separator
            </label>
            <select
              value={workspace.codeSeparator}
              data-keytip="L"
              data-keytip-label="Separator"
              onChange={(e) =>
                onPersistWorkspace({
                  ...workspace,
                  codeSeparator: e.target.value,
                })
              }
              className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-slate-100 focus:border-indigo-500 focus:outline-none"
            >
              <option value=".">Dot (1.1.1)</option>
              <option value="-">Dash (1-1-1)</option>
              <option value="_">Underscore (1_1_1)</option>
            </select>
          </div>
        </div>

        <div className="mt-5 flex justify-end">
          <button
            type="button"
            onClick={() => {
              commitBaseName();
              onClose();
            }}
            data-keytip="D"
            data-keytip-label="Done"
            className="rounded-md bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
