// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// MechanicalVentilationTerminal form family, moved verbatim from
// ElementCreator's five inline structures (the Terminal bits used to be
// interleaved with MechanicalVentilationDuctwork's under one mislabeled
// comment block; slice 3 already re-split ductType out — see the slice-4
// brief's decision (f).2). The legacy element and global hydrate branches
// were byte-identical (diffed against community main @ 1677115), so one
// hydrate covers both.
//
// MechanicalVentilationTerminal has no subtype — legacy getElementSubtype had
// no case for it, so this module omits subtype() (slice-4 brief (g).5).
//
// parentElement/setParentElement (the MVHR unit this terminal belongs to) is
// shared with the wall family via ctx.shared, same precedent as Vents/
// MechanicalVentilation — captured into this module's own returned state
// during useFormState so hydrate/reset/renderPanel can still
// reach it. Unlike MechanicalVentilation, Terminal does NOT share pitch/
// orientation360 with the wall family: a manually-positioned terminal's own
// orientation/pitch are dedicated integer inputs (mvhrTerminalOrientationInput
// / mvhrTerminalPitchInput below), never routed through ctx.shared.
//
// terminalType/hostElement are this module's own exclusive state.
// commitMvhrTerminalManualPositionField's side effect — setHostElement('') on
// every manual orientation/pitch commit, clearing the mounted-host binding —
// is preserved exactly; it is legacy behaviour, not new.
//
// MVHR_TERMINAL_MANUAL_POSITION_VALUE (the "manual external position"
// dropdown sentinel) was Terminal-only in ElementCreator.tsx (grep-verified
// against the pre-move file), so it moves here as a module-local const
// instead of staying a shared orchestrator constant.
//
// renderPanel computes the selected element and host lookups directly from
// ctx. It replaces the orchestrator's old `allElements` local (Object.values(elementsById), NOT
// elementIds.map(id => elementsById[id])) with Object.values(ctx.elementsById)
// so the host dropdown's option order is unchanged.
//
// isMvhrTerminalHost/deriveMechanicalVentilationTerminalPosition/
// MVHR_TERMINAL_ROLES are pure functions that already lived in
// lib/mvhrDuctwork.ts before this slice (shared with GeometryCanvas,
// geometryStore, and validateElement) — not moved, just imported.
// getParentByName is the wall-family lookup moved to lib/parentOrientation.ts
// in this slice's stage 1 (decision (f).1).
//
// Note on ctx.selection's nullability: ElementCreator's own renderAttributePanel
// runs inside ElementCreatorContent, whose `selection` prop type is narrowed to
// NonNullable — so several legacy call sites (e.g. the MVHR-unit dropdown's
// selfId) read `selection.type`/`selection.id` with no optional chaining.
// ElementFormRenderCtx.selection is honestly `ElementFormSelection | null`
// (the module doesn't get that prop-level guarantee), so this module adds `?.`
// at that one call site — no behaviour change, since selection is never
// actually null while this panel renders; same adaptation MechanicalVentilation's
// module already made for its own copy of the MVHR-unit dropdown.
//
// INTENTIONAL BEHAVIOUR FIX (slice-4 brief decision (g).3): legacy
// resetFormFields never reset mvhrTerminalOrientationInput/
// mvhrTerminalPitchInput, so a manually-positioned terminal's orientation/
// pitch leaked into the next new terminal's form. Fixed in this module's
// reset() — see the clearly-marked lines below.

import { useState } from 'react';
import { roundToTwoDecimals } from '../../geometry/constants';
import type { Element } from '../../geometry/types';
import { useGeometryStore } from '../../stores/geometryStore';
import { useTargetRules } from '../../hooks/useTargetRules';
import { resolveVentilationZoneBaseDrawingZ } from '../../lib/effectiveDwellingDetails';
import { getParentByName } from '../../lib/parentOrientation';
import { deriveMechanicalVentilationTerminalPosition, isMvhrTerminalHost } from '../../lib/mvhrDuctwork';
import { MVHR_TERMINAL_ROLES } from '../../lib/mvhrRoles';
import { ParentElementDropdown } from '../ParentElementDropdown';
import { FieldValidationIndicator } from '../ValidationIndicator';
import { StandardInput } from '../StandardInput';
import { StandardDropdown } from '../StandardDropdown';
import { SourceNote } from '../FieldSource';
import {
  numericInputProps,
  formatConditionalDecimals,
  useDecimalInput,
  type NumericDraftInputBinding,
} from './formPrimitives';
import type { ElementFormModule, ElementFormSelection, ElementFormStateCtx } from './types';
import { valueLabel } from '../../lib/fieldPresentation';

/** Mirrors ElementCreator's own local ElementOfType<T> alias (not exported
 * there), used the same way here for the terminal-type dropdown's value cast. */
type ElementOfType<T extends Element['type']> = Extract<Element, { type: T }>;

/** "Manual external position" sentinel for the Mounted-on dropdown —
 * Terminal-only in use (grep-verified against ElementCreator.tsx pre-move). */
const MVHR_TERMINAL_MANUAL_POSITION_VALUE = '__manual_external_position__';

export interface MechanicalVentilationTerminalFormState {
  terminalType: '' | 'intake' | 'exhaust';
  setTerminalType: (value: '' | 'intake' | 'exhaust') => void;
  hostElement: string;
  setHostElement: (value: string) => void;
  commitMvhrTerminalMidHeightAirFlowPath: (value: number | '') => void;
  mvhrTerminalMidHeightAirFlowPathInput: ReturnType<typeof useDecimalInput>;
  commitMvhrTerminalManualPositionField: (
    field: 'orientation360' | 'pitch',
  ) => (value: number | '') => void;
  mvhrTerminalOrientationInput: NumericDraftInputBinding;
  mvhrTerminalPitchInput: NumericDraftInputBinding;
  /** Shared with the wall family — see module header comment. */
  parentElement: string;
  setParentElement: (value: string) => void;
  /** An existing building places each vent in its host element, at a stated position in it. */
  existingBuilding: boolean;
  /** The ventilation zone base the exported terminal height is measured from. */
  ventilationZoneBaseHeightM: number;
}

function useFormState(ctx: ElementFormStateCtx): MechanicalVentilationTerminalFormState {
  const [terminalType, setTerminalType] = useState<'' | 'intake' | 'exhaust'>('');
  const [hostElement, setHostElement] = useState<string>('');
  const existingBuilding = useTargetRules().constructionBands;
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

  const isExistingElementSelection = (): boolean =>
    !!ctx.selection && (ctx.selection.type === 'element' || ctx.selection.type === 'global');

  const commitMvhrTerminalMidHeightAirFlowPath = (value: number | '') => {
    if (!isExistingElementSelection() || typeof value !== 'number') return;
    const currentSelection = ctx.selection as ElementFormSelection;
    const element = ctx.getElementById(currentSelection.id);
    if (!element || element.type !== 'MechanicalVentilationTerminal') return;
    const currentPoint = element.coordinates?.[0] ?? { x: 0, y: 0, z: value };
    ctx.commitExistingElementDraft({
      mid_height_air_flow_path: value,
      coordinates: [{ ...currentPoint, z: value }],
    } as Partial<Element>);
  };
  const mvhrTerminalMidHeightAirFlowPathInput = useDecimalInput(
    '',
    commitMvhrTerminalMidHeightAirFlowPath,
    { commitOnChange: true },
  );

  const commitMvhrTerminalManualPositionField = (
    field: 'orientation360' | 'pitch',
  ) => (value: number | '') => {
    if (!isExistingElementSelection()) return;
    setHostElement('');
    ctx.commitExistingElementDraft({
      host_element: null,
      [field]: typeof value === 'number' ? value : undefined,
    } as Partial<Element>);
  };
  const mvhrTerminalOrientationInput = useDecimalInput(
    '',
    commitMvhrTerminalManualPositionField('orientation360'),
    { commitOnChange: true, formatOnBlur: 'number' },
  );
  const mvhrTerminalPitchInput = useDecimalInput(
    '',
    commitMvhrTerminalManualPositionField('pitch'),
    { commitOnChange: true, formatOnBlur: 'number' },
  );

  return {
    terminalType,
    setTerminalType,
    hostElement,
    setHostElement,
    existingBuilding,
    ventilationZoneBaseHeightM,
    commitMvhrTerminalMidHeightAirFlowPath,
    mvhrTerminalMidHeightAirFlowPathInput,
    commitMvhrTerminalManualPositionField,
    mvhrTerminalOrientationInput,
    mvhrTerminalPitchInput,
    parentElement: ctx.shared.parentElement,
    setParentElement: ctx.shared.setParentElement,
  };
}

export const mechanicalVentilationTerminalFormModule: ElementFormModule<MechanicalVentilationTerminalFormState> = {
  type: 'MechanicalVentilationTerminal',
  useFormState,

  hydrate(state, element) {
    if (element.type !== 'MechanicalVentilationTerminal') return;
    state.setTerminalType('terminal_type' in element ? element.terminal_type ?? '' : '');
    state.setParentElement('parent_element' in element ? element.parent_element ?? '' : '');
    state.setHostElement('host_element' in element ? element.host_element ?? '' : '');
    const point = element.coordinates?.[0];
    state.mvhrTerminalMidHeightAirFlowPathInput.setValue(
      point && typeof point.z === 'number' ? roundToTwoDecimals(point.z) : '',
    );
    state.mvhrTerminalOrientationInput.setValue(
      typeof element.orientation360 === 'number' ? roundToTwoDecimals(element.orientation360) : '',
    );
    state.mvhrTerminalPitchInput.setValue(
      typeof element.pitch === 'number' ? roundToTwoDecimals(element.pitch) : '',
    );
  },

  reset(state) {
    state.setTerminalType('');
    state.setHostElement('');
    state.mvhrTerminalMidHeightAirFlowPathInput.setValue('');

    // INTENTIONAL BEHAVIOUR FIX (slice-4 brief decision (g).3): legacy never
    // reset these two inputs (exhaustive grep, no other setValue('') site), so
    // a manually-positioned terminal's orientation/pitch leaked into the next
    // new terminal's form. Reset them here.
    state.mvhrTerminalOrientationInput.setValue('');
    state.mvhrTerminalPitchInput.setValue('');
  },

  renderPanel(state, ctx) {
    const {
      terminalType,
      setTerminalType,
      hostElement,
      setHostElement,
      existingBuilding,
      ventilationZoneBaseHeightM,
      mvhrTerminalMidHeightAirFlowPathInput,
      mvhrTerminalOrientationInput,
      mvhrTerminalPitchInput,
      parentElement,
      setParentElement,
    } = state;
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
      commitExistingElementDraft,
    } = ctx;

    const hostOptions = [
      { value: MVHR_TERMINAL_MANUAL_POSITION_VALUE, label: 'Manual external position' },
      ...Object.values(elementsById)
        .filter((candidate) => isMvhrTerminalHost(candidate))
        .map((candidate) => ({ value: candidate.name, label: candidate.name })),
    ];
    const currentTerminal =
      selection?.type === 'element' || selection?.type === 'global'
        ? getElementById(selection.id)
        : undefined;
    const mountedHostCandidate = hostElement
      ? getParentByName(elementsById, elementIds, hostElement)
      : undefined;
    const mountedHost = isMvhrTerminalHost(mountedHostCandidate) ? mountedHostCandidate : undefined;
    const usesManualExternalPosition = !mountedHost;
    const derivedPosition =
      currentTerminal?.type === 'MechanicalVentilationTerminal'
        ? deriveMechanicalVentilationTerminalPosition(currentTerminal, mountedHost, elementsById, ctx.getGlobalOrientationOffset())
        : null;

    return (
      <>
        {renderFieldLabel(fieldId('parent_element'), 'MVHR unit:', elementType, 'parent_element')}
        <div className="element-input" ref={registerBaseFieldRefs(['parentElement', 'parent_element'])}>
          <ParentElementDropdown
            id={fieldId('parent_element')}
            value={parentElement}
            onChange={(value) => {
              setParentElement(value);
              if (selection && (selection.type === 'element' || selection.type === 'global')) {
                updateElement(selection.id, { parent_element: value || null } as Partial<Element>);
              }
            }}
            elementType={elementType}
            zoneId={elementZoneId}
            placeholder="Choose"
            selfId={selection?.type === 'element' ? selection.id : undefined}
          />
        </div>
        {renderFieldLabel(fieldId('terminal_type'), 'Terminal type:', elementType, 'terminal_type')}
        <div className="element-input" ref={registerBaseFieldRefs(['terminalType', 'terminal_type'])}>
          <StandardDropdown
            id={fieldId('terminal_type')}
            value={terminalType}
            onChange={(value) => {
              const nextValue = value as ElementOfType<'MechanicalVentilationTerminal'>['terminal_type'];
              setTerminalType(nextValue);
              commitExistingElementDraft({ terminal_type: nextValue } as Partial<Element>);
            }}
            options={MVHR_TERMINAL_ROLES.map((role) => ({ value: role, label: valueLabel(role) }))}
            variant="ghost"
            size="md"
          />
        </div>
        {renderFieldLabel(fieldId('host_element'), 'Mounted on:', elementType, 'host_element')}
        <div className="element-input" ref={registerBaseFieldRefs(['hostElement', 'host_element'])}>
          <StandardDropdown
            id={fieldId('host_element')}
            value={usesManualExternalPosition ? MVHR_TERMINAL_MANUAL_POSITION_VALUE : hostElement}
            onChange={(value) => {
              const nextValue = String(value || '');
              const useManualPosition = nextValue === MVHR_TERMINAL_MANUAL_POSITION_VALUE;
              const nextHostElement = useManualPosition ? '' : nextValue;
              setHostElement(nextHostElement);
              if (selection && (selection.type === 'element' || selection.type === 'global')) {
                if (useManualPosition) {
                  // The host's position, or blank with none: validation asks for it.
                  const nextOrientation = derivedPosition ? roundToTwoDecimals(derivedPosition.orientation360) : '';
                  const nextPitch = derivedPosition ? roundToTwoDecimals(derivedPosition.pitch) : '';
                  mvhrTerminalOrientationInput.setValue(nextOrientation);
                  mvhrTerminalPitchInput.setValue(nextPitch);
                  updateElement(selection.id, {
                    host_element: null,
                    orientation360: nextOrientation === '' ? undefined : nextOrientation,
                    pitch: nextPitch === '' ? undefined : nextPitch,
                  } as Partial<Element>);
                } else {
                  mvhrTerminalOrientationInput.setValue('');
                  mvhrTerminalPitchInput.setValue('');
                  updateElement(selection.id, {
                    host_element: nextHostElement || null,
                    orientation360: undefined,
                    pitch: undefined,
                  } as Partial<Element>);
                }
              }
            }}
            options={hostOptions}
            variant="ghost"
            size="md"
          />
        </div>
        {existingBuilding && selection && (() => {
          const current = getElementById(selection.id) as { extra_json?: Record<string, unknown> } | undefined;
          // Blank is the middle, so a stated "middle" shows as the blank choice.
          const stated = String(current?.extra_json?.vent_position ?? '');
          const shown = stated === 'middle' ? '' : stated;
          return (
            <>
              {renderFieldLabel(fieldId('vent_position'), 'Position in host:', elementType, 'vent_position', shown ? undefined : <SourceNote>default</SourceNote>)}
              <div className="element-input" ref={registerBaseFieldRefs('vent_position')}>
                <StandardDropdown
                  id={fieldId('vent_position')}
                  value={shown}
                  onChange={(value) => updateElement(selection.id, {
                    extra_json: { ...current?.extra_json, vent_position: value || undefined },
                  } as Partial<Element>)}
                  options={[{ value: 'bottom', label: 'Bottom' }, { value: '', label: 'Middle' }, { value: 'top', label: 'Top' }]}
                  variant="ghost"
                  size="md"
                />
              </div>
            </>
          );
        })()}
        {usesManualExternalPosition && (
          <>
            {renderFieldLabel(fieldId('orientation360'), 'External orientation (degrees):', elementType, 'orientation360')}
            <div className="element-input" ref={registerBaseFieldRefs('orientation360')}>
              <StandardInput
                id={fieldId('orientation360')}
                {...numericInputProps(mvhrTerminalOrientationInput)}
                unit={fieldUnit('orientation360')}
                variant="ghost"
                size="md"
                className="flex-1"
              />
              <FieldValidationIndicator
                hasIssue={!!getFieldValidationIssue('orientation360', mvhrTerminalOrientationInput.value)}
                issue={getFieldValidationIssue('orientation360', mvhrTerminalOrientationInput.value) || undefined}
              />
            </div>
            {renderFieldLabel(fieldId('pitch'), 'External pitch (degrees):', elementType, 'pitch')}
            <div className="element-input" ref={registerBaseFieldRefs('pitch')}>
              <StandardInput
                id={fieldId('pitch')}
                {...numericInputProps(mvhrTerminalPitchInput)}
                unit={fieldUnit('pitch')}
                variant="ghost"
                size="md"
                className="flex-1"
              />
              <FieldValidationIndicator
                hasIssue={!!getFieldValidationIssue('pitch', mvhrTerminalPitchInput.value)}
                issue={getFieldValidationIssue('pitch', mvhrTerminalPitchInput.value) || undefined}
              />
            </div>
          </>
        )}
        {renderFieldLabel(fieldId('mid_height_air_flow_path'), 'Mid height air flow path:', elementType, 'mid_height_air_flow_path')}
        <div className="element-input" ref={registerBaseFieldRefs(['mvhrTerminalMidHeightAirFlowPath', 'mid_height_air_flow_path'])}>
          <StandardInput
            id={fieldId('mid_height_air_flow_path')}
            {...numericInputProps(mvhrTerminalMidHeightAirFlowPathInput)}
            unit={fieldUnit('mid_height_air_flow_path')}
            variant="ghost"
            size="md"
            className="flex-1"
          />
          <FieldValidationIndicator
            hasIssue={!!getFieldValidationIssue('mid_height_air_flow_path', mvhrTerminalMidHeightAirFlowPathInput.value)}
            issue={getFieldValidationIssue('mid_height_air_flow_path', mvhrTerminalMidHeightAirFlowPathInput.value) || undefined}
          />
        </div>
        {derivedPosition ? (
          <div className="element-editor-note" title="Its height above the zone base, the way it faces and its pitch, as the run takes them.">
            Position: {formatConditionalDecimals(roundToTwoDecimals(derivedPosition.mid_height_air_flow_path - ventilationZoneBaseHeightM))} m up, facing {formatConditionalDecimals(roundToTwoDecimals(derivedPosition.orientation360))}°, pitch {formatConditionalDecimals(roundToTwoDecimals(derivedPosition.pitch))}°
          </div>
        ) : mountedHost ? (
          <div className="element-editor-note">Place it on its host to set its position</div>
        ) : (
          <div className="element-editor-note">Enter height, orientation and pitch</div>
        )}
      </>
    );
  },
};
