// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import modelFileWords from '../../../../crates/vulcan-model-transform/src/model_file_words.json';
import type { ReactNode } from 'react';
import type { Element } from '../geometry/types';
import type { TargetSystemDefaults } from '../types/buildErrors';
import { readRecord } from '../lib/jsonTypes';
import { encodePointerToken } from '../lib/schemaRefResolver';
import { DerivedSource, SourceNote } from './FieldSource';
import { StandardInput } from './StandardInput';
import { useGeometryStore } from '../stores/geometryStore';
import { unusedInputsKey } from '../lib/keptValues';
import type { FieldId } from './elementForms/types';

/** The Systems row key of a heating system's floor area, which the converter reads (`model_file_words.json`). */
export const HEATED_FLOOR_AREA = modelFileWords.keys.heated_floor_area;

/** The tag of a blank floor area and its reset chip, by where the converter's default comes from. */
const SOURCES: Record<string, { tag: string; use: string }> = {
  dwelling: { tag: 'from the dwelling', use: 'Use the dwelling' },
  'living room': { tag: 'from the living room', use: 'Use the living room' },
  'rest of the dwelling': { tag: 'from the rest of the dwelling', use: 'Use the rest of the dwelling' },
};

/** The converter's default floor area for a heating system's row, while the model has more than one heating system. */
export function heatedFloorAreaDefault(
  derived: TargetSystemDefaults['derived'] | undefined,
  row: Element,
): { area: number; from: string | undefined } | undefined {
  const name = Object.keys(readRecord(readRecord(row.extra_json).SpaceHeatSystem))[0];
  if (name === undefined) return undefined;
  const path = `/SpaceHeatSystem/${encodePointerToken(name)}`;
  const item = derived?.find((entry) => entry.path === path && entry.field === HEATED_FLOOR_AREA);
  return typeof item?.value === 'number' ? { area: item.value, from: item.from } : undefined;
}

/** The path of a row's floor area, as the converter's defaults and unused inputs name it. */
const areaPath = (row: Element) => {
  const name = Object.keys(readRecord(readRecord(row.extra_json).SpaceHeatSystem))[0];
  return name === undefined ? undefined : `/SpaceHeatSystem/${encodePointerToken(name)}/${HEATED_FLOOR_AREA}`;
};

/**
 * The field on the selected row, with what the converter's last check of this target said of it: a default (a blank
 * row it gives service areas), a blank area it asks for (an error on the field), or a stated value it does not use
 * (`W_TARGET_UNUSED_INPUT`, the kept-values line's). The last check stays while the next one is pending, as its
 * defaults do, so the field does not vanish while the assessor types.
 */
export function HeatedFloorArea(props: Omit<Parameters<typeof HeatedFloorAreaField>[0], 'unused' | 'asked'>) {
  const path = areaPath(props.row);
  const unused = useGeometryStore((state) => {
    const checked = state.targetValidation?.unusedInputs;
    return checked?.checkedFor === unusedInputsKey(state.targetBundleId, state.complianceSettings.IsExistingBuilding)
      && checked.inputs.some((input) => input.path === path);
  });
  const asked = useGeometryStore((state) => path !== undefined
    && (state.targetValidation?.items ?? []).some((item) => item.severity !== 'warning' && item.path === path));
  return <HeatedFloorAreaField {...props} unused={unused} asked={asked} />;
}

/**
 * "Floor area it heats" on a heating system, where the converter gives the model service areas (HEM:EPC on an
 * existing building with more than one heating system). Blank takes the converter's default, which the placeholder
 * shows with its source. Elsewhere a stated value is in the kept-values line, with Clear.
 */
export function HeatedFloorAreaField({ row, hidden, unused, asked = false, derived, renderLabel, fieldId, fieldRef, commit }: {
  row: Element;
  /** The target does not read the field (`TargetRules.hiddenFields`). */
  hidden: boolean;
  /** The converter's check reports the stated value unused (the model has one heating system). */
  unused: boolean;
  /** The converter's check asks for the area: a blank row with no default (two or more other heating systems). */
  asked?: boolean;
  derived: TargetSystemDefaults['derived'] | undefined;
  renderLabel: (id: FieldId, label: string, source: ReactNode) => ReactNode;
  fieldId: FieldId;
  fieldRef: (node: HTMLDivElement | null) => void;
  /** A number, or text that is not one (the converter's error names it), or undefined to clear. */
  commit: (area: number | string | undefined) => void;
}) {
  const value = readRecord(row.extra_json)[HEATED_FLOOR_AREA];
  // Any stated value shows as it is, so that the field never shows a default the converter does not use.
  const stated = value === undefined || value === null || value === '' ? undefined
    : typeof value === 'number' || typeof value === 'string' ? value : JSON.stringify(value);
  const fallback = heatedFloorAreaDefault(derived, row);
  // Shown where the converter gives service areas: a blank row has its default or is asked for, a stated one is not
  // unused.
  if (hidden || (stated === undefined ? !fallback && !asked : unused)) return null;
  const source = fallback?.from ? SOURCES[fallback.from] : undefined;
  const tag = fallback && source ? (
    <DerivedSource derived={fallback.area} current={typeof stated === 'number' ? stated : undefined} overridden={stated !== undefined}
      info={<SourceNote>{source.tag}</SourceNote>} useLabel={source.use} unit="m²" fieldLabel="Floor area it heats"
      onUse={() => commit(undefined)} />
  ) : null;
  return (
    <>
      {renderLabel(fieldId, 'Floor area it heats:', tag)}
      <div className="element-input" data-field-key={HEATED_FLOOR_AREA} ref={fieldRef}>
        <StandardInput
          key={String(stated ?? '')}
          type="text"
          inputMode="decimal"
          unit="m²"
          defaultValue={stated ?? ''}
          placeholder={fallback && stated === undefined ? String(Math.round(fallback.area * 100) / 100) : '—'}
          id={fieldId}
          variant="ghost"
          size="md"
          className="flex-1"
          onBlur={(event) => {
            const text = event.target.value.trim();
            const number = Number(text);
            // Kept as typed: text that is not a number, an area of 0 or less or more than the dwelling's is the
            // converter's error on this field.
            const next = text === '' ? undefined : Number.isFinite(number) ? number : text;
            if (next !== stated) commit(next);
          }}
        />
      </div>
    </>
  );
}
