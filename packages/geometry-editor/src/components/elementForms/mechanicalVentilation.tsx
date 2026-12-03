// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// MechanicalVentilation form family, moved verbatim from ElementCreator's five
// inline structures. The legacy element and global hydrate branches were
// byte-identical, so one hydrate covers both.
//
// MechanicalVentilation is the bridging-rule family alongside Vents
// (elementForms/vents.tsx, the precedent this module follows):
// parentElement is shared with the not-yet-
// extracted wall family (see elementForms/types.ts's ElementFormSharedCtx doc
// comment) and is read/written only through ctx.shared, captured into this
// module's own returned state during useFormState (same precedent as
// OnSiteGeneration's getCurrentOrientation) so hydrate/reset/
// renderPanel — which the module contract doesn't hand ctx.shared directly —
// can still reach them.
//
// An unhosted fan's orientation and pitch are its own inputs (as a terminal's),
// not the wall family's shared pitch/orientation: those start at 90 and 0, so a
// fan with no position read as if it had one and the same value typed stored
// nothing. Blank shows blank; each edit stores the exhaust position.
//
// renderPanel reads elementIds/elementsById/getGlobalOrientationOffset from
// its ElementFormRenderCtx.
//
// A hosted fan's orientation and pitch are its host's: the readouts show
// hostFacing (lib/parentOrientation.ts); nothing is copied onto the fan.
//
// commitMechanicalVentilationPositionField closes over ctx.selection/
// ctx.getElementById/ctx.commitExistingElementDraft, all already exposed on
// ElementFormStateCtx; isExistingElementSelection is a one-line derivation of
// ctx.selection, reimplemented locally rather than threaded through ctx (it
// has no other callers here).

import { useState } from 'react';
import { roundToTwoDecimals } from '../../geometry/constants';
import type { Element } from '../../geometry/types';
import { hostFacing, roofFanMidHeight } from '../../lib/parentOrientation';
import { resolveVentilationZoneBaseDrawingZ } from '../../lib/effectiveDwellingDetails';
import { withEffectiveStoreyHeights } from '../../lib/zoneDerivation';
import {
  applyMechanicalVentilationCsvPositionColumns,
  canMechanicalVentilationInheritHostPlacement,
  getMechanicalVentilationPositionValues,
} from '../../lib/mechanicalVentilationBranches';
import { ParentElementDropdown } from '../ParentElementDropdown';
import { FieldValidationIndicator } from '../ValidationIndicator';
import { StandardInput } from '../StandardInput';
import { StandardDropdown } from '../StandardDropdown';
import {
  numericInputProps,
  formatConditionalDecimals,
  readExtraJsonRecord,
  useDecimalInput,
  type NumericDraftInputBinding,
} from './formPrimitives';
import { useGeometryStore } from '../../stores/geometryStore';
import { useTargetRules } from '../../hooks/useTargetRules';
import { ParentSourceNote, Readout } from '../FieldSource';
import type { ElementFormModule, ElementFormSelection, ElementFormStateCtx } from './types';

export interface MechanicalVentilationFormState {
  /** An existing building takes a hosted fan's height, orientation and pitch from its host element. */
  existingBuilding: boolean;
  /** Only a target whose schema declares a fan without heat recovery takes positive input ventilation. */
  offersPositiveInputVentilation: boolean;
  ventType: string;
  setVentType: (value: string) => void;
  commitMechanicalVentilationPositionField: (
    field: 'mid_height_air_flow_path' | 'orientation360' | 'pitch',
  ) => (value: number | '') => void;
  mechanicalVentilationMidHeightInput: ReturnType<typeof useDecimalInput>;
  /** The ventilation zone base a roof fan's height is measured from. */
  ventilationZoneBaseHeightM: number;
  orientationInput: NumericDraftInputBinding;
  pitchInput: NumericDraftInputBinding;
  /** Shared with the wall family — see module header comment. */
  parentElement: string;
  setParentElement: (value: string) => void;
}

function useFormState(ctx: ElementFormStateCtx): MechanicalVentilationFormState {
  const [ventType, setVentType] = useState<string>('');

  const isExistingElementSelection = (): boolean =>
    !!ctx.selection && (ctx.selection.type === 'element' || ctx.selection.type === 'global');

  const commitMechanicalVentilationPositionField = (
    field: 'mid_height_air_flow_path' | 'orientation360' | 'pitch',
  ) => (value: number | '') => {
    if (!isExistingElementSelection()) return;
    const currentSelection = ctx.selection as ElementFormSelection;
    const element = ctx.getElementById(currentSelection.id);
    if (!element || element.type !== 'MechanicalVentilation') return;
    const nextExtra = applyMechanicalVentilationCsvPositionColumns(
      readExtraJsonRecord(element.extra_json),
      element.vent_type,
      typeof value === 'number' ? { [field]: value } : {},
      { preservePositionMode: true },
    );
    if (value === '') {
      delete nextExtra[field];
    }
    ctx.commitExistingElementDraft({
      extra_json: Object.keys(nextExtra).length > 0 ? nextExtra : undefined,
    } as Partial<Element>);
  };

  const mechanicalVentilationMidHeightInput = useDecimalInput(
    '',
    commitMechanicalVentilationPositionField('mid_height_air_flow_path'),
    { commitOnChange: true },
  );

  const orientationInput = useDecimalInput('', commitMechanicalVentilationPositionField('orientation360'), { commitOnChange: true, formatOnBlur: 'number' });
  const pitchInput = useDecimalInput('', commitMechanicalVentilationPositionField('pitch'), { commitOnChange: true, formatOnBlur: 'number' });

  const ventilationZoneBaseHeightM = useGeometryStore((state) =>
    resolveVentilationZoneBaseDrawingZ({
      zones: state.zones,
      elementsById: state.elementsById,
      elementIds: state.elementIds,
      spaceLabelsById: state.spaceLabelsById,
      spaceLabelIds: state.spaceLabelIds,
      complianceSettings: state.complianceSettings,
      floors: state.floors,
    }),
  );

  return {
    ventilationZoneBaseHeightM,
    existingBuilding: useTargetRules().constructionBands,
    offersPositiveInputVentilation: ctx.schemaPort.availability === 'available'
      && !!(ctx.schemaPort.getRootSchema(ctx.schemaMode) as { $defs?: Record<string, unknown> } | null)?.$defs?.MechanicalVentilationWithoutHeatRecovery,
    ventType,
    setVentType,
    commitMechanicalVentilationPositionField,
    mechanicalVentilationMidHeightInput,
    orientationInput,
    pitchInput,
    parentElement: ctx.shared.parentElement,
    setParentElement: ctx.shared.setParentElement,
  };
}

export const mechanicalVentilationFormModule: ElementFormModule<MechanicalVentilationFormState> = {
  type: 'MechanicalVentilation',
  useFormState,

  hydrate(state, element) {
    if (element.type !== 'MechanicalVentilation') return;
    state.setVentType('vent_type' in element ? element.vent_type ?? '' : '');
    state.setParentElement('parent_element' in element ? element.parent_element ?? '' : '');
    const positionValues = getMechanicalVentilationPositionValues(
      readExtraJsonRecord(element.extra_json),
      element.vent_type,
    );
    state.mechanicalVentilationMidHeightInput.setValue(
      typeof positionValues.mid_height_air_flow_path === 'number'
        ? roundToTwoDecimals(positionValues.mid_height_air_flow_path)
        : '',
    );
    state.orientationInput.setValue(
      typeof positionValues.orientation360 === 'number' ? Math.round(positionValues.orientation360) : '',
    );
    state.pitchInput.setValue(typeof positionValues.pitch === 'number' ? Math.round(positionValues.pitch) : '');
  },

  reset(state) {
    state.setVentType('');
    state.mechanicalVentilationMidHeightInput.setValue('');
    state.orientationInput.setValue('');
    state.pitchInput.setValue('');
  },

  renderPanel(state, ctx) {
    const {
      offersPositiveInputVentilation,
      existingBuilding,
      ventType,
      setVentType,
      mechanicalVentilationMidHeightInput,
      ventilationZoneBaseHeightM,
      parentElement,
      setParentElement,
      orientationInput,
      pitchInput,
    } = state;
    const {
      elementType,
      elementsById,
      fieldUnit,
      renderFieldLabel,
      renderFieldLabelWithComparisonIndicator,
      registerBaseFieldRef,
      registerBaseFieldRefs,
      getFieldValidationIssue,
      comparisonFieldIndicators,
      selection,
      getElementById,
      updateElement,
      commitExistingElementDraft,
      getGlobalOrientationOffset,
      getFloors,
      renderMvhrDuctAndTerminalManager,
    } = ctx;

    const mechanicalVentilationCanBeHosted = canMechanicalVentilationInheritHostPlacement(ventType);
    const selected = selection ? getElementById(selection.id) : undefined;
    const hosted = selected ? hostFacing(selected, elementsById, getGlobalOrientationOffset()) : {};
    // On a roof, the roof's height at the fan's point (as the save writes it).
    const roofMidHeight = selected
      ? roofFanMidHeight(selected, elementsById, withEffectiveStoreyHeights(getFloors(), Object.values(elementsById)), getGlobalOrientationOffset(), ventilationZoneBaseHeightM)
      : undefined;

    return (
      <>
        {renderFieldLabelWithComparisonIndicator('Ventilation Type:', elementType, comparisonFieldIndicators.vent_type)}
        <div className="element-input" ref={registerBaseFieldRef('vent_type')}>
          <StandardDropdown
            value={ventType}
            onChange={(value) => {
              const nextValue = value as any;
              setVentType(nextValue);
              if (!canMechanicalVentilationInheritHostPlacement(nextValue)) {
                setParentElement('');
              }
              if (selection?.type === 'element' || selection?.type === 'global') {
                // The store drops the parent of a type that cannot be hosted.
                commitExistingElementDraft({ vent_type: nextValue } as Partial<Element>);
              }
            }}
            options={[
              { value: 'Intermittent MEV', label: 'Intermittent MEV' },
              { value: 'Centralised continuous MEV', label: 'Centralised continuous MEV' },
              { value: 'Decentralised continuous MEV', label: 'Decentralised continuous MEV' },
              ...(offersPositiveInputVentilation ? [{ value: 'Positive input ventilation', label: 'Positive input ventilation' }] : []),
              { value: 'MVHR', label: 'MVHR' }
            ]}
            variant="ghost"
            size="md"
          />
        </div>
        {ctx.productSlots}
        {mechanicalVentilationCanBeHosted && (
          <>
            {renderFieldLabel('Parent Element:', elementType, 'parent_element')}
            <div className="element-input" ref={registerBaseFieldRefs(['parentElement', 'parent_element'])}>
              <ParentElementDropdown
                value={parentElement}
                onChange={(value) => {
                  setParentElement(value);
                  if (selection?.type === 'element' || selection?.type === 'global') {
                    updateElement(selection.id, { parent_element: value || null } as Partial<Element>);
                  }
                }}
                elementType={elementType}
                zoneId=""
                placeholder={existingBuilding ? "Choose" : "Not stated"}
                selfId={selection?.type === 'element' ? selection.id : undefined}
              />
            </div>
            {!ctx.hidden('mid_height_air_flow_path') && <>
            {renderFieldLabel('Mid height air flow path (m):', elementType, 'mid_height_air_flow_path', roofMidHeight !== undefined ? <ParentSourceNote parentName={parentElement} zoneId={ctx.selectedElement?.zoneId} ctx={ctx} /> : undefined)}
            <div className="element-input" ref={registerBaseFieldRefs(['mechanicalVentilationMidHeight', 'mid_height_air_flow_path'])}>
              {roofMidHeight !== undefined ? (
                <Readout value={roofMidHeight === null ? '' : formatConditionalDecimals(roofMidHeight)} unit={fieldUnit('mid_height_air_flow_path')} label="Mid height" />
              ) : (<>
              <StandardInput
                {...numericInputProps(mechanicalVentilationMidHeightInput)}
                unit={fieldUnit('mid_height_air_flow_path')}
                step="0.1"
                min="0"
                variant="ghost"
                size="md"
                className="flex-1"
              />
              <FieldValidationIndicator
                hasIssue={!!getFieldValidationIssue('mid_height_air_flow_path', mechanicalVentilationMidHeightInput.value)}
                issue={getFieldValidationIssue('mid_height_air_flow_path', mechanicalVentilationMidHeightInput.value) || undefined}
              />
              </>)}
            </div>
            </>}
            {!ctx.hidden('orientation360') && <>
            {renderFieldLabel('Orientation (degrees):', elementType, 'orientation360', parentElement ? <ParentSourceNote parentName={parentElement} zoneId={ctx.selectedElement?.zoneId} ctx={ctx} /> : undefined)}
            <div className="element-input" style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'stretch' }} ref={registerBaseFieldRefs('orientation360')}>
              {parentElement ? (
                <Readout value={hosted.orientation360 ?? ''} unit={fieldUnit('orientation360')} label="Orientation" />
              ) : (
              <StandardInput
                {...numericInputProps(orientationInput)}
                unit={fieldUnit('orientation360')}
                step="1"
                min="0"
                max="360"
                variant="ghost"
                size="md"
              />
              )}
            </div>
            </>}
            {!ctx.hidden('pitch') && <>
            {renderFieldLabel('Pitch (degrees):', elementType, 'pitch', parentElement ? <ParentSourceNote parentName={parentElement} zoneId={ctx.selectedElement?.zoneId} ctx={ctx} /> : undefined)}
            <div className="element-input" style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'stretch' }} ref={registerBaseFieldRefs('pitch')}>
              {parentElement ? (
                <Readout value={hosted.pitch !== undefined ? formatConditionalDecimals(hosted.pitch) : ''} unit={fieldUnit('pitch')} label="Pitch" />
              ) : (
              <StandardInput
                {...numericInputProps(pitchInput)}
                unit={fieldUnit('pitch')}
                step="1"
                min="0"
                max="180"
                variant="ghost"
                size="md"
              />
              )}
            </div>
            </>}
          </>
        )}
        {ventType === 'MVHR' ? renderMvhrDuctAndTerminalManager() : null}
      </>
    );
  },

  subtype(state) {
    return state.ventType || undefined;
  },
};
