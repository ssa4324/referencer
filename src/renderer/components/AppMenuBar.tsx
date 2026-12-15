import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Download,
  ExternalLink,
  Eye,
  FilePlus2,
  FolderInput,
  FolderOpen,
  FolderPlus,
  HelpCircle,
  History,
  Info,
  Keyboard,
  Layers,
  LogOut,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import type { IndexExportFormat, OperationMode } from '../../core/types';

type MenuId = 'file' | 'edit' | 'view' | 'help';
type HelpModalTab = 'shortcuts' | 'about' | null;

export interface AppMenuBarProps {
  hasWorkspace: boolean;
  hasBaseFolder: boolean;
  workspaceName?: string;
  mainView: 'stage' | 'schema' | 'explorer';
  mode: OperationMode;
  stagedCount: number;
  hasDraftFiles: boolean;
  isBusy?: boolean;
  isStagePreviewCollapsed: boolean;
  onOpenWorkspace: () => void;
  onCloseWorkspace: () => void;
  onPickFiles: () => void;
  onPickFolders: () => void;
  onImportProgress?: () => void;
  onImportFolderAsClass?: () => void;
  onImportAsBaseFolder?: () => void;
  onOpenBaseFolder: () => void;
  onNewBaseFolder?: () => void;
  onExportIndex: (format: IndexExportFormat) => void;
  onFinalize: () => void;
  onSetMode: (mode: OperationMode) => void;
  onClearDeck: () => void;
  onOpenHistory: () => void;
  onOpenSettings: () => void;
  onSetMainView: (view: 'stage' | 'schema' | 'explorer') => void;
  onToggleStagePreview: () => void;
  onFocusPreview?: () => void;
  onResetLayout: () => void;
  onFocusTreeSearch: () => void;
  onRefreshExplorer: () => void;
  onCheckForUpdates?: () => void;
}

interface MenuItemDef {
  id: string;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  checked?: boolean;
  danger?: boolean;
  icon?: React.ReactNode;
  onSelect: () => void;
}

type MenuEntry = MenuItemDef | { kind: 'separator'; id: string };

const MENU_ORDER: MenuId[] = ['file', 'edit', 'view', 'help'];

export function AppMenuBar({
  hasWorkspace,
  hasBaseFolder,
  workspaceName,
  mainView,
  mode,
  stagedCount,
  hasDraftFiles,
  isBusy = false,
  isStagePreviewCollapsed,
  onOpenWorkspace,
  onCloseWorkspace,
  onPickFiles,
  onPickFolders,
  onImportProgress,
  onImportFolderAsClass,
  onImportAsBaseFolder,
  onOpenBaseFolder,
  onNewBaseFolder,
  onExportIndex,
  onFinalize,
  onSetMode,
  onClearDeck,
  onOpenHistory,
  onOpenSettings,
  onSetMainView,
  onToggleStagePreview,
  onFocusPreview,
  onResetLayout,
  onFocusTreeSearch,
  onRefreshExplorer,
  onCheckForUpdates,
}: AppMenuBarProps) {
  const [openMenu, setOpenMenu] = useState<MenuId | null>(null);
  const [helpModal, setHelpModal] = useState<HelpModalTab>(null);
  const barRef = useRef<HTMLDivElement | null>(null);

  const isReady = hasWorkspace && hasBaseFolder;

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpenMenu(null);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        const idx = MENU_ORDER.indexOf(openMenu);
        setOpenMenu(MENU_ORDER[(idx + 1) % MENU_ORDER.length]);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const idx = MENU_ORDER.indexOf(openMenu);
        setOpenMenu(MENU_ORDER[(idx - 1 + MENU_ORDER.length) % MENU_ORDER.length]);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const items = Array.from(
          barRef.current?.querySelectorAll<HTMLButtonElement>(
            '[role="menu"] button[role="menuitem"]:not(:disabled)'
          ) ?? []
        );
        if (items.length === 0) return;
        const activeIdx = items.indexOf(document.activeElement as HTMLButtonElement);
        const nextIdx =
          e.key === 'ArrowDown'
            ? (activeIdx + 1) % items.length
            : activeIdx <= 0
              ? items.length - 1
              : activeIdx - 1;
        items[nextIdx]?.focus();
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [openMenu]);

  useEffect(() => {
    if (!helpModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setHelpModal(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [helpModal]);

  const runAction = (fn: () => void) => {
    setOpenMenu(null);
    fn();
  };

  const menus: Record<MenuId, { label: string; keytip: string; items: MenuEntry[] }> = {
    file: {
      label: 'File',
      keytip: 'UF',
      items: [
        {
          id: 'open-ws',
          label: 'Open Workspace Directory...',
          shortcut: 'Alt+W',
          disabled: isBusy,
          icon: <FolderOpen className="h-3.5 w-3.5 text-indigo-400" />,
          onSelect: onOpenWorkspace,
        },
        {
          id: 'close-ws',
          label: 'Close Workspace',
          disabled: !hasWorkspace || isBusy,
          icon: <LogOut className="h-3.5 w-3.5 text-slate-400" />,
          onSelect: onCloseWorkspace,
        },
        { kind: 'separator', id: 'sep-f1' },
        {
          id: 'add-files',
          label: 'Add Files to Deck...',
          shortcut: mainView === 'stage' ? 'Alt+F F' : undefined,
          disabled: !isReady,
          icon: <FilePlus2 className="h-3.5 w-3.5 text-slate-300" />,
          onSelect: onPickFiles,
        },
        {
          id: 'add-folder',
          label: 'Add Folder to Deck...',
          shortcut: mainView === 'stage' ? 'Alt+F O' : undefined,
          disabled: !isReady,
          icon: <FolderPlus className="h-3.5 w-3.5 text-slate-300" />,
          onSelect: onPickFolders,
        },
        {
          id: 'import-progress',
          label: 'Merge Base Folder...',
          disabled: !isReady || isBusy,
          icon: <FolderInput className="h-3.5 w-3.5 text-indigo-400" />,
          onSelect: () => onImportProgress?.(),
        },
        ...(onImportFolderAsClass
          ? [
              {
                id: 'import-as-class',
                label: 'Import Folder as Class...',
                disabled: !isReady || isBusy,
                icon: <FolderPlus className="h-3.5 w-3.5 text-amber-400" />,
                onSelect: onImportFolderAsClass,
              },
            ]
          : []),
        ...(onImportAsBaseFolder
          ? [
              {
                id: 'import-as-base',
                label: 'Import as Base Folder...',
                disabled: !isReady || isBusy,
                icon: <Layers className="h-3.5 w-3.5 text-emerald-400" />,
                onSelect: onImportAsBaseFolder,
              },
            ]
          : []),
        {
          id: 'open-base',
          label: 'Open Base Folder in Explorer',
          shortcut: 'Alt+O',
          disabled: !isReady,
          icon: <ExternalLink className="h-3.5 w-3.5 text-slate-300" />,
          onSelect: onOpenBaseFolder,
        },
        ...(onNewBaseFolder
          ? [
              {
                id: 'new-base',
                label: 'New Base Folder...',
                disabled: !isReady || isBusy,
                icon: <FolderPlus className="h-3.5 w-3.5 text-indigo-400" />,
                onSelect: onNewBaseFolder,
              },
            ]
          : []),
        { kind: 'separator', id: 'sep-f2' },
        {
          id: 'export-csv',
          label: 'Export Index (CSV)...',
          disabled: !isReady,
          icon: <Download className="h-3.5 w-3.5 text-slate-300" />,
          onSelect: () => onExportIndex('csv'),
        },
        {
          id: 'export-md',
          label: 'Export Index (Markdown)...',
          disabled: !isReady,
          icon: <Download className="h-3.5 w-3.5 text-slate-300" />,
          onSelect: () => onExportIndex('markdown'),
        },
        { kind: 'separator', id: 'sep-f3' },
        {
          id: 'finalize',
          label: 'Finalize to Base Folder',
          shortcut: 'Alt+Z',
          disabled: !isReady || !hasDraftFiles || isBusy,
          icon: <Play className="h-3.5 w-3.5 text-emerald-400" />,
          onSelect: onFinalize,
        },
      ],
    },
    edit: {
      label: 'Edit',
      keytip: 'UE',
      items: [
        {
          id: 'mode-move',
          label: 'Transfer Mode: Move',
          shortcut: 'Alt+M',
          disabled: !isReady,
          checked: isReady && mode === 'move',
          onSelect: () => onSetMode('move'),
        },
        {
          id: 'mode-copy',
          label: 'Transfer Mode: Copy',
          shortcut: 'Alt+C',
          disabled: !isReady,
          checked: isReady && mode === 'copy',
          onSelect: () => onSetMode('copy'),
        },
        { kind: 'separator', id: 'sep-e1' },
        {
          id: 'clear-deck',
          label: 'Clear File Deck',
          shortcut: 'Alt+F X',
          disabled: !isReady || stagedCount === 0,
          danger: true,
          icon: <Trash2 className="h-3.5 w-3.5 text-rose-400" />,
          onSelect: onClearDeck,
        },
        { kind: 'separator', id: 'sep-e2' },
        {
          id: 'history',
          label: 'Rename History & Undo...',
          shortcut: 'Alt+H',
          disabled: !isReady,
          icon: <History className="h-3.5 w-3.5 text-indigo-400" />,
          onSelect: onOpenHistory,
        },
        {
          id: 'settings',
          label: 'Workspace Settings...',
          shortcut: 'Alt+G',
          disabled: !isReady,
          icon: <Settings className="h-3.5 w-3.5 text-slate-300" />,
          onSelect: onOpenSettings,
        },
      ],
    },
    view: {
      label: 'View',
      keytip: 'UV',
      items: [
        {
          id: 'view-stage',
          label: 'Stage Files (File Deck)',
          shortcut: 'Alt+1',
          disabled: !isReady,
          checked: isReady && mainView === 'stage',
          onSelect: () => onSetMainView('stage'),
        },
        {
          id: 'view-schema',
          label: 'Schema Builder',
          shortcut: 'Alt+2',
          disabled: !isReady,
          checked: isReady && mainView === 'schema',
          onSelect: () => onSetMainView('schema'),
        },
        {
          id: 'view-explorer',
          label: 'File Explorer',
          shortcut: 'Alt+3',
          disabled: !isReady,
          checked: isReady && mainView === 'explorer',
          onSelect: () => onSetMainView('explorer'),
        },
        { kind: 'separator', id: 'sep-v1' },
        {
          id: 'toggle-preview',
          label: isStagePreviewCollapsed ? 'Expand File Preview' : 'Collapse File Preview',
          shortcut: 'Alt+P C',
          disabled: !isReady || mainView !== 'stage',
          icon: <Eye className="h-3.5 w-3.5 text-slate-300" />,
          onSelect: onToggleStagePreview,
        },
        ...(onFocusPreview
          ? [
              {
                id: 'focus-preview',
                label: 'Focus Preview Pane',
                shortcut: 'Alt+V',
                disabled: !isReady || mainView === 'schema',
                icon: <Eye className="h-3.5 w-3.5 text-indigo-400" />,
                onSelect: onFocusPreview,
              },
            ]
          : []),
        {
          id: 'focus-tree-search',
          label: 'Search Class Tree',
          shortcut: 'Alt+T',
          disabled: !isReady,
          icon: <Search className="h-3.5 w-3.5 text-slate-300" />,
          onSelect: onFocusTreeSearch,
        },
        {
          id: 'refresh-explorer',
          label: 'Refresh Finalized Files',
          shortcut: 'F5',
          disabled: !isReady,
          icon: <RefreshCw className="h-3.5 w-3.5 text-slate-300" />,
          onSelect: onRefreshExplorer,
        },
        { kind: 'separator', id: 'sep-v2' },
        {
          id: 'reset-layout',
          label: 'Reset Pane Widths',
          disabled: !isReady,
          icon: <RotateCcw className="h-3.5 w-3.5 text-slate-300" />,
          onSelect: onResetLayout,
        },
      ],
    },
    help: {
      label: 'Help',
      keytip: 'UH',
      items: [
        {
          id: 'help-shortcuts',
          label: 'Keyboard Shortcuts & KeyTips...',
          shortcut: 'Alt',
          icon: <Keyboard className="h-3.5 w-3.5 text-amber-300" />,
          onSelect: () => setHelpModal('shortcuts'),
        },
        ...(onCheckForUpdates
          ? [
              {
                id: 'help-check-updates',
                label: 'Check for Updates...',
                icon: <RefreshCw className="h-3.5 w-3.5 text-emerald-400" />,
                onSelect: onCheckForUpdates,
              },
            ]
          : []),
        {
          id: 'help-about',
          label: 'About Referencer...',
          icon: <Info className="h-3.5 w-3.5 text-indigo-400" />,
          onSelect: () => setHelpModal('about'),
        },
      ],
    },
  };

  return (
    <>
      <div
        ref={barRef}
        className="relative z-40 flex h-8 shrink-0 items-center justify-between border-b border-slate-800/90 bg-slate-950 px-2.5 text-xs select-none"
      >
        {/* Top-left File | Edit | View | Help Menu Strip */}
        <div className="flex items-center gap-0.5">
          <div className="mr-1.5 flex items-center gap-1.5 pr-1 text-slate-300">
            <Layers className="h-3.5 w-3.5 text-indigo-400" />
            <span className="hidden font-semibold tracking-tight text-slate-200 sm:inline">
              Referencer
            </span>
          </div>

          {MENU_ORDER.map((menuId) => {
            const def = menus[menuId];
            const isOpen = openMenu === menuId;
            return (
              <div key={menuId} className="relative">
                <button
                  type="button"
                  onClick={() => setOpenMenu((prev) => (prev === menuId ? null : menuId))}
                  onMouseEnter={() => {
                    if (openMenu && openMenu !== menuId) {
                      setOpenMenu(menuId);
                    }
                  }}
                  data-keytip={def.keytip}
                  data-keytip-label={`${def.label} Menu`}
                  className={`rounded px-2 py-1 text-[11px] font-medium transition ${
                    isOpen
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-300 hover:bg-slate-800/70 hover:text-white'
                  }`}
                >
                  {def.label}
                </button>

                {isOpen && (
                  <div
                    role="menu"
                    className="absolute top-full left-0 z-50 mt-0.5 w-64 rounded-lg border border-slate-700/90 bg-slate-900 py-1 text-xs text-slate-200 shadow-2xl"
                  >
                    {def.items.map((entry) => {
                      if ('kind' in entry) {
                        return (
                          <div key={entry.id} className="my-1 border-t border-slate-800" />
                        );
                      }
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          role="menuitem"
                          disabled={entry.disabled}
                          onClick={() => runAction(entry.onSelect)}
                          className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left transition ${
                            entry.disabled
                              ? 'cursor-not-allowed opacity-35'
                              : entry.danger
                                ? 'text-rose-200 hover:bg-rose-500/15'
                                : 'hover:bg-indigo-600/25 hover:text-white'
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                              {entry.checked ? (
                                <Check className="h-3.5 w-3.5 text-indigo-400" />
                              ) : (
                                entry.icon ?? null
                              )}
                            </span>
                            <span className="truncate">{entry.label}</span>
                          </span>
                          {entry.shortcut && (
                            <span className="shrink-0 font-mono text-[10px] text-slate-400">
                              {entry.shortcut}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Right subtle status */}
        <div className="flex items-center gap-3 text-[11px] text-slate-500">
          {workspaceName && (
            <span className="hidden truncate font-mono text-[10px] text-slate-400 md:inline">
              {workspaceName}
            </span>
          )}
          <button
            type="button"
            onClick={() => setHelpModal('shortcuts')}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
            title="View keyboard shortcuts"
          >
            <HelpCircle className="h-3 w-3 text-indigo-400" />
            <span className="hidden sm:inline">Shortcuts</span>
          </button>
        </div>
      </div>

      {/* Help Modal: Keyboard Shortcuts & About */}
      {helpModal && (
        <div
          data-keytip-modal="true"
          onClick={() => setHelpModal(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-xl border border-slate-700 bg-slate-950 p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setHelpModal('shortcuts')}
                  data-keytip="K"
                  data-keytip-label="Shortcuts Tab"
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                    helpModal === 'shortcuts'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Keyboard Shortcuts
                </button>
                <button
                  type="button"
                  onClick={() => setHelpModal('about')}
                  data-keytip="A"
                  data-keytip-label="About Tab"
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                    helpModal === 'about'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  About Referencer
                </button>
              </div>
              <button
                type="button"
                onClick={() => setHelpModal(null)}
                data-keytip="C"
                data-keytip-label="Close"
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {helpModal === 'shortcuts' ? (
              <div className="mt-4 space-y-3 text-xs">
                <p className="text-slate-400">
                  Press <span className="rounded border border-amber-500/40 bg-amber-400/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">Alt</span> anytime for Excel-style KeyTip badges, or use direct shortcuts below:
                </p>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5 space-y-1.5">
                    <p className="font-semibold text-slate-200">Navigation &amp; File Deck</p>
                    <div className="flex justify-between text-slate-400"><span>Stage / Schema / Explorer</span><code className="text-indigo-300">Alt + 1 / 2 / 3</code></div>
                    <div className="flex justify-between text-slate-400"><span>Class Tree Search / Nav</span><code className="text-indigo-300">Alt + T / N</code></div>
                    <div className="flex justify-between text-slate-400"><span>File Deck List</span><code className="text-indigo-300">Alt + D</code></div>
                    <div className="flex justify-between text-slate-400"><span>Focus Preview Pane</span><code className="text-indigo-300">Alt + V</code></div>
                    <div className="flex justify-between text-slate-400"><span>Scroll / Page / Sheets in Preview</span><code className="text-indigo-300">Arrows / [ ] / Esc</code></div>
                    <div className="flex justify-between text-slate-400"><span>Select / Deselect in Deck</span><code className="text-indigo-300">Space / Esc</code></div>
                    <div className="flex justify-between text-slate-400"><span>Menus (File/Edit/View/Help)</span><code className="text-indigo-300">Alt + U F/E/V/H</code></div>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5 space-y-1.5">
                    <p className="font-semibold text-slate-200">File Explorer</p>
                    <div className="flex justify-between text-slate-400"><span>Select / Deselect Single</span><code className="text-indigo-300">Ctrl + Space / Esc</code></div>
                    <div className="flex justify-between text-slate-400"><span>Quick Preview</span><code className="text-indigo-300">Space</code></div>
                    <div className="flex justify-between text-slate-400"><span>Rename / Delete</span><code className="text-indigo-300">F2 / Del</code></div>
                    <div className="flex justify-between text-slate-400"><span>Cut / Copy / Paste</span><code className="text-indigo-300">Ctrl + X / C / V</code></div>
                    <div className="flex justify-between text-slate-400"><span>Back / Forward / Up</span><code className="text-indigo-300">Alt + Arrows</code></div>
                    <div className="flex justify-between text-slate-400"><span>Finalize Drafts</span><code className="text-emerald-300">Alt + Z</code></div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="mt-4 space-y-2.5 text-xs text-slate-300">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-indigo-500/30 bg-indigo-600/20 text-indigo-400">
                    <Layers className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="font-semibold text-slate-100">Referencer</p>
                      <span className="rounded border border-indigo-500/30 bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300">
                        v{typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.0.0'}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400">
                      Schema-driven folder taxonomy &amp; automatic file organizer
                    </p>
                  </div>
                </div>
                <p className="leading-relaxed text-slate-400">
                  Stage files safely in the virtual File Deck, organize them with hierarchical naming schemas and class-specific rules, inspect PDF/Office/text previews in place, and commit changes atomically with full undo history.
                </p>
              </div>
            )}

            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={() => setHelpModal(null)}
                className="rounded-md bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
