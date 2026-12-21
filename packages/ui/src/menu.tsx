// packages/ui/src/menu.tsx
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { Icon } from './icon.js';

export type MenuItem =
  | { label: string; icon?: string; hint?: string; danger?: boolean; disabled?: boolean; onSelect: () => void }
  | 'separator';
type Open = { x: number; y: number; title?: string | undefined; items: MenuItem[] };

// One menu at a time for the whole app, so any component can open one without threading props.
let show: (m: Open | undefined) => void = () => {};

/** Opens the app's context menu at the pointer. Call from an onContextMenu handler. */
export function openMenu(e: ReactMouseEvent | MouseEvent, items: (MenuItem | false | null | undefined | '' | 0)[], title?: string) {
  const list = items.filter((i): i is MenuItem => !!i);
  // Drop leading, trailing and doubled separators left behind by conditional items.
  const clean = list.filter((i, n) => i !== 'separator' || (n > 0 && n < list.length - 1 && list[n - 1] !== 'separator'));
  if (!clean.some((i) => i !== 'separator')) return;
  e.preventDefault();
  e.stopPropagation();
  show({ x: e.clientX, y: e.clientY, title, items: clean });
}

/** True when the native menu (cut, copy, paste) is more useful than ours. */
export const editable = (t: EventTarget | null) =>
  t instanceof HTMLElement && !!t.closest('input:not([type=checkbox],[type=radio],[type=range],[type=color],[type=file]), textarea, select, [contenteditable=true]');

export function ContextMenuHost() {
  const [menu, setMenu] = useState<Open>();
  const ref = useRef<HTMLDivElement>(null);
  show = setMenu;
  useLayoutEffect(() => {
    const node = ref.current;
    if (!menu || !node) return;
    node.style.left = Math.max(6, Math.min(menu.x, innerWidth - node.offsetWidth - 6)) + 'px';
    node.style.top = Math.max(6, Math.min(menu.y, innerHeight - node.offsetHeight - 6)) + 'px';
    node.style.transformOrigin = `${menu.x > innerWidth - node.offsetWidth ? 'right' : 'left'} ${menu.y > innerHeight - node.offsetHeight ? 'bottom' : 'top'}`;
    node.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    const node = ref.current!;
    const close = () => setMenu(undefined);
    const outside = (e: PointerEvent) => {
      if (!node.contains(e.target as Node)) close();
    };
    const keys = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
      if (e.key === 'Tab') close();
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const items = Array.from(node.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
        const at = items.indexOf(document.activeElement as HTMLButtonElement);
        items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
      }
    };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', keys, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    window.addEventListener('wheel', close, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', keys, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('wheel', close);
    };
  }, [menu]);
  if (!menu) return null;
  return (
    <div ref={ref} className="entity-menu" role="menu" aria-label={menu.title ?? 'Actions'} onContextMenu={(e) => e.preventDefault()}>
      {menu.title && <small>{menu.title}</small>}
      {menu.items.map((item, i) =>
        item === 'separator' ? (
          <hr key={i} />
        ) : (
          <button
            key={i}
            role="menuitem"
            className={item.danger ? 'danger' : ''}
            disabled={item.disabled}
            style={{ animationDelay: Math.min(i, 8) * 14 + 'ms' }}
            onClick={() => {
              setMenu(undefined);
              item.onSelect();
            }}
          >
            {item.icon ? <Icon name={item.icon} /> : <span className="menu-gap" />}
            <span>{item.label}</span>
            {item.hint && <kbd>{item.hint}</kbd>}
          </button>
        ),
      )}
    </div>
  );
}
