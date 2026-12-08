import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ExternalLink,
  Eye,
  Maximize2,
  Minimize2,
  PanelRightClose,
  Pencil,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { ExplorerPreviewResult, PreviewDetailMode } from '../../core/types';

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function excelColLabel(index: number): string {
  let label = '';
  let n = index + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label;
}

const ALLOWED_WORD_TAGS = new Set([
  'P',
  'BR',
  'STRONG',
  'B',
  'EM',
  'I',
  'U',
  'S',
  'SUB',
  'SUP',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'UL',
  'OL',
  'LI',
  'BLOCKQUOTE',
  'PRE',
  'CODE',
  'TABLE',
  'THEAD',
  'TBODY',
  'TFOOT',
  'TR',
  'TH',
  'TD',
  'A',
  'IMG',
  'HR',
  'SPAN',
  'DIV',
]);

function sanitizeWordHtml(html: string): string {
  if (typeof DOMParser === 'undefined') return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');

  const cleanNode = (node: Node): Node | null => {
    if (node.nodeType === Node.TEXT_NODE) {
      return document.createTextNode(node.textContent ?? '');
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return null;
    const el = node as Element;
    const tag = el.tagName.toUpperCase();

    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'IFRAME' || tag === 'OBJECT' || tag === 'EMBED' || tag === 'SVG') {
      return null;
    }

    if (!ALLOWED_WORD_TAGS.has(tag)) {
      const frag = document.createDocumentFragment();
      for (const child of Array.from(el.childNodes)) {
        const cleaned = cleanNode(child);
        if (cleaned) frag.appendChild(cleaned);
      }
      return frag;
    }

    const out = document.createElement(tag.toLowerCase());
    if (tag === 'A') {
      const href = el.getAttribute('href')?.trim() ?? '';
      if (href.startsWith('#') || /^https?:\/\//i.test(href)) {
        out.setAttribute('href', href);
        out.setAttribute('rel', 'noopener noreferrer');
      }
    } else if (tag === 'IMG') {
      const src = el.getAttribute('src')?.trim() ?? '';
      if (/^data:image\/(?:png|jpeg|jpg|gif|webp);base64,/i.test(src)) {
        out.setAttribute('src', src);
      }
      const alt = el.getAttribute('alt');
      if (alt) out.setAttribute('alt', alt);
    } else if (tag === 'TD' || tag === 'TH') {
      const colspan = el.getAttribute('colspan');
      const rowspan = el.getAttribute('rowspan');
      if (colspan && /^\d+$/.test(colspan)) out.setAttribute('colspan', colspan);
      if (rowspan && /^\d+$/.test(rowspan)) out.setAttribute('rowspan', rowspan);
    }

    for (const child of Array.from(el.childNodes)) {
      const cleaned = cleanNode(child);
      if (cleaned) out.appendChild(cleaned);
    }
    return out;
  };

  const container = document.createElement('div');
  for (const child of Array.from(doc.body.childNodes)) {
    const cleaned = cleanNode(child);
    if (cleaned) container.appendChild(cleaned);
  }
  return container.innerHTML;
}

interface FilePreviewPanelProps {
  title: string;
  subtitle?: string;
  headerBadge?: string;
  preview: ExplorerPreviewResult | null;
  detailMode?: PreviewDetailMode;
  onChangeDetailMode?: (mode: PreviewDetailMode) => void;
  loading: boolean;
  error: string | null;
  canRename?: boolean;
  onRename?: (newName: string) => Promise<void> | void;
  onOpenExternal?: () => void;
  isExpanded?: boolean;
  onToggleExpand?: () => void;
  onClose?: () => void;
  onCollapse?: () => void;
  emptyMessage?: string;
}

function getDefaultZoomForPreview(
  kind: ExplorerPreviewResult['kind'] | undefined,
  detailMode: PreviewDetailMode
): number {
  if (detailMode === 'full') return 1;
  if (kind === 'image') return 1.35;
  if (kind === 'text' || kind === 'excel' || kind === 'word' || kind === 'pptx') {
    return 1.15;
  }
  return 1;
}

export function FilePreviewPanel({
  title,
  subtitle,
  headerBadge,
  preview,
  detailMode = 'focused',
  onChangeDetailMode,
  loading,
  error,
  canRename = false,
  onRename,
  onOpenExternal,
  isExpanded,
  onToggleExpand,
  onClose,
  onCollapse,
  emptyMessage = 'Select any file to preview it here.',
}: FilePreviewPanelProps) {
  const [activeExcelSheetIdx, setActiveExcelSheetIdx] = useState(0);
  const [zoom, setZoom] = useState(() =>
    getDefaultZoomForPreview(preview?.kind, detailMode)
  );
  const [renameActive, setRenameActive] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const renameDoneRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentScrollRef = useRef<HTMLDivElement | null>(null);
  const panStateRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  }>({ active: false, startX: 0, startY: 0, scrollLeft: 0, scrollTop: 0 });

  useEffect(() => {
    setActiveExcelSheetIdx(0);
    setRenameActive(false);
  }, [preview]);

  useEffect(() => {
    setZoom(getDefaultZoomForPreview(preview?.kind, detailMode));
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
      scrollRef.current.scrollLeft = 0;
    }
    if (contentScrollRef.current) {
      contentScrollRef.current.scrollTop = 0;
      contentScrollRef.current.scrollLeft = 0;
    }
  }, [preview, detailMode]);

  useEffect(() => {
    setRenameActive(false);
  }, [title]);

  const adjustZoom = (delta: number) => {
    setZoom((z) => {
      const next = Math.round((z + delta) * 100) / 100;
      return Math.max(0.25, Math.min(4, next));
    });
  };

  const commitRename = async () => {
    if (renameDoneRef.current || !renameActive) return;
    renameDoneRef.current = true;
    const trimmed = renameDraft.trim();
    setRenameActive(false);
    if (!trimmed || trimmed === title || !onRename) return;
    await onRename(trimmed);
  };

  const resultKind = preview?.kind;
  const supportsZoomControls =
    resultKind === 'image' ||
    resultKind === 'text' ||
    resultKind === 'excel' ||
    resultKind === 'word' ||
    resultKind === 'pptx';

  const sanitizedWordHtml = useMemo(() => {
    if (preview?.kind !== 'word') return '';
    return sanitizeWordHtml(preview.html || '<p><em>Empty document</em></p>');
  }, [preview?.kind === 'word' ? preview.html : '']);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !supportsZoomControls) return;
    const onNativeWheel = (e: WheelEvent) => {
      if (resultKind === 'image' || e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        adjustZoom(e.deltaY < 0 ? 0.15 : -0.15);
      }
    };
    el.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', onNativeWheel);
  }, [supportsZoomControls, resultKind]);

  if (!title && !loading) {
    return (
      <div className="flex h-full flex-col bg-slate-900/60">
        <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
          <div className="flex items-center gap-1.5">
            <Eye className="h-3.5 w-3.5 text-indigo-400" />
            <h2 className="text-xs font-semibold tracking-wider text-slate-300 uppercase">
              File Preview
            </h2>
          </div>
          {onCollapse && (
            <button
              type="button"
              onClick={onCollapse}
              data-keytip="PC"
              data-keytip-label="Collapse Preview"
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              title="Collapse preview panel"
            >
              <PanelRightClose className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <Eye className="h-7 w-7 text-slate-700" />
          <p className="mt-2 text-xs text-slate-400">{emptyMessage}</p>
        </div>
      </div>
    );
  }

  return (
    <div
      data-keyboard-region="preview"
      className="flex h-full flex-col bg-slate-950"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/80 px-3 py-2">
        <div className="min-w-0 flex-1">
          {renameActive ? (
            <input
              type="text"
              autoFocus
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={() => void commitRename()}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void commitRename();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  renameDoneRef.current = true;
                  setRenameActive(false);
                }
              }}
              className="w-full rounded border border-indigo-500 bg-slate-950 px-2 py-0.5 text-xs text-slate-100 focus:outline-none"
            />
          ) : (
            <div className="flex items-center gap-1.5">
              <p className="truncate text-xs font-semibold text-slate-100">{title}</p>
              {headerBadge && (
                <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.2 font-mono text-[9px] text-indigo-300 uppercase">
                  {headerBadge}
                </span>
              )}
            </div>
          )}
          <p className="truncate font-mono text-[10px] text-slate-400">
            {subtitle}
            {resultKind === 'image'
              ? ' · Scroll to zoom, drag to pan'
              : supportsZoomControls
                ? ' · Ctrl+Scroll to zoom'
                : ''}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {onChangeDetailMode && preview && preview.kind !== 'unsupported' && (
            <div className="mr-1 flex rounded border border-slate-700 bg-slate-900 p-0.5 text-[10px]">
              <button
                type="button"
                onClick={() => onChangeDetailMode('focused')}
                data-keytip="PF"
                data-keytip-label="Focused Top View"
                className={`rounded px-1.5 py-0.5 font-medium transition ${
                  detailMode === 'focused'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
                title="Focused top view (zoomed in, lightweight excerpt)"
              >
                Focused
              </button>
              <button
                type="button"
                onClick={() => onChangeDetailMode('full')}
                data-keytip="PL"
                data-keytip-label="Full Preview"
                className={`rounded px-1.5 py-0.5 font-medium transition ${
                  detailMode === 'full'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
                title="Load full preview"
              >
                Full
              </button>
            </div>
          )}

          {supportsZoomControls && (
            <div className="mr-1 flex items-center rounded border border-slate-700 bg-slate-900 text-[11px]">
              <button
                type="button"
                onClick={() => adjustZoom(-0.15)}
                data-keytip="PU"
                data-keytip-label="Zoom Out"
                className="px-1.5 py-1 text-slate-300 hover:bg-slate-800 hover:text-white"
                title="Zoom out"
              >
                <ZoomOut className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() =>
                  setZoom(getDefaultZoomForPreview(preview?.kind, detailMode))
                }
                data-keytip="P0"
                data-keytip-label="Reset Zoom"
                className="min-w-[44px] border-x border-slate-700 px-1.5 py-0.5 font-mono text-[10px] text-slate-200 hover:bg-slate-800"
                title="Reset zoom"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                onClick={() => adjustZoom(0.15)}
                data-keytip="PI"
                data-keytip-label="Zoom In"
                className="px-1.5 py-1 text-slate-300 hover:bg-slate-800 hover:text-white"
                title="Zoom in"
              >
                <ZoomIn className="h-3 w-3" />
              </button>
            </div>
          )}

          {canRename && onRename && !renameActive && (
            <button
              type="button"
              onClick={() => {
                renameDoneRef.current = false;
                setRenameDraft(title);
                setRenameActive(true);
              }}
              data-keytip="PR"
              data-keytip-label="Rename Preview"
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
              title="Rename file"
            >
              <Pencil className="h-3 w-3" />
              Rename
            </button>
          )}

          {onOpenExternal && (
            <button
              type="button"
              onClick={onOpenExternal}
              data-keytip="PO"
              data-keytip-label="Open Externally"
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
              title="Open in default app"
            >
              <ExternalLink className="h-3 w-3" />
              Open
            </button>
          )}

          {onToggleExpand && (
            <button
              type="button"
              onClick={onToggleExpand}
              data-keytip="PX"
              data-keytip-label={isExpanded ? 'Restore Preview' : 'Expand Preview'}
              className="rounded border border-slate-700 bg-slate-900 p-1 text-slate-300 hover:bg-slate-800 hover:text-white"
              title={isExpanded ? 'Restore preview size' : 'Expand preview'}
            >
              {isExpanded ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
            </button>
          )}

          {onCollapse && (
            <button
              type="button"
              onClick={onCollapse}
              data-keytip="PC"
              data-keytip-label="Collapse Preview"
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              title="Collapse preview panel"
            >
              <PanelRightClose className="h-3.5 w-3.5" />
            </button>
          )}

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              data-keytip="PQ"
              data-keytip-label="Close Preview"
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              title="Close preview (Space / Esc)"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <div
        ref={scrollRef}
        onMouseDown={(e) => {
          if (resultKind !== 'image' || zoom <= 1) return;
          const scroller = scrollRef.current;
          if (!scroller) return;
          panStateRef.current = {
            active: true,
            startX: e.clientX,
            startY: e.clientY,
            scrollLeft: scroller.scrollLeft,
            scrollTop: scroller.scrollTop,
          };
        }}
        onMouseMove={(e) => {
          if (!panStateRef.current.active) return;
          const scroller = scrollRef.current;
          if (!scroller) return;
          scroller.scrollLeft =
            panStateRef.current.scrollLeft - (e.clientX - panStateRef.current.startX);
          scroller.scrollTop =
            panStateRef.current.scrollTop - (e.clientY - panStateRef.current.startY);
        }}
        onMouseUp={() => {
          panStateRef.current.active = false;
        }}
        onMouseLeave={() => {
          panStateRef.current.active = false;
        }}
        className={`flex min-h-0 flex-1 overflow-auto p-3 ${
          resultKind === 'image' && (zoom > 1 || detailMode === 'focused')
            ? 'cursor-grab items-start justify-start active:cursor-grabbing'
            : 'items-center justify-center'
        }`}
      >
        {loading ? (
          <p className="text-xs text-slate-400">Loading preview...</p>
        ) : error ? (
          <p className="text-xs text-rose-300">{error}</p>
        ) : preview?.kind === 'image' ? (
          <img
            src={preview.previewUrl ?? preview.dataUrl}
            alt={title}
            decoding="async"
            draggable={false}
            onDoubleClick={() =>
              setZoom((z) =>
                z === 1 ? 2 : 1
              )
            }
            style={
              zoom === 1 && detailMode === 'full'
                ? undefined
                : { width: `${Math.round(zoom * 100)}%` }
            }
            className={`rounded border border-slate-800 object-contain select-none ${
              zoom === 1 && detailMode === 'full'
                ? 'max-h-full max-w-full'
                : 'h-auto max-w-none shrink-0'
            }`}
          />
        ) : preview?.kind === 'pdf' ? (
          <iframe
            key={preview.previewUrl ?? preview.dataUrl}
            src={`${preview.previewUrl ?? preview.dataUrl}${
              detailMode === 'focused' ? '#page=1&zoom=135' : '#view=FitH'
            }`}
            title={title}
            className="h-full w-full rounded border border-slate-800 bg-white"
          />
        ) : preview?.kind === 'text' ? (
          <div
            ref={contentScrollRef}
            tabIndex={-1}
            className="h-full w-full overflow-auto rounded border border-slate-800 bg-slate-900/70 p-3 focus:outline-none"
          >
            {preview.truncated && (
              <div className="mb-2 flex items-center justify-between gap-2 rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[10px] text-amber-200">
                <span>
                  Showing first {detailMode === 'focused' ? '32 KB' : '256 KB'} of file.
                </span>
                {detailMode === 'focused' && onChangeDetailMode && (
                  <button
                    type="button"
                    onClick={() => onChangeDetailMode('full')}
                    className="font-semibold text-amber-100 underline hover:text-white"
                  >
                    Load Full
                  </button>
                )}
              </div>
            )}
            <pre
              style={{ zoom }}
              className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-slate-200"
            >
              {preview.text || '(Empty file)'}
            </pre>
          </div>
        ) : preview?.kind === 'excel' ? (
          <div className="flex h-full w-full flex-col overflow-hidden rounded border border-slate-800 bg-slate-900/70">
            {preview.sheets.length === 0 ? (
              <p className="p-4 text-xs text-slate-400">Workbook has no sheets.</p>
            ) : (
              (() => {
                const sheets = preview.sheets;
                const safeIdx = Math.min(activeExcelSheetIdx, sheets.length - 1);
                const sheet = sheets[safeIdx];
                const colCount = Math.max(
                  sheet.totalCols,
                  sheet.rows.reduce((m, r) => Math.max(m, r.length), 0)
                );
                const isCapped = Boolean(
                  preview.truncatedSheets || sheet.truncatedRows || sheet.truncatedCols
                );
                return (
                  <>
                    <div className="flex items-center gap-1 overflow-x-auto border-b border-slate-800 bg-slate-950 px-2 py-1.5">
                      {sheets.map((s, idx) => (
                        <button
                          key={`${s.name}-${idx}`}
                          type="button"
                          onClick={() => setActiveExcelSheetIdx(idx)}
                          className={`shrink-0 rounded px-2.5 py-1 text-[11px] font-medium transition ${
                            idx === safeIdx
                              ? 'bg-indigo-600 text-white'
                              : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                          }`}
                        >
                          {s.name}
                        </button>
                      ))}
                      {isCapped && (
                        <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 px-2 text-[10px] text-amber-300">
                          <span>
                            {sheet.rows.length}×{colCount}
                            {preview.truncatedSheets && preview.totalSheets
                              ? ` (${sheets.length}/${preview.totalSheets} sheets)`
                              : ''}
                          </span>
                          {detailMode === 'focused' && onChangeDetailMode && (
                            <button
                              type="button"
                              onClick={() => onChangeDetailMode('full')}
                              className="font-semibold text-amber-100 underline hover:text-white"
                            >
                              Load Full
                            </button>
                          )}
                        </span>
                      )}
                    </div>
                    <div ref={contentScrollRef} className="min-h-0 flex-1 overflow-auto">
                      {sheet.rows.length === 0 ? (
                        <p className="p-4 text-xs text-slate-500">Sheet is empty.</p>
                      ) : (
                        <table
                          style={{ zoom }}
                          className="w-full border-collapse text-left font-mono text-[11px]"
                        >
                          <thead className="sticky top-0 z-10 bg-slate-950 text-slate-400">
                            <tr>
                              <th className="w-10 border border-slate-800 px-2 py-1 text-center text-[10px]">
                                #
                              </th>
                              {Array.from({ length: colCount }, (_, c) => (
                                <th
                                  key={c}
                                  className="min-w-[90px] border border-slate-800 px-2 py-1 font-semibold"
                                >
                                  {excelColLabel(c)}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {sheet.rows.map((row, rIdx) => (
                              <tr
                                key={rIdx}
                                className="even:bg-slate-900/40 hover:bg-slate-800/50"
                              >
                                <td className="border border-slate-800 bg-slate-950/60 px-2 py-1 text-center text-[10px] text-slate-500">
                                  {rIdx + 1}
                                </td>
                                {Array.from({ length: colCount }, (_, cIdx) => (
                                  <td
                                    key={cIdx}
                                    className="max-w-[260px] truncate border border-slate-800 px-2 py-1 text-slate-200"
                                    title={row[cIdx] ?? ''}
                                  >
                                    {row[cIdx] ?? ''}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  </>
                );
              })()
            )}
          </div>
        ) : preview?.kind === 'word' ? (
          <div
            ref={contentScrollRef}
            className="h-full w-full overflow-auto rounded border border-slate-800 bg-white p-6"
          >
            {preview.truncated && (
              <div className="mb-3 flex items-center justify-between gap-2 rounded border border-amber-300 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-900">
                <span>Showing focused top excerpt of document.</span>
                {detailMode === 'focused' && onChangeDetailMode && (
                  <button
                    type="button"
                    onClick={() => onChangeDetailMode('full')}
                    className="font-semibold underline hover:text-amber-700"
                  >
                    Load Full
                  </button>
                )}
              </div>
            )}
            <div
              style={{ zoom }}
              className="referencer-word-doc mx-auto max-w-3xl"
              dangerouslySetInnerHTML={{
                __html: sanitizedWordHtml,
              }}
            />
          </div>
        ) : preview?.kind === 'pptx' ? (
          <div
            ref={contentScrollRef}
            className="h-full w-full space-y-3 overflow-y-auto pr-1"
          >
            <div style={{ zoom }} className="space-y-3">
              {preview.truncated && (
                <div className="flex items-center justify-between gap-2 rounded border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
                  <span>
                    Showing first {preview.slides.length} of {preview.totalSlides} slides.
                  </span>
                  {detailMode === 'focused' && onChangeDetailMode && (
                    <button
                      type="button"
                      onClick={() => onChangeDetailMode('full')}
                      className="font-semibold text-amber-100 underline hover:text-white"
                    >
                      Load Full
                    </button>
                  )}
                </div>
              )}
              {preview.slides.length === 0 ? (
                <p className="text-xs text-slate-400">Presentation has no slides.</p>
              ) : (
                preview.slides.map((slide) => (
                  <div
                    key={slide.slideNumber}
                    className="rounded-lg border border-slate-800 bg-slate-900/80 p-3.5"
                  >
                    <div className="flex items-center gap-2 border-b border-slate-800 pb-2">
                      <span className="rounded bg-indigo-600/25 px-2 py-0.5 font-mono text-[10px] font-semibold text-indigo-300">
                        Slide {slide.slideNumber}
                      </span>
                      <h4 className="min-w-0 flex-1 truncate text-xs font-semibold text-slate-100">
                        {slide.title || '(Untitled slide)'}
                      </h4>
                    </div>

                    {slide.paragraphs.length > 0 && (
                      <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-slate-300">
                        {slide.paragraphs.map((p, pIdx) => (
                          <li key={pIdx}>{p}</li>
                        ))}
                      </ul>
                    )}

                    {slide.tables.map((table, tIdx) => (
                      <div key={tIdx} className="mt-2.5 overflow-x-auto">
                        <table className="w-full border-collapse text-left text-[11px]">
                          <tbody>
                            {table.map((row, rIdx) => (
                              <tr key={rIdx} className="even:bg-slate-950/40">
                                {row.map((cell, cIdx) => (
                                  <td
                                    key={cIdx}
                                    className="border border-slate-700 px-2 py-1 text-slate-200"
                                  >
                                    {cell}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ))}

                    {slide.images.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        {slide.images.map((src, iIdx) => (
                          <img
                            key={iIdx}
                            src={src}
                            alt={`Slide ${slide.slideNumber} image ${iIdx + 1}`}
                            className="max-h-36 rounded border border-slate-700 object-contain"
                          />
                        ))}
                      </div>
                    )}

                    {slide.notes && (
                      <div className="mt-2.5 rounded border border-slate-800 bg-slate-950/70 px-2.5 py-1.5 text-[11px] text-slate-400">
                        <span className="font-semibold text-slate-300">Notes: </span>
                        {slide.notes}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        ) : preview?.kind === 'unsupported' ? (
          <div className="text-center">
            <p className="text-xs text-slate-300">{preview.reason}</p>
            {onOpenExternal && (
              <button
                type="button"
                onClick={onOpenExternal}
                className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open in Default App
              </button>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
