// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The label and field wrapper of every part field (conservatory, bay, dormer, roof): its text with its tooltip.
// The tooltip text is `<kind>:<tip>` in `schemaDescriptionOverrides.ts`.

import { cloneElement, Fragment, isValidElement, useId, type ReactNode } from 'react';
import { resolveFieldPresentation, sentenceCaseLabel } from '../lib/fieldPresentation';
import { ResolvedFieldLabel } from './ResolvedFieldLabel';
import { SourceNote } from './FieldSource';
import { CompactSegmentedControl } from './WindowDetailControls';

/** The schema-override scope of a part's field tooltips. */
export type TipKind = 'Bay' | 'Conservatory' | 'Roof' | 'Dormer';

/** A field label with its tooltip, or plain when it has no `tip`. */
export function TipLabel({ label, tip, kind = 'Conservatory', value }: { label: string; tip?: string; kind?: TipKind;
  /** The field's value now: a choice field's diagram marks it. */
  value?: unknown }) {
  return tip
    ? <ResolvedFieldLabel presentation={{ ...resolveFieldPresentation({ mode: 'core', propertyKey: tip, elementType: kind, label }), label: sentenceCaseLabel(label) }} value={value} />
    : <span>{sentenceCaseLabel(label)}</span>;
}

/** A field: its label (with its tooltip) over its control, or over a read-only `readout` value. */
export function Labelled({ label, tip, kind, value, readout, source, fieldKey, children }: { label: string; tip?: string; kind?: TipKind; value?: unknown; readout?: ReactNode;
  /** The row's field key (`fieldRowNode`): a message that names the field goes to it. */
  fieldKey?: string;
  /** The value's source tag text (UI conventions §1), at the right of the label row. */
  source?: string; children?: ReactNode }) {
  // The label names a single control component (`htmlFor`): its own id, else one given here. A layout wrapper
  // (a div of chips, a row of text) is no control.
  const fallbackId = useId();
  const labelId = useId();
  const single = readout === undefined && isValidElement<{ id?: string }>(children) && typeof children.type !== 'string' && children.type !== Fragment ? children : null;
  // A choice of segments is a group, which no label element names: the label's id names it (`labelledBy`), where the
  // group's own name only repeats the label ("Use"); a longer one ("Dormer shape") stays.
  const group = single?.type === CompactSegmentedControl
    && (single.props as { ariaLabel?: string }).ariaLabel === sentenceCaseLabel(label) ? single : null;
  const control = group ? null : single;
  const id = control?.props.id ?? fallbackId;
  const Label = control ? 'label' : 'div';
  return (
    <div className="part-editor__field" {...(fieldKey ? { 'data-field-key': fieldKey } : {})}>
      <Label id={labelId} className="element-label part-editor__label" {...(control ? { htmlFor: id } : {})}>
        {source ? (
          <div className="field-label-row">
            <TipLabel label={label} tip={tip} kind={kind} value={value} />
            <span className="field-label-row__source"><SourceNote>{source}</SourceNote></span>
          </div>
        ) : <TipLabel label={label} tip={tip} kind={kind} value={value} />}
      </Label>
      {readout === undefined ? (control ? cloneElement(control, { id }) : group ? cloneElement(group, { labelledBy: labelId, ariaLabel: undefined } as never) : children) : <div className="part-editor__readout">{readout}</div>}
    </div>
  );
}
