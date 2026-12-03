// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CircleAlert, TriangleAlert } from 'lucide';
import { fieldControl, fieldRowNode, goToFieldRow } from '../lib/fieldKey';
import { LucideSvgIcon } from './LucideSvgIcon';
import { ValidationCountBadges } from './ValidationIndicator';

export type FieldIssue = { message: string; fieldKey?: string; variant: 'error' | 'warning' };

type Shown = { message: string; variant: FieldIssue['variant'] };
/** A field row and the messages under it, errors first. */
type Placed = { node: HTMLElement; control: HTMLElement | null; messages: Shown[] };
/** A message with no row to sit in; `node` is its field's row in the header, which still names it. */
type Rowless = Shown & { node: HTMLElement | null; control: HTMLElement | null; fieldKey?: string };
type Placement = { placed: Placed[]; rowless: Rowless[]; ownErrors: Array<Shown & { node: HTMLElement }> };

/** The message the field's own control shows (StandardInput or StandardDropdown `error`), if any. */
const ownError = (node: HTMLElement) =>
  node.querySelector('.standard-input-error-text:not(.field-issue-message), .standard-dropdown-error-text')?.textContent ?? null;

/**
 * A row that can take a message under its control. The header (name) and the type, shape and storey row are
 * compact: their fields' messages show in the list under that row.
 */
const takesMessage = (node: HTMLElement) => !node.closest('.element-editor-header, .element-editor-meta-row');

/** Errors first. */
const bySeverity = (issues: readonly FieldIssue[]) =>
  [...issues].sort((a, b) => Number(a.variant === 'warning') - Number(b.variant === 'warning'));

const EMPTY: Placement = { placed: [], rowless: [], ownErrors: [] };

/** Where each distinct message shows: under its field's row, in the field's own control, or under the header row. */
const place = (root: HTMLElement | null, issues: readonly FieldIssue[]): Placement => {
  if (!root) return EMPTY;
  const placed: Placed[] = [];
  const placedByNode = new Map<HTMLElement, Placed>();
  const rowless: Rowless[] = [];
  const ownErrors: Placement['ownErrors'] = [];
  for (const issue of bySeverity(issues)) {
    const shown = { message: issue.message, variant: issue.variant };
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
      rowless.push({ ...shown, node, control: node ? fieldControl(node) : null, fieldKey: issue.fieldKey });
    }
  }
  return { placed, rowless, ownErrors };
};

const sameShown = (a: readonly Shown[], b: readonly Shown[]) =>
  a.length === b.length && a.every((m, i) => m.message === b[i]!.message && m.variant === b[i]!.variant);
const samePlacement = (a: Placement, b: Placement) =>
  a.placed.length === b.placed.length && a.placed.every((p, i) => p.node === b.placed[i]!.node && p.control === b.placed[i]!.control && sameShown(p.messages, b.placed[i]!.messages))
  && a.rowless.length === b.rowless.length && a.rowless.every((r, i) => r.node === b.rowless[i]!.node && r.control === b.rowless[i]!.control && sameShown([r], [b.rowless[i]!]))
  && a.ownErrors.length === b.ownErrors.length
  && a.ownErrors.every((m, i) => m.node === b.ownErrors[i]!.node && m.message === b.ownErrors[i]!.message && m.variant === b.ownErrors[i]!.variant);

/** One message, as every field and the header row show it: the severity's icon and colour, then the words. */
const IssueMessage: React.FC<{ id: string; message: string; variant: FieldIssue['variant'] }> = ({ id, message, variant }) => (
  <div id={id} className={`field-issue-message field-issue-message--${variant}`}>
    <LucideSvgIcon node={variant === 'error' ? CircleAlert : TriangleAlert} size={14} className="field-issue-message__icon" />
    <span><span className="field-issue-sr-only">{variant === 'error' ? 'Error: ' : 'Warning: '}</span>{message}</span>
  </div>
);

const placedId = (base: string, row: number, message: number) => `${base}-p${row}-${message}`;
const rowlessId = (base: string, index: number) => `${base}-r${index}`;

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
 * field under a closed More, a drawing check) in the list here, under the header row; and the count badges beside the
 * name (`badgeSlot`), counting the messages shown. A badge goes to the first field with that severity: rows with a
 * message under them (errors in check order), then rows whose control shows its own error, then the header-row list.
 */
export const FieldIssueMessages: React.FC<{
  root: HTMLElement | null;
  issues: readonly FieldIssue[];
  badgeSlot?: HTMLElement | null;
  onFocusField?: (fieldKey: string) => void;
}> = ({ root, issues: given, badgeSlot, onFocusField }) => {
  const idBase = useId();
  const [placement, setPlacement] = useState<Placement>(EMPTY);
  const marked = useRef<Marked[]>([]);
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

  // After the commit: the form's rows take their keys as React attaches their refs.
  useEffect(() => {
    const update = () => {
      setPlacement((current) => {
        const next = place(root, issues);
        return samePlacement(current, next) ? current : next;
      });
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
  }, [root, issues]);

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

  const goTo = (variant: FieldIssue['variant']) => {
    const row = placement.placed.find((p) => p.messages.some((m) => m.variant === variant));
    const rowlessIndex = placement.rowless.findIndex((r) => r.variant === variant);
    const rowless = placement.rowless[rowlessIndex];
    const showRowless = () => document.getElementById(rowlessId(idBase, rowlessIndex))?.scrollIntoView?.({ block: 'center' });
    const own = placement.ownErrors.find((m) => m.variant === variant);
    if (row) goToFieldRow(row.node);
    else if (own) goToFieldRow(own.node);
    else if (rowless?.node) goToFieldRow(rowless.node);
    else if (rowless?.fieldKey && onFocusField) {
      // A field under a closed More: the focus request opens More and goes to the field; with no such field, the
      // message under the header row is what there is to see.
      onFocusField(rowless.fieldKey);
      window.setTimeout(() => { if (!root || !fieldRowNode(root, rowless.fieldKey!)) showRowless(); }, 50);
    } else if (rowless) showRowless();
  };

  return (
    <>
      {placement.placed.map((p, row) => createPortal(
        <>{p.messages.map((m, i) => <IssueMessage key={i} id={placedId(idBase, row, i)} message={m.message} variant={m.variant} />)}</>,
        p.node,
        `field-issue-${row}`,
      ))}
      {placement.rowless.length > 0 && (
        <div className="field-issue-messages--rowless" data-rowless-issues="">
          {placement.rowless.map((r, i) => <IssueMessage key={`rowless-${i}`} id={rowlessId(idBase, i)} message={r.message} variant={r.variant} />)}
        </div>
      )}
      {badgeSlot && createPortal(
        <ValidationCountBadges errors={shownErrors('error')} warnings={shownErrors('warning')} onSelect={goTo} />,
        badgeSlot,
      )}
    </>
  );
};
