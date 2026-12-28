// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The "adjacent-like" trio — BuildingElementPartyWall,
// BuildingElementAdjacentConditionedSpace, and
// BuildingElementAdjacentUnconditionedSpace_Simple — extracted from
// ElementCreator's five inline structures (slice-6 brief, STAGE 2).
//
// *** FIRST MULTI-KEY ElementFormModule IN THE CODEBASE ***
// Unlike every other extracted family, this ONE module is registered in
// ElementCreator's elementFormInstances under all THREE of the trio's
// elementFormInstances keys, bound to a SINGLE shared state instance (one
// `useFormState` call, one `bindElementFormModule` call, the resulting
// instance object assigned to all three keys — verified that
// `bindElementFormModule` tolerates this: it just closures over the given
// state, so re-registering the same instance under multiple keys is safe;
// there is no per-call side effect to duplicate). This is approved by the
// slice-6 brief (decision 4) precisely because the trio already shared one
// merged `case` in every one of ElementCreator's parallel dispatch
// structures — hydrate (`isAdjacentLikeElement` branch) and
// renderAttributePanel — so three separate modules would have meant three
// copies of identical code. `ElementFormModule.type` (set to
// 'BuildingElementPartyWall' below) is SELF-DOCUMENTATION ONLY — nothing
// reads it; it exists purely so a human skimming this file's exports can
// tell which type the module was originally modelled on. Dispatch is
// entirely driven by which `elementFormInstances` KEY the orchestrator calls
// through, not by this field.
//
// Moved verbatim from ElementCreator:
// - partyWallCavityResistanceInput / commitPartyWallCavityResistance and
//   adjacentViewerBaseHeightInput / commitAdjacentViewerBaseHeight (the two
//   trio-exclusive useDecimalInput declarations and their commit callbacks).
// - The isAdjacentLikeElement hydrate branch (element-selection hydrate
//   only — the GLOBAL-selection hydrate branch has no adjacent-like case at
//   all; adjacent-like elements are always zone-coordinate ('element')
//   selections, never 'global' objects, so there was nothing to find there.
//   Checked per the brief's item 3).
// - The merged renderAttributePanel case (party-wall lining/cavity UI,
//   the lining cavity types (now PARTY_WALL_LINING_CAVITY_TYPES in lib/assemblyMaterialFabric.ts), the Pitch/Surface-facing field
//   — now via wallPitchField.tsx's shared renderWallPitchField, this stage's
//   first (plain) caller — and the Base Height / viewer-elevation block).
// - PARTY_WALL_LINING_REQUIRED_CAVITY_TYPES itself (grep-verified zero
//   remaining callers in ElementCreator.tsx outside this case — deleted
//   there, moved here).
// - getElementSubtype: grepped ElementCreator's switch — no case for any of
//   the three adjacent-like types exists, so this module's optional
//   `subtype()` method is simply omitted (matching every other module that
//   has no legacy subtype).
//
// ADJACENT_LIKE_ELEMENT_TYPES / isAdjacentLikeElement: RESOLVED in slice-6
// STAGE 6 — this module used to duplicate its own small type-guard function
// rather than importing ElementCreator's copy (orchestrator<->module import
// cycle). Both now import from lib/elementArea.ts, a cycle-free shared home
// also used by ElementCreator.tsx, wallShared.tsx, and contextShading.tsx —
// see that file's own comment for the full writeup. ElementCreator.tsx still
// has its own remaining consumers outside the per-family dispatch (the
// width/height/area sync effect, the horizontal-pitch-healing effect, the
// sloped-dimension memos, MultiSelectPanel-adjacent validation), so the
// relocation is an import-source change there, not a deletion of those call
// sites.
//
// NOT moved (checked, deliberately left in ElementCreator.tsx):
// - The "heal invalid horizontal-polygon pitch" useLayoutEffect (normalizes
//   a polygon-shape adjacent-like element's pitch to 0/180 on load) and the
//   width/height/area canvas-sync effect: both are generic effects that run
//   unconditionally every render regardless of which family is currently
//   *displayed* (they inspect whatever element is currently *selected* via
//   `isAdjacentLikeElement`/type checks, independent of `elementType`), and
//   neither is named in the brief's item-3 inventory. Left in place —
//   zero-risk, since they don't reference anything this module now owns.
// - getAdjacentPartyWallUiToggleLabel (imported from ../../stores/
//   geometryStore) / VULCAN_UI_PARTY_ELEMENT_KEY /
//   isVulcanUiPartyFloorElement's OWN checkbox-toggle call site (imported
//   from ../../lib/assemblyMaterialFabric): that "Party floor" checkbox UI
//   lives OUTSIDE renderAttributePanel's per-family switch entirely — it's
//   in ElementCreator's own "Advanced Fields Section" JSX, generic across
//   Opaque/Ground/PartyWall/AdjacentUnconditioned/AdjacentConditioned (same
//   orchestrator-retained-wiring precedent as the "Edit Assembly" badge
//   documented in buildingElementGround.tsx's header). Untouched. This
//   module DOES still import isVulcanUiPartyFloorElement for its own,
//   different, in-scope use (the internal-surface-doubling area note);
//   VULCAN_UI_PARTY_ELEMENT_KEY itself is imported by wallShared.tsx's
//   commitTypedPitch (origin/main PR #31 port — see that file's header).
//
// Shared with the wall family via ctx.shared (same precedent as
// windowShading/contextShading/vents/BuildingElementGround): widthInput,
// heightInput, areaInput, parentElement/setParentElement, pitch/setPitch —
// captured into this module's own returned state during useFormState.
// orientation360/setOrientation360/applyOrientationToGeometry/
// baseHeightInput are NOT captured:
// grep-verified the adjacent-like renderPanel case never rendered an
// Orientation field, a ParentElementDropdown, or wallShared.baseHeightInput
// — it uses its own exclusive `_base_height`-backed
// adjacentViewerBaseHeightInput instead (see below). `parentElement` itself
// is written by hydrate (preserved verbatim, even though nothing in this
// module's own renderPanel reads it back — legacy
// behaviour, preserved as found).
//
// getCurrentElementExtraJson: ElementCreator's version reads a shared
// `getCurrentElementData()` closure that has two OTHER call sites outside
// the adjacent-like case (the orientation-field fallback and the advanced
// fields editor's `currentData` prop), so that helper itself stays put.
// grep-verified `getCurrentElementExtraJson` has exactly ONE caller (the
// adjacent-like case) — reimplemented here as a small ctx-driven local
// (renderPanel's `getCurrentElementExtraJson`), same computation, adapted to
// read via `ctx.selection`/`ctx.getElementById` instead of the orchestrator
// closure.
//
// syncFloorMoveHeightInputs (ElementCreator.tsx, generic floor-move sync
// shared with Opaque/Transparent/OnSiteGeneration) needed write access to
// adjacentViewerBaseHeightInput after this move — resolved the same way
// buildingElementGround.tsx's header documents for
// systemFormState.systemSubcategory / wetEmitterFormState.subcategory:
// ElementCreator now reads `adjacentLikeElementFormState.
// adjacentViewerBaseHeightInput` directly (a plain local, like every other
// module's `xFormState`) rather than inventing a new ctx bridge for a
// single write-only call site.
//
// THE RESET-GAP INVESTIGATION (slice-6 brief item 1, queued from stage 2) —
// VERDICT: NOT REACHABLE. Legacy resetFormFields (ElementCreator.tsx) never
// reset partyWallCavityResistanceInput (only adjacentViewerBaseHeightInput);
// stage 2 preserved that verbatim in reset() below rather than fixing it
// speculatively. This stage traced whether the gap is a reachable leak —
// same question, same answer shape as the dormer (g).2 verdict
// (DormerBundleEditor.tsx's header):
// 1. Selecting an existing element runs resetFormFields() and this module's
//    hydrate() back-to-back inside ONE synchronous effect body —
//    ElementCreator.tsx's "Load element data" effect calls
//    `resetFormFieldsRef.current()` then, further down the same
//    if/else-if chain, `elementFormInstances.BuildingElementPartyWall.
//    hydrate(element)` — with no render in between (React batches the
//    setValue calls). hydrate() above unconditionally overwrites
//    partyWallCavityResistanceInput from the newly-selected element's OWN
//    extra_json.thermal_resistance_cavity every time, so the '' left by
//    reset() is never the value the user sees for an existing selection.
// 2. No element is built from form state, so a stale draft value cannot
//    reach a new party wall.
// Preserved verbatim in reset() below; not fixed speculatively.

import { DOOR_HOST_TYPES } from '../../lib/snapUtils';
import { readFiniteNumber } from '../../lib/jsonTypes';
import { storeyBaseWithout } from '../../lib/zoneDerivation';
import { resolveFieldLabelContent } from '../../lib/schemaDescriptionOverrides';
import { areaRepeatsSize } from '../../lib/profileLineFace';
import {
  numericInputProps,
  formatConditionalDecimals,
  readExtraJsonRecord,
  useDecimalInput,
  formatToTwoDecimals,
  type NumericDraftInputBinding,
} from './formPrimitives';
import { roundToTwoDecimals } from '../../geometry/constants';
import { deriveWallProperties } from '../../stores/geometryStore';
import { getElementGrossArea, isAdjacentLikeElement } from '../../lib/elementArea';
import { isAdjacentConditionedInternalFloorDoubled } from '../../lib/polygonSync';
import { isVulcanUiPartyFloorElement, getPartyWallFabricFields, getPartyWallCavityFields, readPartyWallFabricValue, partyWallFabricPatch, partyWallTakesLining, PARTY_WALL_LINING_OPTIONS, type PartyWallFabricField } from '../../lib/assemblyMaterialFabric';
import { DerivedSource, FieldLabelRow, PresetSourceTag, Readout, SourceNote } from '../FieldSource';
import { isPartDrawnWall, PART_DRAWN_SOURCE } from '../../lib/hemieBundles';
import { elementAssemblyFabric } from '../../lib/assemblyFabric';
import { isOverridden } from '../../lib/fieldSource';
import { StandardDropdown } from '../StandardDropdown';
import { StandardInput } from '../StandardInput';
import type { Element } from '../../geometry/types';
import { renderWallPitchField } from './wallPitchField';
import { useTargetRules } from '../../hooks/useTargetRules';
import { useFabricPresetRulesVersion } from '../../hooks/useFabricPresetRulesVersion';
import { useGeometryStore } from '../../stores/geometryStore';
import { fabricPresetForTarget } from '../../lib/fabricPreset';
import { fabricPresetSourceFor, type FabricPresetSource } from '../../lib/fieldDefault';
import { adjacentUnconditionedZone, ZONE_UNCONDITIONED } from '../../lib/unconditionedZones';
import { UnheatedSpaceFrom } from '../UnconditionedZoneFields';
import type {
  ElementFormModule,
  ElementFormSelection,
  ElementFormStateCtx,
} from './types';

// readFiniteNumber/formatToTwoDecimals/INLINE_FIELD_NOTE_STYLE (now the field-source-note class): RESOLVED in
// slice-6 STAGE 6 — now imported from formPrimitives.ts above instead of
// duplicated locally; see that file's own comment.

export interface AdjacentLikeElementFormState {
  partyWallCavityResistanceInput: NumericDraftInputBinding;
  partyWallWholeUInput: NumericDraftInputBinding;
  partyWallHalfUInput: NumericDraftInputBinding;
  partyWallFabricFields: readonly PartyWallFabricField[];
  /** The fabric preset's values a blank party wall takes (its whole-wall U-value), with the preset's name. */
  partyWallPresetSource: FabricPresetSource | undefined;
  /** Writes one party wall fabric value; blank takes it out, so the wall follows its preset. */
  commitPartyWallFabric: (field: PartyWallFabricField['key']) => (value: number | '') => void;
  partyWallCavityFields: ReturnType<typeof getPartyWallCavityFields>;
  /** Existing-building fabric: a blank party wall cavity comes from the age band. */
  constructionBands: boolean;
  partyWallConstructionRInput: NumericDraftInputBinding;
  adjacentViewerBaseHeightInput: NumericDraftInputBinding;
  /** Shared with the wall family — see module header comment. */
  widthInput: NumericDraftInputBinding;
  heightInput: NumericDraftInputBinding;
  areaInput: NumericDraftInputBinding;
  parentElement: string;
  setParentElement: (value: string) => void;
  pitch: number;
  setPitch: (value: number) => void;
  /** Shared with the wall family — see wallShared.tsx's own doc comment
   * (origin/main PR #31 "Let pitch carry decimals" port). */
  pitchDraftInput: NumericDraftInputBinding;
  /** Captured from ElementFormStateCtx so hydrate (which only receives
   * state) can still resolve the global plan-rotation offset for
   * line-shape width derivation — same precedent as OnSiteGeneration's
   * canvas-sync / wallShared.tsx's getGlobalOrientationOffset threading. */
  getGlobalOrientationOffset: () => number;
  /** An unheated-space element next to an unconditioned zone takes the zone element form. */
  zoneSubtype: string | undefined;
}

function useFormState(ctx: ElementFormStateCtx): AdjacentLikeElementFormState {
  const { schemaPort } = ctx;
  const useFhs = ctx.schemaMode === 'fhs';
  const partyWallFabricFields = getPartyWallFabricFields(schemaPort, useFhs ? 'fhs' : 'core');
  const isExistingElementSelection = (): boolean =>
    !!ctx.selection && (ctx.selection.type === 'element' || ctx.selection.type === 'global');

  const commitAdjacentViewerBaseHeight = (value: number | '') => {
    if (value === '') {
      ctx.commitExistingElementDraft({
        _base_height: undefined,
        base_height: undefined,
      } as Partial<Element>);
      return;
    }
    if (typeof value === 'number') {
      ctx.commitExistingElementDraft({
        _base_height: roundToTwoDecimals(value),
        base_height: undefined,
      } as Partial<Element>);
    }
  };
  const adjacentViewerBaseHeightInput = useDecimalInput(
    '',
    commitAdjacentViewerBaseHeight,
    { commitOnChange: true },
  );

  const commitPartyWallCavityResistance = (value: number | '') => {
    if (!isExistingElementSelection()) return;
    const currentSelection = ctx.selection as ElementFormSelection;
    const el = ctx.getElementById(currentSelection.id);
    if (!el || el.type !== 'BuildingElementPartyWall') return;
    const nextExtra = {
      ...readExtraJsonRecord(el.extra_json),
      party_wall_cavity_type: 'defined_resistance',
    } as Record<string, unknown>;
    if (typeof value === 'number' && Number.isFinite(value)) {
      nextExtra.thermal_resistance_cavity = value;
    } else {
      delete nextExtra.thermal_resistance_cavity;
    }
    ctx.commitExistingElementDraft({ extra_json: nextExtra } as Partial<Element>);
  };
  const partyWallCavityResistanceInput = useDecimalInput(
    '',
    commitPartyWallCavityResistance,
    { commitOnChange: true, formatOnBlur: 'preserve' },
  );

  const commitPartyWallFabric = (field: PartyWallFabricField['key']) => (value: number | '') => {
    if (!isExistingElementSelection() || !ctx.selection) return;
    const element = ctx.getElementById(ctx.selection.id);
    if (!element || element.type !== 'BuildingElementPartyWall') return;
    const extra = { ...readExtraJsonRecord(element.extra_json) };
    if (typeof value === 'number' && Number.isFinite(value)) {
      Object.assign(extra, partyWallFabricPatch(field, value));
    } else {
      delete extra[field];
      if (field === 'u_value') {
        delete extra.u_value_interpretation;
        delete extra.u_value_interpreted_value;
      }
    }
    // Whole-wall U and midpoint R do not acknowledge an ambiguous legacy U-value.
    ctx.commitExistingElementDraft({ extra_json: extra } as Partial<Element>);
  };
  const partyWallHalfUInput = useDecimalInput('', commitPartyWallFabric('u_value'), { commitOnChange: true, formatOnBlur: 'preserve' });
  const partyWallWholeUInput = useDecimalInput('', commitPartyWallFabric('u_value_whole_wall'), { commitOnChange: true, formatOnBlur: 'preserve' });
  const partyWallConstructionRInput = useDecimalInput('', commitPartyWallFabric('thermal_resistance_construction'), { commitOnChange: true, formatOnBlur: 'preserve' });

  const rules = useTargetRules();
  const { constructionBands } = rules;
  const storedFabricPreset = useGeometryStore((state) => state.fabricPreset);
  // The converter's rules arrive with the WASM: read the preset's values again then.
  useFabricPresetRulesVersion();
  const partyWall = ctx.elementType === 'BuildingElementPartyWall' && ctx.selection ? ctx.getElementById(ctx.selection.id) : undefined;
  const partyWallPresetSource = partyWall ? fabricPresetSourceFor(partyWall, fabricPresetForTarget(storedFabricPreset, rules)) : undefined;
  const selected = ctx.elementType === 'BuildingElementAdjacentUnconditionedSpace_Simple' && ctx.selection ? ctx.getElementById(ctx.selection.id) : undefined;

  return {
    partyWallCavityResistanceInput,
    partyWallWholeUInput,
    partyWallHalfUInput,
    partyWallFabricFields,
    partyWallPresetSource,
    commitPartyWallFabric,
    partyWallCavityFields: getPartyWallCavityFields(schemaPort, useFhs ? 'fhs' : 'core'),
    constructionBands,
    partyWallConstructionRInput,
    adjacentViewerBaseHeightInput,
    widthInput: ctx.shared.widthInput,
    heightInput: ctx.shared.heightInput,
    areaInput: ctx.shared.areaInput,
    parentElement: ctx.shared.parentElement,
    setParentElement: ctx.shared.setParentElement,
    pitch: ctx.shared.pitch,
    setPitch: ctx.shared.setPitch,
    pitchDraftInput: ctx.shared.pitchDraftInput,
    getGlobalOrientationOffset: ctx.getGlobalOrientationOffset,
    zoneSubtype: selected && adjacentUnconditionedZone(selected) ? ZONE_UNCONDITIONED : undefined,
  };
}

export const adjacentLikeElementFormModule: ElementFormModule<AdjacentLikeElementFormState> = {
  // Self-documentation only — see module header. Registered under all three
  // of the trio's elementFormInstances keys in ElementCreator.tsx.
  type: 'BuildingElementPartyWall',
  useFormState,

  hydrate(state, element) {
    if (!isAdjacentLikeElement(element)) return;
    // Round numeric values to 2dp when loading from file
    const derivedLineWidth =
      element.coordinates?.length === 2
        ? roundToTwoDecimals(
            deriveWallProperties(
              element,
              state.getGlobalOrientationOffset(),
            ).width,
          )
        : '';
    const width =
      'width' in element && typeof element.width === 'number' && element.width > 0
        ? roundToTwoDecimals(element.width)
        : derivedLineWidth;
    const height = typeof element.height === 'number' ? roundToTwoDecimals(element.height) : (element.height ?? '');
    const area = typeof element.area === 'number' ? roundToTwoDecimals(element.area) : (element.area ?? '');
    // 90° = vertical / wall convention in the model when pitch is unknown (line elements). The store/CSV
    // may still hold 90 for an internal floor polygon until the user sets 0/180 in the surface-facing control.
    const pitch = typeof element.pitch === 'number' ? element.pitch : (element.pitch ?? 90);
    const adjacentExtra = readExtraJsonRecord((element as { extra_json?: unknown }).extra_json);
    state.widthInput.setValue(width);
    state.heightInput.setValue(height);
    state.setParentElement('parent_element' in element ? element.parent_element ?? '' : '');
    state.areaInput.setValue(area);
    state.setPitch(pitch);
    state.partyWallHalfUInput.setValue(readPartyWallFabricValue(adjacentExtra, 'u_value') ?? '');
    state.partyWallWholeUInput.setValue(readFiniteNumber(adjacentExtra.u_value_whole_wall) ?? '');
    state.partyWallConstructionRInput.setValue(readFiniteNumber(adjacentExtra.thermal_resistance_construction) ?? '');
    const cavityResistance = readFiniteNumber(adjacentExtra.thermal_resistance_cavity);
    state.partyWallCavityResistanceInput.setValue(
      cavityResistance == null ? '' : formatConditionalDecimals(cavityResistance),
    );
    const adj = element as { _base_height?: number; base_height?: number };
    let viewerPlotM: number | '' = '';
    if (typeof adj._base_height === 'number' && Number.isFinite(adj._base_height)) {
      viewerPlotM = roundToTwoDecimals(adj._base_height);
    } else if (typeof adj.base_height === 'number' && Number.isFinite(adj.base_height)) {
      viewerPlotM = roundToTwoDecimals(adj.base_height);
    }
    state.adjacentViewerBaseHeightInput.setValue(viewerPlotM);
  },

  // Legacy resetFormFields never reset partyWallCavityResistanceInput (only
  // adjacentViewerBaseHeightInput) — preserved verbatim, NOT fixed
  // speculatively; see header's THE RESET-GAP INVESTIGATION verdict.
  reset(state) {
    state.adjacentViewerBaseHeightInput.setValue('');
    state.partyWallWholeUInput.setValue('');
    state.partyWallHalfUInput.setValue('');
    state.partyWallConstructionRInput.setValue('');
  },

  renderPanel(state, ctx) {
    const {
      elementType,
      selection,
      getElementById,
      updateElement,
      commitExistingElementDraft,
      fieldId,
      renderFieldLabel,
      renderFieldLabelWithComparisonIndicator,
      registerBaseFieldRefs,
      registerBaseFieldRef,
      fieldUnit,
      comparisonFieldIndicators,
      selectedElement,
      selectedShape,
      derivedBaseHeight: floorBaseOfPanel,
      derivedPolygonArea,
      liveWidthValue,
      liveHeightValue,
      liveRectArea,
      renderLinearDimensionsFields,
    } = ctx;
    // A wall's own base never sets the floor base it is offered back.
    const derivedBaseHeight = selectedElement
      ? storeyBaseWithout(selectedElement, ctx.getFloors(), Object.values(ctx.elementsById))
      : floorBaseOfPanel;

    // ElementCreator's getCurrentElementExtraJson has two OTHER call sites
    // outside the adjacent-like case, so it stays orchestrator-owned; this
    // is a small ctx-driven reimplementation with this module's one call
    // site — see module header note.
    const getCurrentElementExtraJson = (): Record<string, unknown> => {
      if (selection?.type !== 'element' && selection?.type !== 'global') return {};
      const current = getElementById(selection.id);
      return readExtraJsonRecord(current && 'extra_json' in current ? current.extra_json : undefined);
    };

    const currentExtra = getCurrentElementExtraJson();
    // A bay's or conservatory's wall: its part draws where it stands, so its base reads as text.
    const partDrawn = isPartDrawnWall(selectedElement);
    const partyWallCavityType =
      typeof currentExtra.party_wall_cavity_type === 'string' ? currentExtra.party_wall_cavity_type : '';
    // A blank cavity takes the fabric preset's: shown, never written (UI conventions §2).
    const presetCavity = state.partyWallPresetSource?.values.party_wall_cavity_type;
    const presetCavityType = typeof presetCavity === 'string' ? presetCavity : '';
    const presetCavityLabel = state.partyWallCavityFields.options.find((option) => option.value === presetCavityType)?.label;
    const cavityRuns = partyWallCavityType || presetCavityType;
    const partyWallLiningType =
      typeof currentExtra.party_wall_lining_type === 'string' ? currentExtra.party_wall_lining_type : '';
    // The preset's lining, while the wall follows the preset's cavity too.
    const presetLining = state.partyWallPresetSource?.values.party_wall_lining_type;
    const presetLiningType = !partyWallCavityType && typeof presetLining === 'string' ? presetLining : '';
    const presetLiningLabel = PARTY_WALL_LINING_OPTIONS.find((option) => option.value === presetLiningType)?.label;
    // Under construction bands a blank cavity comes from the age band, so the lining shows for it too. A lining the
    // wall states shows whatever its cavity: the run refuses one its cavity takes none of, and the assessor clears it here.
    const showPartyWallLining =
      elementType === 'BuildingElementPartyWall' && (partyWallTakesLining(cavityRuns, state.constructionBands) || partyWallLiningType !== '');
    const showPartyWallCavityResistance =
      elementType === 'BuildingElementPartyWall' &&
      state.partyWallCavityFields.supportsResistance && partyWallCavityType === 'defined_resistance';

    return (
      <>
        {selectedShape !== 'polygon' && (
          renderLinearDimensionsFields(registerBaseFieldRefs, {
            includeWallShape: true,
          })
        )}
        {renderFieldLabel(
          fieldId('_base_height'),
          `${resolveFieldLabelContent('base_height')}:`,
          elementType,
          '_base_height',
          partDrawn ? <SourceNote>{PART_DRAWN_SOURCE}</SourceNote> : <DerivedSource
            derived={derivedBaseHeight}
            current={state.adjacentViewerBaseHeightInput.value}
            tolerance={0.01}
            info={<SourceNote>from the floor</SourceNote>}
            useLabel="Use the floor"
            unit="m"
            fieldLabel="Base height"
            onUse={(value) => {
              state.adjacentViewerBaseHeightInput.setValue(value);
              commitExistingElementDraft({
                _base_height: value,
                base_height: undefined,
              } as Partial<Element>);
            }}
          />,
        )}
        <div
          className="element-input"
          style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'stretch' }}
          ref={registerBaseFieldRefs('_base_height')}
        >
          {partDrawn ? <Readout value={state.adjacentViewerBaseHeightInput.value} unit={fieldUnit('_base_height')} id={fieldId('_base_height')} /> : <StandardInput
            id={fieldId('_base_height')}
            {...numericInputProps(state.adjacentViewerBaseHeightInput)}
            unit={fieldUnit('_base_height')}
            variant="ghost"
            size="md"
            className={derivedBaseHeight !== null && !isOverridden(derivedBaseHeight, state.adjacentViewerBaseHeightInput.value, 0.01) ? 'flex-1 field-value--source' : 'flex-1'}
            placeholder={derivedBaseHeight !== null ? String(derivedBaseHeight) : undefined}
          />}
          <div className="field-source-note">
            {selectedShape !== 'polygon' && DOOR_HOST_TYPES.has(elementType) ? 'The 3D view and new openings use it' : 'Used for the 3D view only'}
          </div>
        </div>
        {(() => {
          const showInternalFloorDoubling =
            selectedShape === 'polygon' &&
            !!selectedElement &&
            isAdjacentConditionedInternalFloorDoubled(selectedElement);
          const shownArea = selectedElement
            ? getElementGrossArea({
                ...selectedElement,
                width: liveWidthValue,
                height: liveHeightValue,
                pitch: state.pitch,
              } as Element)
            : selectedShape === 'polygon'
              ? showInternalFloorDoubling
                ? derivedPolygonArea * 2
                : derivedPolygonArea
              : liveRectArea;
          const showInternalSurfaceDoubling =
            !!selectedElement &&
            selectedElement.type === 'BuildingElementAdjacentConditionedSpace' &&
            (selectedShape === 'line' || selectedShape === 'polygon' || selectedShape === 'sloped-polygon') &&
            !isVulcanUiPartyFloorElement(selectedElement);
          // A plain rectangle's area repeats its width × height; a doubled one says something new.
          if (areaRepeatsSize(selectedElement, selectedShape) && !showInternalSurfaceDoubling) return null;
          return (
            <>
              {renderFieldLabelWithComparisonIndicator(fieldId('area'), 'Area (m²):', elementType, comparisonFieldIndicators.area, 'area', <SourceNote>from the drawing</SourceNote>)}
              <div
                className="element-input"
                style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'stretch' }}
                ref={registerBaseFieldRef('area')}
              >
                <Readout value={formatToTwoDecimals(shownArea)} unit={fieldUnit('area')} id={fieldId('area')} />
                {showInternalSurfaceDoubling && (
                  <div className="field-source-note">
                    Doubled: both sides of the internal element
                  </div>
                )}
              </div>
            </>
          );
        })()}
        {renderWallPitchField(
          {
            pitch: state.pitch,
            setPitch: state.setPitch,
            pitchDraftInput: state.pitchDraftInput,
            parentElement: state.parentElement,
          },
          ctx,
          {
            disabledWhenParented: false,
            refRegistrar: registerBaseFieldRefs,
          },
        )}
        {elementType === 'BuildingElementPartyWall' && (
          <>
            {/* The cavity type first: its U-value and resistance follow from it. */}
            {renderFieldLabel(fieldId('party_wall_cavity_type'), 'Party wall cavity type:', elementType, 'party_wall_cavity_type',
              state.constructionBands && !partyWallCavityType ? <SourceNote>from the age band</SourceNote>
                : state.partyWallPresetSource && presetCavityType ? <PresetSourceTag preset={state.partyWallPresetSource} value={presetCavityType} own={partyWallCavityType}
                  shown={presetCavityLabel ?? presetCavityType} fieldLabel="Party wall cavity type"
                  onUse={() => {
                    if (selection?.type !== 'element') return;
                    const nextExtra: Record<string, unknown> = { ...currentExtra };
                    delete nextExtra.party_wall_cavity_type;
                    if (!partyWallTakesLining(presetCavityType, state.constructionBands)) delete nextExtra.party_wall_lining_type;
                    delete nextExtra.thermal_resistance_cavity;
                    state.partyWallCavityResistanceInput.setValue('');
                    updateElement(selection.id, { extra_json: nextExtra } as Partial<Element>);
                  }} /> : undefined)}
            <div className="element-input" ref={registerBaseFieldRefs('party_wall_cavity_type')}>
              <StandardDropdown
                id={fieldId('party_wall_cavity_type')}
                value={partyWallCavityType}
                onChange={(value) => {
                  if (selection?.type !== 'element') return;
                  const nextExtra: Record<string, unknown> = {
                    ...currentExtra,
                    party_wall_cavity_type: value || undefined,
                  };
                  if (!partyWallTakesLining(value || presetCavityType, state.constructionBands)) {
                    delete nextExtra.party_wall_lining_type;
                  }
                  if (value !== 'defined_resistance') {
                    delete nextExtra.thermal_resistance_cavity;
                    state.partyWallCavityResistanceInput.setValue('');
                  }
                  updateElement(selection.id, { extra_json: nextExtra } as Partial<Element>);
                }}
                // An existing building's blank cavity comes from the age band: a choice, not a gap.
                options={state.constructionBands
                  ? [{ value: '', label: '—' }, ...state.partyWallCavityFields.options]
                  : state.partyWallCavityFields.options}
                disabled={state.partyWallCavityFields.options.length === 0}
                error={partyWallCavityType && !state.partyWallCavityFields.options.some(option => option.value === partyWallCavityType) ? 'Choose a cavity type supported by this model.' : undefined}
                placeholder={presetCavityLabel ?? 'Choose'}
                variant="ghost"
                size="md"
              />
            </div>
            {showPartyWallLining && (
              <>
                {renderFieldLabel(fieldId('party_wall_lining_type'), 'Party wall lining type:', elementType, 'party_wall_lining_type',
                  state.constructionBands && !partyWallLiningType ? <SourceNote>default</SourceNote>
                    : state.partyWallPresetSource && presetLiningType ? <PresetSourceTag preset={state.partyWallPresetSource} value={presetLiningType} own={partyWallLiningType}
                      shown={presetLiningLabel ?? presetLiningType} fieldLabel="Party wall lining type"
                      onUse={() => {
                        if (selection?.type !== 'element') return;
                        const nextExtra: Record<string, unknown> = { ...currentExtra };
                        delete nextExtra.party_wall_lining_type;
                        updateElement(selection.id, { extra_json: nextExtra } as Partial<Element>);
                      }} /> : undefined)}
                <div className="element-input" ref={registerBaseFieldRefs('party_wall_lining_type')}>
                  <StandardDropdown
                    id={fieldId('party_wall_lining_type')}
                    value={partyWallLiningType}
                    onChange={(value) => {
                      if (selection?.type !== 'element') return;
                      updateElement(selection.id, {
                        extra_json: {
                          ...currentExtra,
                          party_wall_cavity_type: partyWallCavityType || undefined,
                          party_wall_lining_type: value || undefined,
                        },
                      } as Partial<Element>);
                    }}
                    options={[
                      { value: '', label: state.constructionBands ? 'Wet plaster' : presetLiningLabel ?? 'Not stated' },
                      ...PARTY_WALL_LINING_OPTIONS,
                    ]}
                    variant="ghost"
                    size="md"
                  />
                </div>
              </>
            )}
            {showPartyWallCavityResistance && (
              <>
                {renderFieldLabel(fieldId('thermal_resistance_cavity'), 'Cavity resistance (m²K/W):', elementType, 'thermal_resistance_cavity')}
                <div className="element-input" ref={registerBaseFieldRefs('thermal_resistance_cavity')}>
                  <StandardInput
                    id={fieldId('thermal_resistance_cavity')}
                    {...numericInputProps(state.partyWallCavityResistanceInput)}
                    unit={fieldUnit('thermal_resistance_cavity')}
                    variant="ghost"
                    size="md"
                  />
                </div>
              </>
            )}
            {ctx.thermalValues}
            {/* Its U-value inputs belong to the U-value method only: under Layers the layers give them
                (UI conventions §4); an existing building's party wall takes none (the converter fixes
                its resistance). */}
            {!state.constructionBands && ctx.thermalMethod !== 'calculation'
              && state.partyWallFabricFields.map((field) => {
              // A blank whole-wall U-value takes the fabric preset's: shown, never written (UI conventions §2).
              const preset = state.partyWallPresetSource;
              const presetValue = preset?.values[field.key];
              return (
              <div key={field.key} style={{ display: 'contents' }}>
                <div className="element-label" style={{ fontWeight: 500, marginBottom: '0.25rem' }}>
                  <FieldLabelRow label={field.label} labelExtra={preset && typeof presetValue === 'number' ? (() => {
                    const input = field.key === 'u_value' ? state.partyWallHalfUInput : field.key === 'u_value_whole_wall' ? state.partyWallWholeUInput : state.partyWallConstructionRInput;
                    // Its own value overrides the preset's: the chip takes it out, and the wall follows the preset again.
                    return <PresetSourceTag preset={preset} value={presetValue} own={input.value} unit={field.unit} fieldLabel={field.label}
                      onUse={() => { input.setValue(''); state.commitPartyWallFabric(field.key)(''); }} />;
                  })() : undefined} />
                </div>
                <div className="element-input" ref={registerBaseFieldRef(field.key)}>
                  <StandardInput
                    {...numericInputProps(field.key === 'u_value' ? state.partyWallHalfUInput : field.key === 'u_value_whole_wall' ? state.partyWallWholeUInput : state.partyWallConstructionRInput)}
                    {...(presetValue !== undefined ? { placeholder: String(presetValue) } : {})}
                    aria-label={field.label} unit={field.unit} variant="ghost" size="md"
                  />
                </div>
              </div>
              );
            })}
            {/* Under Layers the run takes the layers' resistance (half the construction): read-only. */}
            {!state.constructionBands && ctx.thermalMethod === 'calculation' && (() => {
              const element = ctx.selection?.type === 'element' ? ctx.getElementById(ctx.selection.id) : undefined;
              const r = element ? elementAssemblyFabric(element)?.fabric?.thermal_resistance_construction : undefined;
              const field = state.partyWallFabricFields.find((candidate) => candidate.key === 'thermal_resistance_construction');
              return field && typeof r === 'number' ? (
                <div style={{ display: 'contents' }} data-field-key="thermal_resistance_construction">
                  <div className="element-label" style={{ fontWeight: 500, marginBottom: '0.25rem' }}>
                    <FieldLabelRow label={field.label} labelExtra={<SourceNote>from the layers</SourceNote>} />
                  </div>
                  <div className="element-input"><Readout value={r} unit={field.unit} label={typeof field.label === 'string' ? field.label : 'Construction resistance'} /></div>
                </div>
              ) : null;
            })()}
          </>
        )}
        {elementType === 'BuildingElementAdjacentUnconditionedSpace_Simple' && selectedElement && selection?.type === 'element' && (
          <UnheatedSpaceFrom
            element={selectedElement}
            commit={(extraJson) => updateElement(selectedElement.id, { extra_json: extraJson } as Partial<Element>)}
            editElement={(id) => ctx.setSelection({ type: 'element', id })}
          />
        )}
      </>
    );
  },

  subtype(state) {
    return state.zoneSubtype;
  },
};
