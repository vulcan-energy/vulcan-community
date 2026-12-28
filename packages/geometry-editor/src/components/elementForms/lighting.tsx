// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Lighting form family, moved verbatim from ElementCreator's five inline
// structures, plus its Lighting-only helpers (buildLightingUiExtra,
// applyGuidedLightingSelection, commitLightingModeChange), which are now
// defined inside renderPanel since they were only ever invoked from the
// Lighting attribute panel's JSX. The legacy element and global hydrate
// branches: only the element-selection chain had a Lighting case, so this
// module's single hydrate covers it.
//
// getLightingFieldValue and buildLightingPatch are exported so the element
// and multi-select commit paths share the same Lighting model construction.

import { useState } from 'react';
import type { Element } from '../../geometry/types';
import { StandardInput } from '../StandardInput';
import { StandardDropdown } from '../StandardDropdown';
import { CompactSegmentedControl } from '../WindowDetailControls';
import {
  numericInputProps,
  readExtraJsonRecord,
  useDecimalInput,
  useIntegerInput,
} from './formPrimitives';
import type { ElementFormModule, ElementFormStateCtx } from './types';
import { fieldLabel, valueLabel } from '../../lib/fieldPresentation';

const LIGHTING_ENTRY_MODE_KEY = '_lighting_entry_mode';
const LIGHTING_GRADE_KEY = '_lighting_grade';
const LIGHTING_LAMP_TYPE_KEY = '_lighting_lamp_type';
type LightingEntryMode = 'guided' | 'detailed';
type LightingGrade = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'unknown';
type LightingLampType = 'Linear fluorescent' | 'LED' | 'Halogen LV' | 'Halogen' | 'Incandescent' | 'CFL';
const LIGHTING_GRADE_TO_EFFICACY: Record<LightingGrade, number | undefined> = {
  A: 210,
  B: 185,
  C: 160,
  D: 135,
  E: 110,
  F: 85,
  G: 0,
  unknown: undefined,
};
const LIGHTING_LAMP_TYPE_DEFAULT_POWER: Record<LightingLampType, number> = {
  'Linear fluorescent': 8.3,
  LED: 10,
  'Halogen LV': 25.7,
  Halogen: 42.8,
  Incandescent: 60,
  CFL: 10,
};

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

type LightingField = 'efficacy' | 'count' | 'power';

function readLightingFieldValue(
  element: Element,
  field: LightingField,
  finiteOnly = false,
): number | undefined {
  const directValue = (element as unknown as Record<string, unknown>)[field];
  if (typeof directValue === 'number' && (!finiteOnly || Number.isFinite(directValue))) {
    return directValue;
  }

  const bulbs = (element as { bulbs?: Record<string, { efficacy?: number; count?: number; power?: number }> }).bulbs;
  if (!bulbs || typeof bulbs !== 'object') {
    return undefined;
  }

  const chosenBulb = bulbs.led ?? bulbs.incandescent;
  const nestedValue = chosenBulb?.[field];
  return typeof nestedValue === 'number' && (!finiteOnly || Number.isFinite(nestedValue))
    ? nestedValue
    : undefined;
}

export function getLightingFieldValue(
  element: Element,
  field: LightingField,
  finiteOnly = false,
): number | undefined {
  return readLightingFieldValue(element, field, finiteOnly);
}

export interface LightingPatchOptions {
  finiteFallback?: boolean;
  positiveValues?: boolean;
  markDetailed?: boolean;
}

export function buildLightingPatch(
  element: Element,
  overrides: Partial<Element>,
  options: LightingPatchOptions = {},
): Partial<Element> {
  const value = (field: LightingField): number | undefined => {
    const raw = Object.prototype.hasOwnProperty.call(overrides, field)
      ? (overrides as Record<string, unknown>)[field]
      : readLightingFieldValue(element, field, options.finiteFallback);
    return typeof raw === 'number' && (!options.positiveValues || raw > 0) ? raw : undefined;
  };

  const efficacy = value('efficacy');
  const count = value('count');
  const power = value('power');
  const patch = {
    ...overrides,
    efficacy,
    count,
    power,
    bulbs: {
      led: {
        count,
        power,
        efficacy,
      },
    },
  } as Partial<Element>;
  if (
    options.markDetailed
    && (
      Object.prototype.hasOwnProperty.call(overrides, 'efficacy')
      || Object.prototype.hasOwnProperty.call(overrides, 'power')
    )
  ) {
    patch.extra_json = {
      ...readExtraJsonRecord(element.extra_json),
      [LIGHTING_ENTRY_MODE_KEY]: 'detailed',
    };
  }
  return patch;
}

function isLightingGrade(value: unknown): value is LightingGrade {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(LIGHTING_GRADE_TO_EFFICACY, value);
}

function isLightingLampType(value: unknown): value is LightingLampType {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(LIGHTING_LAMP_TYPE_DEFAULT_POWER, value);
}

function buildLightingUiExtra(
  existing: unknown,
  mode: LightingEntryMode,
  grade?: LightingGrade,
  lampType?: LightingLampType,
) {
  const next = {
    ...readExtraJsonRecord(existing),
    [LIGHTING_ENTRY_MODE_KEY]: mode,
  } as Record<string, unknown>;
  if (grade) {
    next[LIGHTING_GRADE_KEY] = grade;
  } else {
    delete next[LIGHTING_GRADE_KEY];
  }
  if (lampType) {
    next[LIGHTING_LAMP_TYPE_KEY] = lampType;
  } else {
    delete next[LIGHTING_LAMP_TYPE_KEY];
  }
  return next;
}

export interface LightingFormState {
  lightingEntryMode: LightingEntryMode;
  setLightingEntryMode: (value: LightingEntryMode) => void;
  lightingGrade: LightingGrade;
  setLightingGrade: (value: LightingGrade) => void;
  lightingLampType: LightingLampType;
  setLightingLampType: (value: LightingLampType) => void;
  efficacyInput: ReturnType<typeof useDecimalInput>;
  countInput: ReturnType<typeof useIntegerInput>;
  powerInput: ReturnType<typeof useDecimalInput>;
}

function useFormState(ctx: ElementFormStateCtx): LightingFormState {
  const [lightingEntryMode, setLightingEntryMode] = useState<LightingEntryMode>('detailed');
  const [lightingGrade, setLightingGrade] = useState<LightingGrade>('unknown');
  const [lightingLampType, setLightingLampType] = useState<LightingLampType>('LED');
  const efficacyInput = useDecimalInput('', ctx.commitElementNumericField('efficacy'), { commitOnChange: true });
  const countInput = useIntegerInput('', ctx.commitElementNumericField('count'), { commitOnChange: true });
  const powerInput = useDecimalInput(
    '',
    (value) => ctx.commitExistingElementDraft({ power: typeof value === 'number' && value > 0 ? value : undefined } as Partial<Element>),
    { commitOnChange: true, formatOnBlur: 'preserve' },
  );

  return {
    lightingEntryMode,
    setLightingEntryMode,
    lightingGrade,
    setLightingGrade,
    lightingLampType,
    setLightingLampType,
    efficacyInput,
    countInput,
    powerInput,
  };
}

export const lightingFormModule: ElementFormModule<LightingFormState> = {
  type: 'Lighting',
  useFormState,

  hydrate(state, element) {
    if (element.type !== 'Lighting') return;
    const currentExtra = readExtraJsonRecord((element as { extra_json?: unknown }).extra_json);
    const savedModeRaw = readNonEmptyString(currentExtra[LIGHTING_ENTRY_MODE_KEY]);
    const savedGradeRaw = readNonEmptyString(currentExtra[LIGHTING_GRADE_KEY]);
    const savedLampTypeRaw = readNonEmptyString(currentExtra[LIGHTING_LAMP_TYPE_KEY]);
    const hasSavedGrade = isLightingGrade(savedGradeRaw);
    const savedGrade = hasSavedGrade ? savedGradeRaw : 'unknown';
    const savedLampType = isLightingLampType(savedLampTypeRaw) ? savedLampTypeRaw : 'LED';
    const entryMode: LightingEntryMode =
      savedModeRaw === 'guided' || savedModeRaw === 'detailed' ? savedModeRaw : 'detailed';
    const efficacyFromElement = getLightingFieldValue(element, 'efficacy');
    const nextEfficacy = entryMode === 'guided'
      ? (hasSavedGrade ? LIGHTING_GRADE_TO_EFFICACY[savedGrade] : efficacyFromElement)
      : efficacyFromElement;
    const powerFromElement = getLightingFieldValue(element, 'power');
    const nextPower = entryMode === 'guided'
      ? (powerFromElement ?? LIGHTING_LAMP_TYPE_DEFAULT_POWER[savedLampType])
      : (powerFromElement ?? '');

    state.setLightingEntryMode(entryMode);
    state.setLightingGrade(savedGrade);
    state.setLightingLampType(savedLampType);
    state.efficacyInput.setValue(nextEfficacy ?? '');
    state.countInput.setValue(getLightingFieldValue(element, 'count') ?? '');
    state.powerInput.setValue(nextPower);
  },

  reset(state) {
    state.setLightingEntryMode('detailed');
    state.setLightingGrade('unknown');
    state.setLightingLampType('LED');
    state.powerInput.setValue('');
    state.efficacyInput.setValue('');
    state.countInput.setValue('');
  },

  renderPanel(state, ctx) {
    const {
      lightingEntryMode, setLightingEntryMode,
      lightingGrade, setLightingGrade,
      lightingLampType, setLightingLampType,
      efficacyInput, countInput, powerInput,
    } = state;
    const { elementType, fieldUnit, fieldId, renderFieldLabel, registerBaseFieldRefs, selection, getElementById, commitExistingElementDraft } = ctx;

    const applyGuidedLightingSelection = (
      grade: LightingGrade,
      lampType: LightingLampType,
    ) => {
      const nextEfficacy = LIGHTING_GRADE_TO_EFFICACY[grade];
      const nextPower = LIGHTING_LAMP_TYPE_DEFAULT_POWER[lampType];
      setLightingGrade(grade);
      setLightingLampType(lampType);
      efficacyInput.setValue(nextEfficacy ?? '');
      powerInput.setValue(nextPower);

      if (!selection || (selection.type !== 'element' && selection.type !== 'global')) {
        return;
      }
      const current = getElementById(selection.id);
      if (!current || current.type !== 'Lighting') return;
      commitExistingElementDraft({
        simplified_lighting: false,
        efficacy: nextEfficacy,
        count: countInput.value || undefined,
        power: nextPower,
        extra_json: buildLightingUiExtra(current.extra_json, 'guided', grade, lampType),
      } as Partial<Element>);
    };

    const commitLightingModeChange = (targetMode: LightingEntryMode) => {
      setLightingEntryMode(targetMode);

      if (!selection || (selection.type !== 'element' && selection.type !== 'global')) {
        return;
      }
      const current = getElementById(selection.id);
      if (!current || current.type !== 'Lighting') return;

      const currentEfficacy = typeof efficacyInput.value === 'number' ? efficacyInput.value : undefined;
      const nextEfficacy = targetMode === 'guided'
        ? LIGHTING_GRADE_TO_EFFICACY[lightingGrade]
        : (currentEfficacy !== undefined && Number.isFinite(currentEfficacy) && currentEfficacy > 0 ? currentEfficacy : undefined);
      if (targetMode === 'guided' || !(currentEfficacy !== undefined && Number.isFinite(currentEfficacy) && currentEfficacy > 0)) efficacyInput.setValue(nextEfficacy ?? '');
      const defaultPower = targetMode === 'guided' ? LIGHTING_LAMP_TYPE_DEFAULT_POWER[lightingLampType] : undefined;
      const nextPower =
        typeof powerInput.value === 'number' && Number.isFinite(powerInput.value) && powerInput.value > 0
          ? powerInput.value
          : defaultPower;
      if (!(typeof powerInput.value === 'number' && Number.isFinite(powerInput.value) && powerInput.value > 0)) {
        powerInput.setValue(nextPower ?? '');
      }

      commitExistingElementDraft({
        simplified_lighting: false,
        efficacy: nextEfficacy,
        count: countInput.value || undefined,
        power: nextPower,
        extra_json: buildLightingUiExtra(
          current.extra_json,
          targetMode,
          targetMode === 'guided' ? lightingGrade : undefined,
          lightingLampType,
        ),
      } as Partial<Element>);
    };

    return (
      <>
        <div className="element-editor-segment">
          <div className="element-editor-segment__label">Entry mode</div>
          <CompactSegmentedControl
            ariaLabel="Entry mode"
            value={lightingEntryMode}
            onChange={commitLightingModeChange}
            options={[{ value: 'guided', label: 'Guided' }, { value: 'detailed', label: 'Detailed' }]}
          />
        </div>
        {renderFieldLabel(fieldId('count'), fieldLabel('count'), elementType, 'count')}
        <div className="element-input" ref={registerBaseFieldRefs('count')}>
          <StandardInput
            id={fieldId('count')}
            {...numericInputProps(countInput)}
            unit={fieldUnit('count')}
            required
            variant="ghost"
            size="md"
          />
        </div>
        {lightingEntryMode === 'guided' && (
          <>
            {renderFieldLabel(fieldId('efficiency_grade'), 'Efficiency grade:', elementType)}
            <div className="element-input" ref={registerBaseFieldRefs('efficacy')}>
              <StandardDropdown
                id={fieldId('efficiency_grade')}
                value={lightingGrade}
                onChange={(value) => applyGuidedLightingSelection(value as LightingGrade, lightingLampType)}
                options={[
                  { value: 'A', label: 'A (210 lm/W)' },
                  { value: 'B', label: 'B (185 lm/W)' },
                  { value: 'C', label: 'C (160 lm/W)' },
                  { value: 'D', label: 'D (135 lm/W)' },
                  { value: 'E', label: 'E (110 lm/W)' },
                  { value: 'F', label: 'F (85 lm/W)' },
                  { value: 'G', label: 'G (0 lm/W)' },
                  { value: 'unknown', label: valueLabel('unknown') },
                ]}
                variant="ghost"
                size="md"
              />
            </div>
            {renderFieldLabel(fieldId('lamp_type'), 'Lamp type:', elementType)}
            <div className="element-input">
              <StandardDropdown
                id={fieldId('lamp_type')}
                value={lightingLampType}
                onChange={(value) => {
                  const nextLampType = value as LightingLampType;
                  applyGuidedLightingSelection(lightingGrade, nextLampType);
                }}
                options={[
                  { value: 'Linear fluorescent', label: 'Linear fluorescent (8.3 W)' },
                  { value: 'LED', label: 'LED (10 W)' },
                  { value: 'Halogen LV', label: 'Halogen LV (25.7 W)' },
                  { value: 'Halogen', label: 'Halogen (42.8 W)' },
                  { value: 'Incandescent', label: 'Incandescent (60 W)' },
                  { value: 'CFL', label: 'CFL (10 W)' },
                ]}
                variant="ghost"
                size="md"
              />
            </div>
          </>
        )}
        {lightingEntryMode === 'detailed' && (
          <>
            {renderFieldLabel(fieldId('efficacy'), 'Efficacy (lm/W):', elementType)}
            <div className="element-input" ref={registerBaseFieldRefs('efficacy')}>
              <StandardInput
                id={fieldId('efficacy')}
                {...numericInputProps(efficacyInput)}
                unit={fieldUnit('efficacy')}
                required
                variant="ghost"
                size="md"
              />
            </div>
            {renderFieldLabel(fieldId('power'), 'Power (W):', elementType)}
            <div className="element-input" ref={registerBaseFieldRefs('power')}>
              <StandardInput
                id={fieldId('power')}
                {...numericInputProps(powerInput)}
                unit={fieldUnit('power')}
                required
                variant="ghost"
                size="md"
              />
            </div>
          </>
        )}
      </>
    );
  },
};
