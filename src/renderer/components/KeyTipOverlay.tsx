import { useCallback, useEffect, useRef, useState } from 'react';

interface KeyTipItem {
  code: string;
  label: string;
  el: HTMLElement;
  action: 'click' | 'focus';
  disabled: boolean;
  top: number;
  left: number;
}

function isElementDisabled(el: HTMLElement): boolean {
  if ((el as HTMLButtonElement).disabled) return true;
  if (el.getAttribute('aria-disabled') === 'true') return true;
  return false;
}

function isElementVisible(el: HTMLElement): boolean {
  const style = getComputedStyle(el);
  if (
    style.display === 'none' ||
    style.visibility === 'hidden' ||
    Number(style.opacity) === 0
  ) {
    return false;
  }
  if (el.getClientRects().length === 0) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  if (
    rect.bottom <= 0 ||
    rect.right <= 0 ||
    rect.top >= window.innerHeight ||
    rect.left >= window.innerWidth
  ) {
    return false;
  }
  return true;
}

function collectVisibleKeyTips(): KeyTipItem[] {
  const modals = Array.from(
    document.querySelectorAll<HTMLElement>('[data-keytip-modal="true"]')
  ).filter((m) => isElementVisible(m));
  const root: ParentNode = modals.length > 0 ? modals[modals.length - 1] : document;

  const nodes = Array.from(root.querySelectorAll<HTMLElement>('[data-keytip]'));
  const items: KeyTipItem[] = [];
  const seenCodes = new Set<string>();

  for (const el of nodes) {
    const rawCode = el.dataset.keytip?.trim().toUpperCase();
    if (!rawCode || seenCodes.has(rawCode)) continue;
    if (!isElementVisible(el)) continue;

    seenCodes.add(rawCode);
    const rect = el.getBoundingClientRect();
    const pos = el.dataset.keytipPos;
    const isLargeContainer = rect.height > 100;

    let top: number;
    let left: number;
    if (pos === 'top-right') {
      top = Math.max(4, rect.top + 6);
      left = Math.min(window.innerWidth - 40, rect.right - 28);
    } else if (pos === 'top-left' || isLargeContainer) {
      top = Math.max(4, rect.top + 6);
      left = Math.max(4, rect.left + 8);
    } else {
      top = Math.min(window.innerHeight - 22, Math.max(4, rect.bottom - 9));
      left = Math.min(
        window.innerWidth - 40,
        Math.max(4, rect.left + Math.min(10, Math.floor(rect.width * 0.25)))
      );
    }

    const action: 'click' | 'focus' =
      el.dataset.keytipAction === 'focus' ? 'focus' : 'click';
    const label =
      el.dataset.keytipLabel ||
      el.getAttribute('title') ||
      el.textContent?.trim() ||
      rawCode;

    items.push({
      code: rawCode,
      label,
      el,
      action,
      disabled: isElementDisabled(el),
      top,
      left,
    });
  }

  return items;
}

function triggerKeyTipElement(item: KeyTipItem) {
  const { el, action } = item;
  if (action === 'focus') {
    el.focus();
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      el.select();
    }
    return;
  }

  if (el instanceof HTMLSelectElement) {
    el.focus();
    try {
      el.showPicker?.();
    } catch {
      // Fallback when browser denies programmatic picker
    }
    return;
  }

  el.focus();
  el.click();
}

/**
 * Global Excel-style Alt KeyTips overlay.
 * Tap `Alt` to toggle shortcut badges across visible controls, or hold `Alt+<key>`
 * to jump directly without leaving keyboard focus.
 */
export function KeyTipOverlay() {
  const [isActive, setIsActive] = useState(false);
  const [buffer, setBuffer] = useState('');
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [items, setItems] = useState<KeyTipItem[]>([]);

  const isActiveRef = useRef(false);
  const bufferRef = useRef('');
  const altTapCandidateRef = useRef(false);
  const altDismissOnUpRef = useRef(false);

  isActiveRef.current = isActive;
  bufferRef.current = buffer;

  const refreshItems = useCallback(() => {
    setItems(collectVisibleKeyTips());
  }, []);

  const closeKeyTips = useCallback(() => {
    isActiveRef.current = false;
    bufferRef.current = '';
    setIsActive(false);
    setBuffer('');
    setStatusNotice(null);
    setItems([]);
  }, []);

  const openKeyTips = useCallback((initialBuffer = '') => {
    isActiveRef.current = true;
    bufferRef.current = initialBuffer;
    setIsActive(true);
    setBuffer(initialBuffer);
    setStatusNotice(null);
    setItems(collectVisibleKeyTips());
  }, []);

  const processChordChar = useCallback(
    (char: string, startFromClosed: boolean): boolean => {
      const currentList = startFromClosed
        ? collectVisibleKeyTips()
        : items.length > 0
          ? items
          : collectVisibleKeyTips();

      const nextBuf = (startFromClosed ? '' : bufferRef.current) + char;
      const matches = currentList.filter((item) => item.code.startsWith(nextBuf));

      if (matches.length === 0) {
        if (!startFromClosed) {
          setStatusNotice(`No shortcut matching "${nextBuf}"`);
        }
        return false;
      }

      const exact = matches.find((item) => item.code === nextBuf);
      if (exact && matches.length === 1) {
        if (exact.disabled) {
          if (startFromClosed) openKeyTips('');
          setStatusNotice(`"${exact.label}" is currently disabled`);
          return true;
        }
        closeKeyTips();
        triggerKeyTipElement(exact);
        return true;
      }

      // If exact match exists cleanly while no longer prefix shares it
      if (exact && !matches.some((m) => m.code !== nextBuf && m.code.startsWith(nextBuf))) {
        if (exact.disabled) {
          if (startFromClosed) openKeyTips('');
          setStatusNotice(`"${exact.label}" is currently disabled`);
          return true;
        }
        closeKeyTips();
        triggerKeyTipElement(exact);
        return true;
      }

      // Narrow to prefix group (e.g. 'F', 'P', 'E', 'B')
      if (!isActiveRef.current) {
        openKeyTips(nextBuf);
      } else {
        bufferRef.current = nextBuf;
        setBuffer(nextBuf);
        setStatusNotice(null);
        setItems(currentList);
      }
      return true;
    },
    [items, openKeyTips, closeKeyTips]
  );

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Alt' && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (e.repeat) {
          e.preventDefault();
          return;
        }
        if (isActiveRef.current) {
          altDismissOnUpRef.current = true;
          altTapCandidateRef.current = false;
        } else {
          altTapCandidateRef.current = true;
          altDismissOnUpRef.current = false;
        }
        return;
      }

      // Any key pressed while holding Alt marks Alt+chord instead of bare Alt tap
      if (e.altKey) {
        altTapCandidateRef.current = false;
        altDismissOnUpRef.current = false;
        if (!e.ctrlKey && !e.metaKey && /^[a-z0-9]$/i.test(e.key)) {
          const upper = e.key.toUpperCase();
          const handled = processChordChar(upper, !isActiveRef.current);
          if (handled) {
            e.preventDefault();
            e.stopPropagation();
          }
        }
        return;
      }

      if (!isActiveRef.current) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeKeyTips();
        return;
      }

      if (e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        if (bufferRef.current.length > 0) {
          const next = bufferRef.current.slice(0, -1);
          bufferRef.current = next;
          setBuffer(next);
          setStatusNotice(null);
        } else {
          closeKeyTips();
        }
        return;
      }

      if (e.key === 'Tab') {
        closeKeyTips();
        return;
      }

      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (bufferRef.current) {
          const currentList =
            items.length > 0 ? items : collectVisibleKeyTips();
          const exact = currentList.find((item) => item.code === bufferRef.current);
          if (exact) {
            if (exact.disabled) {
              setStatusNotice(`"${exact.label}" is currently disabled`);
              return;
            }
            closeKeyTips();
            triggerKeyTipElement(exact);
          }
        }
        return;
      }

      if (e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      if (!e.ctrlKey && !e.metaKey && /^[a-z0-9]$/i.test(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        processChordChar(e.key.toUpperCase(), false);
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key !== 'Alt' || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      if (altDismissOnUpRef.current) {
        altDismissOnUpRef.current = false;
        altTapCandidateRef.current = false;
        closeKeyTips();
      } else if (altTapCandidateRef.current) {
        altTapCandidateRef.current = false;
        openKeyTips('');
      }
    };

    const handlePointerDown = () => {
      altTapCandidateRef.current = false;
      altDismissOnUpRef.current = false;
      if (isActiveRef.current) {
        closeKeyTips();
      }
    };

    const handleWindowBlur = () => {
      altTapCandidateRef.current = false;
      altDismissOnUpRef.current = false;
      if (isActiveRef.current) {
        closeKeyTips();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('keyup', handleKeyUp, true);
    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('blur', handleWindowBlur);

    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('keyup', handleKeyUp, true);
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [closeKeyTips, openKeyTips, processChordChar]);

  useEffect(() => {
    if (!isActive) return;
    const raf = window.requestAnimationFrame(refreshItems);
    const onViewportChange = () => refreshItems();
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [isActive, buffer, refreshItems]);

  if (!isActive) return null;

  const visibleMatches = items.filter((item) => item.code.startsWith(buffer));
  const prefixGroups = new Set(
    items
      .filter((i) => i.code.length > 1)
      .map((i) => i.code[0])
  );

  return (
    <div className="pointer-events-none fixed inset-0 z-[100]">
      {visibleMatches.map((item) => {
        const matchedPart = item.code.slice(0, buffer.length);
        const remainingPart = item.code.slice(buffer.length);
        return (
          <div
            key={`${item.code}-${item.label}`}
            style={{ top: item.top, left: item.left }}
            className={`fixed flex items-center rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-wider shadow-lg transition-opacity ${
              item.disabled
                ? 'border-slate-700 bg-slate-900/90 text-slate-500 opacity-50'
                : 'border-amber-400 bg-slate-950/95 text-amber-300 shadow-black/70'
            }`}
          >
            {matchedPart && (
              <span className="text-slate-500">{matchedPart}</span>
            )}
            <span>{remainingPart || item.code}</span>
          </div>
        );
      })}

      {/* Bottom KeyTip HUD Bar */}
      <div className="fixed bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-3 rounded-full border border-amber-500/40 bg-slate-950/95 px-4 py-1.5 text-[11px] text-slate-200 shadow-2xl backdrop-blur-sm">
        <span className="rounded bg-amber-400/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-300">
          ALT
        </span>
        {buffer ? (
          <span className="font-mono text-xs text-amber-300">
            Prefix: <strong>{buffer}</strong>_
          </span>
        ) : (
          <span className="text-slate-300">
            Press a highlighted key
            {prefixGroups.size > 0 && (
              <span className="ml-2 text-slate-400">
                ({[...prefixGroups].join('/')} open groups)
              </span>
            )}
          </span>
        )}
        {statusNotice && (
          <span className="rounded bg-rose-500/15 px-2 py-0.5 text-[10px] text-rose-300">
            {statusNotice}
          </span>
        )}
        <span className="hidden text-[10px] text-slate-500 sm:inline">
          Backspace undo · Esc / Alt close
        </span>
      </div>
    </div>
  );
}
