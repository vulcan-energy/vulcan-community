// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { Hint } from './geometryFilesHint';
import type { GeometryFilesMenuAction, GeometryFilesMenuEntry } from './geometryFilesMenuContracts';
import { isMenuAction, placeActionMenu, type GeometryFilesActionMenuPlacement } from './geometryFilesMenuModel';

type GeometryFilesActionMenuProps = Readonly<{
  label: string;
  entries: readonly GeometryFilesMenuEntry[];
  /** The button (or submenu item) the menu hangs from. */
  anchor: () => HTMLElement | null;
  placement: GeometryFilesActionMenuPlacement;
  /** The bottom edge a below-end menu stays above (the list's); the viewport otherwise. */
  boundaryBottom?: () => number | null;
  isBusy?: boolean;
  /** Opens this entry's submenu, or focuses this entry, when the menu opens. */
  reveal?: string | null;
  className?: string;
  /** Changes when the Files menu moves: the menu places itself again. */
  layoutKey?: string;
  onActivate: (action: GeometryFilesMenuAction) => void;
  /**
   * Escape, Tab or Left in a submenu (`restoreFocus`: focus goes back to what opened the menu),
   * or a click outside (focus goes where the click put it).
   */
  onClose: (restoreFocus: boolean) => void;
  /** Tab: the whole chain of menus closes (a submenu passes its parent's). */
  onCloseAll?: () => void;
}>;

/**
 * A Files action menu: a row's ⋯ menu, Import, or one of their submenus. Up and Down move
 * between the items, Right or Enter opens a submenu, and Escape closes the innermost menu
 * first, giving focus back to what opened it.
 */
export function GeometryFilesActionMenu({
  label,
  entries,
  anchor,
  placement,
  boundaryBottom,
  isBusy = false,
  reveal = null,
  className = '',
  layoutKey = '',
  onActivate,
  onClose,
  onCloseAll = () => onClose(true),
}: GeometryFilesActionMenuProps) {
  const noteId = useId();
  const menuRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<Readonly<{ left: number; top: number; above: boolean }> | null>(null);
  const revealed = entries.find((entry) => isMenuAction(entry) && entry.id === reveal);
  const [submenuId, setSubmenuId] = useState<string | null>(
    revealed && isMenuAction(revealed) && revealed.submenu ? revealed.id : null,
  );
  const itemRefs = useRef(new Map<string, HTMLButtonElement>());
  const notes = entries.filter((entry) => entry.kind === 'note');
  const submenuAnchor = useCallback(() => (submenuId ? itemRefs.current.get(submenuId) ?? null : null), [submenuId]);
  const submenu = entries.find((entry) => isMenuAction(entry) && entry.id === submenuId && entry.submenu);

  // Measured when it opens, when its entries change and when the Files menu moves.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const from = anchor();
    if (!menu || !from) return;
    const rect = menu.getBoundingClientRect();
    const next = placeActionMenu(
      from.getBoundingClientRect(),
      { width: rect.width, height: rect.height },
      placement,
      { width: window.innerWidth, height: window.innerHeight },
      boundaryBottom?.() ?? undefined,
    );
    setPlace((current) => (
      current && current.left === next.left && current.top === next.top && current.above === next.above ? current : next
    ));
  }, [anchor, boundaryBottom, entries, layoutKey, placement]);

  const items = useCallback(
    () => [...(menuRef.current?.querySelectorAll<HTMLButtonElement>(':scope > [role="menuitem"]:not(:disabled)') ?? [])],
    [],
  );

  // Focus the revealed entry, or the first one, when the menu opens (not when a submenu opens instead).
  const focusOnOpen = useEffectEvent(() => {
    if (submenuId !== null) return;
    // A revealed entry that is turned off cannot take focus: the first that can takes it.
    const revealed = reveal ? itemRefs.current.get(reveal) : undefined;
    // With every item off (busy), the menu itself holds focus, so Escape still closes it first.
    (revealed && !revealed.disabled ? revealed : items()[0] ?? menuRef.current)?.focus();
  });
  useEffect(() => {
    focusOnOpen();
  }, []);

  // Busy turns items off under the focus: the menu holds it, so Escape still closes the menu first.
  useEffect(() => {
    if (!isBusy) return;
    const active = document.activeElement;
    if (active === document.body || (active instanceof Node && menuRef.current?.contains(active))) menuRef.current?.focus();
  }, [isBusy]);

  // A click outside every Files action menu and the anchor closes this one.
  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest('[data-files-action-menu]') || anchor()?.contains(target)) return;
      onClose(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [anchor, onClose]);

  const openSubmenu = (id: string) => setSubmenuId(id);
  const closeSubmenu = (restoreFocus = true) => {
    const id = submenuId;
    setSubmenuId(null);
    if (id && restoreFocus) itemRefs.current.get(id)?.focus();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    // Keys from an open submenu are its own.
    if (event.target instanceof Node && !menuRef.current?.contains(event.target)) return;
    const list = items();
    const index = list.indexOf(document.activeElement as HTMLButtonElement);
    const focusAt = (next: number) => list[(next + list.length) % list.length]?.focus();
    const current = index >= 0 ? entries.find((entry) => isMenuAction(entry) && itemRefs.current.get(entry.id) === list[index]) : undefined;
    switch (event.key) {
      case 'ArrowDown':
        focusAt(index + 1);
        break;
      case 'ArrowUp':
        focusAt(index < 0 ? -1 : index - 1);
        break;
      case 'Home':
        focusAt(0);
        break;
      case 'End':
        focusAt(-1);
        break;
      case 'ArrowRight':
        if (current && isMenuAction(current) && current.submenu) openSubmenu(current.id);
        else return;
        break;
      case 'ArrowLeft':
        if (placement !== 'right-start') return;
        onClose(true);
        break;
      case 'Escape':
        onClose(true);
        break;
      case 'Tab':
        // Every menu closes and focus goes back to the button. Tab then moves on from there, and
        // the Files menu's own trap still wraps it at the first or last stop.
        onCloseAll();
        return;
      default:
        return;
    }
    // Handled here: the Files menu's own Escape (close Files) does not run.
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <>
      <div
        ref={menuRef}
        role="menu"
        tabIndex={-1}
        aria-label={label}
        // Screen readers skip the notes inside a menu: they describe it instead.
        aria-describedby={notes.length > 0 ? notes.map((note) => `${noteId}-${note.id}`).join(' ') : undefined}
        data-files-action-menu=""
        data-placement={place?.above ? 'above' : 'below'}
        className={`files-action-menu ${className}`}
        style={{
          position: 'fixed',
          left: place?.left ?? -9999,
          top: place?.top ?? -9999,
          zIndex: 1010,
        }}
        onKeyDown={onKeyDown}
      >
        {entries.map((entry) => {
          if (entry.kind === 'divider') return <div key={entry.id} role="separator" className="files-action-menu-divider" />;
          if (entry.kind === 'note') {
            return <div key={entry.id} id={`${noteId}-${entry.id}`} role="none" className="files-action-menu-note">{entry.text}</div>;
          }
          const hasSubmenu = Boolean(entry.submenu);
          return (
            <Hint key={entry.id} text={entry.hint ?? null}>
            <button
              ref={(node) => {
                if (node) itemRefs.current.set(entry.id, node);
                else itemRefs.current.delete(entry.id);
              }}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className={`files-action-menu-item ${entry.danger ? 'files-action-menu-item--danger' : ''} ${submenuId === entry.id ? 'files-action-menu-item--open' : ''}`}
              disabled={isBusy || entry.disabled}
              aria-label={entry.ariaLabel}
              aria-haspopup={hasSubmenu ? 'menu' : undefined}
              aria-expanded={hasSubmenu ? submenuId === entry.id : undefined}
              onClick={() => {
                if (hasSubmenu) {
                  if (submenuId === entry.id) closeSubmenu();
                  else openSubmenu(entry.id);
                  return;
                }
                onActivate(entry);
              }}
            >
              <span className="files-action-menu-label">{entry.label}</span>
              {entry.meta ? <span className="files-action-menu-meta">{entry.meta}</span> : null}
              {hasSubmenu ? <span className="files-action-menu-chevron" aria-hidden>›</span> : null}
            </button>
            </Hint>
          );
        })}
      </div>
      {submenu && isMenuAction(submenu) && submenu.submenu ? (
        <GeometryFilesActionMenu
          key={submenu.id}
          label={submenu.ariaLabel ?? submenu.label}
          entries={submenu.submenu}
          anchor={submenuAnchor}
          placement="right-start"
          isBusy={isBusy}
          className={className}
          layoutKey={layoutKey}
          onActivate={onActivate}
          onClose={closeSubmenu}
          onCloseAll={onCloseAll}
        />
      ) : null}
    </>
  );
}
