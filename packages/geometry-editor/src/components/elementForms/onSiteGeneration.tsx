// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// OnSiteGeneration form family, moved verbatim from ElementCreator's five
// inline structures, plus its OnSiteGeneration-only helpers
// (resetOnSiteDimensions / switchOnSiteOrientation / commitOnSiteDimensionField /
// commitOnSiteOrientation / commitOnSitePitchOverride /
// commitOnSiteBaseHeightOverride / resetOnSiteOrientationToHost). The legacy
// element and global hydrate branches were byte-identical (differing only in
// a comment), so one hydrate covers both. Legacy resetFormFields never reset
// this family's state; preserved as-is.
//
// Cross-references: two orchestrator functions outside the five structures
// write into this family's inputs directly — syncFloorMoveHeightInputs
// (floor-move base-height sync, shared across several families) and
// applyElementPreset (element-preset loader, shared across all element
// types). Both now write through onSiteGenerationFormState.<field>.setValue(...)
// instead of a local closure variable.
//
// The legacy commit* helpers were `useCallback`s that read the latest
// commitExistingElementDraft through a ref (commitExistingElementDraftRef) so
// their identity could stay stable without listing it as a dependency. This
// module defines them as plain functions instead (matching the Lighting
// module's precedent of calling ctx.commitExistingElementDraft directly) —
// behaviourally equivalent, since ctx is rebuilt fresh every render already
// and nothing else depends on these functions' identity.

import { resolveFieldLabelContent } from '../../lib/schemaDescriptionOverrides';
import { useEffect, useEffectEvent } from 'react';
import type { ReactNode } from 'react';
import type { Element } from '../../geometry/types';
import { roundToTwoDecimals, pitchFacing } from '../../geometry/constants';
import { applyCompassOrientationToSlopedPolygonCoords } from '../../lib/openingSegmentOutward';
import {
  readPvFootprintFlags,
  rebuildPvRectangleFromBottomEdgeDimensions,
  DEFAULT_PV_FOOTPRINT_M,
} from '../../lib/pvPanelFootprint';
import { FieldValidationIndicator } from '../ValidationIndicator';
import { StandardInput } from '../StandardInput';
import { DerivedSource, FieldLabelRow, FieldLabelWords, SourceNote } from '../FieldSource';
import { StandardDropdown } from '../StandardDropdown';
import { dereferenceSchemaNodeInRoot } from '../../lib/subschemaCache';
import { readRecord } from '../../lib/jsonTypes';
import { inverterChoice, SHARED_INVERTER, SHARED_PREFIX, sharedInverterOptions, withInverterChoice } from '../../lib/pvInverter';
import { offSources, PV_SHADING_OFF } from '../../lib/pvCloseShading';
import { rowDerivedDefaults } from '../../lib/systemSchemaFlatten';
import { encodePointerToken } from '../../lib/schemaRefResolver';
import {
  numericInputProps,
  useDecimalInput,
  type NumericDraftInputBinding,
} from './formPrimitives';
import type { ElementFormModule, ElementFormMore, ElementFormRenderCtx, ElementFormStateCtx } from './types';
import { compassPoint } from '../../lib/parentOrientation';
import { useKeyedState } from '../../hooks/useKeyedState';

/** The array's extra_json with the walls of one close shading item turned off or on; the key goes when none is off. */
export function withPvShadingOff(extra: Record<string, unknown>, walls: string[], off: boolean): Record<string, unknown> {
  const others = offSources(extra).filter((name) => !walls.includes(name));
  const next = off ? [...others, ...walls] : others;
  return { ...extra, [PV_SHADING_OFF]: next.length ? next : undefined };
}

const PV_SHADING_KIND = { sidefinleft: 'left side', sidefinright: 'right side', obstacle: 'in front' } as const;
const lessSun = (shaded: number) => `${shaded < 0.005 ? 'under 1' : Math.round(shaded * 100)}% less sun`;

export interface OnSiteGenerationFormState {
  peakPowerInput: ReturnType<typeof useDecimalInput>;
  onSitePitchInput: ReturnType<typeof useDecimalInput>;
  onSiteOrientationInput: NumericDraftInputBinding;
  onSiteBaseHeightInput: ReturnType<typeof useDecimalInput>;
  onSiteWidthInput: ReturnType<typeof useDecimalInput>;
  onSiteHeightInput: ReturnType<typeof useDecimalInput>;
  /** Passed through from ElementFormStateCtx so hydrate (which the module
   * contract calls with no ctx) can still compute orientation the same way
   * the orchestrator's shared getCurrentOrientation does. */
  getCurrentOrientation: (element: Element) => number | undefined;
  /** The panel's ventilation strategies, from the target schema (empty when the schema has none). */
  ventilationStrategies: string[];
  /** An existing building's roof-given pitch or orientation the user opened to edit. */
  hostFieldEditing: 'pitch' | 'orientation360' | null;
  setHostFieldEditing: (value: 'pitch' | 'orientation360' | null) => void;
}

/** The existing-building PV mounting types (schema `PhotovoltaicMountingType`). */
const PV_MOUNTING_TYPES = [
  { value: 'rail-mounted', label: 'Rail-mounted' },
  { value: 'integrated', label: 'Integrated into the roof' },
  { value: 'ground-mounted', label: 'Ground-mounted' },
];

/** HEM:EPC's inverter: its type and whether it is inside, one choice; blank takes the defaults. */
const PV_INVERTERS = [
  { value: 'string_inverter|inside', label: 'String, inside' },
  { value: 'string_inverter|outside', label: 'String, outside' },
  { value: 'optimised_inverter|inside', label: 'Optimised, inside' },
  { value: 'optimised_inverter|outside', label: 'Optimised, outside' },
];

/** The PV's data with its own inverter again: a new build then states its inverter fields. */
function withoutSharedInverter(extra: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(extra).filter(([key]) => key !== SHARED_INVERTER));
}

const VENTILATION_STRATEGY_LABELS: Record<string, string> = {
  unventilated: 'Unventilated',
  moderately_ventilated: 'Moderately ventilated',
  strongly_or_forced_ventilated: 'Strongly or forced ventilated',
  rear_surface_free: 'Rear surface free',
};

function panelVentilationStrategies(ctx: ElementFormStateCtx): string[] {
  if (ctx.schemaPort.availability !== 'available') return [];
  const root = ctx.schemaPort.getRootSchema(ctx.schemaMode);
  const panel = Object.values(readRecord(readRecord(root).$defs)).map(readRecord).find((def) => 'ventilation_strategy' in readRecord(def.properties));
  const strategy = readRecord(dereferenceSchemaNodeInRoot(readRecord(readRecord(panel?.properties).ventilation_strategy), root));
  return Array.isArray(strategy.enum) ? strategy.enum.filter((value): value is string => typeof value === 'string') : [];
}

function useFormState(ctx: ElementFormStateCtx): OnSiteGenerationFormState {
  const peakPowerInput = useDecimalInput('', ctx.commitElementNumericField('peak_power'), { commitOnChange: true });

  const commitOnSitePitchOverride = (value: number | '') => {
    ctx.commitExistingElementDraft({
      pitch: value,
      _pitchUserOverride: true,
    } as Partial<Element>);
  };
  const onSitePitchInput = useDecimalInput('', commitOnSitePitchOverride, { commitOnChange: true });

  /** Sloped PV/roof: typing orientation rotates the polygon in plan (like walls). Flat or degenerate: store only. */
  const commitOnSiteOrientation = (value: number | '') => {
    if (!ctx.selection?.id || (ctx.selection.type !== 'element' && ctx.selection.type !== 'global')) {
      ctx.commitExistingElementDraft({ orientation360: value } as Partial<Element>);
      return;
    }
    if (value === '') {
      ctx.commitExistingElementDraft({ orientation360: '' } as Partial<Element>);
      return;
    }
    const el = ctx.getElementById(ctx.selection.id);
    if (!el || el.type !== 'OnSiteGeneration') {
      ctx.commitExistingElementDraft({ orientation360: value } as Partial<Element>);
      return;
    }
    // The field shows the bearing to 2 decimals: the shown value, committed again, must not turn the panel to it.
    const shown = ctx.getCurrentOrientation(el);
    if (shown !== undefined && roundToTwoDecimals(shown) === roundToTwoDecimals(value)) return;
    const pitch = (el as { pitch?: number }).pitch ?? 0;
    const coords = el.coordinates || [];
    // Manual orientation edits on a hosted panel must mark the field as overridden so the
    // store hook does not re-derive from the host on the coordinate-rotation that follows.
    if (pitch > 0 && pitchFacing(pitch) === 'up' && coords.length >= 3) {
      const globalOffset = ctx.getGlobalOrientationOffset();
      const next = applyCompassOrientationToSlopedPolygonCoords(
        coords as Array<{ x: number; y: number; z: number }>,
        value,
        globalOffset,
      );
      if (next) {
        ctx.updateElement(ctx.selection.id, {
          coordinates: next,
          _orientationUserOverride: true,
        } as Partial<Element>);
        return;
      }
    }
    ctx.commitExistingElementDraft({
      orientation360: value,
      _orientationUserOverride: true,
    } as Partial<Element>);
  };
  const onSiteOrientationInput = useDecimalInput('', commitOnSiteOrientation, { commitOnChange: true, formatOnBlur: 'number' });

  const commitOnSiteBaseHeightOverride = (value: number | '') => {
    ctx.commitExistingElementDraft({
      base_height: value,
      _baseHeightUserOverride: true,
    } as Partial<Element>);
  };
  const onSiteBaseHeightInput = useDecimalInput('', commitOnSiteBaseHeightOverride, { commitOnChange: true });

  const commitOnSiteDimensionField = (field: 'width' | 'height') => (value: number | '') => {
    if (!ctx.selection?.id || (ctx.selection.type !== 'element' && ctx.selection.type !== 'global')) {
      return;
    }
    const el = ctx.getElementById(ctx.selection.id);
    if (!el || el.type !== 'OnSiteGeneration') {
      ctx.updateElement(ctx.selection.id, { [field]: value } as Partial<Element>);
      return;
    }

    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      ctx.updateElement(ctx.selection.id, { [field]: value } as Partial<Element>);
      return;
    }

    const nextWidth =
      field === 'width'
        ? value
        : typeof onSiteWidthInput.value === 'number' && onSiteWidthInput.value > 0
          ? onSiteWidthInput.value
          : typeof el.width === 'number' && el.width > 0
            ? el.width
            : DEFAULT_PV_FOOTPRINT_M.width;
    const nextHeight =
      field === 'height'
        ? value
        : typeof onSiteHeightInput.value === 'number' && onSiteHeightInput.value > 0
          ? onSiteHeightInput.value
          : typeof el.height === 'number' && el.height > 0
            ? el.height
            : DEFAULT_PV_FOOTPRINT_M.height;
    if (!el.coordinates || el.coordinates.length < 2) {
      ctx.updateElement(ctx.selection.id, {
        width: roundToTwoDecimals(nextWidth),
        height: roundToTwoDecimals(nextHeight),
      } as Partial<Element>);
      return;
    }

    const A = el.coordinates[0];
    const B = el.coordinates[1];
    if (Math.hypot(B.x - A.x, B.y - A.y) < 1e-4) {
      ctx.updateElement(ctx.selection.id, {
        width: roundToTwoDecimals(nextWidth),
        height: roundToTwoDecimals(nextHeight),
      } as Partial<Element>);
      return;
    }

    const roundedWidth = roundToTwoDecimals(nextWidth);
    const roundedHeight = roundToTwoDecimals(nextHeight);
    const flags = readPvFootprintFlags(el.extra_json);
    const coordinates = rebuildPvRectangleFromBottomEdgeDimensions(
      A,
      B,
      roundedWidth,
      roundedHeight,
      flags.flipUpslope,
      typeof el.pitch === 'number' ? el.pitch : undefined,
    );
    const nextExtra =
      el.extra_json && typeof el.extra_json === 'object' ? { ...el.extra_json } : {};
    nextExtra._pv_bottom_is_long = roundedWidth >= roundedHeight;

    ctx.updateElement(ctx.selection.id, {
      coordinates,
      width: roundedWidth,
      height: roundedHeight,
      extra_json: nextExtra,
    } as Partial<Element>);
  };

  const onSiteWidthInput = useDecimalInput('', commitOnSiteDimensionField('width'), { commitOnChange: true });
  const onSiteHeightInput = useDecimalInput('', commitOnSiteDimensionField('height'), { commitOnChange: true });

  // Wall line + OnSiteGeneration: keep orientation fields in sync when coordinates change on canvas (selectedElementV bumps).
  // For OnSiteGeneration we also re-sync pitch and base_height because the store hook may patch
  // them when the panel moves to a different position on the host roof; without this the input
  // value stays stale and the Reset button keeps reappearing on every drag.
  const syncOnSiteInputsFromStore = useEffectEvent(() => {
    if (!ctx.selection?.id || (ctx.selection.type !== 'element' && ctx.selection.type !== 'global')) return;
    const el = ctx.getElementById(ctx.selection.id);
    if (!el) return;
    if (el.type === 'OnSiteGeneration') {
      const current = ctx.getCurrentOrientation(el);
      const o = current === undefined ? '' : roundToTwoDecimals(current);
      onSiteOrientationInput.syncValue(o);
      const p = (el as { pitch?: number }).pitch;
      if (typeof p === 'number' && Number.isFinite(p)) {
        onSitePitchInput.syncValue(p);
      }
      const bh = (el as { base_height?: number }).base_height;
      if (typeof bh === 'number' && Number.isFinite(bh)) {
        onSiteBaseHeightInput.syncValue(roundToTwoDecimals(bh));
      }
      const w = (el as { width?: number }).width;
      if (typeof w === 'number' && Number.isFinite(w)) {
        onSiteWidthInput.syncValue(roundToTwoDecimals(w));
      }
      const h = (el as { height?: number }).height;
      if (typeof h === 'number' && Number.isFinite(h)) {
        onSiteHeightInput.syncValue(roundToTwoDecimals(h));
      }
    }
  });
  useEffect(() => {
    syncOnSiteInputsFromStore();
  }, [ctx.selection?.id, ctx.selection?.type, ctx.selectedElementV]);

  const [hostFieldEditing, setHostFieldEditing] = useKeyedState<'pitch' | 'orientation360' | null>(ctx.selection?.id ?? '', null);

  return {
    hostFieldEditing,
    setHostFieldEditing,
    peakPowerInput,
    onSitePitchInput,
    onSiteOrientationInput,
    onSiteBaseHeightInput,
    onSiteWidthInput,
    onSiteHeightInput,
    getCurrentOrientation: ctx.getCurrentOrientation,
    ventilationStrategies: panelVentilationStrategies(ctx),
  };
}

/** The PV panel's fields, and on an existing building those that sit under "More". */
function pvView(state: OnSiteGenerationFormState, ctx: ElementFormRenderCtx): { main: ReactNode; more: ElementFormMore | null } {
    const { peakPowerInput, onSitePitchInput, onSiteOrientationInput, onSiteBaseHeightInput, onSiteWidthInput, onSiteHeightInput } = state;
    const {
      elementType,
      fieldUnit,
      fieldId,
      renderFieldLabel,
      renderFieldLabelWithComparisonIndicator,
      registerBaseFieldRefs,
      registerBaseFieldRef,
      getFieldValidationIssue,
      globalComparisonFieldIndicators,
      commitExistingElementDraft,
      selection,
      getElementById,
      updateElement,
      getGlobalOrientationOffset,
      onSiteHostDerivation,
      selectedPvDimensionNotes,
      setSelection,
      hemDatabaseProducts,
      existingBuilding,
    } = ctx;

    const pvElement = selection?.id ? getElementById(selection.id) : undefined;
    const ventilationStrategy = readRecord(pvElement?.extra_json).ventilation_strategy;
    // An existing building's PV takes its simpler form: mounting type and panel count, with the
    // peak power and inverter defaulted unless stated; the mounting type gives the ventilation.
    const existingPv = hemDatabaseProducts && existingBuilding;
    const pvExtra = readRecord(pvElement?.extra_json);
    const panelCount = typeof pvExtra.panel_count === 'number' ? pvExtra.panel_count : undefined;
    const patchPvExtra = (key: string, value: unknown) => {
      if (pvElement) updateElement(pvElement.id, { extra_json: { ...readRecord(pvElement.extra_json), [key]: value } } as Partial<Element>);
    };
    // Shared PV (HEM:EPC): the whole array is entered, and this dwelling's share of its output
    // scales its peak power in the converter. Blank is the whole array, the default.
    // Every element, for "Same inverter as …" (`sharedInverterOptions` keeps the other PV arrays).
    const pvArrays = ctx.elementIds.flatMap((id) => (ctx.elementsById[id] ? [ctx.elementsById[id]!] : []));
    const sharedChoices = pvElement ? sharedInverterOptions(pvElement.name, pvArrays, pvExtra[SHARED_INVERTER]) : [];
    // The arrays on this array's inverter: its inverter fields are theirs too.
    const onThisInverter = pvElement ? pvArrays.flatMap((array) => (readRecord(array.extra_json)[SHARED_INVERTER] === pvElement.name ? [array.name] : [])) : [];
    const sharedInverterNote = onThisInverter.length ? <div className="field-source-note">Also the inverter of {onThisInverter.join(', ')}</div> : null;
    const dwellingShare = pvExtra.dwelling_share;
    // The close shading the drawn walls give the array (`pv_shading.rs`), each with Turn off. An existing building on
    // HEM:EPC sends none (method note epc-pv-shading): its form (`existingPv`) lists none.
    const shadingItems = pvElement ? ctx.pvShading(pvElement.id) : [];
    const off = offSources(pvExtra);
    const closeShading = pvElement && shadingItems.length ? (
      <>
        <div className="element-label"><FieldLabelRow label="Close shading" labelExtra={<SourceNote>from the drawing</SourceNote>} /></div>
        {/* `pv_shading.rs` derive keeps the item that keeps off the most sun of each kind, and the turned-off ones. */}
        <div className="element-editor-note">The walls that shade the panel most</div>
        {shadingItems.map(({ item, walls }) => {
          const isOff = walls.every((name) => off.includes(name));
          const label = walls.join(' and ');
          // A drawing changed since the check: the figures are for the older drawing, so only the walls show.
          const figure = ctx.pvShadingStale ? [] : [lessSun(item.shaded)];
          const words = [...figure, ...(isOff ? ['off'] : [])].join(', ');
          return (
            <div key={item.source + item.shading.type} className="element-editor-note" data-pv-shading-item>
              {label}, {PV_SHADING_KIND[item.shading.type]}{words ? `: ${words}` : ''}{' '}
              <button type="button" className="field-source-note__link" aria-label={`${isOff ? 'Turn on' : 'Turn off'} ${label}`} onClick={() => updateElement(pvElement.id, { extra_json: withPvShadingOff(pvExtra, walls, !isOff) } as Partial<Element>)}>
                {isOff ? 'Turn on' : 'Turn off'}
              </button>
            </div>
          );
        })}
      </>
    ) : null;
    // A blank peak power, as the converter derives it from the drawn array (`epc_mappings.rs`).
    const newBuildPeakDefault = pvElement
      ? rowDerivedDefaults(ctx.derivedDefaults, `/OnSiteGeneration/${encodePointerToken(pvElement.name)}`)?.peak_power as number | undefined
      : undefined;
    // Its message is the element check's (`E_EPC_PV_SHARE`), under the field (FieldIssueMessages).
    const shareField = hemDatabaseProducts && pvElement ? (
      <div ref={registerBaseFieldRefs('dwelling_share')}>
      <StandardInput
        type="number"
        label="Share for this dwelling"
        aria-label="Share for this dwelling"
        labelExtra={dwellingShare === undefined ? <SourceNote>default</SourceNote> : undefined}
        unit="%"
        value={dwellingShare === undefined ? '' : String(dwellingShare)}
        placeholder="100"
        // Kept as typed: a share outside 0 to 100 is an error on the field, not dropped.
        onChange={(e) => patchPvExtra('dwelling_share', e.target.value.trim() === '' ? undefined : Number(e.target.value))}
        variant="ghost"
        size="md"
      />
      </div>
    ) : null;

    /** Rebuild plan footprint from the bottom edge using current width/height fields */
    const resetOnSiteDimensions = () => {
      if (!selection?.id || (selection.type !== 'element' && selection.type !== 'global')) return;
      const el = getElementById(selection.id);
      if (!el || el.type !== 'OnSiteGeneration' || !el.coordinates || el.coordinates.length < 2) return;
      const A = el.coordinates[0];
      const B = el.coordinates[1];
      if (Math.hypot(B.x - A.x, B.y - A.y) < 1e-4) return;

      const rawW =
        typeof onSiteWidthInput.value === 'number' && onSiteWidthInput.value > 0
          ? onSiteWidthInput.value
          : typeof el.width === 'number' && el.width > 0
            ? el.width
            : DEFAULT_PV_FOOTPRINT_M.width;
      const rawH =
        typeof onSiteHeightInput.value === 'number' && onSiteHeightInput.value > 0
          ? onSiteHeightInput.value
          : typeof el.height === 'number' && el.height > 0
            ? el.height
            : DEFAULT_PV_FOOTPRINT_M.height;

      const flags = readPvFootprintFlags(el.extra_json);
      const roundedWidth = roundToTwoDecimals(rawW);
      const roundedHeight = roundToTwoDecimals(rawH);
      const coords = rebuildPvRectangleFromBottomEdgeDimensions(
        A,
        B,
        roundedWidth,
        roundedHeight,
        flags.flipUpslope,
        typeof el.pitch === 'number' ? el.pitch : undefined,
      );
      const nextExtra =
        el.extra_json && typeof el.extra_json === 'object' ? { ...el.extra_json } : {};
      nextExtra._pv_bottom_is_long = roundedWidth >= roundedHeight;
      updateElement(selection.id, {
        coordinates: coords,
        width: roundedWidth,
        height: roundedHeight,
        extra_json: nextExtra,
      });
    };

    /** Swap width ↔ height and flip which module side runs along the bottom edge */
    const switchOnSiteOrientation = () => {
      if (!selection?.id || (selection.type !== 'element' && selection.type !== 'global')) return;
      const el = getElementById(selection.id);
      if (!el || el.type !== 'OnSiteGeneration' || !el.coordinates || el.coordinates.length < 2) return;
      const A = el.coordinates[0];
      const B = el.coordinates[1];
      if (Math.hypot(B.x - A.x, B.y - A.y) < 1e-4) return;

      const rawW =
        typeof onSiteWidthInput.value === 'number' && onSiteWidthInput.value > 0
          ? onSiteWidthInput.value
          : typeof el.width === 'number' && el.width > 0
            ? el.width
            : DEFAULT_PV_FOOTPRINT_M.width;
      const rawH =
        typeof onSiteHeightInput.value === 'number' && onSiteHeightInput.value > 0
          ? onSiteHeightInput.value
          : typeof el.height === 'number' && el.height > 0
            ? el.height
            : DEFAULT_PV_FOOTPRINT_M.height;

      const newW = rawH;
      const newH = rawW;
      const flags = readPvFootprintFlags(el.extra_json);
      const roundedWidth = roundToTwoDecimals(newW);
      const roundedHeight = roundToTwoDecimals(newH);
      const coords = rebuildPvRectangleFromBottomEdgeDimensions(
        A,
        B,
        roundedWidth,
        roundedHeight,
        flags.flipUpslope,
        typeof el.pitch === 'number' ? el.pitch : undefined,
      );

      onSiteWidthInput.setValue(roundedWidth);
      onSiteHeightInput.setValue(roundedHeight);

      const baseExtra =
        el.extra_json && typeof el.extra_json === 'object' ? { ...el.extra_json } : {};
      baseExtra._pv_bottom_is_long = roundedWidth >= roundedHeight;

      updateElement(selection.id, {
        coordinates: coords,
        width: roundedWidth,
        height: roundedHeight,
        extra_json: baseExtra,
      });
    };

    const resetOnSiteOrientationToHost = (value: number) => {
      if (!selection?.id) return;
      const el = getElementById(selection.id);
      if (!el || el.type !== 'OnSiteGeneration') return;
      const pitch = (el as { pitch?: number }).pitch ?? 0;
      const coords = el.coordinates || [];
      if (pitch > 0 && pitchFacing(pitch) === 'up' && coords.length >= 3) {
        const globalOffset = getGlobalOrientationOffset();
        const next = applyCompassOrientationToSlopedPolygonCoords(
          coords as Array<{ x: number; y: number; z: number }>,
          value,
          globalOffset,
        );
        if (next) {
          updateElement(selection.id, {
            coordinates: next,
            _orientationUserOverride: false,
          } as Partial<Element>);
          return;
        }
      }
      commitExistingElementDraft({
        orientation360: value,
        _orientationUserOverride: false,
      } as Partial<Element>);
    };

    const hostName = onSiteHostDerivation?.hostName;
    const renderHostResetRow = (
      fieldKey: 'pitch' | 'orientation360' | 'base_height',
      unitSuffix: string,
      inputJsx: ReactNode,
      currentValue: number | '',
      onReset: (derived: number) => void,
    ) => {
      const derivedValue = onSiteHostDerivation?.derived[fieldKey];
      const hasHostValue = typeof derivedValue === 'number' && Number.isFinite(derivedValue);
      const epsilon = fieldKey === 'base_height' ? 0.01 : 0.5;
      const current = typeof currentValue === 'number' ? currentValue : null;
      const isDivergent =
        hasHostValue && current !== null && Math.abs(current - (derivedValue as number)) > epsilon;
      return (
        <div
          className="element-input"
          style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'stretch' }}
        >
          <div className={hasHostValue && !isDivergent ? 'field-value--source' : ''} style={{ display: 'flex', gap: '4px', alignItems: 'center', width: '100%' }}>
            {inputJsx}
          </div>
          {hasHostValue ? (
            <div>
              <DerivedSource
                derived={derivedValue}
                current={currentValue}
                tolerance={epsilon}
                info={<SourceNote>from {hostName ?? 'the roof'}</SourceNote>}
                useLabel={`Use ${hostName ? hostName.replace(/^[A-Z](?![A-Z])/, (c) => c.toLowerCase()) : 'the roof'}`}
                unit={unitSuffix.trim() || undefined}
                fieldLabel={fieldKey === 'base_height' ? 'Base height' : fieldKey === 'pitch' ? 'Pitch' : 'Orientation'}
                onUse={onReset}
              />
            </div>
          ) : null}
        </div>
      );
    };
    const pitchInput = (autoFocus = false) => (
      <>
        <StandardInput
          id={fieldId('pitch')}
          {...numericInputProps(onSitePitchInput)}
          autoFocus={autoFocus}
          unit={fieldUnit('pitch')}
          variant="ghost"
          size="md"
          className="flex-1"
        />
        <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('pitch', onSitePitchInput.value)} issue={getFieldValidationIssue('pitch', onSitePitchInput.value) || undefined} />
      </>
    );
    const usePitch = (derived: number) => {
      onSitePitchInput.setValue(derived);
      commitExistingElementDraft({
        pitch: derived,
        _pitchUserOverride: false,
      } as Partial<Element>);
    };
    const orientationInput = (autoFocus = false) => (
      <>
        <StandardInput
          id={fieldId('orientation360')}
          {...numericInputProps(onSiteOrientationInput)}
          autoFocus={autoFocus}
          unit={fieldUnit('orientation360')}
          variant="ghost"
          size="md"
          className="flex-1"
        />
        <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('orientation360', onSiteOrientationInput.value)} issue={getFieldValidationIssue('orientation360', onSiteOrientationInput.value) || undefined} />
      </>
    );
    const useOrientation = (derived: number) => {
      onSiteOrientationInput.setValue(roundToTwoDecimals(derived));
      resetOnSiteOrientationToHost(derived);
    };
    const baseHeightRows = (
      <>
        {renderFieldLabel(fieldId('base_height'), `${resolveFieldLabelContent('base_height')} (m):`, elementType, 'base_height')}
        <div ref={registerBaseFieldRefs('base_height')}>
          {renderHostResetRow(
            'base_height',
            ' m',
            <>
              <StandardInput
                id={fieldId('base_height')}
                {...numericInputProps(onSiteBaseHeightInput)}
                unit={fieldUnit('base_height')}
                variant="ghost"
                size="md"
                className="flex-1"
              />
              <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('base_height', onSiteBaseHeightInput.value)} issue={getFieldValidationIssue('base_height', onSiteBaseHeightInput.value) || undefined} />
            </>,
            onSiteBaseHeightInput.value,
            (derived) => {
              onSiteBaseHeightInput.setValue(roundToTwoDecimals(derived));
              commitExistingElementDraft({
                base_height: derived,
                _baseHeightUserOverride: false,
              } as Partial<Element>);
            },
          )}
        </div>
      </>
    );
    const footprintDisabled = (() => {
      if (!selection?.id) return true;
      const el = getElementById(selection.id);
      if (!el || el.type !== 'OnSiteGeneration' || !el.coordinates || el.coordinates.length < 2) return true;
      const [p0, p1] = el.coordinates;
      return Math.hypot(p1.x - p0.x, p1.y - p0.y) < 1e-4;
    })();
    const sizeRows = (
      <>
        {renderFieldLabel(fieldId('width'), 'Width (m):', elementType)}
        <div className="element-input" ref={registerBaseFieldRefs('width')}>
          <StandardInput
            id={fieldId('width')}
            {...numericInputProps(onSiteWidthInput)}
            unit={fieldUnit('width')}
            variant="ghost"
            size="md"
            className="flex-1"
          />
          <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('width', onSiteWidthInput.value)} issue={getFieldValidationIssue('width', onSiteWidthInput.value) || undefined} />
        </div>
        {selectedPvDimensionNotes?.width ? (
          <div className="field-source-note">
            {selectedPvDimensionNotes.width}
          </div>
        ) : null}
        {renderFieldLabel(fieldId('height'), 'Height (m):', elementType)}
        <div className="element-input" ref={registerBaseFieldRefs('height')}>
          <StandardInput
            id={fieldId('height')}
            {...numericInputProps(onSiteHeightInput)}
            unit={fieldUnit('height')}
            variant="ghost"
            size="md"
            className="flex-1"
          />
          <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('height', onSiteHeightInput.value)} issue={getFieldValidationIssue('height', onSiteHeightInput.value) || undefined} />
        </div>
        {selectedPvDimensionNotes?.height ? (
          <div className="field-source-note">
            {selectedPvDimensionNotes.height}
          </div>
        ) : null}
      </>
    );

    const footprintButtons = (
      <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <button type="button" className="btn editor-action-btn editor-action-btn--secondary" disabled={footprintDisabled} onClick={resetOnSiteDimensions}>
          Rebuild footprint
        </button>
        <button type="button" className="btn editor-action-btn editor-action-btn--secondary" disabled={footprintDisabled} onClick={switchOnSiteOrientation}>
          Switch orientation
        </button>
      </div>
    );

    if (existingPv && pvElement) {
      // A value the roof gives reads as text with its source; clicking it edits it. Off a roof, or
      // once it differs, it is an input (with "Use <roof>" while on one).
      const derived = onSiteHostDerivation?.derived;
      const followsHost = (key: 'pitch' | 'orientation360', value: number | '') =>
        typeof derived?.[key] === 'number' && typeof value === 'number' && Math.abs(value - derived[key]!) <= 0.5 && state.hostFieldEditing !== key;
      const hostLink = onSiteHostDerivation ? (
        <SourceNote link={onSiteHostDerivation.hostName} onGo={() => setSelection({ type: 'element', id: onSiteHostDerivation.hostId })}
          title={`Select ${onSiteHostDerivation.hostName}`} lightIds={[onSiteHostDerivation.hostId]}>from</SourceNote>
      ) : null;
      const hostField = (key: 'pitch' | 'orientation360', label: string, value: number | '', text: string, input: (autoFocus: boolean) => ReactNode, onUse: (derived: number) => void) => (
        <div ref={registerBaseFieldRefs(key)} style={{ minWidth: 0 }}>
          {/* The label names the input; the Edit button in its place says its own value and source. */}
          {followsHost(key, value) ? renderFieldLabel({ group: fieldId(key) }, label, elementType, key, hostLink) : renderFieldLabel(fieldId(key), label, elementType, key)}
          {followsHost(key, value)
            // As tall as an input, so a value beside one being edited sits on its line.
            ? <button type="button" className="field-source-note__link" style={{ textDecoration: 'none', fontSize: 'var(--font-size-sm, 13px)', color: 'var(--text-primary)', minHeight: 'var(--form-input-height)', display: 'flex', alignItems: 'center' }} aria-label={`${label} ${text}, from ${onSiteHostDerivation?.hostName ?? 'the roof'}. Edit`} onClick={() => state.setHostFieldEditing(key)}>{text}</button>
            : renderHostResetRow(key, '°', input(state.hostFieldEditing === key), value, (next) => { state.setHostFieldEditing(null); onUse(next); })}
        </div>
      );
      const inverter = inverterChoice(pvExtra);
      const orientation = onSiteOrientationInput.value;
      // Blank, the run sizes the array from the drawn area, or by its panel count.
      const peakPowerLabel = renderFieldLabel(fieldId('peak_power'), 'Peak power', elementType, 'peak_power', peakPowerInput.value !== '' ? undefined
        : <SourceNote>{panelCount === undefined ? 'from the drawing' : 'from the panel count'}</SourceNote>);
      const inverterLabel = renderFieldLabel(fieldId('inverter_shared_with'), 'Inverter', elementType, 'inverter_type');
      return {
        main: (
          <>
            <div data-message-row style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
              <div>
                {renderFieldLabel(fieldId('panel_count'), 'Panels', elementType, 'panel_count')}
                <div className="element-input">
                  {/* Blank, the drawn area gives the array size; a count replaces it (`hemie_systems.rs`). */}
                  <StandardInput
                    id={fieldId('panel_count')}
                    type="number"
                    value={panelCount === undefined ? '' : String(panelCount)}
                    placeholder="Not stated"
                    onChange={(e) => {
                      const count = Number.parseInt(e.target.value, 10);
                      patchPvExtra('panel_count', Number.isFinite(count) && count > 0 ? count : undefined);
                    }}
                    variant="ghost"
                    size="md"
                    className="flex-1"
                  />
                </div>
              </div>
              <div>
                {renderFieldLabel(fieldId('mounting_type'), 'Mounting', elementType, 'mounting_type')}
                <div className="element-input" ref={registerBaseFieldRefs('mounting_type')}>
                  <StandardDropdown
                    id={fieldId('mounting_type')}
                    value={typeof pvExtra.mounting_type === 'string' ? pvExtra.mounting_type : ''}
                    onChange={(value) => patchPvExtra('mounting_type', value || undefined)}
                    options={PV_MOUNTING_TYPES}
                    placeholder="Choose"
                    variant="ghost"
                    size="md"
                  />
                </div>
              </div>
            </div>
            <div data-message-row style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
              {hostField('pitch', 'Pitch', onSitePitchInput.value, typeof onSitePitchInput.value === 'number' ? `${Math.round(onSitePitchInput.value * 10) / 10}°` : '', pitchInput, usePitch)}
              {hostField('orientation360', 'Faces', orientation, typeof orientation === 'number' ? `${compassPoint(orientation)} · ${orientation}°` : '', orientationInput, useOrientation)}
            </div>
            {peakPowerLabel}
            <div className="element-input" ref={registerBaseFieldRef('peak_power')}>
              <StandardInput
                id={fieldId('peak_power')}
                {...numericInputProps(peakPowerInput)}
                placeholder="—"
                unit="kWp"
                variant="ghost"
                size="md"
                className="flex-1"
              />
              <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('peak_power', peakPowerInput.value)} issue={getFieldValidationIssue('peak_power', peakPowerInput.value) || undefined} />
            </div>
            {shareField}
            {sharedInverterNote}
            {inverterLabel}
            <div className="element-input" ref={registerBaseFieldRefs('inverter_shared_with')}>
              <StandardDropdown
                id={fieldId('inverter_shared_with')}
                value={inverter}
                onChange={(value) => updateElement(pvElement.id, { extra_json: withInverterChoice(pvExtra, value || '') } as Partial<Element>)}
                options={[...PV_INVERTERS, ...sharedChoices]}
                placeholder="String, inside"
                variant="ghost"
                size="md"
              />
            </div>
            <div className="field-source-note">{inverter
              ? <button type="button" className="field-source-note__link" onClick={() => updateElement(pvElement.id, { extra_json: withInverterChoice(pvExtra, '') } as Partial<Element>)}>Use default</button>
              : 'default'}</div>
          </>
        ),
        more: {
          // A stated panel count gives the array size: the conversion drops the width and height (their values stay).
          fields: <>{baseHeightRows}{panelCount === undefined && sizeRows}{footprintButtons}</>,
          labels: panelCount === undefined ? ['base height', 'width', 'height'] : ['base height'],
          keys: panelCount === undefined ? ['base_height', 'width', 'height'] : ['base_height'],
          // Open while the base height is the user's own rather than the roof's.
          stated: (pvElement as { _baseHeightUserOverride?: boolean })._baseHeightUserOverride === true,
        },
      };
    }

    return {
      main: (
        <>
          {renderFieldLabelWithComparisonIndicator(fieldId('peak_power'), 'Peak power (kWp):', elementType, globalComparisonFieldIndicators.peak_power, 'peak_power')}
          {newBuildPeakDefault !== undefined && peakPowerInput.value === '' ? <SourceNote>default</SourceNote> : null}
          <div className="element-input" ref={registerBaseFieldRef('peak_power')}>
            <StandardInput
              id={fieldId('peak_power')}
              {...numericInputProps(peakPowerInput)}
              placeholder={newBuildPeakDefault === undefined ? undefined : String(newBuildPeakDefault)}
              unit={fieldUnit('peak_power')}
              variant="ghost"
              size="md"
              className="flex-1"
            />
            <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('peak_power', peakPowerInput.value)} issue={getFieldValidationIssue('peak_power', peakPowerInput.value) || undefined} />
          </div>
          {renderFieldLabel(fieldId('pitch'), 'Pitch (degrees):', elementType, 'pitch')}
          <div ref={registerBaseFieldRefs('pitch')}>
            {renderHostResetRow('pitch', '°', pitchInput(), onSitePitchInput.value, usePitch)}
          </div>
          {renderFieldLabel(fieldId('orientation360'), 'Orientation (degrees):', elementType, 'orientation360')}
          <div ref={registerBaseFieldRefs('orientation360')}>
            {renderHostResetRow('orientation360', '°', orientationInput(), onSiteOrientationInput.value, useOrientation)}
          </div>
          {shareField}
            {sharedInverterNote}
          {hemDatabaseProducts && pvElement && sharedChoices.length > 0 ? (
            <>
              <div className="element-label"><FieldLabelWords htmlFor={fieldId('inverter_shared_with')}>Inverter</FieldLabelWords></div>
              <div className="element-input" ref={registerBaseFieldRefs('inverter_shared_with')}>
                <StandardDropdown
                  id={fieldId('inverter_shared_with')}
                  value={inverterChoice(pvExtra).startsWith(SHARED_PREFIX) ? inverterChoice(pvExtra) : ''}
                  onChange={(value) => updateElement(pvElement.id, { extra_json: value ? withInverterChoice(pvExtra, value) : withoutSharedInverter(pvExtra) } as Partial<Element>)}
                  options={[{ value: '', label: 'Its own' }, ...sharedChoices]}
                  variant="ghost"
                  size="md"
                />
              </div>
            </>
          ) : null}
          {baseHeightRows}
          {sizeRows}
          {/* A products target's PV root has no such field, and the panel needs one: it is stated here. */}
          {hemDatabaseProducts && state.ventilationStrategies.length > 0 && pvElement ? (
            <>
              <div className="element-label"><FieldLabelWords htmlFor={fieldId('ventilation_strategy')}>Panel ventilation</FieldLabelWords></div>
              <div className="element-input">
                <StandardDropdown
                  id={fieldId('ventilation_strategy')}
                  value={typeof ventilationStrategy === 'string' ? ventilationStrategy : ''}
                  onChange={(value) => updateElement(pvElement.id, { extra_json: { ...readRecord(pvElement.extra_json), ventilation_strategy: value || undefined } } as Partial<Element>)}
                  options={state.ventilationStrategies.map((value) => ({ value, label: VENTILATION_STRATEGY_LABELS[value] ?? value }))}
                  placeholder="Choose"
                  variant="ghost"
                  size="md"
                />
              </div>
            </>
          ) : null}
          {closeShading}
          {footprintButtons}
        </>
      ),
      more: null,
    };
}

export const onSiteGenerationFormModule: ElementFormModule<OnSiteGenerationFormState> = {
  type: 'OnSiteGeneration',
  useFormState,

  hydrate(state, element) {
    if (element.type !== 'OnSiteGeneration') return;
    // On-site solar (element/global selection — legacy branches were identical)
    const peakPower = 'peak_power' in element && typeof element.peak_power === 'number'
      ? roundToTwoDecimals(element.peak_power)
      : (element.peak_power ?? '');
    const pitch =
      'pitch' in element && typeof element.pitch === 'number'
        ? element.pitch
        : (element.pitch ?? '');
    const current = state.getCurrentOrientation(element);
    const orientation = current === undefined ? '' : roundToTwoDecimals(current);
    const baseHeight =
      'base_height' in element && typeof element.base_height === 'number'
        ? roundToTwoDecimals(element.base_height)
        : (element.base_height ?? '');
    const width =
      'width' in element && typeof element.width === 'number'
        ? roundToTwoDecimals(element.width)
        : (element.width ?? '');
    const height =
      'height' in element && typeof element.height === 'number'
        ? roundToTwoDecimals(element.height)
        : (element.height ?? '');

    state.peakPowerInput.setValue(peakPower);
    state.onSitePitchInput.setValue(pitch);
    state.onSiteOrientationInput.setValue(orientation);
    state.onSiteBaseHeightInput.setValue(baseHeight);
    state.onSiteWidthInput.setValue(width);
    state.onSiteHeightInput.setValue(height);
  },

  reset() {
    // Legacy resetFormFields never reset OnSiteGeneration state; preserved as-is.
  },

  renderPanel(state, ctx) {
    return pvView(state, ctx).main;
  },

  renderMore(state, ctx) {
    return pvView(state, ctx).more;
  },

  subtype() {
    return 'PhotovoltaicSystem';
  },
};
