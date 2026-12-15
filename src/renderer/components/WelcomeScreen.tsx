import { useEffect, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Layers,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { RecentWorkspace } from '../../../electron/store';
import { sanitizeWindowsName } from '../../core/pattern';
import { WelcomeBackdropCanvas } from './WelcomeBackdropCanvas';

interface DemoSample {
  id: string;
  rawName: string;
  classCode: string;
  className: string;
  schemaOut: string;
  extBadge: string;
  badgeClass: string;
}

const DEMO_SAMPLES: DemoSample[] = [
  {
    id: 'bank',
    rawName: 'statement_apr26.pdf',
    classCode: '1.1',
    className: '1. Bank > 1.1 SBI',
    schemaOut: '1.1.1-APR26_statement.pdf',
    extBadge: 'PDF',
    badgeClass: 'border-rose-500/30 bg-rose-500/15 text-rose-300',
  },
  {
    id: 'inv',
    rawName: 'acme_q4_ledger.xlsx',
    classCode: '2.1',
    className: '2. Vendor > 2.1 Acme',
    schemaOut: '2.1.1-Acme-Q4_ledger.xlsx',
    extBadge: 'XLSX',
    badgeClass: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
  },
  {
    id: 'gst',
    rawName: 'gstr3b_march.docx',
    classCode: '3.2',
    className: '3. Tax > 3.2 GSTR-3B',
    schemaOut: '3.2.1-FY26_gstr3b_march.docx',
    extBadge: 'DOCX',
    badgeClass: 'border-blue-500/30 bg-blue-500/15 text-blue-300',
  },
];

function splitPathParts(fullPath: string): { folderName: string; parentPath: string } {
  const cleaned = fullPath.replace(/[\\/]+$/, '');
  const lastSep = Math.max(cleaned.lastIndexOf('\\'), cleaned.lastIndexOf('/'));
  if (lastSep <= 0) {
    return { folderName: cleaned, parentPath: '' };
  }
  return {
    folderName: cleaned.slice(lastSep + 1),
    parentPath: cleaned.slice(0, lastSep),
  };
}

interface WorkspaceWelcomeProps {
  recentWorkspaces: RecentWorkspace[];
  onPickWorkspace: () => void;
  onOpenRecent: (rootPath: string) => void;
}

export function WorkspaceWelcome({
  recentWorkspaces,
  onPickWorkspace,
  onOpenRecent,
}: WorkspaceWelcomeProps) {
  const [demoIdx, setDemoIdx] = useState(0);
  const [isDemoPaused, setIsDemoPaused] = useState(false);

  useEffect(() => {
    if (isDemoPaused) return;
    const timer = window.setInterval(() => {
      setDemoIdx((prev) => (prev + 1) % DEMO_SAMPLES.length);
    }, 2600);
    return () => window.clearInterval(timer);
  }, [isDemoPaused]);

  const activeSample = DEMO_SAMPLES[demoIdx];

  return (
    <div className="relative flex h-full items-center justify-center overflow-y-auto bg-slate-950 p-6">
      <WelcomeBackdropCanvas />

      <div className="relative z-10 grid w-full max-w-4xl gap-6 lg:grid-cols-[1.15fr_0.95fr] lg:items-center">
        {/* Left Hero Card */}
        <div className="ref-animate-up rounded-2xl border border-slate-800/90 bg-slate-900/75 p-6 shadow-2xl backdrop-blur-md">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="ref-animate-pulse-ring flex h-11 w-11 items-center justify-center rounded-xl border border-indigo-500/30 bg-indigo-600/20 text-indigo-400 shadow-inner">
                <Layers className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-xl font-bold tracking-tight text-slate-100">
                  Referencer
                </h1>
                <p className="text-xs text-slate-400">
                  Schema-driven folders &amp; automatic file numbering
                </p>
              </div>
            </div>

            <span className="hidden items-center gap-1 rounded-full border border-slate-700/80 bg-slate-950/70 px-2.5 py-1 font-mono text-[10px] text-slate-400 sm:inline-flex">
              <span className="text-amber-300">Alt</span> KeyTips
            </span>
          </div>

          {/* Workflow Pipeline Pills */}
          <div
            style={{ animationDelay: '70ms' }}
            className="ref-animate-up mt-5 grid grid-cols-3 gap-2"
          >
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5 transition hover:border-slate-700">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-indigo-300">
                <span className="flex h-4 w-4 items-center justify-center rounded-full bg-indigo-500/20 font-mono text-[10px]">
                  1
                </span>
                File Deck
              </div>
              <p className="mt-1 text-[10px] leading-snug text-slate-400">
                Drop &amp; preview PDFs, sheets, docs
              </p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5 transition hover:border-slate-700">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-300">
                <span className="flex h-4 w-4 items-center justify-center rounded-full bg-amber-500/20 font-mono text-[10px]">
                  2
                </span>
                Schema Tree
              </div>
              <p className="mt-1 text-[10px] leading-snug text-slate-400">
                Auto-code folders &amp; prompt tags
              </p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5 transition hover:border-slate-700">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-300">
                <span className="flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500/20 font-mono text-[10px]">
                  3
                </span>
                Finalize
              </div>
              <p className="mt-1 text-[10px] leading-snug text-slate-400">
                Atomic disk write + full undo
              </p>
            </div>
          </div>

          {/* Primary Open CTA */}
          <button
            type="button"
            onClick={onPickWorkspace}
            data-keytip="W"
            data-keytip-label="Open Workspace"
            className="group ref-animate-up mt-5 flex w-full items-center justify-between rounded-xl border border-indigo-400/30 bg-indigo-600 px-4 py-3 text-sm font-semibold text-white shadow-lg shadow-indigo-950/50 transition-all duration-200 hover:-translate-y-0.5 hover:bg-indigo-500 hover:shadow-indigo-900/60 active:translate-y-0"
            style={{ animationDelay: '130ms' }}
          >
            <span className="flex items-center gap-2.5">
              <FolderOpen className="h-4 w-4 text-indigo-100" />
              Open Workspace Directory
            </span>
            <ArrowRight className="h-4 w-4 text-indigo-200 transition-transform duration-200 group-hover:translate-x-1" />
          </button>

          {/* Recent Workspaces */}
          {recentWorkspaces.length > 0 && (
            <div
              style={{ animationDelay: '190ms' }}
              className="ref-animate-up mt-6"
            >
              <div className="flex items-center justify-between">
                <h2 className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                  <Clock className="h-3 w-3 text-slate-500" />
                  Recent Workspaces
                </h2>
                <span className="text-[10px] text-slate-500">
                  {recentWorkspaces.length} saved
                </span>
              </div>

              <div className="mt-2 max-h-52 space-y-1.5 overflow-y-auto pr-0.5">
                {recentWorkspaces.map((rw, idx) => {
                  const { folderName, parentPath } = splitPathParts(rw.rootPath);
                  return (
                    <button
                      key={rw.rootPath}
                      type="button"
                      onClick={() => onOpenRecent(rw.rootPath)}
                      data-keytip={idx < 9 ? String(idx + 1) : undefined}
                      data-keytip-label={rw.rootPath}
                      style={{ animationDelay: `${220 + idx * 40}ms` }}
                      className="group ref-animate-up flex w-full items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-slate-950/65 px-3 py-2 text-left transition-all duration-150 hover:translate-x-0.5 hover:border-indigo-500/45 hover:bg-slate-900"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-slate-900 text-amber-400/85 group-hover:border-indigo-500/30 group-hover:text-indigo-300">
                          <Folder className="h-3.5 w-3.5" />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-xs font-medium text-slate-100">
                            {folderName}
                          </p>
                          {parentPath && (
                            <p className="truncate font-mono text-[10px] text-slate-500">
                              {parentPath}
                            </p>
                          )}
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-[10px] text-slate-500 group-hover:text-slate-300">
                        {new Date(rw.lastOpenedIso).toLocaleDateString()}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Right Live Animated Preview Showcase */}
        <div
          style={{ animationDelay: '150ms' }}
          onMouseEnter={() => setIsDemoPaused(true)}
          onMouseLeave={() => setIsDemoPaused(false)}
          className="ref-animate-up hidden rounded-2xl border border-slate-800/80 bg-slate-900/55 p-5 shadow-2xl backdrop-blur-md lg:block"
        >
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-indigo-300 uppercase">
              <Sparkles className="h-3.5 w-3.5" />
              Live Naming Preview
            </span>
            <div className="flex items-center gap-1">
              {DEMO_SAMPLES.map((s, idx) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setDemoIdx(idx)}
                  aria-label={`Preview ${s.extBadge} example`}
                  className={`h-1.5 rounded-full transition-all duration-300 ${
                    idx === demoIdx
                      ? 'w-5 bg-indigo-400'
                      : 'w-1.5 bg-slate-700 hover:bg-slate-600'
                  }`}
                />
              ))}
            </div>
          </div>

          <div
            key={activeSample.id}
            className="ref-animate-transform mt-4 space-y-3"
          >
            {/* Incoming raw file */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3">
              <div className="flex items-center justify-between text-[10px] text-slate-500 uppercase">
                <span>Incoming Deck File</span>
                <span
                  className={`rounded border px-1.5 py-0.2 font-mono font-semibold ${activeSample.badgeClass}`}
                >
                  {activeSample.extBadge}
                </span>
              </div>
              <div className="mt-1.5 flex items-center gap-2 font-mono text-xs text-slate-300">
                <FileText className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                <span className="truncate">{activeSample.rawName}</span>
              </div>
            </div>

            {/* Schema mapping indicator */}
            <div className="flex items-center gap-2 px-2 text-[11px] text-slate-400">
              <div className="h-px flex-1 bg-gradient-to-r from-transparent via-indigo-500/50 to-transparent" />
              <span className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-0.5 font-mono text-[10px] text-indigo-300">
                {activeSample.className}
              </span>
              <div className="h-px flex-1 bg-gradient-to-r from-transparent via-emerald-500/50 to-transparent" />
            </div>

            {/* Transformed Virtual Draft Output */}
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3">
              <div className="flex items-center justify-between text-[10px] text-emerald-300/90 uppercase">
                <span>Auto-Numbered Output</span>
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              </div>
              <p className="mt-1.5 truncate font-mono text-xs font-semibold text-emerald-200">
                {activeSample.schemaOut}
              </p>
            </div>
          </div>

          <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-slate-800/80 bg-slate-950/60 p-3 text-[11px] text-slate-400">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            <p className="leading-relaxed">
              Nothing touches your disk until you click{' '}
              <span className="font-medium text-emerald-300">Finalize</span> — edit
              drafts freely and undo any batch in one click.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

interface BaseFolderSetupProps {
  rootPath: string;
  baseFolderDraft: string;
  onChangeDraft: (value: string) => void;
  onBack: () => void;
  onCreate: () => void;
}

export function BaseFolderSetup({
  rootPath,
  baseFolderDraft,
  onChangeDraft,
  onBack,
  onCreate,
}: BaseFolderSetupProps) {
  let previewName = sanitizeWindowsName(baseFolderDraft, 'Organized_Vault');
  if (previewName.toLowerCase() === '.referencer') {
    previewName = '.referencer_Vault';
  }

  return (
    <div className="relative flex h-full items-center justify-center overflow-hidden bg-slate-950 p-6">
      <WelcomeBackdropCanvas />

      <div className="ref-animate-up relative z-10 w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/80 p-6 shadow-2xl backdrop-blur-md">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-indigo-500/30 bg-indigo-600/20 text-indigo-400">
            <FolderPlus className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-100">
              Create Your Base Folder
            </h2>
            <p className="text-[11px] text-slate-400">
              Isolated vault inside{' '}
              <span className="font-mono text-slate-300">{rootPath}</span>
            </p>
          </div>
        </div>

        <p className="mt-4 text-xs leading-relaxed text-slate-400">
          Everything you organize stays strictly inside this dedicated Base Folder.
          Existing files outside it stay untouched and hidden from File Explorer.
        </p>

        <div className="mt-4">
          <label className="mb-1.5 block text-xs font-medium text-slate-300">
            Base Folder Name
          </label>
          <input
            type="text"
            autoFocus
            value={baseFolderDraft}
            data-keytip="B"
            data-keytip-action="focus"
            data-keytip-label="Base Folder Name"
            onChange={(e) => onChangeDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && baseFolderDraft.trim()) onCreate();
            }}
            placeholder="e.g. Organized_Vault"
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 transition focus:border-indigo-500 focus:outline-none"
          />
        </div>

        {/* Live folder path preview */}
        <div className="mt-3 rounded-lg border border-slate-800 bg-slate-950/75 px-3 py-2 font-mono text-[11px] text-slate-400">
          <span className="text-slate-500">Target path: </span>
          <span className="break-all text-indigo-300">
            {rootPath.replace(/[\\/]+$/, '')}\{previewName}
          </span>
        </div>

        <div className="mt-5 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onBack}
            data-keytip="K"
            data-keytip-label="Back"
            className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-300 transition hover:bg-slate-800"
          >
            Back
          </button>
          <button
            type="button"
            disabled={!baseFolderDraft.trim()}
            onClick={onCreate}
            data-keytip="C"
            data-keytip-label="Create Base Folder"
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-40"
          >
            Create Base Folder &amp; Continue
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
