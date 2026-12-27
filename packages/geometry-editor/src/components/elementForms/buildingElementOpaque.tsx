// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// BuildingElementOpaque (external/internal walls, roofs, floors as opaque
// fabric) — extracted from ElementCreator's five inline structures (slice-6
// brief, STAGE 4). DORMER EXCLUDED (slice-6 brief decision 2, stage 5
// territory) — see the "THE DORMER SEAM" section below.

// THE DORMER SEAM (decision 2)
// ─────────────────────────────
// Legacy's `case 'BuildingElementOpaque':` render branch opened with
// `return selectedIsDormerAnchor ? (<dormer editor JSX>) : (<normal Opaque
// fields>);`. The dormer side writes across the Opaque anchor AND its
// Transparent siblings (regenerateDormerAnchor + the per-sibling loop) and
// reads/writes eight dormer-draft inputs plus dormerAssemblySection/
// selectedDormerType/dormerDepth/dormerRoofIsUnheatedPitchedRoof — none of
// which any module owns or should own (no single module may own dormer
// bundle machinery — it isn't Opaque's alone, it's the anchor+siblings'
// jointly). Per decision 2, that whole branch is now
// `ElementFormRenderCtx.renderDormerBundleEditor: () => ReactNode` — an
// orchestrator-owned callback (same shape as renderMvhrDuctAndTerminalManager
// / renderSpaceHeatSystemPicker) wrapping the *exact* JSX legacy's ternary
// true-branch had, moved verbatim as a closure over the same orchestrator
// locals (dormer draft inputs, commitDormerAnchorChanges, wallShared,
// selection, elementType/elementZoneId) — zero behaviour change, zero of
// those locals touched or deleted (see ElementCreator.tsx's diff for the
// closure body itself).
//
// HOW selectedIsDormerAnchor REACHES THIS MODULE: no new boolean ctx field.
// `isDormerAnchorElement` (lib/dormerGeometry.ts) is already an exported pure
// type-guard predicate, and `ElementFormRenderCtx.selectedElement` already
// carries the exact same value the orchestrator's own `selectedIsDormerAnchor`
// local is computed from (`isDormerAnchorElement(selectedElement)` — see
// ElementCreator.tsx's own definition, unchanged). This module simply calls
// `isDormerAnchorElement(ctx.selectedElement)` itself in renderPanel — same
// value, zero new ctx surface, "thread minimally" per the brief. The
// orchestrator's own `selectedIsDormerAnchor` local stays exactly as-is; it
// has many other consumers unrelated to this module (name-editing guards,
// profile-top gating, the assembly-calculator bridge, etc.).

import { isVerticalLineWall, storeyBaseWithout, withEffectiveStoreyHeights } from '../../lib/zoneDerivation';
import { WALL_BELOW_SOURCE, wallBelowTop } from '../../lib/wallBelow';
import { elementsOf } from '../../lib/roofCutouts';
import { resolveFieldLabelContent } from '../../lib/schemaDescriptionOverrides';
import { classifyOpaqueFabricVariantFromElement } from '../../lib/opaqueFabricVariant';
import { useState } from 'react';
import { useNumericDraftInput } from '../numericDraftInput';
import { roundToTwoDecimals, isVerticalPitch } from '../../geometry/constants';
import {
  areaFromFace3D,
  canChooseDoor,
  getAreaBasedElementExportGeometry,
  getElementGrossArea,
  getOpaqueOpeningArea,
  getRoofCover,
  isUnheatedPitchedRoofPlanAreaElement,
} from '../../lib/elementArea';
import { areaRepeatsSize, readProfiledLineFace } from '../../lib/profileLineFace';
import { isDormerAnchorElement } from '../../lib/dormerGeometry';
import { getHemieBundle, getHostSplit, isPartDrawnWall, PART_DRAWN_SOURCE, partOpeningRefusal } from '../../lib/hemieBundles';
import { HEMIE_FRONT_DOOR, hemieConstructionType, hemieConstructionTypeLabel } from '../../lib/hemieFabric';
import { useTargetRules } from '../../hooks/useTargetRules';
import { useGeometryStore, useGeometryStoreApi, type GeometryStoreApi } from '../../stores/geometryStore';
import { groundFloorBase, groundFloorStoreyMove, isBundlePart, groundFloorWords, partBasementOnEpc, setStoreyBase, setWallOnGroundFloor } from '../../lib/groundFloorBase';
import { storeyOfPoints } from '../../lib/suspendedFloorGeometry';
import { baseForHeightOnWall, heightOnWall } from '../../lib/parentOrientation';
import { isOrientationPitchAxis } from '../../lib/slopePitchAxis';
import { facingHost, hostFacing, takesHostFacing } from '../../lib/parentOrientation';
import {
  mergeUnheatedPitchedRoofCeilingElevationExtraJson,
  readStoredUnheatedPitchedRoofCeilingElevationM,
  UNHEATED_PITCHED_ROOF_CEILING_ELEVATION_KEY,
  type UnheatedPitchedRoofCeilingElevationSource,
} from '../../lib/unheatedPitchedRoofCeiling';
import { ParentElementDropdown } from '../ParentElementDropdown';
import { DerivedSource, LitButton, ParentSourceNote, Readout, SourceNote } from '../FieldSource';
import { isOverridden } from '../../lib/fieldSource';
import { StandardInput } from '../StandardInput';
import { CompactSegmentedControl, YesNoControl } from '../WindowDetailControls';
import { YES_NO_OPTIONS } from '../../lib/yesNoOptions';
import type { Element } from '../../geometry/types';
import {
  numericInputProps,
  useDecimalInput,
  formatToTwoDecimals,
  type NumericDraftInputBinding,
} from './formPrimitives';
import { hydrateWallSharedFields } from './wallShared';
import { renderWallPitchField } from './wallPitchField';
import type {
  ElementFormModule,
  ElementFormMore,
  ElementFormRenderCtx,
  ElementFormSelection,
  ElementFormStateCtx,
} from './types';
import { WindowWallLink } from '../WindowWallLink';
import { Tooltip } from '../Tooltip';

/** A door sits in a wall: not a roof slope or another door. A stated parent stays listed. */
const doorHost = (parentName: string) => (parent: Element) =>
  classifyOpaqueFabricVariantFromElement(parent as unknown as Record<string, unknown>) === 'wall' || parent.name === parentName;

const isDoorElement = (element: Element | null | undefined) => element?.type === 'BuildingElementOpaque' && element.is_external_door === true;

/** A wall's or roof's parent element: in the form while one is stated, else under More (`renderMore`). */
function parentElementField(state: BuildingElementOpaqueFormState, ctx: ElementFormRenderCtx) {
  return (
    <>
      {ctx.renderFieldLabel(ctx.fieldId('parent_element'), 'Parent element:', ctx.elementType, 'parent_element')}
      <div className="element-input" ref={ctx.registerBaseFieldRefs(['parentElement', 'parent_element'])}>
        <ParentElementDropdown
          id={ctx.fieldId('parent_element')}
          value={state.parentElement}
          onChange={(value) => ctx.applyHostedParentElement(value, null)}
          elementType={ctx.elementType}
          zoneId={ctx.elementZoneId}
          placeholder="Not stated"
          selfId={ctx.selection?.type === 'element' ? ctx.selection.id : undefined}
        />
      </div>
    </>
  );
}

// INLINE_FIELD_NOTE_STYLE (now the field-source-note class)/formatToTwoDecimals: RESOLVED in slice-6 STAGE 6 —
// now imported from formPrimitives.ts above instead of duplicated locally;
// see that file's own comment.

// Opaque's own render-only label formatter for the ceiling-elevation
// suggestion note — moved verbatim from ElementCreator.tsx (its only
// consumer was this module's own field). Pure formatting, no orchestrator
// state.
function unheatedPitchedRoofCeilingElevationSourceLabel(
  source: UnheatedPitchedRoofCeilingElevationSource,
): string {
  switch (source) {
    case 'authored':
      return 'manual';
    case 'roof-part':
      return 'roof part';
    case 'wall-top':
      return 'wall tops';
    case 'storey-ceiling':
      return 'floor stack';
    case 'roof-base':
      return 'roof base';
  }
}

export interface BuildingElementOpaqueFormState {
  /** Shared with the wall family — see module header comment. */
  widthInput: NumericDraftInputBinding;
  heightInput: NumericDraftInputBinding;
  areaInput: NumericDraftInputBinding;
  baseHeightInput: NumericDraftInputBinding;
  /** A door's Base (heightOnWall): above its wall's foot, as a window's sill; base_height stays above the ground. */
  doorBaseInput: NumericDraftInputBinding;
  parentElement: string;
  setParentElement: (value: string) => void;
  pitch: number;
  setPitch: (value: number) => void;
  /** Shared with the wall family — see wallShared.tsx's own doc comment
   * (origin/main PR #31 "Let pitch carry decimals" port). */
  pitchDraftInput: NumericDraftInputBinding;
  orientation360: number;
  setOrientation360: (value: number) => void;
  applyOrientationToGeometry: (desiredOrientationDeg: number) => void;
  /** Captured from ElementFormStateCtx so hydrate() (which doesn't receive
   * ctx) can still seed orientation360 via hydrateWallSharedFields — same
   * threading precedent as buildingElementTransparent.tsx's
   * getCurrentOrientation. Unlike Transparent, Opaque's own render never
   * falls back to this (legacy's orientation360 display used a bare `0`
   * fallback, not getCurrentOrientation) — hydrate-only consumer here. */
  getCurrentOrientation: (element: Element) => number | undefined;
  setSlopePitchAxis: ElementFormStateCtx['setSlopePitchAxis'];
  /** Opaque-exclusive state (slice-6 brief decision 7). */
  /** Undefined until the user chooses: a blank loaded cell is not "no". */
  isUnheatedPitchedRoof: boolean | undefined;
  setIsUnheatedPitchedRoof: (value: boolean | undefined) => void;
  isExternalDoor: boolean;
  setIsExternalDoor: (value: boolean) => void;
  unheatedPitchedRoofCeilingElevationInput: NumericDraftInputBinding;
  /** Existing-building fabric (HEM:EPC): a door can be the front door. */
  constructionBands: boolean;
  applyExtraJsonMergeBulk: (patchesById: Record<string, Record<string, unknown>>) => void;
  /** The store the element editor writes to: Use on a storey's base sets it there (`setStoreyBase`). */
  store: GeometryStoreApi;
}

function useFormState(ctx: ElementFormStateCtx): BuildingElementOpaqueFormState {
  const isExistingElementSelection = (): boolean =>
    !!ctx.selection && (ctx.selection.type === 'element' || ctx.selection.type === 'global');

  const commitUnheatedPitchedRoofCeilingElevation = (value: number | '') => {
    if (!isExistingElementSelection()) return;
    const currentSelection = ctx.selection as ElementFormSelection;
    const element = ctx.getElementById(currentSelection.id);
    if (!element || element.type !== 'BuildingElementOpaque') return;
    ctx.commitExistingElementDraft({
      extra_json: mergeUnheatedPitchedRoofCeilingElevationExtraJson(element.extra_json, value),
    } as Partial<Element>);
  };
  const unheatedPitchedRoofCeilingElevationInput = useDecimalInput(
    '',
    commitUnheatedPitchedRoofCeilingElevation,
    { commitOnChange: true },
  );

  const floors = useGeometryStore((s) => s.floors);
  const selected = ctx.selection ? ctx.getElementById(ctx.selection.id) : undefined;
  const door = selected?.type === 'BuildingElementOpaque' && selected.is_external_door === true ? selected : undefined;
  const doorBaseInput = useNumericDraftInput(
    door ? heightOnWall(door, { elementsById: ctx.elementsById, floors }) ?? '' : '',
    (height) => {
      if (!door) return;
      const base = height === '' ? '' : baseForHeightOnWall(door, height, { elementsById: ctx.elementsById, floors });
      ctx.shared.baseHeightInput.setValue(base);
      ctx.commitElementNumericField('base_height')(base);
    },
    { commitOnChange: true, syncExternal: true, formatOnBlur: 'fixed2' },
  );

  const [isUnheatedPitchedRoof, setIsUnheatedPitchedRoof] = useState<boolean | undefined>(false);
  const [isExternalDoor, setIsExternalDoor] = useState<boolean>(false);
  const { constructionBands } = useTargetRules();
  const applyExtraJsonMergeBulk = useGeometryStore((s) => s.applyExtraJsonMergeBulk);
  const store = useGeometryStoreApi();

  return {
    widthInput: ctx.shared.widthInput,
    heightInput: ctx.shared.heightInput,
    areaInput: ctx.shared.areaInput,
    baseHeightInput: ctx.shared.baseHeightInput,
    doorBaseInput,
    parentElement: ctx.shared.parentElement,
    setParentElement: ctx.shared.setParentElement,
    pitch: ctx.shared.pitch,
    setPitch: ctx.shared.setPitch,
    pitchDraftInput: ctx.shared.pitchDraftInput,
    orientation360: ctx.shared.orientation360,
    setOrientation360: ctx.shared.setOrientation360,
    applyOrientationToGeometry: ctx.shared.applyOrientationToGeometry,
    getCurrentOrientation: ctx.getCurrentOrientation,
    setSlopePitchAxis: ctx.setSlopePitchAxis,
    isUnheatedPitchedRoof,
    setIsUnheatedPitchedRoof,
    isExternalDoor,
    setIsExternalDoor,
    unheatedPitchedRoofCeilingElevationInput,
    constructionBands,
    applyExtraJsonMergeBulk,
    store,
  };
}

export const buildingElementOpaqueFormModule: ElementFormModule<BuildingElementOpaqueFormState> = {
  type: 'BuildingElementOpaque',
  useFormState,

  hydrate(state, element) {
    if (element.type !== 'BuildingElementOpaque') return;
    // Shared Opaque/Transparent prefix, factored once — see
    // wallShared.tsx's hydrateWallSharedFields header for the full "risky
    // seam" writeup.
    hydrateWallSharedFields(state, element, state.getCurrentOrientation);

    state.setIsUnheatedPitchedRoof(element.is_unheated_pitched_roof);
    state.setIsExternalDoor(!!element.is_external_door);
    state.unheatedPitchedRoofCeilingElevationInput.setValue(
      readStoredUnheatedPitchedRoofCeilingElevationM(element) ?? '',
    );
    // The dormer-metadata hydrate block (setSelectedDormerType,
    // lateNumericInputSettersRef.current.dormer*, etc.) stays orchestrator-
    // side, called right after this — dormer bundle machinery, decision 2 /
    // stage 5. See ElementCreator.tsx's own selection-hydrate effect.
  },

  reset(state) {
    state.setIsUnheatedPitchedRoof(false);
    state.setIsExternalDoor(false);
    state.unheatedPitchedRoofCeilingElevationInput.setValue('');
  },

  renderPanel(state, ctx) {
    const {
      elementType,
      selection,
      elementsById,
      commitExistingElementDraft,
      fieldId,
      renderFieldLabel,
      renderFieldLabelWithComparisonIndicator,
      registerBaseFieldRefs,
      registerBaseFieldRef,
      comparisonFieldIndicators,
      fieldUnit,
      selectedElement,
      selectedShape,
      derivedPolygonArea,
      liveRectArea,
      derivedBaseHeight,
      renderLinearDimensionsFields,
      applyHostedParentElement,
      elementZoneId,
      flipElementOrientation,
      unheatedPitchedRoofCeilingElevationSuggestion,
      renderDormerBundleEditor,
      getGlobalOrientationOffset,
      getFloors,
    } = ctx;

    // Decision 2's seam: same predicate the orchestrator's own
    // selectedIsDormerAnchor is computed from, reused directly (see module
    // header). The dormer editor itself is entirely orchestrator-owned.
    // Read into a plain boolean rather than branching on the type-guard call
    // directly — isDormerAnchorElement's `element is BuildingElementOpaque`
    // signature would otherwise make TS narrow selectedElement to EXCLUDE
    // BuildingElementOpaque entirely for the rest of this function (a
    // dormer anchor is only a subset of Opaque elements; non-dormer Opaque
    // elements must still fall through below).
    const isDormerAnchor: boolean = isDormerAnchorElement(selectedElement);
    if (isDormerAnchor) {
      return renderDormerBundleEditor();
    }

    // Opaque-exclusive derived render values (decision 7) — computed inline
    // (no useMemo: renderPanel is a plain function, not a hook, called
    // conditionally by ElementCreator's own switch — same precedent
    // buildingElementTransparent.tsx's header documents for its own inline
    // sloped-rebuild derivations).
    const selectedOpaqueAreaSummary = (() => {
      if (!selectedElement || selectedElement.type !== 'BuildingElementOpaque') return null;
      const draftElement = { ...selectedElement, pitch: state.pitch } as Element;
      const grossArea = selectedShape === 'polygon' || selectedShape === 'sloped-polygon' || areaFromFace3D(selectedElement)
        ? getElementGrossArea(draftElement, getGlobalOrientationOffset())
        : liveRectArea;
      const subtractedArea = getOpaqueOpeningArea(selectedElement, elementsById, getFloors(), getGlobalOrientationOffset());
      const cover = getRoofCover(selectedElement, elementsById, getFloors(), getGlobalOrientationOffset());
      const clampedNet = Math.max(0, grossArea - subtractedArea);
      return {
        grossArea: roundToTwoDecimals(grossArea),
        netArea: roundToTwoDecimals(clampedNet),
        cover,
        subtractedArea: roundToTwoDecimals(subtractedArea - (cover?.area ?? 0)),
        usesUnheatedPitchedRoofPlanArea: isUnheatedPitchedRoofPlanAreaElement(draftElement),
      };
    })();

    // A wall whose bottom edge is not flat exports its lowest edge as HEM base_height; the
    // Base Height field stays the wall foot.
    const selectedFace = selectedElement ? readProfiledLineFace(selectedElement.extra_json) : null;
    const lowestEdgeM = selectedElement?.type === 'BuildingElementOpaque' && selectedFace?.bottom_profile.some((p) => p.h !== 0)
      ? getAreaBasedElementExportGeometry(selectedElement, getGlobalOrientationOffset()).baseHeight ?? null
      : null;

    const canMarkUnheatedPitchedRoof = elementType === 'BuildingElementOpaque' && selectedShape === 'sloped-polygon';
    const doorLike = elementType === 'BuildingElementOpaque'
      && !getHemieBundle(selectedElement)
      && selectedShape === 'line'
      && typeof state.pitch === 'number'
      && Number.isFinite(state.pitch)
      && isVerticalPitch(state.pitch);
    // The converters' door kind by its wall (`hemie.rs`; `builder.rs` openings_in_party_or_sheltered_walls_as_their_walls).
    const hostedDoorKind = doorLike && state.isExternalDoor && state.parentElement && selectedElement
      ? hemieConstructionType(selectedElement, Object.values(elementsById)) : undefined;
    const canMarkExternalDoor = doorLike && !!selectedElement
      && canChooseDoor({ ...selectedElement, is_external_door: !!state.isExternalDoor, parent_element: state.parentElement } as Element);

    // On existing-building fabric one external door is the front door: the only door is, unmarked.
    const isDoor = (el: Element) => el.type === 'BuildingElementOpaque' && el.is_external_door === true;
    const doors = state.constructionBands && selectedElement && isDoor(selectedElement) ? Object.values(elementsById).filter(isDoor) : [];
    const frontDoorMarked = (el: Element) => (el.extra_json as Record<string, unknown> | undefined)?.[HEMIE_FRONT_DOOR] === true;
    const otherFront = selectedElement ? doors.find((door) => door.id !== selectedElement.id && frontDoorMarked(door)) : undefined;
    // One undo step: the mark on this door, and any mark elsewhere (on another door, or an element
    // that has stopped being one) cleared.
    const markFrontDoor = (front: boolean) => {
      if (!selectedElement) return;
      const patches: Record<string, Record<string, unknown>> = { [selectedElement.id]: { [HEMIE_FRONT_DOOR]: front || undefined } };
      if (front) {
        for (const other of Object.values(elementsById)) {
          if (other.id !== selectedElement.id && (other.extra_json as Record<string, unknown> | undefined)?.[HEMIE_FRONT_DOOR] !== undefined) {
            patches[other.id] = { [HEMIE_FRONT_DOOR]: undefined };
          }
        }
      }
      state.applyExtraJsonMergeBulk(patches);
    };
    const frontDoorField = doors.length === 1 ? (
      <div style={{ display: 'grid', gap: 4, minWidth: 0 }}>
        {renderFieldLabel(fieldId('front_door'), 'Front door', elementType, undefined, <SourceNote>the only door</SourceNote>)}
        <Readout value="Yes" id={fieldId('front_door')} />
      </div>
    ) : doors.length > 1 && selectedElement ? (
      <div data-field-key={HEMIE_FRONT_DOOR} style={{ display: 'grid', gap: 4, minWidth: 0 }}>
        {renderFieldLabel({ group: fieldId('front_door') }, 'Front door', elementType)}
        <CompactSegmentedControl value={frontDoorMarked(selectedElement) ? 'yes' : 'no'} options={YES_NO_OPTIONS}
          onChange={(value) => markFrontDoor(value === 'yes')} labelledBy={fieldId('front_door')} />
        {otherFront && (
          <div className="field-source-note">
            {'Front door: '}
            <LitButton className="field-source-note__link" lightIds={[otherFront.id]} onClick={() => ctx.setSelection({ type: 'element', id: otherFront.id })}>{otherFront.name}</LitButton>
          </div>
        )}
      </div>
    ) : null;
    // External door and Front door side by side, straight after the size; Front door only where it applies.
    const doorFields = hostedDoorKind && selectedElement ? (
      <div data-door-fields data-message-row style={{ display: 'grid', gridTemplateColumns: frontDoorField ? 'repeat(2, minmax(0, 1fr))' : '1fr', gap: 8 }}>
        <div style={{ display: 'grid', gap: 4, minWidth: 0 }}>
          {renderFieldLabel(fieldId('is_external_door'), resolveFieldLabelContent('is_external_door'), elementType, 'is_external_door',
            <ParentSourceNote parentName={state.parentElement} zoneId={selectedElement.zoneId} ctx={ctx} />)}
          <Readout value={hemieConstructionTypeLabel(hostedDoorKind)} id={fieldId('is_external_door')} />
        </div>
        {frontDoorField}
      </div>
    ) : canMarkExternalDoor ? (
      <div data-door-fields data-message-row style={{ display: 'grid', gridTemplateColumns: frontDoorField ? 'repeat(2, minmax(0, 1fr))' : '1fr', gap: 8 }}>
        <div style={{ display: 'grid', gap: 4, minWidth: 0 }} ref={registerBaseFieldRefs('is_external_door')}>
          {renderFieldLabel({ group: fieldId('is_external_door') }, resolveFieldLabelContent('is_external_door'), elementType)}
          <CompactSegmentedControl value={state.isExternalDoor ? 'yes' : 'no'} options={YES_NO_OPTIONS} labelledBy={fieldId('is_external_door')}
            onChange={(value) => {
              const external = value === 'yes';
              if (external === !!state.isExternalDoor) return;
              state.setIsExternalDoor(external);
              if (external) state.setIsUnheatedPitchedRoof(false);
              // No longer a door, no longer the front door: the mark goes in the same step.
              const extra = { ...((selectedElement?.extra_json as Record<string, unknown> | undefined) ?? {}) };
              const hadMark = HEMIE_FRONT_DOOR in extra;
              delete extra[HEMIE_FRONT_DOOR];
              commitExistingElementDraft({
                is_external_door: external,
                ...(external ? { is_unheated_pitched_roof: false } : {}),
                ...(!external && hadMark ? { extra_json: extra } : {}),
              } as Partial<Element>);
            }} />
        </div>
        {frontDoorField}
      </div>
    ) : null;

    // baseHeightResetTarget needs the full element array (for the suspended-
    // floor / basement lookahead helpers). Object.values(elementsById), NOT
    // elementIds.map: the legacy orchestrator's allElements used
    // Object.values, and findLinkedGroundSlabForLineElement's final
    // tie-break falls through to array order — iteration order is
    // load-bearing here (the same reason mechanicalVentilationTerminal.tsx
    // documents for its host dropdown).
    const allElements = Object.values(elementsById);
    // The base a wall takes from its storey's ground floor (`groundFloorBase`). A bay, conservatory or dormer part follows its bundle, as in `groundFloorMiss` and `groundFloorStoreyMove`.
    const fromGround = selectedElement && !isBundlePart(selectedElement) ? groundFloorBase(selectedElement, allElements) : null;
    const baseHeightResetTarget = (() => {
      // The wall above a bay or a conservatory stands on that part's roof: no floor gives its base.
      if (getHostSplit(selectedElement)?.piece === 'strip') return null;
      if (fromGround) {
        return { value: fromGround.base, note: `from ${groundFloorWords(fromGround.ground)}` };
      }
      // A wall stands on the top of the wall below it.
      const belowTop = selectedElement && isVerticalLineWall(selectedElement) ? wallBelowTop(selectedElement, elementsOf(elementsById)) : undefined;
      if (belowTop !== undefined) {
        return { value: belowTop, note: WALL_BELOW_SOURCE };
      }
      const floorBase = selectedElement ? storeyBaseWithout(selectedElement, getFloors(), allElements) : derivedBaseHeight;
      return floorBase !== null
        ? {
            value: floorBase,
            note: 'from the floor',
          }
        : null;
    })();

    // On HEM:EPC a wall alone does not go down to a basement floor: that route takes a basement under part of a storey
    // drawn on the floor below (`partBasementOnEpc`). The storey moving as a whole stays on offer.
    const baseUseOff = state.constructionBands && selectedElement && fromGround && fromGround.base < 0
      && !groundFloorStoreyMove(storeyOfPoints(selectedElement.coordinates), allElements, getFloors(), withEffectiveStoreyHeights(getFloors(), allElements))
      ? partBasementOnEpc(storeyOfPoints(selectedElement.coordinates), fromGround.ground.name) : undefined;

    // A door's Base is above its wall's foot, as a window's sill (heightOnWall); a wall's is above the ground.
    const doorElement = selectedElement?.type === 'BuildingElementOpaque' && selectedElement.is_external_door === true ? selectedElement : undefined;
    const baseInput = doorElement ? state.doorBaseInput : state.baseHeightInput;
    const baseResetShown = baseHeightResetTarget && doorElement
      ? heightOnWall({ ...doorElement, base_height: baseHeightResetTarget.value } as Element, { elementsById, floors: getFloors() })
      : baseHeightResetTarget?.value;

    const canFlipSelectedWallOrientation = (() => {
      if (selection?.type !== 'element') return false;
      if (!selectedElement || selectedElement.type !== 'BuildingElementOpaque') return false;
      if (selectedElement.parent_element || selectedElement.is_external_door === true) return false;
      if (selectedShape !== 'line') return false;
      const coordinates = selectedElement.coordinates;
      if (!Array.isArray(coordinates) || coordinates.length !== 2) return false;
      const [start, end] = coordinates;
      return Math.hypot(end.x - start.x, end.y - start.y) > 0.01;
    })();
    const showSlopePitchAxis =
      selectedElement?.type === 'BuildingElementOpaque' &&
      selectedShape === 'sloped-polygon' &&
      !selectedElement.parent_element;
    const orientationPitchAxis = showSlopePitchAxis && isOrientationPitchAxis(selectedElement);
    // A door in a Non-Exposed wall faces its own way (the converter keeps its values): it shows them.
    const inherits = selectedElement && takesHostFacing(selectedElement)
      ? !!facingHost(selectedElement, ctx.elementsById)
      : !!state.parentElement;
    // A bay's or conservatory's wall: its part draws where it stands, so its facing and base read as text.
    const partDrawn = isPartDrawnWall(selectedElement);

    return (
      <>
        {/* A door names its wall as a window does; a wall or roof shows its parent only when it states one. */}
        {isDoorElement(selectedElement) && selectedElement && selection?.type === 'element' ? (
          <WindowWallLink
            parentName={state.parentElement}
            {...hostFacing(selectedElement, elementsById, getGlobalOrientationOffset())}
            zoneId={elementZoneId}
            selfId={selection.id}
            elementType="BuildingElementOpaque"
            hosts="wall"
            // A part wall the conversion refuses a door in is not offered (`partOpeningRefusal`).
            accepts={(wall) => doorHost(state.parentElement)(wall) && !partOpeningRefusal(wall, 'door', Object.values(elementsById), state.constructionBands)}
            onChange={(value) => applyHostedParentElement(value, null)}
            hostId={Object.values(elementsById).find((el) => el.name === state.parentElement && el.zoneId === elementZoneId)?.id}
            onSelectHost={(id) => ctx.setSelection({ type: 'element', id })}
          />
        ) : state.parentElement ? parentElementField(state, ctx) : null}
        {selectedShape !== 'polygon' && (
          renderLinearDimensionsFields(registerBaseFieldRefs, {
            includeWallShape: true,
          })
        )}
        {doorFields}
        {!(selectedElement?.type === 'BuildingElementOpaque' && selectedElement.is_external_door === true && areaRepeatsSize(selectedElement, selectedShape)) && <>
        {renderFieldLabelWithComparisonIndicator(fieldId('area'), 'Area (m²):', elementType, comparisonFieldIndicators.area, 'area', <SourceNote>from the drawing</SourceNote>)}
        <div className="element-input" style={{ display: 'flex', flexDirection: 'column', gap: '2px', alignItems: 'stretch' }} ref={registerBaseFieldRef('area')}>
          {/* Net area is set by the drawing: HEM takes no other value, so it reads as text. */}
          <Readout
            value={formatToTwoDecimals(selectedOpaqueAreaSummary ? selectedOpaqueAreaSummary.netArea : (selectedShape === 'polygon' ? derivedPolygonArea : liveRectArea))}
            unit={fieldUnit('area')}
            id={fieldId('area')}
          />
          {selectedOpaqueAreaSummary && (selectedOpaqueAreaSummary.cover || selectedOpaqueAreaSummary.subtractedArea > 0) && (
            <div className="field-source-note">
              {formatToTwoDecimals(selectedOpaqueAreaSummary.grossArea)} m²
              {selectedOpaqueAreaSummary.cover
                ? ` less ${formatToTwoDecimals(selectedOpaqueAreaSummary.cover.area)} m² covered by ${selectedOpaqueAreaSummary.cover.coverNames.join(', ')}`
                : ''}
              {selectedOpaqueAreaSummary.subtractedArea > 0
                ? ` less ${formatToTwoDecimals(selectedOpaqueAreaSummary.subtractedArea)} m² of openings`
                : ''}
            </div>
          )}
        </div>
        </>}
        {/* A hosted door's facing is its wall's, in its "On" line: only a free one shows its own. */}
        {!(inherits && isDoorElement(selectedElement)) && <>
        {renderWallPitchField(
          {
            pitch: state.pitch,
            setPitch: state.setPitch,
            pitchDraftInput: state.pitchDraftInput,
            parentElement: inherits ? state.parentElement : '',
          },
          ctx,
          {
            // DECISION 9's parent-disable pair (see wallPitchField.tsx's
            // header) — Opaque is the only family with disabledWhenParented.
            // The party-floor extra_json cleanup that used to be this
            // caller's own second extra behaviour now lives in
            // wallShared.tsx's single shared commitTypedPitch (origin/main
            // PR #31 port), gated there on `elementType ===
            // 'BuildingElementOpaque'` — equivalent to this caller having
            // passed `cleansPartyFloorKeyOnConvert: true` under the old
            // per-caller design; see that file's header for the full
            // writeup of why the decision moved.
            disabledWhenParented: true,
            refRegistrar: registerBaseFieldRefs,
          },
        )}
        {showSlopePitchAxis ? (
          <>
            {renderFieldLabel({ group: fieldId('pitch_axis') }, 'Pitch axis:')}
            <div className="element-input">
              <CompactSegmentedControl
                value={orientationPitchAxis ? 'orientation' : 'bottom-edge'}
                options={[
                  { value: 'bottom-edge', label: 'Bottom edge' },
                  { value: 'orientation', label: 'Orientation' },
                ]}
                onChange={(axis) => state.setSlopePitchAxis(selectedElement.id, axis)}
                labelledBy={fieldId('pitch_axis')}
              />
            </div>
          </>
        ) : null}
        {/* A flat surface faces straight up: it has no orientation, and HEM reads none at pitch 0. The saved value stays. */}
        {state.pitch === 0 ? null : <>
        {renderFieldLabel(
          fieldId('orientation360'),
          'Orientation (degrees):',
          elementType,
          'orientation360',
          inherits ? <ParentSourceNote parentName={state.parentElement} zoneId={ctx.selectedElement?.zoneId} ctx={ctx} />
            : partDrawn ? <SourceNote>{PART_DRAWN_SOURCE}</SourceNote> : undefined,
          // The typed orientation's own commit: it turns the drawing.
          inherits || partDrawn ? undefined : { put: ({ orientation360 }) => {
            state.setOrientation360(orientation360);
            state.applyOrientationToGeometry(orientation360);
          } },
        )}
        <div className="element-input" style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'stretch' }} ref={registerBaseFieldRefs('orientation360')}>
          {inherits ? (
            // A hosted element faces the way its host does: HEM takes no other value.
            <Readout value={(selectedElement ? hostFacing(selectedElement, ctx.elementsById, ctx.getGlobalOrientationOffset()).orientation360 : undefined) ?? ''} unit={fieldUnit('orientation360')} id={fieldId('orientation360')} />
          ) : partDrawn ? (
            <Readout value={Number.isFinite(state.orientation360) ? state.orientation360 : ''} unit={fieldUnit('orientation360')} id={fieldId('orientation360')} />
          ) : (
          <div style={{ display: 'flex', gap: '4px', alignItems: 'flex-end', width: '100%' }}>
            <div style={{ flex: '1 1 auto', minWidth: 0 }}>
              <StandardInput
                id={fieldId('orientation360')}
                type="number"
                value={Number.isFinite(state.orientation360) ? state.orientation360 : ''}
                unit={fieldUnit('orientation360')}
                // StandardInput passes on only text that reads as a number; a blank keeps the drawn orientation.
                onChange={(e) => { if (e.target.value.trim() !== '') state.setOrientation360(Number(e.target.value)); }}
                onBlur={(e) => {
                  if (e.currentTarget.value.trim() === '') return;
                  const typed = Number(e.currentTarget.value);
                  state.setOrientation360(typed);
                  state.applyOrientationToGeometry(typed);
                }}
                variant="ghost"
                size="md"
              />
            </div>
            {canFlipSelectedWallOrientation && (
              <Tooltip tier="hint" text="Flip orientation by 180 degrees">
              <button
                type="button"
                className="btn btn-ghost btn-sm element-editor-input-action"
                onClick={() => {
                  if (selection?.type === 'element') {
                    flipElementOrientation(selection.id);
                  }
                }}
                style={{
                  flex: '0 0 auto',
                  whiteSpace: 'nowrap',
                }}
              >
                Flip 180°
              </button>
              </Tooltip>
            )}
          </div>
          )}
        </div>
        </>}
        </>}
        {renderFieldLabel(
          fieldId('base_height'),
          `${resolveFieldLabelContent('base_height')} (m):`,
          elementType,
          'base_height',
          partDrawn ? <SourceNote>{PART_DRAWN_SOURCE}</SourceNote>
          // Off the wall below, the warning under the field carries Use: no second chip here.
          : baseHeightResetTarget?.note === WALL_BELOW_SOURCE && baseResetShown !== undefined && isOverridden(baseResetShown, baseInput.value, 0.01) ? null
          : <DerivedSource
            derived={baseResetShown}
            current={baseInput.value}
            tolerance={0.01}
            info={<SourceNote>{baseHeightResetTarget?.note}</SourceNote>}
            useLabel={`Use ${baseHeightResetTarget?.note?.replace(/^from /, '') ?? 'the floor'}`}
            unit="m"
            fieldLabel="Base height"
            off={baseUseOff}
            onUse={() => {
              if (!baseHeightResetTarget) return;
              // A base every wall of the storey takes from its ground floor is the storey's: set there, it moves the walls and what stands on them.
              const floors = getFloors();
              const move = selectedElement && fromGround
                ? groundFloorStoreyMove(storeyOfPoints(selectedElement.coordinates), allElements, floors, withEffectiveStoreyHeights(floors, allElements))
                : undefined;
              if (move) {
                state.baseHeightInput.setValue(baseHeightResetTarget.value);
                return setStoreyBase(state.store, move);
              }
              // Else the wall alone goes onto its ground floor and keeps its top; the fields show what the store holds.
              if (selectedElement && fromGround) {
                setWallOnGroundFloor(state.store, selectedElement, fromGround.base);
                const held = state.store.getState().elementsById[selectedElement.id] as { base_height?: number; height?: number; area?: number } | undefined;
                if (typeof held?.height === 'number') state.heightInput.setValue(held.height);
                if (typeof held?.area === 'number') state.areaInput.setValue(held.area);
                if (typeof held?.base_height === 'number') state.baseHeightInput.setValue(held.base_height);
                return;
              }
              state.baseHeightInput.setValue(baseHeightResetTarget.value);
              commitExistingElementDraft({ base_height: baseHeightResetTarget.value });
            }}
          />,
        )}
        <div
          className="element-input"
          style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'stretch' }}
          ref={registerBaseFieldRefs('base_height')}
        >
          {partDrawn ? <Readout value={baseInput.value} unit={fieldUnit('base_height')} id={fieldId('base_height')} /> : <StandardInput
            id={fieldId('base_height')}
            {...numericInputProps(baseInput)}
            unit={fieldUnit('base_height')}
            variant="ghost"
            size="md"
            className={baseResetShown !== undefined && !isOverridden(baseResetShown, baseInput.value, 0.01) ? 'flex-1 field-value--source' : 'flex-1'}
            placeholder={baseResetShown !== undefined ? String(baseResetShown) : undefined}
          />}
          {lowestEdgeM !== null ? (
            <div className="field-source-note">Lowest edge {formatToTwoDecimals(lowestEdgeM)} m</div>
          ) : null}
        </div>
        {canMarkUnheatedPitchedRoof ? (
          <>
            {/* The drawing decides whether a roof is an unheated pitched roof, never its preset (`fabric_preset.rs`). */}
            {renderFieldLabel({ group: fieldId('is_unheated_pitched_roof') }, 'Unheated pitched roof', elementType)}
            <div className="element-input" ref={registerBaseFieldRefs('is_unheated_pitched_roof')}>
              <YesNoControl
                labelledBy={fieldId('is_unheated_pitched_roof')}
                // A blank answer shows as unanswered: showing No would hide that the run asks for it, and No would not store it.
                value={state.isUnheatedPitchedRoof}
                onChange={(checked) => {
                  state.setIsUnheatedPitchedRoof(checked);
                  if (checked) state.setIsExternalDoor(false);
                  commitExistingElementDraft({
                    is_unheated_pitched_roof: checked,
                    ...(checked ? { is_external_door: false } : {}),
                  });
                }}
              />
            </div>
          </>
        ) : null}
        {canMarkUnheatedPitchedRoof && state.isUnheatedPitchedRoof ? (
          <>
            {renderFieldLabel(
              fieldId('ceiling_elevation'),
              'Ceiling / heat-loss boundary elevation (m):',
              elementType,
              UNHEATED_PITCHED_ROOF_CEILING_ELEVATION_KEY,
              unheatedPitchedRoofCeilingElevationSuggestion && unheatedPitchedRoofCeilingElevationSuggestion.source !== 'authored'
                && state.unheatedPitchedRoofCeilingElevationInput.inputValue === ''
                ? <SourceNote>from the {unheatedPitchedRoofCeilingElevationSourceLabel(unheatedPitchedRoofCeilingElevationSuggestion.source)}</SourceNote>
                : undefined,
            )}
            <div
              className="element-input"
              style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'stretch' }}
              ref={registerBaseFieldRefs([
                UNHEATED_PITCHED_ROOF_CEILING_ELEVATION_KEY,
                'ceiling_elevation',
              ])}
            >
              <StandardInput
                id={fieldId('ceiling_elevation')}
                {...numericInputProps(state.unheatedPitchedRoofCeilingElevationInput)}
                unit={fieldUnit(UNHEATED_PITCHED_ROOF_CEILING_ELEVATION_KEY)}
                variant="ghost"
                size="md"
                className="flex-1"
                placeholder={
                  unheatedPitchedRoofCeilingElevationSuggestion
                    ? String(unheatedPitchedRoofCeilingElevationSuggestion.value)
                    : undefined
                }
              />
            </div>
          </>
        ) : null}
      </>
    );
  },

  // A wall or roof with no parent: the parent picker waits under More, where it hosts the element in another.
  renderMore(state, ctx): ElementFormMore | null {
    const element = ctx.selectedElement;
    if (!element || element.type !== 'BuildingElementOpaque' || isDoorElement(element) || state.parentElement || isDormerAnchorElement(element)) return null;
    return { fields: parentElementField(state, ctx), labels: ['parent element'], keys: ['parentElement', 'parent_element'], stated: false };
  },
};
