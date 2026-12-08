import { useEffect, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import {
  normalizeAutoMatchRule,
  parseExtensionsInput,
  parseKeywordsInput,
} from '../../core/routing';
import type { ClassAutoMatchRule } from '../../core/types';

interface AutoMatchEditorProps {
  rule?: ClassAutoMatchRule | null;
  compact?: boolean;
  onChange: (nextRule: ClassAutoMatchRule | null) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
}

/**
 * Shared compact editor for per-class Smart Auto-Routing rules (keywords,
 * Any/All match mode, and optional file extensions).
 */
export function AutoMatchEditor({
  rule,
  compact = false,
  onChange,
  onKeyDown,
}: AutoMatchEditorProps) {
  const [kwText, setKwText] = useState(() => (rule?.keywords ?? []).join(', '));
  const [excludeText, setExcludeText] = useState(() =>
    (rule?.excludeKeywords ?? []).join(', ')
  );
  const [extText, setExtText] = useState(() => (rule?.extensions ?? []).join(', '));
  const [matchMode, setMatchMode] = useState<'any' | 'all'>(
    rule?.matchMode === 'all' ? 'all' : 'any'
  );

  // Sync draft text only when rule changes externally (e.g. Clear / Undo)
  const serializedRule = JSON.stringify(normalizeAutoMatchRule(rule));
  useEffect(() => {
    const curNormalized = normalizeAutoMatchRule({
      keywords: parseKeywordsInput(kwText),
      excludeKeywords: parseKeywordsInput(excludeText),
      matchMode,
      extensions: parseExtensionsInput(extText),
    });
    if (JSON.stringify(curNormalized) !== serializedRule) {
      setKwText((rule?.keywords ?? []).join(', '));
      setExcludeText((rule?.excludeKeywords ?? []).join(', '));
      setExtText((rule?.extensions ?? []).join(', '));
      setMatchMode(rule?.matchMode === 'all' ? 'all' : 'any');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serializedRule]);

  const emit = (
    nextKw: string,
    nextExt: string,
    nextMode: 'any' | 'all',
    nextExclude: string
  ) => {
    onChange(
      normalizeAutoMatchRule({
        keywords: parseKeywordsInput(nextKw),
        excludeKeywords: parseKeywordsInput(nextExclude),
        matchMode: nextMode,
        extensions: parseExtensionsInput(nextExt),
      })
    );
  };

  const ignoredSepKeywords = kwText
    .split(/[,\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && /^[-_.\s]+$/.test(s));

  return (
    <div
      className={`rounded-lg border border-slate-800/90 bg-slate-950/70 ${
        compact ? 'space-y-1.5 p-2' : 'space-y-2 p-2.5'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 text-[10px] font-semibold tracking-wider text-indigo-300 uppercase">
          <Sparkles className="h-3 w-3" />
          Auto-Route Rule
        </span>

        <div className="flex items-center gap-1.5">
          <div className="flex rounded border border-slate-800 bg-slate-900 p-0.5 text-[10px]">
            <button
              type="button"
              onClick={() => {
                setMatchMode('any');
                emit(kwText, extText, 'any', excludeText);
              }}
              className={`rounded px-1.5 py-0.5 transition ${
                matchMode === 'any'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
              title="Match if ANY keyword appears in filename"
            >
              Any
            </button>
            <button
              type="button"
              onClick={() => {
                setMatchMode('all');
                emit(kwText, extText, 'all', excludeText);
              }}
              className={`rounded px-1.5 py-0.5 transition ${
                matchMode === 'all'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
              title="Match only if ALL keywords appear in filename"
            >
              All
            </button>
          </div>

          {(kwText.trim() || extText.trim() || excludeText.trim()) && (
            <button
              type="button"
              onClick={() => {
                setKwText('');
                setExcludeText('');
                setExtText('');
                setMatchMode('any');
                onChange(null);
              }}
              className="rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
              title="Clear auto-route rule"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      <div className={compact ? 'space-y-1.5' : 'grid grid-cols-12 gap-2'}>
        <div className={compact ? '' : 'col-span-8'}>
          <input
            type="text"
            value={kwText}
            onChange={(e) => {
              const val = e.target.value;
              setKwText(val);
              emit(val, extText, matchMode, excludeText);
            }}
            onKeyDown={onKeyDown}
            placeholder="Keywords (e.g. sbi, gstr-1, statement)"
            className="w-full rounded border border-slate-800 bg-slate-900/90 px-2 py-1 text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
          />
        </div>
        <div className={compact ? '' : 'col-span-4'}>
          <input
            type="text"
            value={extText}
            onChange={(e) => {
              const val = e.target.value;
              setExtText(val);
              emit(kwText, val, matchMode, excludeText);
            }}
            onKeyDown={onKeyDown}
            placeholder="Ext (e.g. .pdf, .csv)"
            className="w-full rounded border border-slate-800 bg-slate-900/90 px-2 py-1 font-mono text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
          />
        </div>
      </div>

      <input
        type="text"
        value={excludeText}
        onChange={(e) => {
          const val = e.target.value;
          setExcludeText(val);
          emit(kwText, extText, matchMode, val);
        }}
        onKeyDown={onKeyDown}
        placeholder="Exclude keywords (optional, e.g. gstr-1, draft)"
        className={`w-full rounded border bg-slate-900/90 px-2 py-1 text-[11px] text-slate-100 placeholder:text-slate-500 focus:outline-none ${
          excludeText.trim()
            ? 'border-rose-500/40 focus:border-rose-400'
            : 'border-slate-800 focus:border-indigo-500'
        }`}
      />
      {ignoredSepKeywords.length > 0 && (
        <p className="text-[10px] text-amber-300/90">
          Separator-only keyword ({ignoredSepKeywords.join(', ')}) has no letters/digits and is ignored.
        </p>
      )}
    </div>
  );
}
