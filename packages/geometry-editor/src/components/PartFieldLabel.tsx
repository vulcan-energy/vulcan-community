// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The label and field wrapper of every part field (conservatory, bay, dormer, roof): its text with its tooltip.
// The tooltip text is `<kind>:<tip>` in `schemaDescriptionOverrides.ts`.

import type { ReactNode } from 'react';
import { resolveFieldPresentation, sentenceCaseLabel } from '../lib/fieldPresentation';
import { ResolvedFieldLabel } from './ResolvedFieldLabel';
import { SourceNote } from './FieldSource';

/** The schema-override scope of a part's field tooltips. */
export type TipKind = 'Bay' | 'Conservatory' | 'Roof' | 'Dormer';

/** A field label with its tooltip, or plain when it has no `tip`. */
export function TipLabel({ label, tip, kind = 'Conservatory' }: { label: string; tip?: string; kind?: TipKind }) {
  return tip
    ? <ResolvedFieldLabel presentation={{ ...resolveFieldPresentation({ mode: 'core', propertyKey: tip, elementType: kind, label }), label: sentenceCaseLabel(label) }} useFHSSchema={false} />
    : <span>{sentenceCaseLabel(label)}</span>;
}

/** A field: its label (with its tooltip) over its control, or over a read-only `readout` value. */
export function Labelled({ label, tip, kind, readout, source, children }: { label: string; tip?: string; kind?: TipKind; readout?: ReactNode;
  /** The value's source tag text (UI conventions §1), at the right of the label row. */
  source?: string; children?: ReactNode }) {
  return (
    <div className="part-editor__field">
      <div className="element-label part-editor__label">
        {source ? (
          <div className="field-label-row">
            <TipLabel label={label} tip={tip} kind={kind} />
            <span className="field-label-row__source"><SourceNote>{source}</SourceNote></span>
          </div>
        ) : <TipLabel label={label} tip={tip} kind={kind} />}
      </div>
      {readout === undefined ? children : <div className="part-editor__readout">{readout}</div>}
    </div>
  );
}
