// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import { ResetFieldButton } from './ResetFieldButton';
import { formatSourceValue, isOverridden, openFabricPresetRow, openFabricTab } from '../lib/fieldSource';
import './FieldSource.css';
import { Tooltip } from './Tooltip';
import { useLinkLight } from '../hooks/useLinkLight';

/**
 * Where a value comes from, shown the same way in every editor:
 * - set by the drawing or another input: a quiet note ("from the drawing", "from Wall (S)")
 *   whose link goes to the source;
 * - default: a grey placeholder and the note "default", linking to the Fabric tab; a value the
 *   element's preset gives reads "from <preset>", linking to the preset's row there;
 * - entered by you: white text, plus one "↺ Use …" control only when there is a value to go back to.
 * A value HEM does not let you set reads as text (`Readout`), not as a dead input box.
 */

/**
 * "from <link>" style note. With `onGo`, the link part is a button that goes to the source. With `lightIds` (the
 * elements it names), hover or focus on the link lights them on the plan and in 3D, and blur clears them
 * (`useLinkLight`): the standard panel half of a link.
 */
export function SourceNote({
  children,
  link,
  onGo,
  title,
  lightIds,
}: {
  children?: React.ReactNode;
  link?: React.ReactNode;
  onGo?: () => void;
  title?: string;
  lightIds?: readonly string[];
}) {
  // The note's hint is the button's when it has one; a note with no button keeps its words as a title.
  if (!(link && onGo)) {
    return (
      <span className="field-source-note" title={title}>
        {children}
        {children && link ? ' ' : null}
        {link}
      </span>
    );
  }
  return (
    <span className="field-source-note">
      {children}
      {children ? ' ' : null}
      <Tooltip tier="hint" text={title ?? null}>
        {lightIds ? <LitButton className="field-source-note__link" onClick={onGo} lightIds={lightIds}>{link}</LitButton> : (
          <button type="button" className="field-source-note__link" onClick={onGo}>
            {link}
          </button>
        )}
      </Tooltip>
    </span>
  );
}

/**
 * A button that lights the elements it names or acts on (`lightIds`) on the plan and in 3D while it is hovered or
 * focused (`useLinkLight`): a link, a chip, an Edit or a Delete. Its own handlers run as well.
 */
export function LitButton({ lightIds, ref, onMouseEnter, onMouseLeave, onFocus, onBlur, ...rest }:
  Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'type'> & {
    lightIds: readonly string[] | (() => readonly string[]);
    ref?: React.Ref<HTMLButtonElement>;
  }) {
  const light = useLinkLight(lightIds);
  return (
    <button ref={ref} type="button" {...rest}
      onMouseEnter={(event) => { onMouseEnter?.(event); light.onMouseEnter(); }}
      onMouseLeave={(event) => { onMouseLeave?.(event); light.onMouseLeave(); }}
      onFocus={(event) => { onFocus?.(event); light.onFocus(); }}
      onBlur={(event) => { onBlur?.(event); light.onBlur(); }} />
  );
}

/** A preset an element follows, as a source: its name, type and id (null for its type's first). */
export type PresetSourceRef = Readonly<{ name: string; row?: string; id?: string | null }>;

/**
 * The "default" note, linking to the Fabric tab (at `field`, the element's construction row, when
 * given). A value from the element's preset reads "from <preset>", and links to that preset's row; as the `heading` of
 * the lines it gives, "From <preset>", or "In place of <preset>" once each line has its own value.
 */
export function DefaultNote({ field, preset, heading }: { field?: string; preset?: PresetSourceRef; heading?: 'From' | 'In place of' }) {
  if (preset) {
    return (
      <SourceNote
        link={heading ? preset.name : `from ${preset.name}`}
        onGo={() => (preset.row ? openFabricPresetRow(preset.row, preset.id ?? null) : openFabricTab(field))}
        title={`Open ${preset.name} in the Fabric tab`}
      >
        {heading}
      </SourceNote>
    );
  }
  return <SourceNote link="default" onGo={() => openFabricTab(field)} title="Open the Fabric tab" />;
}

/**
 * A field an element's preset holds, in an editor's own form: "from <preset>" while the element
 * follows it (`own` blank), else "↺ Use <preset>: <value>", which takes the element's own value out.
 */
export function PresetSourceTag({ preset, value, own, unit, fieldLabel, onUse, shown: shownText }: {
  preset: PresetSourceRef;
  /** The preset's value: a number, or a choice's stored value (its words in `shown`). */
  value: number | string;
  own: number | string | '' | null | undefined;
  unit?: string;
  fieldLabel: string;
  onUse: () => void;
  /** The preset's value in words, for a choice ("Side hung"). */
  shown?: string;
}) {
  if (own === '' || own === null || own === undefined) return <DefaultNote preset={preset} />;
  const same = typeof value === 'number' ? typeof own === 'number' && !isOverridden(value, own, 1e-9) : value === own;
  if (same) return <DefaultNote preset={preset} />;
  const shown = shownText ?? `${typeof value === 'number' ? formatSourceValue(value) : value}${unit ? `${unit === '°' || unit === '%' ? '' : ' '}${unit}` : ''}`;
  const label = `Use ${preset.name}: ${shown}`;
  return <ResetFieldButton align="note" label={label} hint={label} ariaLabel={`${fieldLabel}: use ${preset.name}, ${shown}`} onClick={onUse} />;
}

/**
 * A field label's words as the `<label>` of its control (`htmlFor`), so a screen reader reads them as its name. They
 * look as the label row around them does, not as the panel's own `label` rule draws a label.
 */
export function FieldLabelWords({ htmlFor, children }: { htmlFor: string; children: React.ReactNode }) {
  return <label htmlFor={htmlFor} style={{ color: 'inherit', font: 'inherit', margin: 0 }}>{children}</label>;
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

/**
 * A value HEM does not let you set. Plain text, so it can be selected and copied. Its name is `label`, or (`id`) the
 * field label that names it.
 */
export function Readout({ value, unit, label, id }: { value: string | number | null | undefined; unit?: string }
  & ({ label: string; id?: undefined } | { id: string; label?: undefined })) {
  const empty = value === null || value === undefined || value === '';
  return (
    <output className="field-readout" id={id} aria-label={label}>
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
  off,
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
  /** Why Use is off here (`ResetFieldButton`'s `off`). */
  off?: string;
}) {
  if (derived === null || derived === undefined || !Number.isFinite(derived)) return null;
  if (!(overridden ?? isOverridden(derived, current, tolerance))) return <>{info}</>;
  const shown = `${formatSourceValue(derived)}${unit ? `${unit === '°' || unit === '%' ? '' : ' '}${unit}` : ''}`;
  return (
    <ResetFieldButton
      align="note"
      label={`${useLabel}: ${shown}`}
      hint={`${useLabel}: ${shown}`}
      ariaLabel={ariaLabel ?? (fieldLabel ? `${fieldLabel}: ${useLabel.toLowerCase()}, ${shown}` : `${useLabel}: ${shown}`)}
      onClick={() => onUse(derived)}
      off={off}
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
      lightIds={parent ? [parent.id] : undefined}
    >
      from
    </SourceNote>
  );
}
