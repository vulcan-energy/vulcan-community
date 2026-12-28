// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** A field key's other spelling: the forms register `floor_type` and `floorType` for one row. */
export const toCamelCase = (value: string) => value.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/**
 * The row a field's control sits in: the form marks it `data-field-key`, `data-field-keys` (each key
 * `registerBaseFieldRefs` was given) or, for a host field, `data-host-field-key`. The field messages and their links both
 * find a field's row here.
 */
export const fieldRowNode = (root: ParentNode, fieldKey: string): HTMLElement | null => {
  for (const key of new Set([fieldKey, toCamelCase(fieldKey)])) {
    const k = CSS.escape(key);
    // A key with a space (HEM's "Primary Energy Factor kWh/kWh delivered") is in no `data-field-keys` list, and
    // jsdom matches `~=` with one wrongly.
    const listed = /\s/.test(key) ? '' : `, [data-field-keys~="${k}"]`;
    const node = root.querySelector<HTMLElement>(`[data-field-key="${k}"]${listed}, [data-host-field-key="${k}"]`);
    if (node) return node;
  }
  return null;
};

/** The control a field's row holds: its first input, list or text box, else its segmented control (a Yes/No answer). */
export const fieldControl = (row: ParentNode): HTMLElement | null =>
  row.querySelector<HTMLElement>('input:not([type="hidden"]), select, textarea') ?? row.querySelector<HTMLElement>('[data-segmented-control]');

/**
 * Goes to a field's row: scrolls it to the centre, focuses its control and outlines the row for a moment
 * (`data-signposted`, as Global Settings marks the field a signpost or error sent the user to). A message's link,
 * the editor's issue badges and More's focus request all go to a field here.
 */
const signpostTimers = new WeakMap<HTMLElement, number>();
export const goToFieldRow = (row: HTMLElement): void => {
  row.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  // A segmented answer is outlined whole and focused at its chosen segment, else its first.
  const control = fieldControl(row);
  const focusable = control?.matches('[data-segmented-control]')
    ? control.querySelector<HTMLElement>('button[aria-pressed="true"]') ?? control.querySelector<HTMLElement>('button')
    : control;
  focusable?.focus({ preventScroll: true });
  row.setAttribute('data-signposted', '');
  // A second visit within the moment keeps the outline for its own full moment.
  window.clearTimeout(signpostTimers.get(row));
  signpostTimers.set(row, window.setTimeout(() => row.removeAttribute('data-signposted'), 2400));
};
