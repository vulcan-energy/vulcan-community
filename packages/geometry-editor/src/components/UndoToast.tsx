// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { useGeometryStore } from '../stores/geometryStore';
import { currentUndoToast, dismissUndoToast, headStep, isOfferedStep, subscribeUndoToast, undoOfferedChange, type UndoToastPlace } from '../lib/undoToast';
import './UndoToast.css';
import { Tooltip } from './Tooltip';

const SHOWN_MS = 8000;

// How many open editors show the canvas's toast. While one does, the canvas slot is empty.
let editorSlots = 0;
const slotListeners = new Set<() => void>();
const subscribeSlots = (listener: () => void) => {
  slotListeners.add(listener);
  return () => { slotListeners.delete(listener); };
};
const editorSlotOpen = () => editorSlots > 0;
const setEditorSlots = (delta: number) => {
  editorSlots += delta;
  for (const listener of slotListeners) listener();
};

/**
 * "Deleted … · Undo" after a change the editor made for the user (`changeWithUndo`), and a notice
 * with Dismiss (`showNotice`: what opening the model changed, a refusal), at the place the change
 * names (`kind`). The canvas has one place, the editor's: `inEditor` over the foot of the open editor, where it moves no field;
 * otherwise a panel of its own where the editor goes (`style`), so the two never stack.
 * `children` go before Undo (the Fabric tab's Rename). Escape on its button dismisses it.
 *
 * The status region stays mounted while empty, so a screen reader reads each message as it comes.
 * The offer waits while the pointer or focus is on it.
 */
export function UndoToast({ kind = 'canvas', inEditor = false, style, children }: {
  kind?: UndoToastPlace;
  inEditor?: boolean;
  style?: CSSProperties;
  children?: ReactNode;
}) {
  const toast = useSyncExternalStore(subscribeUndoToast, currentUndoToast, currentUndoToast);
  const editorOpen = useSyncExternalStore(subscribeSlots, editorSlotOpen, editorSlotOpen);
  const head = useGeometryStore(headStep);
  useLayoutEffect(() => {
    if (!inEditor) return;
    setEditorSlots(1);
    return () => setEditorSlots(-1);
  }, [inEditor]);
  // The toast for this kind of place, if any: the canvas shows notices and its own offers.
  const forKind = toast && (toast.at ?? 'canvas') === kind ? toast : null;
  // The canvas slot gives way to an open editor's.
  const here = kind !== 'canvas' || inEditor || !editorOpen;
  const mine = here ? forKind : null;
  // The offer's timer: held while the pointer or focus is on it, a full time again after.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hold = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  const release = () => {
    hold();
    // A notice lists what opening the model changed: it stays until dismissed or replaced.
    // Only for the offer still current: a blur from a gone offer's Undo times nothing.
    if (mine && mine.step !== null && !mine.stays && currentUndoToast() === mine) timer.current = setTimeout(dismissUndoToast, SHOWN_MS);
  };
  // Each offer has its own time, even if focus left with the last one's Undo.
  useEffect(() => {
    if (!mine || mine.step === null || mine.stays) return;
    timer.current = setTimeout(dismissUndoToast, SHOWN_MS);
    return () => {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [mine]);
  // A later step makes the offer stale.
  const offered = !!forKind?.step && isOfferedStep(head, forKind.step);
  const done = useGeometryStore((state) => !!forKind?.stays && !!forKind.step && state.history.slice(0, state.historyIndex + 1).some((entry) => isOfferedStep(entry, forKind.step!)));
  const live = forKind && (forKind.step === null || (forKind.stays ? done : offered)) ? forKind : null;
  const shown = here ? live : null;
  const [openedId, setOpenedId] = useState<number | null>(null);
  // Escape on its button dismisses it, and goes no further: the editor and the selection stay.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !shown) return;
    event.stopPropagation();
    dismissUndoToast();
  };
  // A question's answers and a change's own buttons ("Clear own values", "Try again").
  const actions = shown?.actions?.map((action, index) => (
    <button
      key={action.label}
      type="button"
      className={`btn btn-sm ${shown.question && index === 0 ? 'btn-primary' : 'btn-ghost'}`}
      onClick={() => action.run()}
      onKeyDown={onKeyDown}
    >
      {action.label}
    </button>
  ));
  // A question, a failure and a notice with a link are read whole.
  const line = inEditor && shown && !shown.question && !shown.error && !shown.link;
  const content = shown ? (
    <>
      {line ? (
        // In an open editor a notice is one line, so it covers little of the form; a click opens it.
        <button key={shown.id} type="button" className="undo-toast-message undo-toast-line" aria-expanded={openedId === shown.id}
          onClick={() => setOpenedId(openedId === shown.id ? null : shown.id)}>{shown.message}</button>
      ) : <span key={shown.id} className={`undo-toast-message${shown.error ? ' undo-toast-message--error' : ''}`} aria-hidden={kind === 'canvas' ? true : undefined}>
        {shown.message}
        {shown.link ? <>{' '}<button type="button" className="field-source-note__link undo-toast-link" onClick={() => shown.link!.run()}>{shown.link.label}</button></> : null}
      </span>}
      <span className="undo-toast-actions">
        {offered ? children : null}
        {actions}
        {offered ? (
          <Tooltip tier="hint" text="Undo (Ctrl/Cmd+Z)">
            <button type="button" className="btn btn-ghost btn-sm" aria-keyshortcuts="Control+Z Meta+Z" onClick={() => undoOfferedChange()} onKeyDown={onKeyDown}>Undo</button>
          </Tooltip>
        ) : null}
        {shown.step === null || shown.stays
          ? <button type="button" className="btn btn-ghost btn-sm" onClick={dismissUndoToast} onKeyDown={onKeyDown}>{shown.question ? 'Cancel' : 'Dismiss'}</button> : null}
      </span>
    </>
  ) : null;
  const marks = shown ? { [offered ? 'data-undo-toast' : 'data-notice-toast']: '' } : {};
  const holds = { onPointerEnter: hold, onPointerLeave: release, onFocus: hold, onBlur: release };
  if (kind === 'fabric') {
    return <output className={shown ? 'undo-toast-region apply-line' : 'undo-toast-region'} {...marks} {...holds}>{content}</output>;
  }
  // The canvas's status region is the canvas slot's alone and holds the message wherever it shows,
  // so a screen reader reads each message once, as it comes, and not again when it moves.
  if (inEditor) return shown ? <div className="undo-toast undo-toast--in-editor" {...marks} {...holds}>{content}</div> : null;
  return (
    <>
      <output className="undo-toast-region undo-toast-announcer">
        {/* Keyed on the publish: a repeated message is a new node, so it is read again. */}
        {live ? <span key={live.id}>{live.message}</span> : null}
      </output>
      {shown ? <div className="undo-toast canvas-panel canvas-notice-panel" style={style} {...marks} {...holds}>{content}</div> : null}
    </>
  );
}
