import { useEffect, useRef, useState } from 'react';
import { FileText, Folder, X } from 'lucide-react';
import { findNodePath } from '../../core/hierarchy';
import {
  renderFileNameFromSchema,
  resolveEffectiveFileBlocks,
} from '../../core/schema';
import type { SchemaBlock, StagedFile, WorkspaceConfig } from '../../core/types';

interface FilePromptModalProps {
  isOpen: boolean;
  workspace: WorkspaceConfig;
  targetNodeId: string;
  targetFolderRel: string;
  files: StagedFile[];
  fields: Array<Extract<SchemaBlock, { kind: 'field' }>>;
  onConfirm: (fieldValues: Record<string, string>) => void;
  onCancel: () => void;
}

export function FilePromptModal({
  isOpen,
  workspace,
  targetNodeId,
  targetFolderRel,
  files,
  fields,
  onConfirm,
  onCancel,
}: FilePromptModalProps) {
  const [values, setValues] = useState<Record<string, string>>({});
  const firstInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const initial: Record<string, string> = {};
    const existing = files[0]?.fieldValues ?? {};
    for (const f of fields) {
      initial[f.key] = existing[f.key] ?? '';
    }
    setValues(initial);
    const raf = requestAnimationFrame(() => firstInputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [isOpen, targetNodeId, fields, files]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onCancel]);

  if (!isOpen || files.length === 0 || fields.length === 0) return null;

  const nodePath = findNodePath(workspace.tree, targetNodeId) ?? [];
  const fileInfo =
    nodePath.length > 0 ? resolveEffectiveFileBlocks(workspace, nodePath) : null;
  const firstFile = files[0];

  const previewName =
    nodePath.length > 0 && fileInfo
      ? renderFileNameFromSchema(
          fileInfo.schema ?? undefined,
          nodePath,
          1,
          {
            originalName: firstFile.originalName,
            ext: firstFile.ext,
            mtimeMs: firstFile.mtimeMs,
            customTag: firstFile.customTag,
            fieldValues: values,
          },
          workspace.codeSeparator
        )
      : `${firstFile.originalName}${firstFile.ext}`;

  const submit = () => {
    const trimmed: Record<string, string> = {};
    for (const [k, v] of Object.entries(values)) {
      const clean = v.trim();
      if (clean) trimmed[k] = clean;
    }
    onConfirm(trimmed);
  };

  return (
    <div
      onClick={onCancel}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
      data-keytip-modal="true"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-950 p-5 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Enter File Naming Details
            </h2>
            <p className="mt-0.5 flex items-center gap-1 text-[11px] text-slate-400">
              <Folder className="h-3 w-3 shrink-0 text-amber-400" />
              <span className="truncate font-mono">{targetFolderRel}</span>
              <span className="shrink-0">
                · {files.length} {files.length === 1 ? 'file' : 'files'}
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            data-keytip="C"
            data-keytip-label="Cancel"
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
          className="mt-4 space-y-3"
        >
          {fields.map((field, idx) => (
            <div key={field.id}>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                {field.label}
              </label>
              <input
                ref={idx === 0 ? firstInputRef : undefined}
                type="text"
                autoFocus={idx === 0}
                value={values[field.key] ?? ''}
                onChange={(e) =>
                  setValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                }
                placeholder={`Enter ${field.label}...`}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
              />
            </div>
          ))}

          <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5">
            <div className="text-[10px] font-medium tracking-wider text-slate-500 uppercase">
              Result Preview
            </div>
            <div className="mt-1 flex items-center gap-1.5 font-mono text-xs text-emerald-300">
              <FileText className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span className="truncate">{previewName}</span>
            </div>
            {files.length > 1 && (
              <p className="mt-1 text-[10px] text-slate-500">
                Applied across all {files.length} files in this batch.
              </p>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={() => onConfirm({})}
              data-keytip="B"
              data-keytip-label="Leave Blank"
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
            >
              Leave Blank
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onCancel}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                data-keytip="A"
                data-keytip-label="Apply and Stage"
                className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
              >
                Apply &amp; Stage
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
