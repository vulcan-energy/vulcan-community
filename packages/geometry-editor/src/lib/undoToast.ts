// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { GeometryStoreApi } from '../stores/geometryStore';
import type { HistoryEntry } from '../stores/geometryStore/slices/historySlice';

/**
 * The change the editor made for the user and can take back: its message and its undo step. The
 * step is the history entry itself, not its index: a full history keeps the index at its cap.
 * A notice (what opening a model changed) has no step: it only says what happened.
 */
// `id` counts each publish, so the same message said twice is a new toast (read again).
export type UndoToast = ToastExtras & (
  | { id: number; message: string; step: HistoryEntry; store: GeometryStoreApi; at: UndoToastPlace; undone?: () => void }
  | { id: number; message: string; step: null; store: null; at?: UndoToastPlace });

/** A button in the toast: "Clear own values", "Try again", "Update". */
export type ToastAction = Readonly<{ label: string; run: () => void }>;

/**
 * More than a message: `link` follows the message ("Show them"); `actions` go before Undo, or, on a
 * question (`question`), are its answers, with Cancel; `error` shows the message as a failure;
 * `stays` keeps an offer's message until it is dismissed or replaced, or its step is undone or its model closed; a later step takes only its Undo.
 */
export type ToastExtras = { link?: ToastAction; actions?: readonly ToastAction[]; question?: boolean; error?: boolean; stays?: boolean };

/**
 * Where an offer shows: the canvas, in the editor's place under the Elements panel (`UndoToast`
 * says where); or the Fabric tab, as Global Settings covers the canvas.
 */
export type UndoToastPlace = 'canvas' | 'fabric';

/**
 * Where a notice shows: an offer's place, or `page`, the corner of whatever screen is open
 * (`PageDialogs`), for what the app outside the editor says (Calculate, files, presets).
 */
export type NoticePlace = UndoToastPlace | 'page';

/** The page's notice: a message, no step and no question. */
export type PageNotice = Readonly<{ id: number; message: string; error?: boolean; actions?: readonly ToastAction[] }>;

/** The history entry the document is at now. */
export const headStep = (state: { history: HistoryEntry[]; historyIndex: number }): HistoryEntry | undefined =>
  state.history[state.historyIndex];

/**
 * True when `entry` is the offered step. The history rewrites its head entry when a selection or a
 * derived write follows the change (Detach closes its editor; development shading follows a delete):
 * that is still the step, by its `seq`.
 */
export const isOfferedStep = (entry: HistoryEntry | undefined, step: HistoryEntry): boolean => entry?.seq === step.seq;

let current: UndoToast | null = null;
// The page's notice has a slot of its own: it never takes the place of an offer of Undo.
let currentPage: PageNotice | null = null;
let published = 0;
const listeners = new Set<() => void>();
const publish = (next: UndoToast | null) => {
  current = next;
  for (const listener of listeners) listener();
};
export const subscribeUndoToast = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/**
 * Makes a change the user's edit implies (a shape conversion) as its own undo step and offers Undo
 * for it, in place of asking first. Edits still pending are sealed before it, so Undo returns to
 * exactly the state a refusal would have left. A change that changes nothing offers nothing.
 */
export function changeWithUndo(
  store: GeometryStoreApi,
  message: string,
  change: () => void,
  // `undone`: what the toast's Undo also takes back outside the model (a preset copy's file).
  // `withEdit`: the change is part of the edit still pending (a kind change's preset), so they are
  // one step and Undo takes back both; the edit is not sealed as a step of its own first.
  options?: { at?: UndoToastPlace; undone?: () => void; actions?: readonly ToastAction[]; withEdit?: boolean },
): number | null {
  if (!options?.withEdit) store.getState().saveToHistory(`before: ${message}`);
  const before = headStep(store.getState());
  change();
  store.getState().saveToHistory(message);
  const step = headStep(store.getState());
  if (!step || step === before) return null;
  publish({ id: ++published, message, step, store, at: options?.at ?? 'canvas', undone: options?.undone, ...(options?.actions ? { actions: options.actions } : {}) });
  return published;
}

/**
 * Changes the toast `id` while it is still on offer (a file write that ended: its name, or why it
 * failed). False when another toast took its place.
 */
export function amendUndoToast(id: number, change: Partial<Pick<UndoToast, 'message'>> & ToastExtras): boolean {
  if (!current || current.id !== id) return false;
  publish({ ...current, ...change } as UndoToast);
  return true;
}

/**
 * Asks in the toast area, before a change that reaches elements not on screen (UI conventions
 * §8): the message, an optional link (`Show them`), the answers and Cancel. No step: nothing has
 * changed yet. Cancel, Escape or a later toast drops it.
 */
export const askInToast = (message: string, answers: readonly ToastAction[], options?: { at?: UndoToastPlace; link?: ToastAction }): void =>
  publish({ id: ++published, message, step: null, store: null, at: options?.at, actions: answers, question: true, ...(options?.link ? { link: options.link } : {}) });

/**
 * Undoes the offered change while it is still the latest step; a later edit makes the offer stale.
 * `keepOutside` leaves what `undone` takes back (a rename replacing the step it undoes). True when undone.
 */
export function undoOfferedChange(options?: { keepOutside?: boolean }): boolean {
  const toast = current;
  if (!toast?.store) return false;
  if (!toast.stays) publish(null);
  // An edit still inside the capture window becomes its own step first, so it is never undone here.
  toast.store.getState().saveToHistory('auto');
  if (!isOfferedStep(headStep(toast.store.getState()), toast.step)) return false;
  if (toast.stays) publish(null);
  toast.store.getState().undo();
  if (!options?.keepOutside) toast.undone?.();
  return true;
}

/**
 * Cmd/Ctrl+Z: the toast's Undo while an offer of `store` is on its head step (so what the offer
 * takes back outside the model goes too), else the plain undo.
 */
export function undoStep(store: GeometryStoreApi): void {
  const toast = current;
  if (toast?.store === store && isOfferedStep(headStep(store.getState()), toast.step) && undoOfferedChange()) return;
  store.getState().undo();
}

export const dismissUndoToast = (): void => publish(null);

/** Drops the page's notice. */
export const dismissPageNotice = (): void => {
  currentPage = null;
  for (const listener of listeners) listener();
};

/**
 * Says once what the editor did with no step of its own to undo, such as what opening the model updated or what a move
 * took with it, or why it refused a change, such as a part that cannot redraw.
 */
export const showNotice = (message: string, options?: { at?: NoticePlace; error?: boolean; actions?: readonly ToastAction[] }): void => {
  const { at, ...rest } = options ?? {};
  if (at !== 'page') {
    publish({ id: ++published, message, step: null, store: null, ...(at ? { at } : {}), ...rest });
    return;
  }
  currentPage = { id: ++published, message, ...rest };
  for (const listener of listeners) listener();
};

/** The change or notice on offer now in the editor (`subscribeUndoToast` says when it changes). */
export const currentUndoToast = (): UndoToast | null => current;

/** The page's notice now (`showNotice` at `page`), shown by `PageDialogs`. */
export const currentPageNotice = (): PageNotice | null => currentPage;
