// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import { StandardInput } from './StandardInput';
import { DerivedSource, SourceNote } from './FieldSource';
import { parseDimensionOverride } from '../lib/globalSettingsValidation';

export type DerivedNumberFieldProps = {
  /** Field label content, typically `complianceFieldLabel(...)`. */
  label: React.ReactNode;
  /** Geometry-derived value; `0` (or negative) means nothing could be derived. */
  derivedValue: number;
  /** Stored override; `undefined` means the field is following the derived value. */
  manualValue: number | undefined;
  /** Called with the next override, or `undefined` to return the field to auto. */
  onChange: (next: number | undefined) => void;
  /** Extra label content (evidence pills, validation indicators). */
  labelAccessory?: React.ReactNode;
  placeholderWhenUnavailable?: string;
  helperTextWhenDerived?: React.ReactNode;
  'aria-describedby'?: string;
  helperTextWhenUnavailable?: React.ReactNode;
  resetTitle: string;
  resetAriaLabel: string;
  step?: string;
  /** Persistent display-only unit; never included in the input value or change event. */
  unit?: string;
  /** Below this difference an entered value counts as "same as derived" and clears the override. */
  matchTolerance?: number;
  /** @deprecated No auto tag any more: the source note replaced it. Accepted so callers compile. */
  autoTagMarginLeft?: number;
  /** Note while the value follows its source. Default "from the drawing". */
  sourceNote?: string;
  /** Reset wording once overridden, before the value. Default "Use the drawing". */
  useLabel?: string;
  /**
   * The source is known but its value is not yet (the model has not converted): the tag still
   * names the source and the placeholder reads "—" (the UI conventions §1).
   */
  sourceBeforeValue?: boolean;
  /** A validation message shown at the field. */
  error?: string;
};

/**
 * A compliance number that is normally derived from the geometry but can be overridden.
 *
 * Ground floor area and building length/width each hand-rolled this: the same value fallback,
 * the same "typing the derived value returns the field to auto" rule, and the same conditional
 * reset. It follows the one source treatment (`FieldSource.tsx`): while the value follows the
 * drawing it reads grey with "from the drawing"; once overridden it is white with
 * "↺ Use the drawing: X".
 *
 * Parsing is delegated to `parseDimensionOverride`, so the policy that anything non-finite or
 * negative returns the field to auto - rather than being clamped or stored as 0 - stays in one
 * place. That parse is the only real guard: `min="0"` and `step` are carried through from the
 * three call sites to keep the rendered DOM identical, but `StandardInput` turns `type="number"`
 * into a draft-safe `type="text"` with `inputmode="decimal"`, and both attributes are inert on a
 * text input. Do not rely on them to reject anything.
 *
 * Only the HEM:EPC layout's zone height is built on this. The other layout's two ventilation-zone
 * heights carry an extra mismatch warning block and different parse/tolerance rules.
 */
export function DerivedNumberField({
  label,
  derivedValue,
  manualValue,
  onChange,
  labelAccessory,
  placeholderWhenUnavailable = '',
  helperTextWhenDerived,
  helperTextWhenUnavailable,
  resetAriaLabel,
  step = '0.01',
  unit,
  matchTolerance = 1e-4,
  sourceNote,
  useLabel = 'Use the drawing',
  sourceBeforeValue = false,
  error,
  'aria-describedby': ariaDescribedBy,
}: DerivedNumberFieldProps) {
  const hasDerived = derivedValue > 0;
  const isManual = manualValue !== undefined;

  const handleChange = (raw: string) => {
    if (raw === '') {
      onChange(undefined);
      return;
    }
    const parsed = parseDimensionOverride(raw);
    if (parsed === undefined) {
      onChange(undefined);
      return;
    }
    // Matching the derived value is the same as not overriding it. This also stops Reset -
    // which writes the derived value into the input - from immediately re-flagging as manual.
    onChange(hasDerived && Math.abs(parsed - derivedValue) < matchTolerance ? undefined : parsed);
  };

  return (
    <StandardInput
      type="number"
      aria-describedby={ariaDescribedBy}
      label={
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          {label}
          {labelAccessory}
        </div>
      }
      labelExtra={
        hasDerived ? (
          <DerivedSource
            derived={derivedValue}
            current={isManual ? manualValue : undefined}
            overridden={isManual}
            tolerance={matchTolerance}
            info={<SourceNote>{sourceNote ?? 'from the drawing'}</SourceNote>}
            useLabel={useLabel}
            unit={unit}
            fieldLabel={typeof label === 'string' ? label : undefined}
            ariaLabel={resetAriaLabel}
            onUse={() => onChange(undefined)}
          />
        ) : sourceBeforeValue && !isManual ? <SourceNote>{sourceNote ?? 'from the drawing'}</SourceNote> : null
      }
      value={isManual ? String(manualValue) : hasDerived ? String(derivedValue) : ''}
      unit={unit}
      onChange={(e) => handleChange(e.target.value)}
      placeholder={hasDerived ? String(derivedValue) : sourceBeforeValue ? '—' : placeholderWhenUnavailable}
      min="0"
      step={step}
      variant="ghost"
      size="md"
      className={!isManual && hasDerived ? 'field-value--source' : ''}
      helperText={hasDerived ? helperTextWhenDerived : helperTextWhenUnavailable}
      error={error}
    />
  );
}
