// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Vents form family, moved verbatim from ElementCreator's five inline structures.
// The legacy element and global hydrate branches were byte-identical, so one
// hydrate covers both. Legacy resetFormFields' Vents lines move into reset().
//
// parentElement is shared with the not-yet-extracted wall family (see
// elementForms/types.ts's ElementFormSharedCtx doc comment) and is read/written
// only through ctx.shared. A vent with a parent faces its host: its host line
// ("On Wall 1 · faces S") shows hostFacing, and nothing is copied onto the vent.
//
// An unhosted vent's orientation and pitch are its own inputs (as a fan's and a
// terminal's). The wall family's shared pitch and orientation start at 90 and 0
// and commit only for a zone element, so a vent (a global object) showed values
// it did not hold, and an edit stored nothing.
//
// Note: Vents is special-cased out of the generic zoneId sync in the
// orchestrator's hydrate effect (`element.type !== 'Vents'`) — that stays in the
// orchestrator, untouched.

import { hostFacing } from '../../lib/parentOrientation';
import type { Element } from '../../geometry/types';
import { roundToTwoDecimals } from '../../geometry/constants';
import { WindowWallLink } from '../WindowWallLink';
import { FieldValidationIndicator } from '../ValidationIndicator';
import { StandardInput } from '../StandardInput';
import {
  numericInputProps,
  useDecimalInput,
  type NumericDraftInputBinding,
} from './formPrimitives';
import type { ElementFormModule, ElementFormStateCtx } from './types';

export interface VentsFormState {
  midHeightAirFlowPathInput: ReturnType<typeof useDecimalInput>;
  areaCm2Input: ReturnType<typeof useDecimalInput>;
  /** Shared with the wall family — see module header comment. */
  parentElement: string;
  setParentElement: (value: string) => void;
  /** An unhosted vent's own orientation and pitch: blank until stored. */
  orientationInput: NumericDraftInputBinding;
  pitchInput: ReturnType<typeof useDecimalInput>;
}

function useFormState(ctx: ElementFormStateCtx): VentsFormState {
  const midHeightAirFlowPathInput = useDecimalInput('', ctx.commitElementNumericField('mid_height_air_flow_path'), { commitOnChange: true });
  const areaCm2Input = useDecimalInput('', ctx.commitElementNumericField('area_cm2'), { commitOnChange: true });

  // A vent is a global object: its own field commits through the draft, which takes a global
  // selection (the shared wall pitch and orientation commit only for a zone element).
  const commitOwnField = (field: 'orientation360' | 'pitch') => (value: number | '') =>
    ctx.commitExistingElementDraft({ [field]: value === '' ? undefined : value } as Partial<Element>);
  const orientationInput = useDecimalInput('', commitOwnField('orientation360'), { commitOnChange: true, formatOnBlur: 'number' });
  const pitchInput = useDecimalInput('', commitOwnField('pitch'), { commitOnChange: true });

  return {
    midHeightAirFlowPathInput,
    areaCm2Input,
    parentElement: ctx.shared.parentElement,
    setParentElement: ctx.shared.setParentElement,
    orientationInput,
    pitchInput,
  };
}

export const ventsFormModule: ElementFormModule<VentsFormState> = {
  type: 'Vents',
  useFormState,

  hydrate(state, element) {
    if (element.type !== 'Vents') return;
    state.midHeightAirFlowPathInput.setValue('mid_height_air_flow_path' in element ? element.mid_height_air_flow_path ?? '' : '');
    state.areaCm2Input.setValue('area_cm2' in element ? element.area_cm2 ?? '' : '');
    state.setParentElement('parent_element' in element ? element.parent_element ?? '' : '');
    state.orientationInput.setValue(typeof element.orientation360 === 'number' ? roundToTwoDecimals(element.orientation360) : '');
    state.pitchInput.setValue(typeof element.pitch === 'number' ? element.pitch : '');
  },

  reset(state) {
    state.midHeightAirFlowPathInput.setValue('');
    state.areaCm2Input.setValue('');
    state.orientationInput.setValue('');
    state.pitchInput.setValue('');
    // parentElement is shared (wall family/ContextShading) and is reset directly
    // by the orchestrator's resetFormFields.
  },

  renderPanel(state, ctx) {
    const {
      midHeightAirFlowPathInput,
      areaCm2Input,
      parentElement,
      setParentElement,
      orientationInput,
      pitchInput,
    } = state;
    const {
      elementType,
      elementsById,
      fieldUnit,
      fieldId,
      renderFieldLabel,
      registerBaseFieldRefs,
      getFieldValidationIssue,
      selection,
      getElementById,
      updateElement,
      hidden,
    } = ctx;

    const selectedElementForShape = selection?.id ? getElementById(selection.id) : undefined;
    const hosted = selectedElementForShape ? hostFacing(selectedElementForShape, elementsById, ctx.getGlobalOrientationOffset()) : {};

    return (
      <>
        {/* "On Wall 1 · faces S", as a window names its wall; a hosted vent faces its host, so its own facing shows only without one. */}
        {selection && (selection.type === 'element' || selection.type === 'global') && (
          <WindowWallLink
            parentName={parentElement}
            {...hosted}
            zoneId=""
            selfId={selection.id}
            elementType={elementType}
            hosts="wall or window"
            onChange={(value) => {
              setParentElement(value);
              updateElement(selection.id, { parent_element: value });
            }}
            hostId={Object.values(elementsById).find((el) => el.name === parentElement && (el.type === 'BuildingElementOpaque' || el.type === 'BuildingElementTransparent'))?.id}
            onSelectHost={(id) => ctx.setSelection({ type: 'element', id })}
          />
        )}
        {!hidden('mid_height_air_flow_path') && <>
        {renderFieldLabel(fieldId('mid_height_air_flow_path'), 'Mid height air flow path (m):', elementType)}
        <div className="element-input" ref={registerBaseFieldRefs(['midHeightAirFlowPath', 'mid_height_air_flow_path'])}>
          <StandardInput
            id={fieldId('mid_height_air_flow_path')}
            {...numericInputProps(midHeightAirFlowPathInput)}
            unit={fieldUnit('mid_height_air_flow_path')}
            required
            variant="ghost"
            size="md"
            className="flex-1"
          />
              <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('midHeightAirFlowPath', midHeightAirFlowPathInput.value)} issue={getFieldValidationIssue('midHeightAirFlowPath', midHeightAirFlowPathInput.value) || undefined} />
        </div>
        </>}
        {renderFieldLabel(fieldId('area_cm2'), 'Area (cm²):', elementType)}
        <div className="element-input" ref={registerBaseFieldRefs(['areaCm2', 'area_cm2'])}>
          <StandardInput
            id={fieldId('area_cm2')}
            {...numericInputProps(areaCm2Input)}
            unit={fieldUnit('area_cm2')}
            required
            variant="ghost"
            size="md"
            className="flex-1"
          />
              <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('areaCm2', areaCm2Input.value)} issue={getFieldValidationIssue('areaCm2', areaCm2Input.value) || undefined} />
        </div>
        {!parentElement && !hidden('orientation360') && <>
        {renderFieldLabel(fieldId('orientation360'), 'Orientation (degrees):', elementType, 'orientation360')}
        <div className="element-input" ref={registerBaseFieldRefs('orientation360')}>
          <StandardInput
            id={fieldId('orientation360')}
            {...numericInputProps(orientationInput)}
            unit={fieldUnit('orientation360')}
            variant="ghost"
            size="md"
          />
        </div>
        </>}
        {!parentElement && !hidden('pitch') && <>
        {renderFieldLabel(fieldId('pitch'), 'Pitch (degrees):', elementType, 'pitch')}
        <div className="element-input" style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'stretch' }} ref={registerBaseFieldRefs('pitch')}>
          <StandardInput
            id={fieldId('pitch')}
            {...numericInputProps(pitchInput)}
            unit={fieldUnit('pitch')}
            variant="ghost"
            size="md"
          />
          {/* Only where the number does not say it: 0 and 180 face up and down. */}
          {(pitchInput.value === 0 || pitchInput.value === 180) && (
            <div className="field-source-note">
              {pitchInput.value === 0 ? 'Facing up' : 'Facing down'}
            </div>
          )}
        </div>
        </>}
      </>
    );
  },
};
