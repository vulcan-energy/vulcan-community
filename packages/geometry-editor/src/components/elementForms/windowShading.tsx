// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// WindowShading form family, moved verbatim from ElementCreator's five inline
// structures. WindowShading has no global-chain hydrate branch (it isn't in the
// orchestrator's global-object type list), so element selection is the only path.
// Legacy resetFormFields' WindowShading lines move into reset(); the height and
// distance inputs are shared with the not-yet-extracted wall family (and, for
// distance, ContextShading) and are read/written only through ctx.shared — see
// elementForms/types.ts's ElementFormSharedCtx doc comment.
//
// Cross-reference: the orchestrator's getFieldValidationIssue ('windowShadingHeight'
// / 'windowShadingTransparency' / 'windowShadingDepth' cases) reads this family's
// shadingType to decide which of Height/Transparency/Depth apply — it now reads
// windowShadingFormState.shadingType instead of a local variable.

import { useState } from 'react';
import { CloseShadingFields } from './CloseShadingFields';
import { SHADING_TYPES } from '../../stores/geometryStore';
import {
  allowedWindowShadingTypes,
  WINDOW_SHADING_TYPE_LABELS,
  closeShadingKindOf,
} from '../../lib/windowOpenings';
import { useTargetRules } from '../../hooks/useTargetRules';
import { useKeyedState } from '../../hooks/useKeyedState';
import { FieldValidationIndicator } from '../ValidationIndicator';
import { StandardInput } from '../StandardInput';
import { StandardDropdown } from '../StandardDropdown';
import { numericInputProps, useDecimalInput, type NumericDraftInputBinding } from './formPrimitives';
import type { ElementFormModule, ElementFormStateCtx } from './types';

/** Said under an existing building's reveal: the EPC leaves it out, and the overheating run reads it. */
// The guidance lists reveal categories; the HEM:EPC version Vulcan runs refuses them. method-note: epc-window-reveals
const REVEAL_EXISTING_NOTE = 'Vulcan leaves a reveal out of the EPC run. Overheating uses it.';

type WindowShadingType = '' | 'object' | 'overhang' | 'sidefinright' | 'sidefinleft' | 'reveal';
type WindowShadingCoordinate = { x: number; y: number; z: number };

export function projectWindowShadingPointToSegment(
  point: WindowShadingCoordinate,
  a: WindowShadingCoordinate,
  b: WindowShadingCoordinate,
): WindowShadingCoordinate {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const v2 = vx * vx + vy * vy || 1;
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * vx + (point.y - a.y) * vy) / v2));
  return { x: a.x + t * vx, y: a.y + t * vy, z: point.z };
}

export interface WindowShadingFormState {
  linkedWindow: string;
  setLinkedWindow: (value: string) => void;
  shadingType: WindowShadingType;
  setShadingType: (value: WindowShadingType) => void;
  /** The types the selected target's window shading accepts; null with no schema. */
  allowedShadingTypes: readonly WindowShadingType[] | null;
  depthInput: ReturnType<typeof useDecimalInput>;
  transparencyInput: ReturnType<typeof useDecimalInput>;
  /** Shared with the wall family — passed through from ctx.shared so hydrate (which
   * the module contract calls with no ctx) can still write it. */
  heightInput: NumericDraftInputBinding;
  /** Shared with the wall family and ContextShading — see heightInput above. */
  distanceInput: NumericDraftInputBinding;
  /** An existing-building model: the linked window's close-shading category shows here. */
  closeShadingExisting: boolean;
}

function useFormState(ctx: ElementFormStateCtx): WindowShadingFormState {
  // Mirrors the orchestrator's own parentElement derivation (selectedDraftKey /
  // selectedParentElementValue): linkedWindow is WindowShading's independent
  // parent-element slot, keyed the same way so it snaps to the newly selected
  // element's parent_element synchronously, without a stale-value render.
  const selectedDraftElement = ctx.selection?.id
    && (ctx.selection.type === 'element' || ctx.selection.type === 'global')
    ? ctx.getElementById(ctx.selection.id)
    : undefined;
  const selectedDraftKey = selectedDraftElement
    ? `${selectedDraftElement.id}\0${ctx.selectedElementV}`
    : 'new';
  const selectedParentElementValue = selectedDraftElement && 'parent_element' in selectedDraftElement
    ? String((selectedDraftElement as { parent_element?: string | null }).parent_element ?? '').trim()
    : '';
  const [linkedWindow, setLinkedWindow] = useKeyedState(selectedDraftKey, selectedParentElementValue);
  const [shadingType, setShadingType] = useState<WindowShadingType>('');
  const depthInput = useDecimalInput('', ctx.commitElementNumericField('depth'), { commitOnChange: true });
  const transparencyInput = useDecimalInput('', ctx.commitElementNumericField('transparency'), { commitOnChange: true });

  const closeShadingExisting = useTargetRules().constructionBands;
  return {
    linkedWindow,
    setLinkedWindow,
    shadingType,
    setShadingType,
    allowedShadingTypes: allowedWindowShadingTypes(ctx.schemaPort, ctx.schemaMode),
    depthInput,
    transparencyInput,
    heightInput: ctx.shared.heightInput,
    distanceInput: ctx.shared.distanceInput,
    closeShadingExisting,
  };
}

export const windowShadingFormModule: ElementFormModule<WindowShadingFormState> = {
  type: 'WindowShading',
  useFormState,

  hydrate(state, element) {
    if (element.type !== 'WindowShading') return;
    state.setLinkedWindow('parent_element' in element ? element.parent_element ?? '' : '');
    state.setShadingType('shading_type' in element ? element.shading_type ?? '' : '');
    state.heightInput.setValue('height' in element ? element.height ?? '' : '');
    state.depthInput.setValue('depth' in element ? element.depth ?? '' : '');
    state.distanceInput.setValue('distance' in element ? element.distance ?? '' : '');
    state.transparencyInput.setValue('transparency' in element ? element.transparency ?? '' : '');
  },

  reset(state) {
    state.setLinkedWindow('');
    state.setShadingType('');
    state.depthInput.setValue('');
    state.transparencyInput.setValue('');
    // heightInput/distanceInput are shared (wall family + ContextShading) and are
    // reset directly by the orchestrator's resetFormFields.
  },

  renderPanel(state, ctx) {
    const { linkedWindow, setLinkedWindow, shadingType, setShadingType, allowedShadingTypes, depthInput, distanceInput, heightInput, transparencyInput, closeShadingExisting } = state;
    const {
      elementType,
      elementZoneId,
      elementIds,
      elementsById,
      fieldUnit,
      fieldId,
      renderFieldLabel,
      registerBaseFieldRefs,
      getFieldValidationIssue,
      selection,
      getElementById,
      updateElement,
    } = ctx;
    // A loaded value the target rejects stays visible; validation names it.
    const offeredShadingTypes: readonly WindowShadingType[] = [
      ...(allowedShadingTypes ?? SHADING_TYPES),
      ...(shadingType && allowedShadingTypes && !allowedShadingTypes.includes(shadingType) ? [shadingType] : []),
    ];

    return (
      <>
        {renderFieldLabel(fieldId('parent_element'), 'Linked window:', elementType)}
        <div className="element-input" ref={registerBaseFieldRefs(['parentElement', 'parent_element', 'linked_window'])}>
          <StandardDropdown
            id={fieldId('parent_element')}
            value={linkedWindow}
            onChange={(value) => {
              setLinkedWindow(value);
              // Update the element with the new parent_element
              if (selection && selection.type === 'element') {
                updateElement(selection.id, { parent_element: value });

                // If linking a WindowShading to a window, project the point to the nearest point on that window
                try {
                  const current = getElementById(selection.id);
                  // Only project when subtype is constrained (NOT 'object')
                  if (current && current.type === 'WindowShading' && current.shading_type !== 'object') {
                    const parent = elementIds
                      .map(id => elementsById[id])
                      .find(el => el && el.type === 'BuildingElementTransparent' && el.name === value);
                    if (parent && current.coordinates && current.coordinates.length >= 1 && parent.coordinates && parent.coordinates.length === 2) {
                      const p = current.coordinates[0];
                      const [A, B] = parent.coordinates as Array<{x:number,y:number,z:number}>;
                      const proj = projectWindowShadingPointToSegment(p, A, B);
                      updateElement(selection.id, { coordinates: [proj] });
                    }
                  }
                } catch { /* swallow: best-effort */ }
              }
            }}
            options={[
              { value: '', label: 'Choose' },
              ...elementIds
                .map(id => elementsById[id])
                .filter(el => el && el.type === 'BuildingElementTransparent' && el.zoneId === elementZoneId)
                .map(window => ({ value: window.name, label: window.name }))
            ]}
            variant="ghost"
            size="md"
          />
        </div>
        {renderFieldLabel(fieldId('shading_type'), 'Shading type:', elementType, 'shading_type')}
        <div className="element-input" ref={registerBaseFieldRefs(['shadingType', 'shading_type'])}>
          <StandardDropdown
            id={fieldId('shading_type')}
            value={shadingType}
            onChange={(value) => {
              const nextShadingType = value as typeof shadingType;
              setShadingType(nextShadingType);
              // If switching away from 'object' to a constrained subtype, and parent exists,
              // re-project current point back onto the parent window axis
              try {
                if (selection && selection.type === 'element') {
                  const el = getElementById(selection.id);
                  if (el && el.type === 'WindowShading' && el.parent_element && nextShadingType && nextShadingType !== 'object') {
                    const parent = elementIds
                      .map(id => elementsById[id])
                      .find(e => e && e.type === 'BuildingElementTransparent' && e.name === el.parent_element);
                    if (parent && parent.coordinates && parent.coordinates.length === 2 && el.coordinates && el.coordinates.length >= 1) {
                      const p = el.coordinates[0];
                      const [A,B] = parent.coordinates as Array<{x:number,y:number,z:number}>;
                      const proj = projectWindowShadingPointToSegment(p, A, B);
                      updateElement(selection.id, { coordinates: [proj], shading_type: nextShadingType });
                      return;
                    }
                  }
                }
              } catch { /* swallow: best-effort */ }
              if (selection && selection.type === 'element') {
                updateElement(selection.id, { shading_type: nextShadingType || undefined });
              }
            }}
            options={[
              { value: '', label: 'Choose' },
              ...offeredShadingTypes.map(type => ({ value: type, label: type === '' ? type : WINDOW_SHADING_TYPE_LABELS[type] })),
            ]}
            variant="ghost"
            size="md"
          />
          {/* An existing building's EPC leaves a reveal out (`hemie_shading.rs` NO_REVEAL); overheating reads it. */}
          {closeShadingExisting && shadingType === 'reveal' ? <div className="element-editor-message">{REVEAL_EXISTING_NOTE}</div> : null}
        </div>
        {shadingType === '' ? null : shadingType === 'object' ? (
          // An existing building's conversion reads the obstacle's kind alone: no size is asked.
          closeShadingExisting ? null : <>
            {renderFieldLabel(fieldId('height'), 'Height (m):', elementType)}
            <div className="element-input" ref={registerBaseFieldRefs('height')}>
              <StandardInput
                id={fieldId('height')}
                {...numericInputProps(heightInput)}
                unit={fieldUnit('height')}
                required
                variant="ghost"
                size="md"
              />
            </div>
            {renderFieldLabel(fieldId('distance'), 'Distance (m):', elementType)}
            <div className="element-input" ref={registerBaseFieldRefs('distance')}>
              <StandardInput
                id={fieldId('distance')}
                {...numericInputProps(distanceInput)}
                unit={fieldUnit('distance')}
                required
                variant="ghost"
                size="md"
                className="flex-1"
              />
              <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('distance', distanceInput.value)} issue={getFieldValidationIssue('distance', distanceInput.value) || undefined} />
            </div>
            {renderFieldLabel(fieldId('transparency'), 'Transparency:', elementType)}
            <div className="element-input" ref={registerBaseFieldRefs('transparency')}>
              <StandardInput
                id={fieldId('transparency')}
                {...numericInputProps(transparencyInput)}
                unit={fieldUnit('transparency')}
                required
                variant="ghost"
                size="md"
              />
              <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('windowShadingTransparency', transparencyInput.value)} issue={getFieldValidationIssue('windowShadingTransparency', transparencyInput.value) || undefined} />
            </div>
          </>
        ) : (
          <>
            {renderFieldLabel(fieldId('depth'), 'Depth (m):', elementType)}
            <div className="element-input" ref={registerBaseFieldRefs('depth')}>
              <StandardInput
                id={fieldId('depth')}
                {...numericInputProps(depthInput)}
                unit={fieldUnit('depth')}
                required
                variant="ghost"
                size="md"
              />
              <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('windowShadingDepth', depthInput.value)} issue={getFieldValidationIssue('windowShadingDepth', depthInput.value) || undefined} />
            </div>
            {renderFieldLabel(fieldId('distance'), 'Distance (m):', elementType)}
            <div className="element-input" ref={registerBaseFieldRefs('distance')}>
              <StandardInput
                id={fieldId('distance')}
                {...numericInputProps(distanceInput)}
                unit={fieldUnit('distance')}
                required
                variant="ghost"
                size="md"
                className="flex-1"
              />
              <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('distance', distanceInput.value)} issue={getFieldValidationIssue('distance', distanceInput.value) || undefined} />
            </div>
          </>
        )}
        {/* The window's category for this drawn feature sits beside it. */}
        {closeShadingKindOf(shadingType) && linkedWindow && state.closeShadingExisting && (
          <CloseShadingFields windowName={linkedWindow} kinds={[closeShadingKindOf(shadingType)!]} elementsById={elementsById} updateElement={updateElement} />
        )}
      </>
    );
  },

  subtype(state) {
    return state.shadingType;
  },
};
