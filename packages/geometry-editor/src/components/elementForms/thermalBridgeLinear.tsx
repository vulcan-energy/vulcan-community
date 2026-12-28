// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// ThermalBridgeLinear (TBL) form family, moved verbatim from ElementCreator's five
// inline structures. TBL only ever hydrated from the element-selection chain (there
// is no ThermalBridgeLinear case in the global-selection chain), so this module's
// single hydrate covers it.
//
// TBL's length/Z0/Z1 fields belong to the service-line group shared with
// MechanicalVentilationDuctwork and WaterPipework (elementForms/serviceLine.tsx) —
// a single instance created by the orchestrator via useServiceLineFormState and
// captured here from ctx.serviceLine at useFormState time (same precedent as
// OnSiteGeneration's getCurrentOrientation), so hydrate/reset/
// renderPanel (which the module contract doesn't hand ctx.serviceLine directly) can
// still reach it. linearThermalTransmittanceInput, by contrast, is TBL-only and is
// fully owned by this module, including its own share of the legacy combined
// canvas-sync effect (same dep shape and ref idiom as serviceLine.tsx's own effect
// for the fields it owns).
//
// junctionPsiDefaultsPath/Map/Loading are pulled directly from the geometry store
// inside useFormState (contextShading precedent) rather than threaded through ctx,
// since TBL is their only reader in ElementCreator.
//
// formatPsiButtonLabel is TBL-only in the legacy component (used solely by its ψ
// shortcut buttons below) and moves here with its only caller.

import { useEffect, useRef } from 'react';
import type { Element, ThermalBridgeLinear } from '../../geometry/types';
import { useGeometryStore } from '../../stores/geometryStore';
import { junctionPsiSource } from '../../lib/junctionPsiDefaultsCsv';
import { isServiceLineElementType } from '../../lib/serviceLineDrawModes';
import { baseLinearPsiForJunction, getPApportionedLinearPsiForEditor } from '../../geometry/thermalBridge/linearTbPsi';
import { hasOutdatedCalculatedPsi, solveOfCalculatedPsi } from '../../geometry/thermalBridge/calculatedPsi';
import { StandardInput } from '../StandardInput';
import { numericInputProps, useDecimalInput, type NumericDraftInputBinding } from './formPrimitives';
import {
  hydrateServiceLineFromElement,
  renderServiceLineCoreFields,
  resetServiceLine,
  type ServiceLineFormGroup,
} from './serviceLine';
import type { ElementFormModule, ElementFormStateCtx } from './types';
import { ResetFieldButton } from '../ResetFieldButton';
import { SourceNote } from '../FieldSource';

const PSI_LABEL = 'Linear thermal transmittance (W/m·K):';

/** Compact ψ for button labels (e.g. 0.05, 1, −0.09). TBL-only — moved from
 * ElementCreator.tsx with its only caller below. */
function formatPsiButtonLabel(v: number): string {
  if (!Number.isFinite(v)) return '';
  const s = v.toFixed(4).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
}

/** The ψ as the field shows it: a calculated one rounded (the element keeps every digit), any other as it was entered. */
function shownPsi(element: ThermalBridgeLinear): number | string | undefined {
  const psi = element.linear_thermal_transmittance;
  return typeof psi === 'number' && solveOfCalculatedPsi(element) ? formatPsiButtonLabel(psi) : psi;
}

export interface ThermalBridgeLinearFormState {
  linearThermalTransmittanceInput: NumericDraftInputBinding;
  /** Shared with MVD/WP — see module header comment. */
  serviceLine: ServiceLineFormGroup;
  junctionPsiDefaultsPath: string | undefined;
  junctionPsiDefaultsMap: Record<string, number>;
  junctionPsiDefaultsLoading: boolean;
  /** The fallback ψ source by the name Global Settings gives it. */
  junctionPsiSourceLabel: string;
}

function useFormState(ctx: ElementFormStateCtx): ThermalBridgeLinearFormState {
  const { selection, getElementById, selectedElementV } = ctx;
  const linearThermalTransmittanceInput = useDecimalInput(
    '',
    ctx.commitElementNumericField('linear_thermal_transmittance'),
    { commitOnChange: false, formatOnBlur: 'preserve' },
  );
  const linearThermalTransmittanceInputSetValueRef = useRef(linearThermalTransmittanceInput.syncValue);
  useEffect(() => {
    linearThermalTransmittanceInputSetValueRef.current = linearThermalTransmittanceInput.syncValue;
  }, [linearThermalTransmittanceInput.syncValue]);

  const junctionPsiDefaultsPath = useGeometryStore((s) => s.junctionPsiDefaultsPath);
  const junctionPsiDefaultsMap = useGeometryStore((s) => s.junctionPsiDefaultsMap);
  const junctionPsiDefaultsLoading = useGeometryStore((s) => s.junctionPsiDefaultsLoading);
  const junctionPsiSourceLabel = useGeometryStore((s) => junctionPsiSource(s).label);

  // TBL's transmittance-sync share of the old combined canvas-sync effect. The
  // length/Z0/Z1 lines moved verbatim into useServiceLineFormState
  // (elementForms/serviceLine.tsx); this is what's left behind. Same dep shape and
  // ref idiom as that hook's own effect.
  useEffect(() => {
    void selectedElementV;
    if (selection?.type !== 'element' && selection?.type !== 'global') return;
    const el = getElementById(selection.id);
    if (!el || !isServiceLineElementType(el.type)) return;
    if (el.type === 'ThermalBridgeLinear') {
      linearThermalTransmittanceInputSetValueRef.current(shownPsi(el) ?? 0);
    }
  }, [selection?.type, selection?.id, selectedElementV, getElementById]);

  return {
    linearThermalTransmittanceInput,
    serviceLine: ctx.serviceLine,
    junctionPsiDefaultsPath,
    junctionPsiDefaultsMap,
    junctionPsiDefaultsLoading,
    junctionPsiSourceLabel,
  };
}

export const thermalBridgeLinearFormModule: ElementFormModule<ThermalBridgeLinearFormState> = {
  type: 'ThermalBridgeLinear',
  useFormState,

  hydrate(state, element) {
    if (element.type !== 'ThermalBridgeLinear') return;
    hydrateServiceLineFromElement(state.serviceLine, element);
    state.linearThermalTransmittanceInput.setValue(shownPsi(element) ?? '');
  },

  reset(state) {
    state.linearThermalTransmittanceInput.setValue('');
    resetServiceLine(state.serviceLine);
  },

  renderPanel(state, ctx) {
    const {
      linearThermalTransmittanceInput,
      serviceLine,
      junctionPsiDefaultsPath,
      junctionPsiDefaultsMap,
      junctionPsiDefaultsLoading,
      junctionPsiSourceLabel,
    } = state;
    const {
      elementType,
      fieldUnit,
      renderFieldLabel,
      selection,
      getElementById,
      updateElement,
      elementsById,
      thermalBridgeJunction,
    } = ctx;
    const { DetailedJunctionControl, onHostReadinessAction } = thermalBridgeJunction;

    const getCurrentElementData = (): Element | Record<string, never> => {
      if (selection && (selection.type === 'element' || selection.type === 'global')) {
        const element = getElementById(selection.id);
        return element || {};
      }
      return {};
    };

    const element = getCurrentElementData() as Element;
    const rawJunctionType = element?.extra_json?.junction_type;
    const junctionType = typeof rawJunctionType === 'string' ? rawJunctionType : undefined;
    const currentPsi = linearThermalTransmittanceInput.value;
    const isCalculated = element.type === 'ThermalBridgeLinear' && solveOfCalculatedPsi(element) !== null;
    // An out-of-date one can hold the ψ of the whole junction: the release of 22 December 2026 wrote it to each home.
    const isThisHomesShare = isCalculated && !hasOutdatedCalculatedPsi(element);
    // The field shows a calculated ψ rounded: compare what the element holds.
    const currentPsiNumber = isCalculated ? element.linear_thermal_transmittance! : currentPsi === '' || currentPsi == null ? NaN : Number(currentPsi);

    const defaultTablePsi = junctionType ? baseLinearPsiForJunction(junctionType, null) : undefined;
    const workspacePsi =
      junctionType &&
      currentPsi !== '' &&
      currentPsi !== undefined &&
      currentPsi !== null &&
      (junctionPsiDefaultsPath || '').trim() !== '' &&
      !junctionPsiDefaultsLoading
        ? baseLinearPsiForJunction(junctionType, junctionPsiDefaultsMap)
        : undefined;
    const pApportionedPsi =
      element.type === 'ThermalBridgeLinear' &&
      junctionType &&
      currentPsi !== '' &&
      currentPsi !== undefined &&
      currentPsi !== null &&
      !junctionPsiDefaultsLoading
        ? getPApportionedLinearPsiForEditor(
            junctionType,
            junctionPsiDefaultsMap,
            elementsById,
            (element as { extra_json?: unknown }).extra_json,
          )
        : undefined;

    const applyPsi = (psi: number) => {
      linearThermalTransmittanceInput.setValue(psi);
      /**
       * Re-read the element **at apply time**, not as this render captured it. `element`
       * above is a render snapshot, and spreading it re-sends that whole snapshot —
       * including `extra_json` — so any write landed since the render is silently
       * reverted. The detailed-junction solver adopts ψ and writes its
       * `thermal_bridge_solver` provenance while this panel is on screen, and a ψ
       * shortcut clicked afterwards would have thrown that provenance away. Same
       * apply-time-read rule as `applyThermalBridgeUpdate` in the junction contribution.
       */
      const current = selection ? getElementById(selection.id) : undefined;
      if (current && current.type === 'ThermalBridgeLinear' && selection) {
        updateElement(selection.id, {
          ...current,
          linear_thermal_transmittance: psi,
        } as Partial<Element>);
      }
    };

    // The Table 3.7 value is the field's source, in its label row; the file's and the half-party values stay as chips under it.
    // A calculated ψ has its own source there, and the Table 3.7 chip goes under the field with the others.
    const tableChip = defaultTablePsi === undefined || currentPsiNumber === defaultTablePsi ? null : (
      <ResetFieldButton
        align="note"
        onClick={() => applyPsi(defaultTablePsi)}
        hint={`Table 3.7 default for ${junctionType}`}
        ariaLabel={`Linear thermal transmittance: use default, ${formatPsiButtonLabel(defaultTablePsi)}`}
        label={`Use default: ${formatPsiButtonLabel(defaultTablePsi)}`}
      />
    );
    const psiTag = isCalculated ? <SourceNote>from the junction calculation</SourceNote>
      : tableChip ?? (defaultTablePsi === undefined ? undefined : <SourceNote>default · Table 3.7</SourceNote>);

    return (
      <>
        {ctx.junctionType}
        {renderFieldLabel(ctx.fieldId('linear_thermal_transmittance'), PSI_LABEL, elementType, undefined, psiTag)}
        <div className="element-input" ref={ctx.registerBaseFieldRefs('linear_thermal_transmittance')} style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: '6px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px' }}>
            <div style={{ flex: '1 1 120px' }}>
              <StandardInput
                id={ctx.fieldId('linear_thermal_transmittance')}
                {...numericInputProps(linearThermalTransmittanceInput)}
                unit={fieldUnit('linear_thermal_transmittance')}
                variant="ghost"
                size="md"
              />
            </div>
            {DetailedJunctionControl && selection ? (
              <DetailedJunctionControl
                elementId={selection.id}
                onAdoptPsi={(psiWPerMK) => {
                  linearThermalTransmittanceInput.setValue(formatPsiButtonLabel(psiWPerMK));
                }}
                onHostReadinessAction={onHostReadinessAction}
              />
            ) : null}
          </div>
          {(() => {
                const tableShortcuts =
                  junctionType &&
                  currentPsi !== '' &&
                  currentPsi !== undefined &&
                  currentPsi !== null &&
                  (workspacePsi !== undefined || pApportionedPsi !== undefined) ? (
                    <>
                      {workspacePsi !== undefined &&
                        (junctionPsiDefaultsPath || '').trim() !== '' &&
                        !junctionPsiDefaultsLoading &&
                        Math.abs(currentPsiNumber - workspacePsi) > 1e-9 &&
                        // The file's value for this junction is Table 3.7's: the default button gives it.
                        (defaultTablePsi === undefined || Math.abs(workspacePsi - defaultTablePsi) > 1e-9) && (
                          <ResetFieldButton
                            align="note"
                            onClick={() => applyPsi(workspacePsi)}
                            hint={`${junctionPsiSourceLabel} value for ${junctionType}`}
                            ariaLabel={`Linear thermal transmittance: use ${junctionPsiSourceLabel}, ${formatPsiButtonLabel(workspacePsi)}`}
                            label={`Use ${junctionPsiSourceLabel}: ${formatPsiButtonLabel(workspacePsi)}`}
                          />
                        )}
                      {pApportionedPsi !== undefined &&
                        !isThisHomesShare &&
                        Math.abs(currentPsiNumber - pApportionedPsi) > 1e-9 && (
                          <ResetFieldButton
                            align="note"
                            onClick={() => applyPsi(pApportionedPsi)}
                            hint="The default value divided by the number of homes that share this junction, from the linked line"
                            ariaLabel={`Linear thermal transmittance: divide by the number of homes, ${formatPsiButtonLabel(pApportionedPsi)}`}
                            label={`Divide by the number of homes: ${formatPsiButtonLabel(pApportionedPsi)}`}
                          />
                        )}
                    </>
                  ) : null;

                return (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      flexWrap: 'wrap',
                      fontSize: '12px',
                      marginTop: 4,
                    }}
                  >
                    {isCalculated ? tableChip : null}
                    {tableShortcuts}
                  </div>
                );
              })()}
        </div>
        {renderServiceLineCoreFields(serviceLine, ctx, {
          lengthLabel: (mode) =>
            mode === 'vertical'
              ? 'Vertical length (m):'
              : mode === 'slope'
                ? 'Actual slope length (m):'
                : 'Plan length (m):',
          lengthReadOnlyWhenVertical: false,
          zRefKeys: ['tb_z0', 'tb_z1'],
          showActualLengthWhenSlope: false,
        })}
      </>
    );
  },
};
