// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CircleAlert, TriangleAlert } from 'lucide';
import { clearHeldSpace, holdField, scrollerOf } from '../lib/holdField';
import { fieldControl, fieldRowNode, goToFieldRow } from '../lib/fieldKey';
import { enterFieldMessage, resolveFieldLabelContent } from '../lib/schemaDescriptionOverrides';
import { LucideSvgIcon } from './LucideSvgIcon';
import { ValidationCountBadges, ValidationIndicator } from './ValidationIndicator';
import type { IssueAction } from '../lib/buildErrorDisplay';
import { clickIssueAction, fieldActionKey } from '../lib/elementIssueActions';

export type FieldIssue = { message: string; fieldKey?: string; variant: 'error' | 'warning' };

type Shown = { message: string; variant: FieldIssue['variant']; fieldKey?: string };
/** A field row and the messages under it, errors first. */
type Placed = { node: HTMLElement; control: HTMLElement | null; messages: Shown[] };
/** A message with no row to sit in; `node` is its field's row in the header, which still names it. */
type Rowless = Shown & { node: HTMLElement | null; control: HTMLElement | null; fieldKey?: string; fold: HTMLElement | null };
type Placement = { placed: Placed[]; rowless: Rowless[]; ownErrors: Array<Shown & { node: HTMLElement }> };

/** The message the field's own control shows (StandardInput or StandardDropdown `error`), if any. */
const ownError = (node: HTMLElement) =>
  node.querySelector('.standard-input-error-text:not(.field-issue-message), .standard-dropdown-error-text')?.textContent ?? null;

/**
 * A row that can take a message under its control. The header (name) and the type, shape and storey row are
 * compact: their fields' messages show in the list under that row.
 */
const takesMessage = (node: HTMLElement) => !node.closest('.element-editor-header, .element-editor-meta-row');

/** Where a field's message goes: under it, or, for a field beside others (`data-message-row`), under their whole row, and for a table's cell above the table: one column would squeeze it. */
const messageHost = (node: HTMLElement): HTMLElement => {
  const table = node.matches('td') ? node.closest('[data-table-with-messages]')?.querySelector<HTMLElement>('[data-table-messages]') : null;
  return table ?? node.closest<HTMLElement>('[data-message-row]') ?? node;
};

/** The place for a mark in the header of the closed fold that holds a field: of two, one in the other, the inner. A table's cell ("test_data_EN14825.0.cop") is in its table's. */
const foldOf = (root: HTMLElement, fieldKey: string): HTMLElement | null =>
  [...root.querySelectorAll<HTMLElement>('[data-fold-fields]')].filter((slot) => {
    const keys = JSON.parse(slot.dataset.foldFields!) as string[];
    return keys.includes(fieldKey) || keys.includes(fieldKey.split('.')[0]!);
  }).pop() ?? null;

/** Errors first. */
const bySeverity = (issues: readonly FieldIssue[]) =>
  [...issues].sort((a, b) => Number(a.variant === 'warning') - Number(b.variant === 'warning'));

/**
 * A U-value's message while the form shows the R-value in its place shows at the R-value, and one that asks for the
 * missing U-value asks for the R-value. Here, as the check that writes it cannot know: the choice of R is only in the form.
 */
const asShown = (root: HTMLElement, issue: FieldIssue): FieldIssue => {
  const shown = 'thermal_resistance_construction';
  if (issue.fieldKey !== 'u_value' || fieldRowNode(root, 'u_value') || !fieldRowNode(root, shown)) return issue;
  const asked = `${enterFieldMessage(resolveFieldLabelContent(shown))}.`;
  return { ...issue, fieldKey: shown, message: issue.message.replace(/Enter the U-value( on the element)?\.$/, asked) };
};

const EMPTY: Placement = { placed: [], rowless: [], ownErrors: [] };

/** Where each distinct message shows: under its field's row, in the field's own control, or at the top of the form. */
const place = (root: HTMLElement | null, issues: readonly FieldIssue[]): Placement => {
  if (!root) return EMPTY;
  const placed: Placed[] = [];
  const placedByNode = new Map<HTMLElement, Placed>();
  const rowless: Rowless[] = [];
  const ownErrors: Placement['ownErrors'] = [];
  for (const issue of bySeverity(issues).map((given) => asShown(root, given))) {
    const shown = { message: issue.message, variant: issue.variant, fieldKey: issue.fieldKey };
    const node = issue.fieldKey ? fieldRowNode(root, issue.fieldKey) : null;
    if (node && takesMessage(node)) {
      const row = placedByNode.get(node);
      if (ownError(node) === issue.message) {
        // The control shows this message itself; any other message on the row goes under it as usual.
        if (!ownErrors.some((m) => m.message === issue.message)) ownErrors.push({ ...shown, node });
      } else if (row) {
        if (!row.messages.some((m) => m.message === issue.message)) row.messages.push(shown);
      } else {
        const entry = { node, control: fieldControl(node), messages: [shown] };
        placed.push(entry);
        placedByNode.set(node, entry);
      }
    } else if (!rowless.some((other) => other.message === issue.message && other.node === node)) {
      rowless.push({ ...shown, node, control: node ? fieldControl(node) : null, fieldKey: issue.fieldKey, fold: !node && issue.fieldKey ? foldOf(root, issue.fieldKey) : null });
    }
  }
  return { placed, rowless, ownErrors };
};

const sameShown = (a: readonly Shown[], b: readonly Shown[]) =>
  a.length === b.length && a.every((m, i) => m.message === b[i]!.message && m.variant === b[i]!.variant);
const samePlacement = (a: Placement, b: Placement) =>
  a.placed.length === b.placed.length && a.placed.every((p, i) => p.node === b.placed[i]!.node && p.control === b.placed[i]!.control && sameShown(p.messages, b.placed[i]!.messages))
  && a.rowless.length === b.rowless.length && a.rowless.every((r, i) => r.node === b.rowless[i]!.node && r.control === b.rowless[i]!.control && r.fold === b.rowless[i]!.fold && sameShown([r], [b.rowless[i]!]))
  && a.ownErrors.length === b.ownErrors.length
  && a.ownErrors.every((m, i) => m.node === b.ownErrors[i]!.node && m.message === b.ownErrors[i]!.message && m.variant === b.ownErrors[i]!.variant);

/**
 * One message, as every field and the top of the form show it: the severity's icon and colour, all the words, then its fix. A
 * message at the top whose field is elsewhere is a button that goes to it (`onGo`).
 */
const IssueMessage: React.FC<{ id: string; message: string; variant: FieldIssue['variant']; action?: IssueAction; onGo?: () => void }> = ({ id, message, variant, action, onGo }) => (
  <div id={id} className={`field-issue-message field-issue-message--${variant}`}>
    <LucideSvgIcon node={variant === 'error' ? CircleAlert : TriangleAlert} size={14} className="field-issue-message__icon" />
    {/* In a button, the icon alone would give the severity; the button's name is the message in full. */}
    {onGo ? <span className="field-issue-sr-only">{variant === 'error' ? 'Error: ' : 'Warning: '}</span> : null}
    {onGo ? <button type="button" className="field-issue-message__link" onClick={onGo}>{message}</button>
      : <span><span className="field-issue-sr-only">{variant === 'error' ? 'Error: ' : 'Warning: '}</span>{message}</span>}
    {action ? <button type="button" className="btn btn-small btn-secondary" onClick={() => clickIssueAction(action)}>{action.label}</button> : null}
  </div>
);

/** What the assessor used last, and where the pointer is. */
let lastInput: 'key' | 'pointer' | null = null;
let pointer = { x: 0, y: 0 };
const onKey = () => { lastInput = 'key'; };
const onPointer = ({ type, clientX: x, clientY: y }: PointerEvent | WheelEvent) => {
  // A move to where it already is comes from the page moving under it.
  if (type !== 'pointermove' || pointer.x !== x || pointer.y !== y) lastInput = 'pointer';
  pointer = { x, y };
};

/**
 * Keeps the fields where they are while messages come and go: a check ends in its own time, so it must not move the
 * field that the assessor's last input touched. That is the field under the pointer if the pointer moved or the wheel turned last, the
 * focused one if a key was pressed last; then the other; then the first field in view. A message stands for the row it
 * is under. Measured before the change; the result puts it back (`holdField`). The form it holds joins `held`.
 * With no field of the form in use, a new message comes first: the result is `showNew`, if there is one. Above a held
 * field, a message can come in out of view: the count beside the name, which is always in view, tells of it.
 */
const holdFields = (root: HTMLElement | null, held: Set<HTMLElement>, showNew: (() => void) | null): (() => void) | null => {
  // The form is on its way to a field the assessor asked for (`goToFieldRow`): holding another would stop it.
  if (!root || root.querySelector('[data-signposted]')) return null;
  const rows = [...root.querySelectorAll<HTMLElement>('[data-field-key], [data-field-keys], [data-host-field-key]')].filter(takesMessage);
  const scroller = rows[0] ? scrollerOf(rows[0]) : null;
  if (!scroller) return null;
  const inUse = (node: Element | null | undefined): Element | undefined => {
    // The header, which can be in the scroller, stays in view: it is no field of the form.
    if (!node || !scroller.contains(node) || node.closest('.element-editor-header')) return undefined;
    const under = node.closest('.field-issue-message')?.parentElement;
    // On a message at the top, or between two rows: the next row down.
    const none = under ? under.matches('[data-rowless-issues]') : node === scroller || rows.some((row) => row !== node && node.contains(row));
    return none ? rows.find((row) => row.getBoundingClientRect().bottom >= pointer.y) : under ?? node;
  };
  const focused = document.activeElement === scroller ? undefined : inUse(document.activeElement);
  const pointed = inUse([...scroller.querySelectorAll(':hover')].pop() ?? (scroller.matches(':hover') ? scroller : null));
  const edge = scroller.getBoundingClientRect().top;
  // Keys go to a control outside the form, such as the name: the pointer only rests on the form.
  const typedElsewhere = lastInput === 'key' && document.activeElement !== document.body && !scroller.contains(document.activeElement);
  const used = lastInput === 'key' ? focused ?? (typedElsewhere ? undefined : pointed) : pointed ?? focused;
  if (!used && showNew) return showNew;
  const field = used ?? rows.find((row) => row.getBoundingClientRect().top >= edge);
  if (!field) return null;
  held.add(scroller);
  return holdField(field, scroller);
};

/** A form fills its fields within this of the selection that opened it (a name not yet read is a passing error). */
const OPENING_MS = 400;

const placedId = (base: string, row: number, message: number) => `${base}-p${row}-${message}`;
const rowlessId = (base: string, index: number) => `${base}-r${index}`;

/** A message without its figures: "0.3 m" that becomes "0.2 m" is the same message. */
const words = (message: string) => message.replace(/\d+(\.\d+)?/g, '#');

/** The first message, errors first, whose words were not on the form before: its id, or the row whose control shows it. */
const firstNew = (base: string, before: Placement, next: Placement): string | HTMLElement | undefined => {
  const known = new Set([...before.rowless, ...before.placed.flatMap((p) => p.messages), ...before.ownErrors].map((m) => words(m.message)));
  const fresh = [
    ...next.rowless.map(({ message, variant }, i) => ({ message, variant, at: rowlessId(base, i) })),
    ...next.placed.flatMap((p, row) => p.messages.map((m, i) => ({ ...m, at: placedId(base, row, i) }))),
    ...next.ownErrors.map(({ message, variant, node }) => ({ message, variant, at: node })),
  ].filter((m) => !known.has(words(m.message)));
  return (fresh.find((m) => m.variant === 'error') ?? fresh[0])?.at;
};

/** The controls this component marks: each with the message ids it added and its severity. */
type Marked = { control: HTMLElement; ids: string[]; variant: FieldIssue['variant'] };

/**
 * Marks a control with its issue: `data-field-issue` (its outline, in the CSS), `aria-invalid` for an error and its
 * messages' ids in `aria-describedby`. Writes only what is missing, so React re-rendering a prop is repaired on the
 * next check without a loop.
 */
const mark = ({ control, ids, variant }: Marked) => {
  if (control.getAttribute('data-field-issue') !== variant) control.setAttribute('data-field-issue', variant);
  const tokens = (control.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  const missing = ids.filter((id) => !tokens.includes(id));
  if (missing.length) control.setAttribute('aria-describedby', [...tokens, ...missing].join(' '));
  if (variant === 'error' && control.getAttribute('aria-invalid') !== 'true') {
    control.setAttribute('aria-invalid', 'true');
    control.setAttribute('data-field-issue-invalid', '');
  }
};

/** Takes back only what `mark` added: its ids, its `aria-invalid`, its outline. The control's own values stay. */
const unmark = ({ control, ids }: Marked) => {
  control.removeAttribute('data-field-issue');
  const tokens = (control.getAttribute('aria-describedby') ?? '').split(/\s+/).filter((token) => token && !ids.includes(token));
  if (tokens.length) control.setAttribute('aria-describedby', tokens.join(' '));
  else control.removeAttribute('aria-describedby');
  if (control.hasAttribute('data-field-issue-invalid')) {
    control.removeAttribute('data-field-issue-invalid');
    control.removeAttribute('aria-invalid');
  }
};

/**
 * The selected element's or zone's issues (UI_Conventions §5), for every form in the editor: each message under its
 * field's row (the forms mark each row: `registerBaseFieldRefs`, `data-field-key`), with the row's control outlined in
 * the severity's colour and named for a screen reader; a message with no row on show (the header row's fields, a
 * field under a closed More, a drawing check) in the list here, at the top of the form; and the count badges beside the
 * name (`badgeSlot`), counting the messages shown. A badge goes to the first message with that severity, and each click
 * after it to the next: rows with a message under them (errors in check order), then rows whose control shows its own
 * error, then the header-row list. Nothing else moves the form: a selection opens it at its top, and messages that come
 * and go keep the fields where they are (`holdFields`).
 */
export const FieldIssueMessages: React.FC<{
  root: HTMLElement | null;
  issues: readonly FieldIssue[];
  badgeSlot?: HTMLElement | null;
  onFocusField?: (fieldKey: string) => void;
  /** A message's fix, as a button after it, by the message. */
  actions?: ReadonlyMap<string, IssueAction>;
}> = ({ root, issues: given, badgeSlot, onFocusField, actions }) => {
  const actionOf = ({ message, fieldKey }: Shown) => actions?.get(fieldActionKey(message, fieldKey)) ?? actions?.get(message);
  const idBase = useId();
  const [placement, setPlacement] = useState<Placement>(EMPTY);
  const current = useRef<Placement>(EMPTY);
  const putBack = useRef<(() => void) | null>(null);
  const held = useRef(new Set<HTMLElement>());
  /** When the form opened: until it has filled its fields, its messages open with it, at its top. */
  const openedAt = useRef(0);
  const marked = useRef<Marked[]>([]);
  /** The message each badge went to last, by its words. */
  const visited = useRef<Partial<Record<FieldIssue['variant'], string>>>({});
  // The same issues from a new render keep the watch as it is: keyed on their content, not the array.
  const signature = JSON.stringify(given);
  const issues = useMemo(() => JSON.parse(signature) as FieldIssue[], [signature]);

  // The controls to mark, from the placement: the first control of each row with a message.
  const marks = useMemo((): Marked[] => {
    const byControl = new Map<HTMLElement, Marked>();
    placement.placed.forEach((p, row) => {
      const { control } = p;
      if (control) byControl.set(control, { control, ids: p.messages.map((_, i) => placedId(idBase, row, i)), variant: p.messages[0]!.variant });
    });
    placement.rowless.forEach((r, i) => {
      const { control } = r;
      if (!control) return;
      const same = byControl.get(control);
      if (same) same.ids.push(rowlessId(idBase, i));
      else byControl.set(control, { control, ids: [rowlessId(idBase, i)], variant: r.variant });
    });
    return [...byControl.values()];
  }, [idBase, placement]);

  useEffect(() => {
    openedAt.current = performance.now();
  }, [root]);

  useEffect(() => {
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointermove', onPointer, true);
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('wheel', onPointer, { capture: true, passive: true });
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointermove', onPointer, true);
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('wheel', onPointer, true);
    };
  }, []);

  // After the commit: the form's rows take their keys as React attaches their refs.
  useEffect(() => {
    const update = () => {
      const next = place(root, issues);
      if (!samePlacement(current.current, next)) {
        const at = firstNew(idBase, current.current, next);
        putBack.current = performance.now() - openedAt.current < OPENING_MS ? null : holdFields(root, held.current, at === undefined ? null
          : () => (typeof at === 'string' ? document.getElementById(at) : at)?.scrollIntoView?.({ block: 'nearest' }));
        current.current = next;
        setPlacement(next);
      }
      // A prop React re-rendered over a mark is put back.
      marked.current.forEach(mark);
    };
    update();
    if (!root) return undefined;
    // A field the form shows later (a floor type that brings the basement fields) gets its message then.
    const observer = new MutationObserver(update);
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributeFilter: ['data-field-key', 'data-field-keys', 'data-host-field-key', 'aria-describedby', 'aria-invalid'],
    });
    return () => observer.disconnect();
  }, [idBase, root, issues]);

  useLayoutEffect(() => {
    putBack.current?.();
    putBack.current = null;
  }, [placement]);

  // Another element opens without the space the last one's messages left.
  useEffect(() => {
    const own = held.current;
    return () => clearHeldSpace(own);
  }, [root]);

  // The marks follow the placement and clear the moment an issue goes.
  useEffect(() => {
    marked.current = marks;
    marks.forEach(mark);
    return () => {
      marks.forEach(unmark);
      marked.current = [];
    };
  }, [marks]);

  const shownErrors = (variant: FieldIssue['variant']) =>
    placement.placed.reduce((n, p) => n + p.messages.filter((m) => m.variant === variant).length, 0)
    + placement.rowless.filter((r) => r.variant === variant).length
    + placement.ownErrors.filter((m) => m.variant === variant).length;

  // A message at the top of the form goes to its field: its row in the header, or a field under a closed More
  // (the focus request opens More and goes to the field). With no field, the message is what there is to see.
  const goToRowless = (index: number) => {
    const { node, fieldKey } = placement.rowless[index]!;
    if (node) goToFieldRow(node);
    else if (fieldKey && onFocusField) onFocusField(fieldKey);
    else document.getElementById(rowlessId(idBase, index))?.scrollIntoView?.({ block: 'nearest' });
  };

  const goTo = (variant: FieldIssue['variant']) => {
    const stops = [
      ...placement.placed.flatMap((p) => p.messages.map((m) => ({ ...m, go: () => goToFieldRow(p.node) }))),
      ...placement.ownErrors.map((m) => ({ ...m, go: () => goToFieldRow(m.node) })),
      ...placement.rowless.map((r, index) => ({ ...r, go: () => goToRowless(index) })),
    ].filter((stop) => stop.variant === variant);
    // Two fields can have the same words: each is a stop of its own.
    const keys = stops.map((stop, index) => `${stop.message}#${stops.slice(0, index).filter((s) => s.message === stop.message).length}`);
    const next = (keys.indexOf(visited.current[variant] ?? '') + 1) % stops.length;
    visited.current[variant] = keys[next];
    stops[next]?.go();
  };

  return (
    <>
      {placement.placed.map((p, row) => createPortal(
        <>{p.messages.map((m, i) => <IssueMessage key={m.message} id={placedId(idBase, row, i)} message={m.message} variant={m.variant} action={actionOf(m)} />)}</>,
        messageHost(p.node),
        `field-issue-${row}`,
      ))}
      {placement.rowless.length > 0 && (
        <div className="field-issue-messages--rowless" data-rowless-issues="">
          {placement.rowless.map((r, i) => <IssueMessage key={r.message} id={rowlessId(idBase, i)} message={r.message} variant={r.variant} action={actionOf(r)}
            onGo={r.node || (r.fieldKey && onFocusField) ? () => goToRowless(i) : undefined} />)}
        </div>
      )}
      {[...new Set(placement.rowless.flatMap((r) => r.fold ?? []))].map((fold, i) => {
        const inside = placement.rowless.filter((r) => r.fold === fold);
        const { variant } = inside[0]!;
        return createPortal(<>
          <ValidationIndicator hasIssues issues={inside.map((r) => r.message)} variant={variant} />
          <span className="field-issue-sr-only">{variant === 'error' ? 'Error inside' : 'Warning inside'}</span>
        </>, fold, `fold-issue-${i}`);
      })}
      {badgeSlot && createPortal(
        <ValidationCountBadges errors={shownErrors('error')} warnings={shownErrors('warning')} onSelect={goTo} />,
        badgeSlot,
      )}
    </>
  );
};
