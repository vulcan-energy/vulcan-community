// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import { ResetFieldButton } from './ResetFieldButton';
import { formatSourceValue, isOverridden, openFabricPresetRow, openFabricTab } from '../lib/fieldSource';
import './FieldSource.css';

/**
 * Where a value comes from, shown the same way in every editor:
 * - set by the drawing or another input: a quiet note ("from the drawing", "from Wall (S)")
 *   whose link goes to the source;
 * - default: a grey placeholder and the note "default", linking to the Fabric tab; a value the
 *   element's preset gives reads "from <preset>", linking to the preset's row there;
 * - entered by you: white text, plus one "↺ Use …" control only when there is a value to go back to.
 * A value HEM does not let you set reads as text (`Readout`), not as a dead input box.
 */

/** "from <link>" style note. With `onGo`, the link part is a button that goes to the source. */
export function SourceNote({
  children,
  link,
  onGo,
  title,
}: {
  children?: React.ReactNode;
  link?: React.ReactNode;
  onGo?: () => void;
  title?: string;
}) {
  return (
    <span className="field-source-note" title={onGo ? undefined : title}>
      {children}
      {children && link ? ' ' : null}
      {link && onGo ? (
        <button type="button" className="field-source-note__link" onClick={onGo} title={title}>
          {link}
        </button>
      ) : (
        link
      )}
    </span>
  );
}

/** A preset an element follows, as a source: its name, type and id (null for its type's first). */
export type PresetSourceRef = Readonly<{ name: string; row?: string; id?: string | null }>;

/**
 * The "default" note, linking to the Fabric tab (at `field`, the element's construction row, when
 * given). A value from the element's preset reads "from <preset>", and links to that preset's row.
 */
export function DefaultNote({ field, preset }: { field?: string; preset?: PresetSourceRef }) {
  if (preset) {
    return (
      <SourceNote
        link={`from ${preset.name}`}
        onGo={() => (preset.row ? openFabricPresetRow(preset.row, preset.id ?? null) : openFabricTab(field))}
        title={`Open ${preset.name} in the Fabric tab`}
      />
    );
  }
  return <SourceNote link="default" onGo={() => openFabricTab(field)} title="Open the Fabric tab" />;
}

/**
 * A field an element's preset holds, in an editor's own form: "from <preset>" while the element
 * follows it (`own` blank), else "↺ Use <preset>: <value>", which takes the element's own value out.
 */
export function PresetSourceTag({ preset, value, own, unit, fieldLabel, onUse }: {
  preset: PresetSourceRef;
  value: number;
  own: number | '' | null | undefined;
  unit?: string;
  fieldLabel: string;
  onUse: () => void;
}) {
  if (own === '' || own === null || own === undefined) return <DefaultNote preset={preset} />;
  if (!isOverridden(value, own, 1e-9)) return <DefaultNote preset={preset} />;
  const shown = `${formatSourceValue(value)}${unit ? ` ${unit}` : ''}`;
  const label = `Use ${preset.name}: ${shown}`;
  return <ResetFieldButton align="note" label={label} title={label} ariaLabel={`${fieldLabel}: use ${preset.name}, ${shown}`} onClick={onUse} />;
}

/** Label on the left, its source on the right (wraps under the label when narrow). */
export function FieldLabelRow({ label, labelExtra }: { label: React.ReactNode; labelExtra?: React.ReactNode }) {
  if (!labelExtra) return <>{label}</>;
  return (
    <div className="field-label-row">
      {label}
      <span className="field-label-row__source">{labelExtra}</span>
    </div>
  );
}

/** A value HEM does not let you set. Plain text, so it can be selected and copied. */
export function Readout({ value, unit, label }: { value: string | number | null | undefined; unit?: string; label: string }) {
  const empty = value === null || value === undefined || value === '';
  return (
    <output className="field-readout" aria-label={label}>
      <span>{empty ? '—' : value}</span>
      {!empty && unit ? <span className="field-readout__unit">{unit}</span> : null}
    </output>
  );
}

/**
 * Source for a value that is normally derived but can be overridden: the note while the
 * value follows the source, "↺ <useLabel>: X" once it differs, nothing when nothing can be derived
 * (an incomplete drawing).
 */
export function DerivedSource({
  derived,
  current,
  info,
  onUse,
  useLabel = 'Use the drawing',
  unit,
  fieldLabel,
  ariaLabel,
  overridden,
  tolerance = 0.005,
}: {
  derived: number | null | undefined;
  current: number | '' | null | undefined;
  /** The source note shown while the value follows it. */
  info: React.ReactNode;
  onUse: (derived: number) => void;
  useLabel?: string;
  unit?: string;
  /** Names the field for screen readers; the control sits in that field's label row. */
  fieldLabel?: string;
  ariaLabel?: string;
  /** An authored marker, when the caller has one: an authored value equal to the source is still yours. */
  overridden?: boolean;
  tolerance?: number;
}) {
  if (derived === null || derived === undefined || !Number.isFinite(derived)) return null;
  if (!(overridden ?? isOverridden(derived, current, tolerance))) return <>{info}</>;
  const shown = `${formatSourceValue(derived)}${unit ? `${unit === '°' ? '' : ' '}${unit}` : ''}`;
  return (
    <ResetFieldButton
      align="note"
      label={`${useLabel}: ${shown}`}
      title={`${useLabel}: ${shown}`}
      ariaLabel={ariaLabel ?? (fieldLabel ? `${fieldLabel}: ${useLabel.toLowerCase()}, ${shown}` : `${useLabel}: ${shown}`)}
      onClick={() => onUse(derived)}
    />
  );
}

/** "from Wall (S)": the value comes from the host element (`parent_element` holds its name); the link selects it. */
export function ParentSourceNote({
  parentName,
  zoneId,
  ctx,
}: {
  parentName: string;
  zoneId?: string;
  ctx: {
    elementsById: Readonly<Record<string, { id: string; name?: string; zoneId?: string }>>;
    setSelection: (selection: { type: 'element'; id: string }) => void;
  };
}) {
  const parent = Object.values(ctx.elementsById).find((element) => element.name === parentName && element.zoneId === zoneId);
  return (
    <SourceNote
      link={parentName}
      onGo={parent ? () => ctx.setSelection({ type: 'element', id: parent.id }) : undefined}
      title={`Select ${parentName}`}
    >
      from
    </SourceNote>
  );
}
