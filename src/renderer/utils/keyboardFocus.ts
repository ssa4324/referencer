/**
 * Guards window-level keyboard fallbacks so arrow/selection keys work seamlessly
 * in the active tab without clicking inside the list first, while never stealing
 * focus or keys from inputs, modals, dropdown menus, or other focused regions.
 */
export function shouldHandleUnscopedListKey(e: KeyboardEvent): boolean {
  if (e.defaultPrevented) return false;

  const target = e.target as EventTarget | null;
  if (target instanceof Element) {
    const tag = target.tagName;
    if (
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      (target as HTMLElement).isContentEditable
    ) {
      return false;
    }
    if (target.closest('[data-keyboard-region], [role="dialog"], [role="menu"]')) {
      return false;
    }
    if ((e.key === ' ' || e.key === 'Enter') && (tag === 'BUTTON' || tag === 'A')) {
      return false;
    }
  }

  if (document.querySelector('[role="menu"], [role="dialog"], .fixed.inset-0')) {
    return false;
  }

  return true;
}
