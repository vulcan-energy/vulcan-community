// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import './PresetDropdown.css';
import './StandardDropdown.css';
import { Tooltip } from './Tooltip';

/** The menu's items, in order: the presets, then Edit…, Save as preset… and ↻ Update. */
const menuItems = (panel: HTMLElement | null): HTMLElement[] => [...(panel?.querySelectorAll<HTMLElement>('[role="menuitemradio"], [role="menuitem"]') ?? [])];

/** The item each key moves to from item `at`: the next or the one before (round the end), the first or the last. */
const MENU_KEYS: Readonly<Record<string, (items: HTMLElement[], at: number) => HTMLElement | undefined>> = {
  ArrowDown: (items, at) => items[(at + 1) % items.length],
  ArrowUp: (items, at) => items[(at <= 0 ? items.length : at) - 1],
  Home: (items) => items[0],
  End: (items) => items[items.length - 1],
};

/** One of the dwelling's presets of the element's kind, as the chooser lists it. */
export type ChooserEntry = Readonly<{ id: string | null; name: string; keyValue?: string;
  /** The user's own preset file (PV): the menu offers Delete <name> beside it. */
  deletable?: boolean }>;

/**
 * The preset chooser in the element editor's header: the preset the element follows, and a menu
 * with this dwelling's presets of its kind (each with its key value), then Edit <preset>… (its
 * row in the Fabric tab), Save as preset… and, when the element has values of its own,
 * ↻ Update <preset> from this <kind>. PV's preset files have no Fabric tab row: no Edit item, a
 * Delete beside each of the user's own files (`onDelete`), and the files left out with the reason
 * (`problems`). While a name is asked for (Save as preset…), the name box takes the chooser's
 * place. A long name ends in "…", with the full name in the hover. The Draw toolbar uses it too,
 * with Edit presets… (`editLabel`); its menu opens above when there is no room below.
 */
export function PresetChooser({ entries, currentId, kindWord, onChoose, onEdit, editLabel, onSaveAs, onUpdate, onDelete, problems, saving, mixed, size = 'md' }: {
  entries: readonly ChooserEntry[];
  currentId: string | null;
  /** The element's kind in the Update item: "wall", "window". */
  kindWord: string;
  onChoose: (id: string | null) => void;
  /** Opens the preset's row in the Fabric tab; none where the presets have no row (PV's files). */
  onEdit?: () => void;
  /** The Edit item's words, where it is not "Edit <preset>…" (the Draw toolbar's "Edit presets…"). */
  editLabel?: string;
  onSaveAs?: () => void;
  /** Only when the element has values of its own. */
  onUpdate?: () => void;
  /** Deletes a `deletable` entry's file (it asks first); the element keeps its preset until then. */
  onDelete?: (id: string) => void;
  /** Preset files left out of the list, each with its reason: shown at the end of the menu. */
  problems?: readonly string[];
  saving?: { value: string; onChange: (value: string) => void; onConfirm: () => void; onCancel: () => void };
  /** How many different presets several elements follow, when more than one (the multi-select panel). */
  mixed?: number;
  size?: 'sm' | 'md';
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ x: 0, y: 0, width: 0 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const current = entries.find((entry) => entry.id === currentId) ?? entries[0];

  // Placed under the trigger, and again as the page scrolls or resizes.
  useEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      // Above the trigger when the menu would end below the window (the Draw toolbar is at the foot of the canvas).
      const height = panelRef.current?.offsetHeight ?? 0;
      const above = rect.bottom + 4 + height > window.innerHeight && rect.top - 4 - height >= 0;
      setPosition({ x: Math.max(8, rect.right - Math.max(rect.width, 240)), y: above ? rect.top - 4 - height : rect.bottom + 4, width: rect.width });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);
  // Closed by a click outside or Escape.
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent) {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
      } else if (triggerRef.current?.contains(event.target as Node) || panelRef.current?.contains(event.target as Node)) return;
      setOpen(false);
      if (event instanceof KeyboardEvent) triggerRef.current?.focus();
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close, true);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close, true);
    };
  }, [open]);
  useEffect(() => {
    if (saving) nameRef.current?.focus();
  }, [saving]);
  // Open, the menu takes the focus on the chosen preset, so the arrow keys move through it.
  useEffect(() => {
    if (!open) return;
    const items = menuItems(panelRef.current);
    (items.find((item) => item.getAttribute('aria-checked') === 'true') ?? items[0])?.focus();
  }, [open]);

  if (saving) {
    return (
      <span className="preset-chooser preset-chooser--saving">
        <input
          ref={nameRef}
          type="text"
          className="standard-input standard-input-md standard-input-ghost preset-chooser__name"
          aria-label="Name of the new preset"
          placeholder="Preset name"
          value={saving.value}
          onChange={(event) => saving.onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') saving.onConfirm();
            if (event.key === 'Escape') saving.onCancel();
          }}
        />
        <Tooltip tier="hint">
          <button type="button" className="preset-icon-btn preset-icon-btn-confirm" aria-label="Save the preset" disabled={!saving.value.trim()} onClick={saving.onConfirm}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12" /></svg>
          </button>
        </Tooltip>
        <Tooltip tier="hint">
          <button type="button" className="preset-icon-btn" aria-label="Cancel" onClick={saving.onCancel}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
          </button>
        </Tooltip>
      </span>
    );
  }

  const label = mixed ? `${mixed} values` : current?.name ?? '';
  const pick = (run: () => void) => () => {
    setOpen(false);
    run();
  };
  return (
    <span className="preset-chooser">
      {/* The trigger cuts a long name short: its hint shows the whole name. */}
      <Tooltip tier="hint" text={mixed ? null : label || null}>
        <button
          ref={triggerRef}
          type="button"
          className={`standard-dropdown standard-dropdown-${size} standard-dropdown-ghost preset-dropdown-trigger preset-chooser__trigger${open ? ' preset-dropdown-open' : ''}`}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={`Preset: ${label}`}
          onClick={() => setOpen((value) => !value)}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            event.preventDefault();
            event.stopPropagation();
            setOpen(true);
          }}
        >
          <span className="preset-chooser__label">{label}</span>
        </button>
      </Tooltip>
      {/* The quiet shortcut to the menu's Edit…: not in the Draw toolbar (its own Edit presets…), nor for several elements. */}
      {onEdit && !mixed && !editLabel && current ? (
        <Tooltip tier="hint">
          <button type="button" className="preset-chooser__edit" aria-label={`Edit preset ${current.name}`} onClick={onEdit}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
          </button>
        </Tooltip>
      ) : null}
      {open && ReactDOM.createPortal(
        <div
          role="presentation"
          ref={panelRef}
          className="preset-dropdown-panel preset-chooser__panel"
          style={{ left: position.x, top: position.y, minWidth: Math.max(position.width, 240) }}
        >
          <div
            role="menu"
            tabIndex={-1}
            aria-label="Presets"
            onKeyDown={(event) => {
              const next = MENU_KEYS[event.key];
              if (!next) return;
              event.preventDefault();
              event.stopPropagation();
              const items = menuItems(panelRef.current);
              next(items, items.indexOf(document.activeElement as HTMLElement))?.focus();
            }}
          >
          {entries.map((entry) => {
            const choice = (
              <button
                key={entry.id ?? ''}
                type="button"
                role="menuitemradio"
                aria-checked={!mixed && entry.id === current?.id}
                className={`preset-dropdown-option preset-chooser__option${!mixed && entry.id === current?.id ? ' preset-dropdown-option-selected' : ''}`}
                onClick={pick(() => onChoose(entry.id))}
              >
                <span className="preset-dropdown-option-label">{entry.name}</span>
                {entry.keyValue ? <span className="preset-dropdown-option-badge">{entry.keyValue}</span> : null}
              </button>
            );
            if (!(entry.deletable && entry.id && onDelete)) return choice;
            const id = entry.id;
            return (
              <div key={id} role="none" className="preset-chooser__deletable">
                {choice}
                <Tooltip tier="hint">
                  <button type="button" role="menuitem" className="preset-dropdown-option-delete" aria-label={`Delete ${entry.name}`} onClick={pick(() => onDelete(id))}>
                    &#x2715;
                  </button>
                </Tooltip>
              </div>
            );
          })}
          <hr className="preset-dropdown-separator" />
          {mixed || !onEdit ? null : <button type="button" role="menuitem" className="preset-dropdown-option preset-chooser__option" onClick={pick(onEdit)}>{editLabel ?? `Edit ${current?.name ?? ''}…`}</button>}
          {onSaveAs ? <button type="button" role="menuitem" className="preset-dropdown-option preset-chooser__option" onClick={pick(onSaveAs)}>Save as preset…</button> : null}
          {onUpdate && !mixed ? (
            <button type="button" role="menuitem" className="preset-dropdown-option preset-chooser__option" onClick={pick(onUpdate)}>{`↻ Update ${current?.name ?? ''} from this ${kindWord}`}</button>
          ) : null}
          </div>
          {/* The files left out, with the reason: notes under the menu, not items in it. */}
          {problems?.map((problem) => (
            <div key={problem} className="preset-dropdown-problem" role="note">{problem}</div>
          ))}
        </div>,
        document.body,
      )}
    </span>
  );
}
