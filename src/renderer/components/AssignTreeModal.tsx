import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Folder, Search, X } from 'lucide-react';
import { getVisibleTreeNodeIds } from '../../core/search';
import type { ClassNode } from '../../core/types';

interface AssignTreeModalProps {
  isOpen: boolean;
  tree: ClassNode[];
  separator: string;
  fileCount: number;
  onAssign: (nodeId: string) => void;
  onClose: () => void;
}

export function AssignTreeModal({
  isOpen,
  tree,
  separator,
  fileCount,
  onAssign,
  onClose,
}: AssignTreeModalProps) {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [highlightedId, setHighlightedId] = useState<string | null>(null);

  const visibleNodeIds = useMemo(
    () => getVisibleTreeNodeIds(tree, query, separator),
    [tree, query, separator]
  );

  const isExpanded = (id: string) =>
    visibleNodeIds !== null ? true : expanded[id] !== false;

  const flatVisibleIds = useMemo(() => {
    const out: string[] = [];
    const walk = (nodes: ClassNode[]) => {
      for (const n of nodes) {
        if (visibleNodeIds && !visibleNodeIds.has(n.id)) continue;
        out.push(n.id);
        if (n.children.length > 0 && (visibleNodeIds !== null || expanded[n.id] !== false)) {
          walk(n.children);
        }
      }
    };
    walk(tree);
    return out;
  }, [tree, visibleNodeIds, expanded]);

  useEffect(() => {
    if (!isOpen) return;
    if (flatVisibleIds.length === 0) {
      setHighlightedId(null);
    } else if (!highlightedId || !flatVisibleIds.includes(highlightedId)) {
      setHighlightedId(flatVisibleIds[0]);
    }
  }, [isOpen, flatVisibleIds, highlightedId]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setQuery('');
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const toggleExpand = (id: string) => {
    setExpanded((prev) => ({ ...prev, [id]: !isExpanded(id) }));
  };

  const assignAndClose = (nodeId: string) => {
    onAssign(nodeId);
    setQuery('');
    onClose();
  };

  const renderNodes = (nodes: ClassNode[], prefix: string[], depth: number) =>
    nodes
      .filter((node) => !visibleNodeIds || visibleNodeIds.has(node.id))
      .map((node) => {
        const codeParts = [...prefix, String(node.index)];
        const code = codeParts.join(separator);
        const hasChildren = node.children.length > 0;
        const open = isExpanded(node.id);
        const isHighlighted = highlightedId === node.id;

        return (
          <div key={node.id}>
            <div
              onClick={() => assignAndClose(node.id)}
              onMouseEnter={() => setHighlightedId(node.id)}
              className={`group flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-xs transition ${
                isHighlighted
                  ? 'bg-indigo-600/25 text-indigo-100 ring-1 ring-indigo-500/40'
                  : 'text-slate-200 hover:bg-indigo-600/25 hover:text-indigo-100'
              }`}
              style={{ paddingLeft: `${8 + depth * 16}px` }}
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleExpand(node.id);
                }}
                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded hover:bg-slate-700/70 ${
                  hasChildren ? 'text-slate-400' : 'invisible'
                }`}
              >
                {open ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </button>

              <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400/90" />

              <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] font-medium text-indigo-300">
                {code}
              </span>

              <span className="min-w-0 flex-1 truncate font-medium">{node.name}</span>

              <span
                className={`shrink-0 text-[10px] font-medium text-indigo-300 ${
                  isHighlighted ? 'inline' : 'hidden group-hover:inline'
                }`}
              >
                Assign
              </span>
            </div>

            {hasChildren && open && renderNodes(node.children, codeParts, depth + 1)}
          </div>
        );
      });

  return (
    <div
      data-keytip-modal="true"
      onClick={() => {
        setQuery('');
        onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (flatVisibleIds.length > 0) {
            const idx = highlightedId ? flatVisibleIds.indexOf(highlightedId) : -1;
            setHighlightedId(
              flatVisibleIds[Math.min(flatVisibleIds.length - 1, idx + 1)]
            );
          }
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (flatVisibleIds.length > 0) {
            const idx = highlightedId ? flatVisibleIds.indexOf(highlightedId) : 0;
            setHighlightedId(flatVisibleIds[Math.max(0, idx - 1)]);
          }
        } else if (e.key === 'Enter' && highlightedId) {
          const targetTag = (e.target as HTMLElement | null)?.tagName;
          if (targetTag === 'BUTTON' || targetTag === 'A') return;
          e.preventDefault();
          assignAndClose(highlightedId);
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[75vh] w-full max-w-md flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-950 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Assign {fileCount} {fileCount === 1 ? 'File' : 'Files'}
            </h2>
            <p className="text-[11px] text-slate-400">
              Click a folder in the tree below
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setQuery('');
              onClose();
            }}
            data-keytip="C"
            data-keytip-label="Close"
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="border-b border-slate-800 px-3 py-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              data-keytip="S"
              data-keytip-action="focus"
              data-keytip-label="Search Classes"
              placeholder="Search tree..."
              className="w-full rounded-md border border-slate-700 bg-slate-900 py-1.5 pr-7 pl-8 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute top-1/2 right-2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2">
          {tree.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">
              No classes in tree yet.
            </div>
          ) : flatVisibleIds.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">
              No classes match &ldquo;{query}&rdquo;.
            </div>
          ) : (
            <div className="space-y-0.5">{renderNodes(tree, [], 0)}</div>
          )}
        </div>
      </div>
    </div>
  );
}
