import { useEffect, useState } from 'react';
import { Check, FolderPlus, Layers, Trash2, X } from 'lucide-react';
import { sanitizeWindowsName } from '../../core/pattern';
import type {
  BaseFolderProfileSummary,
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

interface NewBaseFolderModalProps {
  isOpen: boolean;
  workspace: WorkspaceConfig;
  isBusy?: boolean;
  onCreate: (baseFolderName: string) => Promise<void>;
  onImportAsBase?: () => void;
  onClose: () => void;
}

function validateNewBaseFolderName(
  raw: string,
  profiles: BaseFolderProfileSummary[]
): { safeName: string | null; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { safeName: null, error: 'Please enter a Base Folder name.' };
  }
  if (trimmed.toLowerCase() === '.referencer') {
    return { safeName: null, error: '".referencer" is reserved for Referencer metadata.' };
  }
  const sentinel = '__REF_INVALID_BASE__';
  const safeName =
    trimmed === sentinel ? sentinel : sanitizeWindowsName(trimmed, sentinel);
  if (!safeName || (safeName === sentinel && trimmed !== sentinel)) {
    return { safeName: null, error: 'Please enter a valid Base Folder name.' };
  }
  if (safeName.toLowerCase() === '.referencer') {
    return { safeName: null, error: '".referencer" is reserved for Referencer metadata.' };
  }
  const collision = profiles.some(
    (entry) => (entry.baseFolderName?.trim().toLowerCase() ?? '') === safeName.toLowerCase()
  );
  if (collision) {
    return {
      safeName,
      error: `Base folder "${safeName}" already exists in this workspace.`,
    };
  }
  return { safeName, error: null };
}

export function NewBaseFolderModal({
  isOpen,
  workspace,
  isBusy = false,
  onCreate,
  onImportAsBase,
  onClose,
}: NewBaseFolderModalProps) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setDraft('');
    setError(null);
    setSubmitting(false);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, submitting, onClose]);

  if (!isOpen) return null;

  const profiles: BaseFolderProfileSummary[] =
    workspace.baseProfiles && workspace.baseProfiles.length > 0
      ? workspace.baseProfiles
      : [{ id: workspace.activeBaseId || 'default', baseFolderName: workspace.baseFolderName }];

  const previewCheck = validateNewBaseFolderName(draft, profiles);
  const previewPathName = previewCheck.safeName ?? 'New_Vault';
  const busy = isBusy || submitting;

  const handleSubmit = async () => {
    if (busy) return;
    const check = validateNewBaseFolderName(draft, profiles);
    if (!check.safeName || check.error) {
      setError(check.error ?? 'Please enter a valid Base Folder name.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onCreate(check.safeName);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to create Base Folder profile.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-keytip-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
    >
      <div className="w-full max-w-md rounded-xl border border-slate-800 bg-slate-950 p-5 shadow-2xl">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-indigo-500/30 bg-indigo-600/20 text-indigo-400">
              <FolderPlus className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                New Base Folder Profile
              </h2>
              <p className="text-[11px] text-slate-400">
                Separate schema tree, File Deck, drafts, and history
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            data-keytip="C"
            data-keytip-label="Close"
            className="rounded p-1 text-slate-400 hover:bg-slate-800 disabled:opacity-40"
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
              autoFocus
              disabled={busy}
              value={draft}
              data-keytip="B"
              data-keytip-action="focus"
              data-keytip-label="Base Folder Name"
              onChange={(e) => {
                setDraft(e.target.value);
                if (error) setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && draft.trim()) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
              placeholder="e.g. Client_2027_Vault"
              className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 focus:border-indigo-500 focus:outline-none disabled:opacity-50"
            />
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 font-mono text-[11px] text-slate-400">
            <span className="text-slate-500">Target path: </span>
            <span className="break-all text-indigo-300">
              {workspace.rootPath.replace(/[\\/]+$/, '')}\{previewPathName}
            </span>
          </div>

          {error && (
            <p className="rounded-md border border-rose-500/35 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200">
              {error}
            </p>
          )}
        </div>

        <div className="mt-5 flex items-center justify-between gap-2">
          <div>
            {onImportAsBase && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  onClose();
                  onImportAsBase();
                }}
                className="text-[11px] font-medium text-emerald-300 underline-offset-2 hover:underline disabled:opacity-40"
              >
                Import existing folder...
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="rounded-md border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy || !draft.trim()}
              onClick={() => void handleSubmit()}
              data-keytip="S"
              data-keytip-label="Create and Switch"
              className="rounded-md bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
            >
              {submitting ? 'Creating...' : 'Create & Switch'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface WorkspaceSettingsModalProps {
  isOpen: boolean;
  workspace: WorkspaceConfig;
  baseDraft: string;
  isBaseBusy?: boolean;
  onChangeBaseDraft: (val: string) => void;
  onPersistWorkspace: (
    updater: WorkspaceConfig | ((prev: WorkspaceConfig) => WorkspaceConfig),
    immediate?: boolean
  ) => void;
  onSwitchBaseFolder: (baseId: string) => Promise<void>;
  onDeleteBaseFolder: (baseId: string) => Promise<void>;
  onOpenNewBaseModal: () => void;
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
  isBaseBusy = false,
  onChangeBaseDraft,
  onPersistWorkspace,
  onSwitchBaseFolder,
  onDeleteBaseFolder,
  onOpenNewBaseModal,
  onClose,
}: WorkspaceSettingsModalProps) {
  const [baseError, setBaseError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setBaseError(null);
    setConfirmDeleteId(null);
  }, [isOpen, workspace.activeBaseId]);

  if (!isOpen) return null;

  const effectiveActiveId = workspace.activeBaseId || 'default';
  const profiles: BaseFolderProfileSummary[] =
    workspace.baseProfiles && workspace.baseProfiles.length > 0
      ? workspace.baseProfiles
      : [{ id: effectiveActiveId, baseFolderName: workspace.baseFolderName }];

  const commitBaseName = (): boolean => {
    const trimmed = baseDraft.trim();
    if (trimmed.toLowerCase() === '.referencer') {
      setBaseError('".referencer" is reserved for Referencer metadata.');
      return false;
    }
    const safe = sanitizeBaseFolderDraft(
      baseDraft,
      workspace.baseFolderName || 'Vault'
    );
    const collision = profiles.some(
      (entry) =>
        entry.id !== effectiveActiveId &&
        (entry.baseFolderName?.trim().toLowerCase() ?? '') === safe.toLowerCase()
    );
    if (collision) {
      setBaseError(`Base folder "${safe}" already exists in this workspace.`);
      return false;
    }
    setBaseError(null);
    onChangeBaseDraft(safe);
    if (safe !== workspace.baseFolderName) {
      onPersistWorkspace(
        (prev) => ({ ...prev, baseFolderName: safe }),
        true
      );
    }
    return true;
  };

  return (
    <div
      data-keytip-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
    >
      <div className="w-full max-w-md rounded-xl border border-slate-800 bg-slate-950 p-5 shadow-2xl">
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
              Active Base Folder Name
            </label>
            <input
              type="text"
              disabled={isBaseBusy}
              value={baseDraft}
              data-keytip="B"
              data-keytip-action="focus"
              data-keytip-label="Base Folder Name"
              onChange={(e) => {
                onChangeBaseDraft(e.target.value);
                if (baseError) setBaseError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitBaseName();
                }
              }}
              className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-slate-100 focus:border-indigo-500 focus:outline-none disabled:opacity-50"
            />
            {baseError && (
              <p className="mt-1.5 rounded-md border border-rose-500/35 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-200">
                {baseError}
              </p>
            )}
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-200">
                <Layers className="h-3.5 w-3.5 text-indigo-400" />
                <span>Base Folder Profiles ({profiles.length})</span>
              </div>
              <button
                type="button"
                disabled={isBaseBusy}
                onClick={() => {
                  if (!commitBaseName()) return;
                  onClose();
                  onOpenNewBaseModal();
                }}
                data-keytip="N"
                data-keytip-label="New Base Folder"
                className="inline-flex items-center gap-1 rounded border border-indigo-500/40 bg-indigo-500/15 px-2 py-0.5 text-[11px] font-medium text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-40"
              >
                <FolderPlus className="h-3 w-3" />
                New Base
              </button>
            </div>

            <div className="mt-2 max-h-40 space-y-1.5 overflow-y-auto pr-0.5">
              {profiles.map((profile) => {
                const isCurrent = profile.id === effectiveActiveId;
                const isConfirmingDelete = confirmDeleteId === profile.id;
                const label = profile.baseFolderName || 'Unnamed Base';

                return (
                  <div
                    key={profile.id}
                    className={`rounded-md border px-2.5 py-1.5 ${
                      isCurrent
                        ? 'border-indigo-500/40 bg-indigo-500/10'
                        : 'border-slate-800 bg-slate-950/60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {isCurrent && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                        )}
                        <span className="truncate font-mono text-[11px] text-slate-100">
                          {label}
                        </span>
                        {isCurrent && (
                          <span className="shrink-0 rounded bg-indigo-500/20 px-1.5 py-0.2 text-[9px] font-medium text-indigo-200">
                            Active
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        {!isCurrent && (
                          <button
                            type="button"
                            disabled={isBaseBusy}
                            onClick={() => {
                              if (!commitBaseName()) return;
                              setConfirmDeleteId(null);
                              void onSwitchBaseFolder(profile.id);
                            }}
                            className="rounded border border-slate-700 px-2 py-0.5 text-[10px] text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                          >
                            Switch
                          </button>
                        )}
                        {profiles.length > 1 && !isConfirmingDelete && (
                          <button
                            type="button"
                            disabled={isBaseBusy}
                            onClick={() => setConfirmDeleteId(profile.id)}
                            title="Remove profile metadata (keeps files on disk)"
                            className="rounded p-1 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {isConfirmingDelete && (
                      <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-slate-800 pt-1.5 text-[10px]">
                        <span className="text-rose-200">
                          Remove profile? Files on disk are kept.
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            disabled={isBaseBusy}
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded border border-slate-700 px-2 py-0.5 text-slate-300 hover:bg-slate-800"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={isBaseBusy}
                            onClick={() => {
                              setConfirmDeleteId(null);
                              void onDeleteBaseFolder(profile.id);
                            }}
                            className="rounded bg-rose-600 px-2 py-0.5 font-semibold text-white hover:bg-rose-500 disabled:opacity-40"
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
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
                onPersistWorkspace((prev) => ({
                  ...prev,
                  defaultSchemaId: e.target.value,
                }))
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
                onPersistWorkspace((prev) => ({
                  ...prev,
                  codeSeparator: e.target.value,
                }))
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
            disabled={isBaseBusy}
            onClick={() => {
              if (commitBaseName()) {
                onClose();
              }
            }}
            data-keytip="D"
            data-keytip-label="Done"
            className="rounded-md bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
