import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, FolderInput, FolderPlus, Layers, Settings } from 'lucide-react';
import type { BaseFolderProfileSummary } from '../../core/types';

interface BaseFolderSwitcherProps {
  rootPath: string;
  activeBaseId?: string;
  baseFolderName?: string;
  baseProfiles?: BaseFolderProfileSummary[];
  disabled?: boolean;
  onSwitchBase: (baseId: string) => void;
  onOpenNewBase: () => void;
  onImportAsBase?: () => void;
  onOpenManageBases: () => void;
}

/**
 * Compact header switcher for selecting, creating, or managing Base Folder
 * profiles within the currently open workspace root.
 */
export function BaseFolderSwitcher({
  rootPath,
  activeBaseId,
  baseFolderName,
  baseProfiles,
  disabled = false,
  onSwitchBase,
  onOpenNewBase,
  onImportAsBase,
  onOpenManageBases,
}: BaseFolderSwitcherProps) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const effectiveActiveId = activeBaseId || 'default';
  const profiles: BaseFolderProfileSummary[] =
    baseProfiles && baseProfiles.length > 0
      ? baseProfiles
      : [{ id: effectiveActiveId, baseFolderName }];

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setIsOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [isOpen]);

  return (
    <div ref={containerRef} className="relative min-w-0">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setIsOpen((v) => !v)}
        data-keytip="BB"
        data-keytip-label="Base Folder Profile"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        title={`${rootPath}\\${baseFolderName ?? ''} — Switch or create Base Folder profile`}
        className="flex max-w-full min-w-0 items-center gap-1 rounded px-1 py-0.5 font-mono text-xs text-slate-300 transition hover:bg-slate-800/80 disabled:opacity-45"
      >
        <span className="truncate">
          {rootPath}\<strong className="text-indigo-300">{baseFolderName}</strong>
        </span>
        {profiles.length > 1 && (
          <span className="shrink-0 rounded border border-indigo-500/35 bg-indigo-500/15 px-1 py-0.2 text-[9px] text-indigo-200">
            {profiles.length}
          </span>
        )}
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform ${
            isOpen ? 'rotate-180 text-indigo-300' : ''
          }`}
        />
      </button>

      {isOpen && (
        <div
          role="menu"
          className="absolute top-full left-0 z-50 mt-1.5 w-72 rounded-xl border border-slate-700/90 bg-slate-900 py-1.5 text-xs text-slate-200 shadow-2xl"
        >
          <div className="flex items-center justify-between px-3 py-1 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
            <span>Base Folder Profiles</span>
            <span className="font-mono text-slate-500">{profiles.length}</span>
          </div>

          <div className="mt-0.5 max-h-56 space-y-0.5 overflow-y-auto px-1">
            {profiles.map((profile) => {
              const isCurrent = profile.id === effectiveActiveId;
              const label = profile.baseFolderName || 'Unnamed Base';
              return (
                <button
                  key={profile.id}
                  type="button"
                  role="menuitem"
                  disabled={disabled}
                  onClick={() => {
                    setIsOpen(false);
                    if (!isCurrent) {
                      onSwitchBase(profile.id);
                    }
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                    isCurrent
                      ? 'bg-indigo-600/20 text-indigo-200'
                      : 'text-slate-200 hover:bg-slate-800'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                      {isCurrent ? (
                        <Check className="h-3.5 w-3.5 text-indigo-400" />
                      ) : (
                        <Layers className="h-3.5 w-3.5 text-slate-500" />
                      )}
                    </span>
                    <span className="truncate font-mono text-[11px]">{label}</span>
                  </span>
                  {isCurrent && (
                    <span className="shrink-0 rounded border border-indigo-500/40 bg-indigo-500/15 px-1.5 py-0.2 text-[9px] font-medium text-indigo-300">
                      Active
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="my-1.5 border-t border-slate-800" />

          <div className="space-y-0.5 px-1">
            <button
              type="button"
              role="menuitem"
              disabled={disabled}
              onClick={() => {
                setIsOpen(false);
                onOpenNewBase();
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-indigo-300 transition hover:bg-indigo-600/20"
            >
              <FolderPlus className="h-3.5 w-3.5 shrink-0" />
              <span>New Base Folder...</span>
            </button>
            {onImportAsBase && (
              <button
                type="button"
                role="menuitem"
                disabled={disabled}
                onClick={() => {
                  setIsOpen(false);
                  onImportAsBase();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-emerald-300 transition hover:bg-emerald-600/15"
              >
                <FolderInput className="h-3.5 w-3.5 shrink-0" />
                <span>Import as Base Folder...</span>
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              disabled={disabled}
              onClick={() => {
                setIsOpen(false);
                onOpenManageBases();
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-slate-300 transition hover:bg-slate-800"
            >
              <Settings className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span>Manage Base Folders...</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
