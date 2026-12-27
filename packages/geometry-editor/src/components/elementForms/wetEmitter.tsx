// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// WetEmitter form family, moved verbatim from ElementCreator's five inline
// structures (slice-5 brief: System + WetEmitter). WetEmitter has NO global
// hydrate branch — legacy code only ever populated it from the element
// branch — so unlike most already-extracted siblings this module's hydrate()
// has no second branch to reconcile; it is simply the one path that existed.
//
// SEAM RESOLUTION — spaceHeatSystem (read this before touching the space-heat-
// system dropdown): the six System<->WetEmitter cross-creation/jump handlers
// stay orchestrator-owned by slice-5 brief decision (f).1 (the CONSERVATIVE
// option), injected as ElementFormRenderCtx.renderSpaceHeatSystemPicker() — see
// that field's doc comment in elementForms/types.ts. That callback's dropdown
// both DISPLAYS and WRITES `spaceHeatSystem`, and its "Create new
// SpaceHeatSystem..." path (createSpaceHeatSystemForCurrentEmitter) writes it
// too. Because the callback is a zero-arg `() => ReactNode` (matching the
// locked ctx contract and the renderMvhrDuctAndTerminalManager precedent), it
// cannot receive this module's state as a call-time argument, and it is
// defined/depended-on (by the spaceHeatSystemOptions/
// selectedSpaceHeatSystemForEmitter memos and the six handlers themselves)
// well before this module's useFormState result would exist in ElementCreator's
// render order. So `spaceHeatSystem` is resolved the same way heightInput/
// distanceInput/parentElement/pitch/orientation360 already are for Vents/
// MechanicalVentilation/WindowShading/ContextShading: it stays an
// orchestrator-owned useState, bridged to this module through
// ElementFormSharedCtx (see that interface's doc comment), captured into this
// module's own returned state during useFormState so hydrate (which the
// module contract doesn't hand ctx.shared directly) can still write
// it — NOT moved into a module-local useState despite being listed as
// "exclusive state" in the slice-5 brief's per-family breakdown. Matching the
// wall-family precedent (see ElementFormSharedCtx's doc comment on
// parentElement), resetting spaceHeatSystem to '' stays centralized in the
// orchestrator's resetFormFields, not delegated to this module's reset() —
// this module's reset() only clears subcategory/unitNumberInput, its genuinely
// exclusive state.
//
// spaceHeatSystemOptions (the dropdown's option list, including the
// "(missing)" fallback and the CREATE_SPACE_HEAT_SYSTEM_OPTION sentinel) and
// selectedSpaceHeatSystemForEmitter (the "Edit" link's target) stay
// orchestrator-owned too, for the same reason: both are consumed ONLY by
// renderSpaceHeatSystemPicker, never by this module's own renderPanel — the
// picker's JSX moved into that callback, not here.
//
// Underfloor heating's area is a readout: the store sets it from the drawn
// outline (syncPolygonElement), so a typed area could not be kept.
//
// The UFH<->polygon and radiator/fancoil<->line shape follows a change of
// emitter type in the type dropdown, with Undo (selecting an emitter writes
// nothing). It needs updateElement and the store, captured into this module's
// own state during useFormState.

import modelFileWords from '../../../../../crates/vulcan-model-transform/src/model_file_words.json';
import { useState } from 'react';
import { getElementShape, convertShapeCoordinates } from '../../lib/shapeUtils';
import { changeWithUndo } from '../../lib/undoToast';
import { underfloorHeatingOutlineFor, useGeometryStoreApi, WET_EMITTER_TYPES, type GeometryStoreApi } from '../../stores/geometryStore';
import { useTargetRules } from '../../hooks/useTargetRules';
import { useUnsupportedChoices } from '../../lib/useUnsupportedChoices';
import { withUnsupportedOptions, type UnsupportedChoice } from '../../lib/unsupportedChoices';
import type { Element } from '../../geometry/types';
import { FieldValidationIndicator } from '../ValidationIndicator';
import { StandardInput } from '../StandardInput';
import { StandardDropdown } from '../StandardDropdown';
import { DerivedSource, Readout, SourceNote } from '../FieldSource';
import { rowDerivedDefaults } from '../../lib/systemSchemaFlatten';
import { encodePointerToken } from '../../lib/schemaRefResolver';
import {
  formatToTwoDecimals,
  numericInputProps,
  readExtraJsonRecord,
  useIntegerInput,
} from './formPrimitives';
import { radiatorOutputGivesC } from '../systemEditorUtils';
import { blocksField } from '../../lib/buildErrorDisplay';
import { childPointer } from '../../lib/issueTarget';
import type { ElementFormModule, ElementFormStateCtx } from './types';
import { fieldLabel, valueLabel } from '../../lib/fieldPresentation';

/** One radiator's catalogue output at ΔT50 (W); the converter turns it into c. */
const RADIATOR_OUTPUT_DT50_KEY = modelFileWords.keys.radiator_output_dt50;

/** ElementCreator's own local ElementOfType<T> alias (not exported there) had
 * exactly one remaining caller — the subcategory dropdown's value cast below —
 * so it moved here with it (grep-verified zero other callers in
 * ElementCreator.tsx), rather than staying behind as a mirrored copy like
 * MechanicalVentilationTerminal's. */
type ElementOfType<T extends Element['type']> = Extract<Element, { type: T }>;

export interface WetEmitterFormState {
  subcategory: '' | 'radiator' | 'ufh' | 'fancoil';
  setSubcategory: (value: '' | 'radiator' | 'ufh' | 'fancoil') => void;
  unitNumberInput: ReturnType<typeof useIntegerInput>;
  /** Shared with the orchestrator-owned System<->WetEmitter bridge — see the
   * module header's "SEAM RESOLUTION" note. */
  setSpaceHeatSystem: (value: string) => void;
  /** Shared with the not-yet-extracted wall family — see module header comment. */
  /** For the shape that follows a change of emitter type (Undo offered, not asked first). */
  updateElement: ElementFormStateCtx['updateElement'];
  geometryStore: GeometryStoreApi;
  /** A product (HEM Database) radiator takes its output from the product. */
  hemDatabaseProducts: boolean;
  /** The target's refused choices: a type it cannot run is listed disabled, with the reason. */
  unsupportedChoices: readonly UnsupportedChoice[];
}



function useFormState(ctx: ElementFormStateCtx): WetEmitterFormState {
  const [subcategory, setSubcategory] = useState<'' | 'radiator' | 'ufh' | 'fancoil'>('');
  const unitNumberInput = useIntegerInput('', ctx.commitElementNumericField('unit_number'), { commitOnChange: true });

  return {
    subcategory,
    setSubcategory,
    unitNumberInput,
    setSpaceHeatSystem: ctx.shared.setSpaceHeatSystem,
    updateElement: ctx.updateElement,
    geometryStore: useGeometryStoreApi(),
    hemDatabaseProducts: useTargetRules().hemDatabaseProducts,
    unsupportedChoices: useUnsupportedChoices(),
  };
}

export const wetEmitterFormModule: ElementFormModule<WetEmitterFormState> = {
  type: 'WetEmitter',
  useFormState,

  hydrate(state, element) {
    if (element.type !== 'WetEmitter') return;
    state.setSubcategory('subcategory' in element ? element.subcategory ?? '' : '');
    state.setSpaceHeatSystem('space_heat_system' in element ? (element.space_heat_system ?? '') : '');
    state.unitNumberInput.setValue('unit_number' in element ? element.unit_number ?? '' : '');
  },

  reset(state) {
    state.setSubcategory('');
    state.unitNumberInput.setValue('');
    // spaceHeatSystem is shared with the orchestrator-owned System<->WetEmitter
    // bridge (see ElementFormSharedCtx) and is reset directly by the
    // orchestrator's resetFormFields, like parentElement/distanceInput above —
    // see module header's "SEAM RESOLUTION" note.
  },

  renderPanel(state, ctx) {
    const { subcategory, setSubcategory, unitNumberInput } = state;
    const {
      elementType,
      fieldUnit,
      fieldId,
      renderFieldLabel,
      renderFieldLabelWithComparisonIndicator,
      registerBaseFieldRefs,
      getFieldValidationIssue,
      comparisonFieldIndicators,
      commitExistingElementDraft,
      renderSpaceHeatSystemPicker,
      selectedElement,
    } = ctx;

    // Underfloor heating is drawn as an outline, and the store sets its area from it.
    const drawnArea = selectedElement?.type === 'WetEmitter' && typeof selectedElement.area === 'number' ? selectedElement.area : null;

    return (
      <>
        {renderFieldLabel(fieldId('subcategory'), 'Emitter type:', elementType, 'subcategory')}
        <div className="element-input" ref={registerBaseFieldRefs('subcategory')}>
          <StandardDropdown
            id={fieldId('subcategory')}
            value={subcategory}
            onChange={(value) => {
              const nextValue = value as ElementOfType<'WetEmitter'>['subcategory'];
              setSubcategory(nextValue);
              // A product (or a radiator type) belongs to one emitter type: a new type drops it.
              const { product_id: dropped, ...keptExtra } = selectedElement?.type === 'WetEmitter' ? readExtraJsonRecord(selectedElement.extra_json) : {};
              commitExistingElementDraft(dropped === undefined || nextValue === subcategory ? { subcategory: nextValue } : { subcategory: nextValue, extra_json: keptExtra });
              // Underfloor heating is drawn as an area, a radiator or fan coil as a line: the
              // shape follows the type as its own step, with Undo (not asked first).
              const emitter = selectedElement?.type === 'WetEmitter' ? (dropped === undefined ? selectedElement : { ...selectedElement, extra_json: keptExtra }) : null;
              const shape = emitter ? getElementShape(emitter) : null;
              const coords = emitter?.coordinates ?? [];
              const target = nextValue === 'ufh' ? (shape !== 'polygon' && coords.length >= 2 ? 'polygon' : null)
                : shape !== 'line' && coords.length >= 1 ? 'line' : null;
              if (emitter && target) {
                changeWithUndo(state.geometryStore, target === 'polygon' ? 'Changed to an area, as underfloor heating is drawn.' : 'Changed to a line, as a radiator or fan coil is drawn.',
                  // Only underfloor heating has an area (from its outline): a line keeps none.
                  () => state.updateElement(emitter.id, target === 'polygon' ? underfloorHeatingOutlineFor(emitter) : { coordinates: convertShapeCoordinates(emitter, target), area: undefined }));
              }
            }}
            // A type the target cannot run is listed disabled, with the reason; a saved one stays selected.
            options={withUnsupportedOptions(WET_EMITTER_TYPES.map((value) => ({ value, label: valueLabel(value) })), state.unsupportedChoices, 'WetEmitter', 'subcategory')}
            variant="ghost"
            size="md"
          />
        </div>
        {/* Its product on HEM:EPC; on FHS a radiator's type or an underfloor heating product (a fan coil has none). */}
        {state.hemDatabaseProducts || subcategory === 'radiator' || subcategory === 'ufh' ? ctx.productSlots : null}
        {renderSpaceHeatSystemPicker()}
        {subcategory === 'ufh' && (
          <>
            {renderFieldLabelWithComparisonIndicator(fieldId('area'), 'Area (m²):', elementType, comparisonFieldIndicators.area, 'area', <SourceNote>from the drawing</SourceNote>)}
            <div className="element-input" ref={registerBaseFieldRefs('area')}>
              <Readout value={drawnArea === null ? '' : formatToTwoDecimals(drawnArea)} unit={fieldUnit('area')} id={fieldId('area')} />
            </div>
          </>
        )}
        {(subcategory === 'radiator' || subcategory === 'fancoil') && (
          <>
            {renderFieldLabel(fieldId('unit_number'), fieldLabel('unit_number'), elementType, 'unit_number')}
            <div className="element-input" ref={registerBaseFieldRefs(['unitNumber', 'unit_number'])}>
              <StandardInput
                id={fieldId('unit_number')}
                {...numericInputProps(unitNumberInput)}
                unit={fieldUnit('unit_number')}
                required
                variant="ghost"
                size="md"
                className="flex-1"
              />
              <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('unitNumber', unitNumberInput.value)} issue={getFieldValidationIssue('unitNumber', unitNumberInput.value) || undefined} />
            </div>
            {/* A blank radiator is one unit; a fan coil states its number (E_FAN_COIL_UNITS). The live check names it, else the field asks. */}
            {subcategory === 'fancoil' && unitNumberInput.value === '' && selectedElement?.name && readExtraJsonRecord(selectedElement.extra_json).n_units == null
              && !(ctx.targetBlocked instanceof Set && !blocksField(ctx.targetBlocked, childPointer(childPointer('/Wet Emitters', selectedElement.name), 'unit_number')))
              ? <div className="field-source-note">Required, no default</div> : null}
          </>
        )}
        {subcategory === 'radiator' && !state.hemDatabaseProducts && selectedElement?.type === 'WetEmitter' && (() => {
          // The catalogue output gives c (converter `heat_output_dt50`); a stated c or c_per_m wins.
          const extra = readExtraJsonRecord(selectedElement.extra_json);
          if (!radiatorOutputGivesC(extra)) return null;
          const stated = typeof extra.heat_output_dt50 === 'number' ? extra.heat_output_dt50 : undefined;
          // Blank, the converter takes the type's output per metre over the length.
          const derived = rowDerivedDefaults(ctx.derivedDefaults, `/Wet Emitters/${encodePointerToken(selectedElement.name)}`)?.[RADIATOR_OUTPUT_DT50_KEY];
          const fromType = typeof derived === 'number' ? Math.round(derived) : undefined;
          const commitOutput = (next: number | undefined) => {
            const rest = { ...extra };
            delete rest[RADIATOR_OUTPUT_DT50_KEY];
            commitExistingElementDraft({ extra_json: next === undefined ? rest : { ...rest, [RADIATOR_OUTPUT_DT50_KEY]: next } });
          };
          return (
            <>
              {renderFieldLabel(fieldId(RADIATOR_OUTPUT_DT50_KEY), 'Output at ΔT50 (W):', elementType, RADIATOR_OUTPUT_DT50_KEY,
                <DerivedSource derived={fromType} current={stated} info={<SourceNote>from type × length</SourceNote>}
                  useLabel="Use type × length" unit="W" fieldLabel="Output at ΔT50" onUse={() => commitOutput(undefined)} />)}
              <div className="element-input" ref={registerBaseFieldRefs(RADIATOR_OUTPUT_DT50_KEY)}>
                <StandardInput
                  key={String(stated ?? '')}
                  type="text"
                  inputMode="decimal"
                  unit="W"
                  defaultValue={stated ?? ''}
                  placeholder={fromType === undefined ? undefined : String(fromType)}
                  id={fieldId(RADIATOR_OUTPUT_DT50_KEY)}
                  variant="ghost"
                  size="md"
                  className="flex-1"
                  onBlur={(event) => {
                    const text = event.target.value.trim();
                    const next = text === '' ? undefined : Number(text);
                    if (next === stated || (next !== undefined && !(next > 0))) return;
                    commitOutput(next);
                  }}
                />
              </div>
            </>
          );
        })()}
      </>
    );
  },

  subtype(state) {
    return state.subcategory || undefined;
  },
};
