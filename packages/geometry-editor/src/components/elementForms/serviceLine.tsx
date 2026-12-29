// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Service-line state shared by exactly three element families —
// ThermalBridgeLinear (TBL), MechanicalVentilationDuctwork (MVD), and
// WaterPipework (WP) — extracted verbatim from ElementCreator alongside those
// families' own modules. Unlike the rest of elementForms/*, this file is not
// itself an ElementFormModule: the orchestrator creates exactly ONE instance
// via useServiceLineFormState (the "single-instance preservation" the legacy
// component already relied on) and still reads `mode` itself for the shared
// shape picker, so the hook is called directly by ElementCreator and bridged
// to the trio's modules through ElementFormStateCtx.serviceLine.
// hydrateServiceLineFromElement/resetServiceLine/renderServiceLineCoreFields
// are plain exported helpers the three modules call from their own
// hydrate/reset/renderPanel.
//
// Moved verbatim from ElementCreator:
// - commitServiceLineEndpointZ, including its ThermalBridgeLinear-only
//   branches (resolveThermalBridgeLineMode /
//   syncThermalBridgeLinearLengthFromCoordinates).
// - The three useDecimalInput declarations (lengthInput/tbZ0Input/
//   tbZ1Input), their syncValue refs, and the updater-effect lines for just
//   those three — kept as this hook's own small effect with the same ref
//   idiom ElementCreator uses for its own not-yet-extracted inputs (refs
//   updated in an effect, not read as direct deps, so the canvas-sync effect
//   below can use them without re-running on every keystroke).
// - The mode/metrics memos (formerly selectedServiceLineMode/
//   selectedServiceLineMetrics on the orchestrator). The
//   selectedTbLineMode alias was dropped in the move; callers read `mode`
//   directly.
// - The canvas-sync effect, EXCEPT its ThermalBridgeLinear transmittance
//   lines: linearThermalTransmittanceInput is TBL-only, not part of this
//   shared group, and stays owned by ElementCreator until it moves into
//   thermalBridgeLinear.tsx. ElementCreator keeps a small effect of its own
//   for just those lines in the meantime, with the same dep shape and ref
//   idiom as here.
//
// commitServiceLineLength's coordinate-rescale branch moved here from
// ElementCreator's generic commitElementNumericField because lengthInput
// (this group's) was that branch's only caller.

import { useCallback, useEffect, useMemo, useRef, type MutableRefObject, type ReactNode } from 'react';
import { roundToTwoDecimals } from '../../geometry/constants';
import type { ThermalBridgeLinear, Element } from '../../geometry/types';
import {
  syncThermalBridgeLinearLengthFromCoordinates,
} from '../../lib/thermalBridgeLinearGeometry';
import {
  applyServiceLinePlanLengthToCoordinates,
  getServiceLineLengthFromCoordinates,
  getServiceLinePlanLengthFromCoordinates,
  isServiceLineElementType,
  resolveServiceLineMode,
  serviceLineHasEndHeight,
  serviceLineLacksEndHeight,
  setServiceLineEndHeight,
} from '../../lib/serviceLineDrawModes';
import { FieldValidationIndicator } from '../ValidationIndicator';
import { StandardInput } from '../StandardInput';
import { Readout } from '../FieldSource';
import { numericInputProps, useDecimalInput, type NumericDraftInputBinding } from './formPrimitives';
import type { ElementFormRenderCtx, ElementFormSelection } from './types';

export interface ServiceLineFormGroup {
  lengthInput: NumericDraftInputBinding;
  tbZ0Input: NumericDraftInputBinding;
  tbZ1Input: NumericDraftInputBinding;
  mode: 'plan' | 'vertical' | 'slope';
  actualLength: number;
  hasEndHeight: boolean;
}

export function useServiceLineFormState(args: {
  commitElementNumericField: (field: string) => (value: number | '') => void;
  selection: ElementFormSelection | null;
  isExistingElementSelection: () => boolean;
  getElementById: (id: string) => Element | undefined;
  commitExistingElementDraftRef: MutableRefObject<(overrides?: Partial<Element>) => void>;
  selectedElementV: number;
  /** A primary pipe whose run reaches the heat source and the cylinder: its ends stay on them. */
  joinsPlant: (element: Element) => boolean;
}): ServiceLineFormGroup {
  const {
    commitElementNumericField,
    selection,
    isExistingElementSelection,
    getElementById,
    commitExistingElementDraftRef,
    selectedElementV,
    joinsPlant,
  } = args;

  const commitServiceLineEndpointZ = useCallback(
    (endpointIndex: 0 | 1) => (value: number | '') => {
      if (!isExistingElementSelection()) return;
      const currentSelection = selection as ElementFormSelection;
      const el = getElementById(currentSelection.id);
      if (!el || !isServiceLineElementType(el.type)) return;
      const c = el.coordinates;
      if (!Array.isArray(c) || c.length !== 2) return;
      const nextCoords = setServiceLineEndHeight(el, endpointIndex, typeof value === 'number' && Number.isFinite(value) ? value : c[endpointIndex]!.z);
      const len =
        el.type === 'ThermalBridgeLinear'
          ? syncThermalBridgeLinearLengthFromCoordinates({ ...el, coordinates: nextCoords } as ThermalBridgeLinear)
          : getServiceLineLengthFromCoordinates(nextCoords);
      commitExistingElementDraftRef.current({
        coordinates: nextCoords,
        length: len,
      } as Partial<Element>);
    },
    [selection, isExistingElementSelection, getElementById, commitExistingElementDraftRef],
  );

  const commitServiceLineLength = useCallback(
    (value: number | '') => {
      if (isExistingElementSelection()) {
        const currentSelection = selection as ElementFormSelection;
        const el = getElementById(currentSelection.id);
        if (
          el &&
          (el.type === 'WaterPipework' || el.type === 'MechanicalVentilationDuctwork') &&
          typeof value === 'number' &&
          Number.isFinite(value) &&
          value > 0
        ) {
          const mode = resolveServiceLineMode(el);
          // A pipe that joins the heat source and the cylinder keeps its ends there: the stated length
          // is the pipe's, the line is the drawn run between the two (the converter reads the length). Sending the
          // coordinates unchanged stops the store rescaling the line to the length.
          if (mode === 'plan' && joinsPlant(el)) {
            commitExistingElementDraftRef.current({ coordinates: el.coordinates, length: roundToTwoDecimals(value) } as Partial<Element>);
            return;
          }
          if (mode !== 'vertical') {
            const nextCoords = applyServiceLinePlanLengthToCoordinates(el.coordinates, value);
            if (nextCoords) {
              commitExistingElementDraftRef.current({
                coordinates: nextCoords,
                length: getServiceLineLengthFromCoordinates(nextCoords),
              } as Partial<Element>);
              return;
            }
          }
        }
      }
      commitElementNumericField('length')(value);
    },
    [selection, isExistingElementSelection, getElementById, commitExistingElementDraftRef, commitElementNumericField, joinsPlant],
  );

  const lengthInput = useDecimalInput('', commitServiceLineLength, { commitOnChange: true });
  // On blur: a height typed through the other end's ("2" on the way to "2.5") would lose the line's length.
  const tbZ0Input = useDecimalInput(0, commitServiceLineEndpointZ(0));
  const tbZ1Input = useDecimalInput(0, commitServiceLineEndpointZ(1));

  const joinsPlantRef = useRef(joinsPlant);
  useEffect(() => { joinsPlantRef.current = joinsPlant; });
  const lengthInputSetValueRef = useRef(lengthInput.syncValue);
  const tbZ0InputSetValueRef = useRef(tbZ0Input.syncValue);
  const tbZ1InputSetValueRef = useRef(tbZ1Input.syncValue);
  useEffect(() => {
    lengthInputSetValueRef.current = lengthInput.syncValue;
    tbZ0InputSetValueRef.current = tbZ0Input.syncValue;
    tbZ1InputSetValueRef.current = tbZ1Input.syncValue;
  }, [lengthInput.syncValue, tbZ0Input.syncValue, tbZ1Input.syncValue]);

  const mode = useMemo<'plan' | 'vertical' | 'slope'>(() => {
    void selectedElementV;
    if (!selection || (selection.type !== 'element' && selection.type !== 'global')) return 'plan';
    const el = getElementById(selection.id);
    if (!el || !isServiceLineElementType(el.type)) return 'plan';
    return resolveServiceLineMode(el);
  }, [selection, getElementById, selectedElementV]);

  const actualLength = useMemo(() => {
    void selectedElementV;
    if (!selection || (selection.type !== 'element' && selection.type !== 'global')) return 0;
    const el = getElementById(selection.id);
    if (!el || !isServiceLineElementType(el.type)) return 0;
    return getServiceLineLengthFromCoordinates(el.coordinates);
  }, [selection, getElementById, selectedElementV]);

  useEffect(() => {
    void selectedElementV;
    if (selection?.type !== 'element' && selection?.type !== 'global') return;
    const el = getElementById(selection.id);
    if (!el || !isServiceLineElementType(el.type)) return;
    if (el.type === 'WaterPipework' || el.type === 'MechanicalVentilationDuctwork') {
      const lineMode = resolveServiceLineMode(el);
      lengthInputSetValueRef.current(
        lineMode === 'slope'
          ? getServiceLinePlanLengthFromCoordinates(el.coordinates)
          : joinsPlantRef.current(el) && 'length' in el && typeof el.length === 'number' && el.length > 0
            ? el.length
            : getServiceLineLengthFromCoordinates(el.coordinates) || '',
      );
    } else {
      lengthInputSetValueRef.current(('length' in el && el.length) || '');
    }
    const coords = el.coordinates;
    if (Array.isArray(coords) && coords.length === 2) {
      tbZ0InputSetValueRef.current(typeof coords[0]?.z === 'number' ? roundToTwoDecimals(coords[0].z) : 0);
      tbZ1InputSetValueRef.current(serviceLineLacksEndHeight(el) ? '' : typeof coords[1]?.z === 'number' ? roundToTwoDecimals(coords[1].z) : 0);
    }
  }, [selection?.type, selection?.id, selectedElementV, getElementById]);

  const hasEndHeight = useMemo(() => {
    void selectedElementV;
    const el = selection && getElementById(selection.id);
    return !!el && isServiceLineElementType(el.type) && serviceLineHasEndHeight(el);
  }, [selection, getElementById, selectedElementV]);

  return { lengthInput, tbZ0Input, tbZ1Input, mode, actualLength, hasEndHeight };
}

/** Shared hydrate lines for the trio's length + Z0/Z1 fields (the block the
 * legacy component repeated verbatim across TBL/MVD/WP's element- and
 * global-selection hydrate branches), called from each module's hydrate. */
export function hydrateServiceLineFromElement(group: ServiceLineFormGroup, element: Element): void {
  group.lengthInput.setValue(('length' in element && element.length) || '');
  const cz = element.coordinates;
  if (Array.isArray(cz) && cz.length === 2) {
    group.tbZ0Input.setValue(typeof cz[0]?.z === 'number' ? roundToTwoDecimals(cz[0].z) : 0);
    group.tbZ1Input.setValue(serviceLineLacksEndHeight(element) ? '' : typeof cz[1]?.z === 'number' ? roundToTwoDecimals(cz[1].z) : 0);
  } else {
    group.tbZ0Input.setValue(0);
    group.tbZ1Input.setValue(0);
  }
}

/** Idempotent — each trio module calls it from its own reset(), so the
 * orchestrator's instances loop resets the shared group up to three times
 * per resetFormFields, matching the legacy unconditional reset. */
export function resetServiceLine(group: ServiceLineFormGroup): void {
  group.lengthInput.setValue('');
  group.tbZ0Input.setValue(0);
  group.tbZ1Input.setValue(0);
}

export interface ServiceLineCoreFieldsOptions {
  lengthLabel: (mode: 'plan' | 'vertical' | 'slope') => string;
  zRefKeys: [string, string];
  showActualLengthWhenSlope: boolean;
}

/** The panel JSX duplicated across TBL/MVD/WP's attribute panels: length
 * field + Z0 + conditional Z1 (+ optional slope actual-length block).
 * Called from each module's renderPanel. */
export function renderServiceLineCoreFields(
  group: ServiceLineFormGroup,
  ctx: ElementFormRenderCtx,
  opts: ServiceLineCoreFieldsOptions,
): ReactNode {
  const { lengthInput, tbZ0Input, tbZ1Input, mode, actualLength, hasEndHeight } = group;
  const { elementType, fieldUnit, fieldId, renderFieldLabel, registerBaseFieldRefs, getFieldValidationIssue } = ctx;
  const [z0Key, z1Key] = opts.zRefKeys;

  return (
    <>
      {/* Named by its key: the words (Plan length, Vertical length) are not a field's, so a lookup by them finds no help. */}
      {renderFieldLabel(fieldId('length'), opts.lengthLabel(mode), elementType, 'length')}
      <div className="element-input" ref={registerBaseFieldRefs('length')}>
        <StandardInput
          id={fieldId('length')}
          {...numericInputProps(lengthInput)}
          unit={fieldUnit('length')}
          variant="ghost"
          size="md"
          className="flex-1"
        />
        <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('length', lengthInput.value)} issue={getFieldValidationIssue('length', lengthInput.value) || undefined} />
      </div>
      {renderFieldLabel(fieldId(z0Key), hasEndHeight ? 'Height at line start:' : 'Height:', elementType, z0Key)}
      <div className="element-input" ref={registerBaseFieldRefs(z0Key)}>
        <StandardInput
          id={fieldId(z0Key)}
          {...numericInputProps(tbZ0Input)}
          unit={fieldUnit(z0Key)}
          variant="ghost"
          size="md"
          className="flex-1"
        />
      </div>
      {hasEndHeight && (
        <>
          {renderFieldLabel(fieldId(z1Key), 'Height at line end:', elementType, z1Key)}
          <div className="element-input" ref={registerBaseFieldRefs(z1Key)}>
            <StandardInput
              id={fieldId(z1Key)}
              {...numericInputProps(tbZ1Input)}
              unit={fieldUnit(z1Key)}
              variant="ghost"
              size="md"
              className="flex-1"
            />
          </div>
        </>
      )}
      {opts.showActualLengthWhenSlope && mode === 'slope' && (
        <>
          {renderFieldLabel(fieldId('actual_length'), 'Actual length (m):', elementType)}
          <div className="element-input">
            <Readout value={actualLength} unit={fieldUnit('length')} id={fieldId('actual_length')} />
          </div>
        </>
      )}
    </>
  );
}
