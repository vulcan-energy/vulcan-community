// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Dormer bundle mutation + fields-panel machinery, moved from ElementCreator.tsx
// per the slice-6 brief's STAGE 5 (decision 2's "orchestrator-invoked" shape —
// the same useMvhrDuctTerminalManager / useServiceLineFormState precedent: the
// orchestrator calls this hook exactly once and wires its
// `renderDormerBundleEditor` return onto ElementFormRenderCtx.renderDormerBundleEditor,
// which BuildingElementOpaque's module (elementForms/buildingElementOpaque.tsx)
// invokes when `isDormerAnchorElement(selectedElement)` is true).
//
// SCOPE OF THE MOVE — classified during Stage 5's inventory pass:
//
// Moved here (dormer-exclusive, nothing outside the dormer cluster reads or
// writes them): the 8 dormer draft inputs (dormerWidthInput/
// dormerFrontWallHeightInput/dormerRoofPitchInput/gableRoofPitchInput/
// dormerWindow{Width,Height,SillHeight}Input/dormerFrameAreaFractionInput) and
// their derived numeric values; selectedDormerType/
// dormerRoofIsUnheatedPitchedRoof;
// commitDormerNumericParameter/commitDormerAnchorChanges/
// handleSaveDormerAnchor/handleDuplicateDormerBundle/mergeDormerExtraJson/
// getDormerBundleNameIssue; renderDormerBundleEditor itself; and the
// hydrate-on-select / reset entry points (hydrateDormerMetadata/resetDormer)
// that ElementCreator's generic "load element data" effect and
// resetFormFields now call into, replacing the inline blocks that used to
// live there.
//
// commitDormerAnchorChanges is returned (not just
// used internally): commitDormerThermalSectionChanges (thermal-accordion +
// assembly-calculator edits) and handleResetDormerNameToAuto both still live
// in ElementCreator and call back into these — see "NOT moved" below for why.
//
// lateNumericInputSettersRef's dormer slots are GONE, not just moved: that ref
// existed only to solve a declaration-order problem (the old "load element
// data" effect, defined ~line 2645 of the pre-slice-6 file, needed to call
// setters for inputs declared ~900 lines later in the same function).
// buildingElementTransparent.tsx's header documents the identical fix for
// freeAreaFractionInput: "That ordering problem doesn't exist inside a single
// useFormState call, so this module calls state.X.setValue directly in its
// own hydrate()." Same here — hydrateDormerMetadata is defined AFTER the 8
// useDecimalInput calls in this same hook body, so it calls .setValue
// directly. ElementCreator.tsx's copy of lateNumericInputSettersRef is
// deleted (grep-verified zero remaining callers after this move).
//
// NOT moved (reclassified from the brief's initial "presumed dormer-exclusive"
// guess to orchestrator-shared, with evidence found during the Stage 5
// classification pass — the brief's decision 2/item 4 instruction that "the
// Selection.type 'dormer' plumbing and assembly-calculator modal invocation
// stay orchestrator-owned" turns out to reach further than just the modal
// invocation itself):
// - selectedDormerMetadata/selectedIsDormerAnchor: pure selection-derived
//   values (`getDormerBundleMetadata`/`isDormerAnchorElement` applied to
//   whatever's currently selected) read by orchestrator-generic code well
//   outside the dormer fields panel (name-edit routing, the Duplicate/Save
//   button dispatch, the "Advanced Fields" ternary) — selection machinery,
//   not dormer-editing machinery.
// - selectedDormerBundleElements/dormerThermalRepresentatives/
//   buildDormerThermalEditorData/
//   commitDormerThermalSectionChanges/renderDormerThermalAccordionSection:
//   these render in a SEPARATE part of ElementCreator's JSX tree (the
//   "dormer-editor-thermal-stack", a sibling of the generic AdvancedFieldsEditor
//   branch, not inside renderDormerBundleEditor) and share
//   AdvancedFieldsEditor/comparisonFieldIndicators/evidenceBridge/
//   comparisonFocusRequest/advancedFlat/useFHSSchema/inspectorContributions/
//   workspaceResourcePort with the GENERIC (non-dormer) AdvancedFieldsEditor
//   branch immediately below it in the same ternary. That infrastructure is
//   orchestrator-wide, not dormer-specific; threading it through here would
//   duplicate it rather than relocate it.
// - The inline layers (renderAssemblyLayers, shared by dormer sections and
//   plain elements), and handleResetDormerNameToAuto/
//   selectedDormerNameIsManual (dormer bundles rename through
//   commitDormerAnchorChanges, called back into from ElementCreator) — all
//   decision-10 orchestrator-owned wiring.
//
// Together these exclusions keep this hook's own arg list to the
// genuinely-orchestrator pieces regenerateDormerAnchor/renderDormerBundleEditor
// actually need: selection, elementsById/getElementById, elementZoneId/
// elementFloorId, setElementName, floors, geometryStore, wallShared (parentElement/
// setParentElement), the store mutators (addElement/updateElement/
// setSelectedElementIds/setSelection), and the render helpers
// (elementType/fieldUnit/renderFieldLabel) — twelve grouped pieces, at the
// brief's ~12 guideline rather than over it.
//
// SEAM DECISION — renderDormerBundleEditor stays a zero-arg `() => ReactNode`
// (closing over this hook's own call-time args, including elementType/
// fieldUnit/renderFieldLabel), matching the locked
// `ElementFormRenderCtx.renderDormerBundleEditor: () => ReactNode` contract
// and the renderMvhrDuctAndTerminalManager/renderSpaceHeatSystemPicker
// precedent, rather than taking a render-ctx parameter at call time. Since
// ElementCreator calls useDormerBundleEditor fresh every render (not
// memoized), threading elementType/fieldUnit/renderFieldLabel as hook args
// costs nothing extra versus passing them at the ctx.renderDormerBundleEditor()
// call site — and every other render-bridge callback on ElementFormRenderCtx
// (renderMvhrDuctAndTerminalManager, renderSpaceHeatSystemPicker,
// renderSpaceHeatSystemEmitterManager) is genuinely zero-arg, so keeping this
// one zero-arg too avoids a one-off calling convention.
//
// THE (g).2 INVESTIGATION (slice-6 brief decision 8) — VERDICT: NOT REACHABLE.
// resetFormFields (ElementCreator.tsx) really does only reset
// dormerRoofIsUnheatedPitchedRoof, leaving the 8 draft inputs/
// selectedDormerType uncleared when the selection moves away from
// a dormer anchor (preserved verbatim here as resetDormer() — not fixed
// speculatively, per decision 8). But this cannot leak into a NEW bundle's
// first regeneration: a brand-new dormer is created entirely in
// GeometryCanvas.tsx's handleStageClick (drawMode === 'dormer'), which calls
// buildDormerBundleDraft with ITS OWN hard-coded defaults and writes the five
// member elements directly via updateElement(..., skipAutoSave) — it never
// reads any of ElementCreator's dormer draft state.
// GeometryCanvas.tsx then sets its own selection to `{type:'dormer', id}` and
// passes ElementCreator a REMAPPED `editorSelection = {type:'element',
// id: anchorId}` (see GeometryCanvas.tsx's details-panel block). ElementCreator's
// "load element data" effect depends on `[selection?.id, selection?.type, ...]`
// (primitives, not object identity), so it fires synchronously the moment the
// new anchor id appears, and hydrateDormerMetadata (called from inside that
// SAME effect invocation, right after resetFormFields) unconditionally
// overwrites all 8 draft inputs + selectedDormerType +
// dormerRoofIsUnheatedPitchedRoof from the FRESH anchor's own persisted
// dormer_bundle metadata — before the user can interact with anything, since
// regenerateDormerAnchor is only ever reachable via a user edit on
// ElementCreator's already-rendered (and by then already-hydrated) fields.
// handleDuplicateDormerBundle is likewise immune: it reads the SOURCE anchor's
// own getDormerBundleMetadata(...), never the panel's fields. The residual
// gap is real (and dormerAssemblySection's 3 non-dormer null-out call sites
// are indirect evidence someone already had to work around a related "state
// isn't centrally reset" gap) but it does not reach the specific mechanism
// decision 8 hypothesized.

import { isPlainMessageError, plainMessageError, shownErrorText } from '../lib/jsonTypes';
import { useState, type ReactNode } from 'react';
import { roundToTwoDecimals } from '../geometry/constants';
import { isSlopedPitch } from '../lib/shapeUtils';
import type { Element, ElementType, Floor } from '../geometry/types';
import type { GeometryStoreApi } from '../stores/geometryStore';
import { bridgesGoneLines, bridgesGoneWith, collectDeletedWithHosts } from '../lib/hostedDescendantCascade';
import { changeWithUndo, showNotice } from '../lib/undoToast';
import {
  buildDormerBundleDraft,
  DORMER_SIZE_KEYS,
  dormerKeptSizeRefusal,
  dormerSizeChange,
  dormerSizeText,
  dormerTypedSizeRefusal,
  getDormerPlacementDefaults,
  dormerWindowsNow,
  mergeDormerExtraJson,
  getDormerWindowMembers,
  getDormerBundleInfo,
  getDormerBundleMetadata,
  getDormerBundleName,
  isDormerAnchorElement,
  dormerOnDormerProblem,
  isValidDormerHost,
  type DormerBundleMetadata,
  type DormerBundleParameters,
  type DormerThermalOverrides,
  type DormerType,
} from '../lib/dormerGeometry';
import {
  useDecimalInput,
  numericInputProps,
  numericDraftValueOrDefault,
} from './elementForms/formPrimitives';
import type { NumericDraftCommitTrigger } from './numericDraftInput';
import type { ElementFormSelection, RenderFieldLabel } from './elementForms/types';
import type { WallSharedFormGroup } from './elementForms/wallShared';
import { ParentElementDropdown } from './ParentElementDropdown';
import { useTargetRules } from '../hooks/useTargetRules';
import { StandardInput } from './StandardInput';
import { Labelled } from './PartFieldLabel';
import { CompactSegmentedControl } from './WindowDetailControls';
import './HemieBundleEditor.css';

/** Local copy of ElementCreator's shared inline-note style — see
 * MvhrDuctTerminalManager.tsx's header for the same precedent (dozens of
 * still-inline callers elsewhere in ElementCreator.tsx keep the canonical
 * copy there). */
export interface DormerBundleEditorApi {
  /** Bridged onto ElementFormRenderCtx.renderDormerBundleEditor; see this
   * file's header for the zero-arg seam decision. */
  renderDormerBundleEditor: () => ReactNode;
  /** Also called by ElementCreator's handleResetDormerNameToAuto and its dormer part fabric edits: a change it cannot
   * make shows in the panel's alert. */
  commitDormerAnchorChanges: (overrides?: {
    bundleName?: string;
    hostName?: string;
    parameters?: Partial<DormerBundleParameters>;
    thermalOverrides?: DormerThermalOverrides;
  }) => void;
  handleDuplicateDormerBundle: (anchorId: string) => void;
  getDormerBundleNameIssue: (candidateName: string, currentBundleId?: string | null) => string | null;
  /** Called from ElementCreator's "load element data" effect, right after
   * elementFormInstances.BuildingElementOpaque.hydrate(element) — no-ops when
   * `element` isn't a dormer anchor, matching the legacy inline `if
   * (dormerMetadata)` guard. */
  hydrateDormerMetadata: (element: Element) => void;
  /** Called from ElementCreator's resetFormFields. Preserved verbatim (only
   * resets dormerRoofIsUnheatedPitchedRoof) — see header's (g).2 verdict. */
  resetDormer: () => void;
}

/** The sizes a placed dormer is drawn at (`DORMER_PLACEMENT_DEFAULTS`): the panel's fields before it reads one. */
const PLACED = getDormerPlacementDefaults();

const DORMER_SHAPES: { value: DormerType; label: string }[] = [
  { value: 'flat', label: 'Flat' },
  { value: 'mono-pitch', label: 'Mono' },
  { value: 'gable-front', label: 'Dual' },
  { value: 'hip', label: 'Hip' },
];

/** A labelled field in the part editor's style, its label with its tooltip. */
function field(label: string, tip: string, control: ReactNode, fieldKey?: string) {
  return <Labelled label={label} tip={tip} kind="Dormer" fieldKey={fieldKey}>{control}</Labelled>;
}

const FRONT_WINDOW_ROLES = ['window'] as const;
const SIDE_WINDOW_ROLES = ['left-side-window', 'right-side-window'] as const;

export function useDormerBundleEditor(args: {
  selection: ElementFormSelection;
  elementsById: Record<string, Element>;
  getElementById: (id: string) => Element | undefined;
  elementZoneId: string;
  elementFloorId: string;
  /** Puts the Name field back to the dormer's name when a rename is refused. */
  setElementName: (name: string) => void;
  floors: Floor[];
  geometryStore: GeometryStoreApi;
  wallShared: Pick<WallSharedFormGroup, 'parentElement' | 'setParentElement'>;
  addElement: (element: Omit<Element, 'id'>) => void;
  updateElement: (id: string, updates: Partial<Element>, skipAutoSave?: boolean) => void;
  setSelectedElementIds: (ids: string[]) => void;
  setSelection: (selection: ElementFormSelection) => void;
  elementType: ElementType;
  fieldUnit: (propertyKey: string, targetElementType?: string) => string | undefined;
  renderFieldLabel: RenderFieldLabel;
}): DormerBundleEditorApi {
  const {
    selection,
    elementsById,
    getElementById,
    elementZoneId,
    elementFloorId,
    setElementName,
    floors,
    geometryStore,
    wallShared,
    addElement,
    updateElement,
    setSelectedElementIds,
    setSelection,
    elementType,
    fieldUnit,
  } = args;
  const { constructionBands } = useTargetRules();

  const selectedElement = selection.id ? getElementById(selection.id) ?? null : null;
  const selectedIsDormerAnchor = isDormerAnchorElement(selectedElement);

  const [selectedDormerType, setSelectedDormerType] = useState<DormerType | undefined>(undefined);
  const [dormerRoofIsUnheatedPitchedRoof, setDormerRoofIsUnheatedPitchedRoof] = useState<boolean>(false);
  // The window answers are whether their members exist: nothing stores them, so a rebuild never
  // brings back a window the assessor removed.
  const selectedDormerBundleId = selectedIsDormerAnchor ? getDormerBundleMetadata(selectedElement)?.bundle_id : undefined;
  const dormerFrontWindow = !!selectedDormerBundleId && getDormerWindowMembers(elementsById, selectedDormerBundleId, FRONT_WINDOW_ROLES).length > 0;
  const dormerSideWindows = !!selectedDormerBundleId && getDormerWindowMembers(elementsById, selectedDormerBundleId, SIDE_WINDOW_ROLES).length > 0;
  const [dormerError, setDormerError] = useState<string | null>(null);
  // The roof's own fields, open under its row: closed for each dormer opened, and shown while the shape is unset.
  const [roofEdit, setRoofOpen] = useState(false);

  const getDormerBundleNameIssue = (candidateName: string, currentBundleId?: string | null): string | null => {
    const trimmed = candidateName.trim();
    if (!trimmed) return null;

    const seenBundles = new Set<string>();
    const duplicate = Object.values(elementsById).some((element) => {
      const metadata = getDormerBundleMetadata(element);
      if (!metadata) return false;
      if (seenBundles.has(metadata.bundle_id)) return false;
      seenBundles.add(metadata.bundle_id);
      if (metadata.bundle_id === currentBundleId) return false;
      return (getDormerBundleName(element) || '').trim() === trimmed;
    });

    return duplicate ? `Dormer name "${trimmed}" already exists` : null;
  };

  const regenerateDormerAnchor = (
    anchorId: string,
    overrides: {
      bundleName?: string;
      hostName?: string;
      parameters?: Partial<DormerBundleParameters>;
      thermalOverrides?: DormerThermalOverrides;
    } = {},
    /** The dormer the edit starts from: its stored metadata, or the metadata when a field edit began (its keystrokes). */
    base?: DormerBundleMetadata,
  ) => {
    const anchor = getElementById(anchorId);
    if (!anchor || anchor.type !== 'BuildingElementOpaque') {
      throw new Error('Dormer anchor element not found.');
    }

    // The draw reads only the stored dormer and this edit's overrides, never a panel field.
    const metadata = base ?? getDormerBundleMetadata(anchor);
    if (!metadata) {
      throw new Error('This element is not a dormer anchor.');
    }

    const targetHostName = (overrides.hostName ?? metadata.host_element_name ?? '').trim();
    const host = Object.values(elementsById).find(
      (element) => element.type === 'BuildingElementOpaque' && element.name === targetHostName,
    );
    if (!host || !isValidDormerHost(host, geometryStore.getState().globalOrientationOffset)) {
      throw plainMessageError((host && dormerOnDormerProblem(host, 'Choose a roof slope in On.')) || 'Put the dormer on a sloped roof.');
    }

    // The dormer's stored sizes with this edit's: a size refused before lives only in its field, never in the next draw.
    const typedNow = DORMER_SIZE_KEYS.filter((key) => overrides.parameters?.[key] !== undefined);
    const typedBefore = (metadata.typedSizes ?? []).filter((key) => !typedNow.includes(key as never));
    const chosenShape = overrides.parameters?.dormerType ?? metadata.dormerType;
    if (!chosenShape) throw plainMessageError('Choose the Dormer shape.');
    const nextParameters: DormerBundleParameters = {
      dormerType: chosenShape,
      windowCenterPlanPoint: metadata.windowCenterPlanPoint,
      dormerWidth: metadata.dormerWidth,
      dormerDepth: metadata.dormerDepth,
      frontWallHeight: metadata.frontWallHeight,
      dormerRoofPitch: metadata.dormerRoofPitch,
      gableRoofPitch: metadata.gableRoofPitch,
      isUnheatedPitchedRoof: metadata.isUnheatedPitchedRoof,
      ...dormerWindowsNow(geometryStore.getState().elementsById, metadata.bundle_id),
      windowWidth: metadata.windowWidth,
      windowHeight: metadata.windowHeight,
      windowSillHeight: metadata.windowSillHeight,
      frameAreaFraction: metadata.frameAreaFraction,
      ...(overrides.parameters || {}),
      typedSizes: [...typedBefore, ...typedNow],
    };

    const names = {
      frontWall: anchor.name,
      leftCheekWall: metadata.cheek_wall_names[0],
      rightCheekWall: metadata.cheek_wall_names[1],
      roofs: metadata.roof_names,
      window: metadata.window_name,
    };
    const suppliedBundleName = overrides.bundleName;
    const bundleName = (
      suppliedBundleName?.trim()
      || getDormerBundleName(anchor)
      || metadata.bundle_name
      || anchor.name
    ).trim();
    if (!bundleName) {
      throw plainMessageError('Enter a name for the dormer.');
    }
    if (suppliedBundleName !== undefined) {
      const duplicateNameIssue = getDormerBundleNameIssue(bundleName, metadata.bundle_id);
      if (duplicateNameIssue) {
        throw plainMessageError(duplicateNameIssue);
      }
    }

    const draftAt = (placementDefaults: DormerBundleParameters) => buildDormerBundleDraft({
      host,
      dormerType: nextParameters.dormerType,
      windowCenterPlanPoint: nextParameters.windowCenterPlanPoint,
      placementDefaults,
      names,
      bundleName,
      bundleId: metadata.bundle_id,
      floors,
      thermalOverrides: overrides.thermalOverrides ?? metadata.thermal_overrides,
      globalOrientationOffset: geometryStore.getState().globalOrientationOffset,
      elements: Object.values(geometryStore.getState().elementsById),
      omitFrameAreaFraction: constructionBands,
    });
    // A draft refused in words (a window that does not fit its wall) draws no dormer; its refusal is shown unless a
    // typed pitch is the cause, below.
    let refusal: unknown = null;
    const drawsAt = (placementDefaults: DormerBundleParameters) => {
      try {
        return draftAt(placementDefaults);
      } catch (error) {
        if (!isPlainMessageError(error)) throw error;
        refusal ??= error;
        return null;
      }
    };
    const draft = drawsAt(nextParameters);
    const refused = refusal;

    // A mono roof steeper than the slope takes draws no dormer: the refusal names the steepest pitch that draws one.
    const typedPitch = overrides.parameters?.dormerRoofPitch;
    if (!draft && nextParameters.dormerType === 'mono-pitch' && typedPitch !== undefined) {
      let [low, high] = [0, typedPitch];
      if (drawsAt({ ...nextParameters, dormerRoofPitch: low })) {
        while (high - low > 0.005) {
          const mid = (low + high) / 2;
          if (drawsAt({ ...nextParameters, dormerRoofPitch: mid })) low = mid; else high = mid;
        }
        const steepest = Math.floor(low * 100) / 100;
        throw plainMessageError(dormerTypedSizeRefusal(bundleName, host.name, { key: 'dormerRoofPitch', label: 'roof pitch', unit: '°', asked: typedPitch, drawn: steepest }, false));
      }
    }
    if (refused) throw refused;
    if (!draft) {
      // A dual or hip roof keeps its pitch and lowers the front wall to fit (`resolveDormerGeometry`). It fails when its
      // ridge rises too high for the slope, or too little to make a roof (a narrow or low-pitch dormer), so the advice
      // names both ways to change it.
      throw plainMessageError(nextParameters.dormerType === 'hip' || nextParameters.dormerType === 'gable-front'
        ? `'${bundleName}' does not fit on '${host.name}' with a roof pitch of ${roundToTwoDecimals(nextParameters.gableRoofPitch)}°. Change the roof pitch or the dormer width, or move it down the slope.`
        : `'${bundleName}' does not fit on '${host.name}' at these sizes. Make it narrower or lower, or move it down the slope.`);
    }

    // A size this edit typed that the slope or front wall cannot take is refused, never drawn smaller than typed. Other
    // sizes are drawn to fit and show in their fields; a rename, a host or a fabric edit types none. A roof part drawn
    // again under the dormer keeps the typed sizes too, or leaves the dormer on no slope (`dormerOnHost`).
    const typedChange = dormerSizeChange(nextParameters, draft.parameters, new Set(typedNow));
    if (typedChange) {
      const tallest = draftAt({ ...nextParameters, frontWallHeight: 99 })?.parameters.frontWallHeight;
      const frontCanRise = tallest !== undefined && tallest > draft.parameters.frontWallHeight + 0.006;
      throw plainMessageError(dormerTypedSizeRefusal(bundleName, host.name, typedChange, frontCanRise));
    }
    // No edit that draws the dormer again changes a size typed in an earlier edit: it is refused with the cause.
    const shape = overrides.parameters?.dormerType;
    const keptChange = dormerSizeChange(nextParameters, draft.parameters, new Set(typedBefore));
    if (keptChange) {
      const typed = typedNow[0];
      const edit = shape
        ? { name: `Dormer shape ${DORMER_SHAPES.find((item) => item.value === shape)?.label ?? shape}`, redo: 'change the Dormer shape' }
        : typed
          ? { name: `A ${dormerSizeText(typed, nextParameters[typed])}`, redo: `enter the ${dormerSizeText(typed, nextParameters[typed])} again` }
          // A dormer a roof redraw left on no slope (`dormerOnHost`) moves to the slope chosen, its own included.
          : overrides.hostName !== undefined && (host.name !== metadata.host_element_name || !anchor.parent_element)
            ? { name: `Moving the dormer to '${host.name}'`, redo: `choose '${host.name}' in On` }
            : { name: 'This change', redo: 'make the change again' };
      throw plainMessageError(dormerKeptSizeRefusal(bundleName, edit, keptChange, {
        asked: nextParameters.frontWallHeight,
        drawn: draft.parameters.frontWallHeight,
      }));
    }

    const zoneId = host.zoneId || elementZoneId || anchor.zoneId;
    const floorId = host.floorId || elementFloorId || anchor.floorId;

    updateElement(anchorId, {
      name: names.frontWall,
      zoneId,
      floorId,
      parent_element: host.name,
      ...draft.frontWall,
      extra_json: mergeDormerExtraJson(anchor.extra_json, draft.frontWall.extra_json),
    });

    const existingChildrenByName = new Map(
      Object.values(elementsById)
        .filter((element) => element.id !== anchorId)
        .map((element) => [element.name, element] as const),
    );

    const siblingDefinitions = draft.members.filter((member) => member.role !== 'front-wall-anchor');
    const expectedMemberNames = new Set(draft.members.map((member) => member.name));
    const gone = Object.values(elementsById)
      .filter((element) => element.id !== anchorId)
      .filter((element) => getDormerBundleInfo(element)?.bundle_id === metadata.bundle_id)
      .filter((element) => !expectedMemberNames.has(element.name))
      .map((element) => element.id);
    const now = geometryStore.getState();
    const bridges = bridgesGoneWith(now.elementsById, gone);
    if (gone.length) now.removeElements([...gone, ...bridges]);
    if (bridges.length) showNotice(bridgesGoneLines(bundleName, bridges.map((id) => now.elementsById[id]!.name)).join(' '));

    siblingDefinitions.forEach((definition) => {
      const existingChild = existingChildrenByName.get(definition.name);
      const payload = {
        name: definition.name,
        // Its type is the user's once drawn: a side wall made a party wall stays one.
        type: getDormerBundleInfo(existingChild)?.bundle_id === metadata.bundle_id ? existingChild!.type : definition.type,
        zoneId,
        floorId,
        parent_element: definition.parent,
        ...definition.updates,
        extra_json: mergeDormerExtraJson(
          existingChild?.extra_json,
          definition.updates.extra_json,
        ),
      };

      if (existingChild) {
        updateElement(existingChild.id, payload as Partial<Element>, true);
      } else {
        addElement(payload as Omit<Element, 'id'>);
      }
    });

    const geometryState = geometryStore.getState();
    const regeneratedElementIds = geometryState.elementIds.filter((id) => {
      const element = geometryState.elementsById[id];
      return getDormerBundleInfo(element)?.bundle_id === metadata.bundle_id;
    });
    setSelectedElementIds(regeneratedElementIds);
    setSelection({ type: 'dormer', id: metadata.bundle_id });
  };

  const handleDuplicateDormerBundle = (anchorId: string) => {
    const anchor = getElementById(anchorId);
    if (!anchor || anchor.type !== 'BuildingElementOpaque') {
      throw new Error('Dormer anchor element not found.');
    }

    const metadata = getDormerBundleMetadata(anchor);
    if (!metadata) {
      throw new Error('This element is not a dormer anchor.');
    }
    const shape = metadata.dormerType;
    if (!shape) throw plainMessageError('Choose the Dormer shape.');

    const hostName = (metadata.host_element_name || anchor.parent_element || '').trim();
    const host = Object.values(elementsById).find(
      (element) => element.type === 'BuildingElementOpaque' && element.name === hostName,
    );
    if (!host || !isValidDormerHost(host, geometryStore.getState().globalOrientationOffset)) {
      throw plainMessageError((host && dormerOnDormerProblem(host, 'Choose a roof slope in On.')) || 'Put the dormer on a sloped roof.');
    }

    const existingNames = Object.values(elementsById)
      .map((element) => element.name)
      .filter((name): name is string => Boolean(name));

    const seenBundleIds = new Set<string>();
    const existingBundleNames = Object.values(elementsById)
      .flatMap((element) => {
        const bundleInfo = getDormerBundleMetadata(element);
        if (!bundleInfo || seenBundleIds.has(bundleInfo.bundle_id)) return [];
        seenBundleIds.add(bundleInfo.bundle_id);
        const bundleName = getDormerBundleName(element)?.trim();
        return bundleName ? [bundleName] : [];
      });

    const placementDefaults = {
      dormerWidth: metadata.dormerWidth,
      dormerDepth: metadata.dormerDepth,
      frontWallHeight: metadata.frontWallHeight,
      dormerRoofPitch: metadata.dormerRoofPitch,
      gableRoofPitch: metadata.gableRoofPitch,
      isUnheatedPitchedRoof: metadata.isUnheatedPitchedRoof,
      ...dormerWindowsNow(elementsById, metadata.bundle_id),
      windowWidth: metadata.windowWidth,
      windowHeight: metadata.windowHeight,
      windowSillHeight: metadata.windowSillHeight,
      frameAreaFraction: metadata.frameAreaFraction,
      typedSizes: metadata.typedSizes,
    };

    const duplicateOffsets = [
      { x: 0.5, y: 0.5 },
      { x: 0.35, y: 0.35 },
      { x: -0.5, y: 0.5 },
      { x: 0.5, y: -0.5 },
    ];

    const duplicateDraft = duplicateOffsets
      .map(({ x, y }) =>
        buildDormerBundleDraft({
          host,
          dormerType: shape,
          windowCenterPlanPoint: {
            x: metadata.windowCenterPlanPoint.x + x,
            y: metadata.windowCenterPlanPoint.y + y,
          },
          existingNames,
          existingBundleNames,
          placementDefaults,
          floors,
          thermalOverrides: metadata.thermal_overrides,
          globalOrientationOffset: geometryStore.getState().globalOrientationOffset,
          omitFrameAreaFraction: constructionBands,
          elements: Object.values(geometryStore.getState().elementsById),
        }),
      )
      // A copy keeps the dormer's sizes: a place where the slope would change one is passed over.
      .find((draft): draft is NonNullable<typeof draft> => draft != null
        && !dormerSizeChange({ ...metadata, dormerType: shape, ...placementDefaults }, draft.parameters));

    if (!duplicateDraft) {
      throw plainMessageError('Vulcan cannot place a copy of the dormer on this roof. Move the dormer, then try again.');
    }

    const zoneId = host.zoneId || elementZoneId || anchor.zoneId;
    const floorId = host.floorId || elementFloorId || anchor.floorId;

    // Each member takes the type of the member in its place: a party side wall copies as one.
    const sources = Object.values(elementsById).filter((element) => getDormerBundleInfo(element)?.bundle_id === metadata.bundle_id);
    duplicateDraft.members.forEach((member) => {
      addElement({
        name: member.name,
        type: sources.find((element) => getDormerBundleInfo(element)!.role === member.role)?.type ?? member.type,
        zoneId,
        floorId,
        parent_element: member.parent === host.name ? host.name : member.parent,
        ...member.updates,
      } as Omit<Element, 'id'>);
    });

    const geometryState = geometryStore.getState();
    const duplicatedElementIds = geometryState.elementIds.filter((id) => {
      const element = geometryState.elementsById[id];
      return getDormerBundleMetadata(element)?.bundle_id === duplicateDraft.bundleId;
    });
    setSelectedElementIds(duplicatedElementIds);
    setSelection({ type: 'dormer', id: duplicateDraft.bundleId });
  };

  const commitDormerAnchorChanges = (
    overrides: {
      bundleName?: string;
      hostName?: string;
      parameters?: Partial<DormerBundleParameters>;
      thermalOverrides?: DormerThermalOverrides;
    } = {},
    /**
     * A field edit's keystroke (`quiet`) draws from the dormer as the edit began (`base`); its refusal shows on Enter or
     * blur. `restore`: an earlier keystroke of the edit drew the dormer, so a refusal draws it back as the edit began.
     */
    edit: { base?: DormerBundleMetadata; quiet?: boolean; restore?: boolean } = {},
  ): boolean => {
    if (!selection.id || !selectedIsDormerAnchor) return false;
    try {
      regenerateDormerAnchor(selection.id, overrides, edit.base);
      setDormerError(null);
      // Any edit draws the dormer on its slope: On shows it, also for a dormer that was on none.
      wallShared.setParentElement(getElementById(selection.id)?.parent_element ?? '');
      // A size drawn to fit the slope shows in its field.
      const drawn = getDormerBundleMetadata(getElementById(selection.id) ?? null);
      if (drawn) showDormerSizes(drawn, new Set(Object.keys(overrides.parameters ?? {})));
      return true;
    } catch (error) {
      // The dormer stays as it was, and the panel says why. A shape, space below, host or name it could not take goes
      // back to the dormer's own in its field; a typed size stays in its field with the reason, and the next edit that
      // succeeds shows the stored size there (`showDormerSizes`).
      // Only a keystroke of this edit that drew the dormer is drawn back: with none drawn, nothing changes (no undo step).
      if (edit.restore && edit.base) regenerateDormerAnchor(selection.id, {}, edit.base);
      const anchor = getElementById(selection.id) ?? null;
      const stored = getDormerBundleMetadata(anchor);
      if (overrides.parameters?.dormerType && stored) setSelectedDormerType(stored.dormerType);
      if (overrides.parameters?.isUnheatedPitchedRoof !== undefined && stored) setDormerRoofIsUnheatedPitchedRoof(!!stored.isUnheatedPitchedRoof);
      // On goes back to the slope the dormer stands on: none for a dormer a roof redraw left on no slope.
      if (overrides.hostName !== undefined) wallShared.setParentElement(anchor?.parent_element ?? '');
      const storedName = getDormerBundleName(anchor);
      if (overrides.bundleName !== undefined && storedName) setElementName(storedName);
      if (edit.quiet) return false;
      console.error(error);
      setDormerError(shownErrorText(error, 'Vulcan could not change the dormer. Try again.'));
      return false;
    }
  };

  /**
   * Yes adds the front or side windows fresh; No removes them in one undo step, with what they host
   * (their shading and vents), so nothing is left without its window. Undo is offered when they hold
   * the assessor's own values or host anything.
   */
  const setDormerWindows = (which: 'front' | 'side', on: boolean) => {
    if (!selection.id || !selectedIsDormerAnchor) return;
    const parameters = which === 'front' ? { frontWindow: on } : { sideWindows: on };
    const metadata = getDormerBundleMetadata(selectedElement);
    if (on || !metadata) {
      commitDormerAnchorChanges({ parameters });
      return;
    }
    const state = geometryStore.getState();
    const windows = getDormerWindowMembers(state.elementsById, metadata.bundle_id, which === 'front' ? FRONT_WINDOW_ROLES : SIDE_WINDOW_ROLES);
    const hosted = collectDeletedWithHosts(state.elementsById, windows.map((window) => window.id));
    const shared = metadata.thermal_overrides.window ?? {};
    const ownValues = windows.some((window) => Object.keys(window.extra_json ?? {}).some((key) => key !== 'dormer_bundle' && !(key in shared)));
    const change = () => {
      commitDormerAnchorChanges({ parameters });
      // Only once the windows are gone: a dormer that could not change keeps them and what they host.
      if (getDormerWindowMembers(geometryStore.getState().elementsById, metadata.bundle_id, which === 'front' ? FRONT_WINDOW_ROLES : SIDE_WINDOW_ROLES).length === 0 && hosted.length) {
        geometryStore.getState().removeElements(hosted);
      }
    };
    const bridges = bridgesGoneLines(metadata.bundle_name, bridgesGoneWith(state.elementsById, windows.map((window) => window.id)).map((id) => state.elementsById[id]!.name));
    if (ownValues || hosted.length) {
      changeWithUndo(geometryStore, [which === 'front' ? `Removed the front window of '${metadata.bundle_name}'.` : `Removed the side windows of '${metadata.bundle_name}'.`, ...bridges].join(' '), change);
    } else {
      change();
    }
  };

  // The dormer as a size field's edit began: each keystroke draws from it with the value typed so far, so a partial
  // value ("1" on the way to "1.25") never fits the other sizes to it. Enter or blur ends the edit.
  // A holder, not a ref: the field hooks take these callbacks during render, and they read it only on an event.
  // Its `id` is the dormer anchor it was taken from: another dormer's base is never drawn here. `drawn`: a keystroke of
  // the edit drew the dormer.
  const [fieldEdit] = useState<{ id: string | null; base: DormerBundleMetadata | null; drawn: boolean }>(() => ({ id: null, base: null, drawn: false }));
  const commitDormerNumericParameter =
    <K extends keyof DormerBundleParameters>(key: K) =>
    (value: number | '', trigger: NumericDraftCommitTrigger) => {
      const id = selection.id || null;
      const held = fieldEdit.id === id && fieldEdit.base ? fieldEdit : null;
      const base = held?.base ?? getDormerBundleMetadata(id ? getElementById(id) ?? null : null) ?? undefined;
      const restore = !!held?.drawn;
      const keep = (drawn: boolean) => Object.assign(fieldEdit, trigger === 'change' ? { id, base: base ?? null, drawn } : { id: null, base: null, drawn: false });
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        keep(restore);
        return;
      }
      // A refused keystroke draws the dormer back as the edit began, so nothing of the edit is drawn after it.
      keep(commitDormerAnchorChanges({
        parameters: { [key]: value } as Partial<DormerBundleParameters>,
      }, { base, quiet: trigger === 'change', restore }));
    };

  const dormerWidthInput = useDecimalInput(
    PLACED.dormerWidth,
    commitDormerNumericParameter('dormerWidth'),
    { commitOnChange: true, formatOnBlur: 'preserve' },
  );
  const dormerFrontWallHeightInput = useDecimalInput(
    PLACED.frontWallHeight,
    commitDormerNumericParameter('frontWallHeight'),
    { commitOnChange: true, formatOnBlur: 'preserve' },
  );
  const dormerRoofPitchInput = useDecimalInput(
    PLACED.dormerRoofPitch,
    commitDormerNumericParameter('dormerRoofPitch'),
    { commitOnChange: true, formatOnBlur: 'preserve' },
  );
  const gableRoofPitchInput = useDecimalInput(
    PLACED.gableRoofPitch,
    commitDormerNumericParameter('gableRoofPitch'),
    { commitOnChange: true, formatOnBlur: 'preserve' },
  );
  const dormerWindowWidthInput = useDecimalInput(
    PLACED.windowWidth,
    commitDormerNumericParameter('windowWidth'),
    { commitOnChange: true, formatOnBlur: 'preserve' },
  );
  const dormerWindowHeightInput = useDecimalInput(
    PLACED.windowHeight,
    commitDormerNumericParameter('windowHeight'),
    { commitOnChange: true, formatOnBlur: 'preserve' },
  );
  const dormerWindowSillHeightInput = useDecimalInput(
    PLACED.windowSillHeight,
    commitDormerNumericParameter('windowSillHeight'),
    { commitOnChange: true, formatOnBlur: 'preserve' },
  );
  const dormerFrameAreaFractionInput = useDecimalInput(
    PLACED.frameAreaFraction,
    commitDormerNumericParameter('frameAreaFraction'),
    { commitOnChange: true, formatOnBlur: 'preserve' },
  );
  const dormerRoofPitch = numericDraftValueOrDefault(dormerRoofPitchInput.value, PLACED.dormerRoofPitch);
  const gableRoofPitch = numericDraftValueOrDefault(gableRoofPitchInput.value, PLACED.gableRoofPitch);

  /** The fields show the sizes the dormer is drawn at, except `typing`: the field being typed keeps its draft. */
  const showDormerSizes = (dormerMetadata: DormerBundleMetadata, typing: ReadonlySet<string> = new Set()) => {
    const show = (key: keyof DormerBundleParameters, input: { setValue: (value: number) => void }) => {
      if (!typing.has(key)) input.setValue(roundToTwoDecimals(dormerMetadata[key] as number));
    };
    show('dormerWidth', dormerWidthInput);
    show('frontWallHeight', dormerFrontWallHeightInput);
    show('dormerRoofPitch', dormerRoofPitchInput);
    show('gableRoofPitch', gableRoofPitchInput);
    show('windowWidth', dormerWindowWidthInput);
    show('windowHeight', dormerWindowHeightInput);
    show('windowSillHeight', dormerWindowSillHeightInput);
    show('frameAreaFraction', dormerFrameAreaFractionInput);
  };

  const hydrateDormerMetadata = (element: Element) => {
    const dormerMetadata = getDormerBundleMetadata(element);
    if (!dormerMetadata) return;
    setDormerError(null);
    setRoofOpen(false);
    setSelectedDormerType(dormerMetadata.dormerType);
    setDormerRoofIsUnheatedPitchedRoof(!!dormerMetadata.isUnheatedPitchedRoof);
    showDormerSizes(dormerMetadata);
  };

  const resetDormer = () => {
    // Preserved verbatim (see header's (g).2 verdict — NOT fixed
    // speculatively): only dormerRoofIsUnheatedPitchedRoof is reset here,
    // exactly as legacy resetFormFields did.
    setDormerRoofIsUnheatedPitchedRoof(false);
  };

  // The part editor's slots (as the roof, bay and conservatory): the host, the shape, the
  // measurements in HEM:EPC's terms and the window, each a labelled field.
  const roofOpen = roofEdit || selectedDormerType === undefined;
  const pitchInput = selectedDormerType === 'mono-pitch' ? dormerRoofPitchInput : gableRoofPitchInput;
  // Only a sloped roof can be an unheated pitched roof (`isSlopedPitch`, as `notPitchedRoofPatch`): a level roof is not asked.
  const roofIsSloped = selectedDormerType !== undefined && selectedDormerType !== 'flat' && isSlopedPitch(selectedDormerType === 'mono-pitch' ? dormerRoofPitch : gableRoofPitch);
  const roofSummary = selectedDormerType === undefined ? 'Shape not set' : [
    DORMER_SHAPES.find((shape) => shape.value === selectedDormerType)?.label,
    selectedDormerType === 'flat' ? null : `${roundToTwoDecimals(selectedDormerType === 'mono-pitch' ? dormerRoofPitch : gableRoofPitch)}°`,
    roofIsSloped && dormerRoofIsUnheatedPitchedRoof ? 'unheated' : 'heated',
  ].filter(Boolean).join(' · ');
  const renderDormerBundleEditor = (): ReactNode => (
    <div className="part-editor__body">
      {field('On', 'on', (
        <ParentElementDropdown
          value={wallShared.parentElement}
          onChange={(value) => {
            wallShared.setParentElement(value);
            commitDormerAnchorChanges({ hostName: value });
          }}
          elementType={elementType}
          zoneId={elementZoneId}
          placeholder="Choose"
          only={(parent) => isValidDormerHost(parent, geometryStore.getState().globalOrientationOffset)}
          selfId={selection.type === 'element' ? selection.id : undefined}
        />
      ))}
      <div className="part-editor__two" data-message-row>
        {field('Width', 'width', <StandardInput {...numericInputProps(dormerWidthInput)} unit={fieldUnit('width')} variant="ghost" size="md" />)}
        {field('Front height', 'frontHeight', <StandardInput {...numericInputProps(dormerFrontWallHeightInput)} unit={fieldUnit('height')} variant="ghost" size="md" />, 'front_wall_height')}
      </div>
      {/* The roof in one row, as a part's roof row: its shape, pitch and the space below, with Edit to change them. */}
      {field('Roof', 'roof', (
        <div className="part-editor__roof-row">
          <span>{roofSummary}</span>
          {selectedDormerType === undefined ? null : (
            <button type="button" className="field-source-note__link" aria-expanded={roofOpen} onClick={() => setRoofOpen(!roofEdit)}>
              {roofOpen ? 'Close' : 'Edit ›'}
            </button>
          )}
        </div>
      ))}
      {roofOpen ? (
        <>
          {field('Dormer shape', 'shape', (
            <CompactSegmentedControl<DormerType | ''>
              ariaLabel="Dormer shape"
              value={selectedDormerType ?? ''}
              options={DORMER_SHAPES}
              onChange={(value) => {
                if (!value) return;
                setSelectedDormerType(value);
                commitDormerAnchorChanges({ parameters: { dormerType: value } });
              }}
            />
          ), 'dormer_shape')}
          {selectedDormerType === undefined || selectedDormerType === 'flat' ? null : (
            <div className="part-editor__two" data-message-row>
              {field('Roof pitch', 'roofPitch', <StandardInput {...numericInputProps(pitchInput)} unit="°" variant="ghost" size="md" />)}
            </div>
          )}
          {roofIsSloped ? field('Space below', 'roofSpace', (
            <CompactSegmentedControl
              ariaLabel="Dormer roof"
              value={dormerRoofIsUnheatedPitchedRoof ? 'unheated' : 'heated'}
              options={[{ value: 'heated', label: 'Heated' }, { value: 'unheated', label: 'Unheated pitched' }]}
              onChange={(value) => {
                setDormerRoofIsUnheatedPitchedRoof(value === 'unheated');
                commitDormerAnchorChanges({ parameters: { isUnheatedPitchedRoof: value === 'unheated' } });
              }}
            />
          )) : null}
        </>
      ) : null}
      {/* A shape or size the slope cannot take says why here. */}
      {dormerError ? <div className="field-source-note part-editor__notice" role="alert">{dormerError}</div> : null}
      <div className="part-editor__divider" />
      {field('Front window', 'frontWindow', (
        <CompactSegmentedControl
          ariaLabel="Front window"
          value={dormerFrontWindow ? 'yes' : 'no'}
          // The existing-building EPC needs a front window in each dormer (`hemie.rs` `dormer`).
          options={[{ value: 'yes', label: 'Yes' }, constructionBands
            ? { value: 'no', label: 'No', disabled: !!dormerFrontWindow, title: 'HEM:EPC needs a front window in each dormer.' }
            : { value: 'no', label: 'No' }]}
          onChange={(value) => setDormerWindows('front', value === 'yes')}
        />
      ), 'front_window')}
      {/* The side windows take the front window's size, so its size shows while either is there. */}
      {dormerFrontWindow || dormerSideWindows ? <>
      <div className="part-editor__two" data-message-row>
        {field('Window width', 'windowWidth', <StandardInput {...numericInputProps(dormerWindowWidthInput)} unit={fieldUnit('width', 'BuildingElementTransparent')} variant="ghost" size="md" />)}
        {field('Window height', 'windowHeight', <StandardInput {...numericInputProps(dormerWindowHeightInput)} unit={fieldUnit('height', 'BuildingElementTransparent')} variant="ghost" size="md" />)}
      </div>
      <div className="part-editor__two" data-message-row>
        {field('Sill height', 'sillHeight', <StandardInput {...numericInputProps(dormerWindowSillHeightInput)} unit={fieldUnit('base_height', 'BuildingElementTransparent')} variant="ghost" size="md" />)}
        {!constructionBands
          ? field('Frame fraction', 'frameFraction', <StandardInput {...numericInputProps(dormerFrameAreaFractionInput)} unit={fieldUnit('frame_area_fraction', 'BuildingElementTransparent')} variant="ghost" size="md" />)
          : null}
      </div>
      </> : null}
      {constructionBands ? field('Side windows', 'sideWindows', (
        <CompactSegmentedControl
          ariaLabel="Side windows"
          value={dormerSideWindows ? 'yes' : 'no'}
          options={[{ value: 'no', label: 'No side windows' }, { value: 'yes', label: 'Both sides' }]}
          onChange={(value) => setDormerWindows('side', value === 'yes')}
        />
      ), 'side_windows') : null}
    </div>
  );

  return {
    renderDormerBundleEditor,
    commitDormerAnchorChanges,
    handleDuplicateDormerBundle,
    getDormerBundleNameIssue,
    hydrateDormerMetadata,
    resetDormer,
  };
}
