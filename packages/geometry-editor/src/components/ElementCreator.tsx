// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { isRoofPlane } from '../lib/roofElement';
import { ElementKeptValues } from './KeptValuesLine';
import { readFiniteNumber, shownErrorText } from '../lib/jsonTypes';
import { presetGlazingLines } from '../lib/fieldDefault';
import { clearOwnPatch } from '../lib/modelPresets';
import { compactElementMessage } from '../geometry/validation/types';
import { useElementTypeOptions, usePlacementChoices, usePlacementWait, useTargetChoicesRetry, useUnsupportedChoices } from '../lib/useUnsupportedChoices';
import { excludedElementTypes, unsupportedReason } from '../lib/unsupportedChoices';
import React, { useState, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useCallback, useContext, useId, useSyncExternalStore } from 'react';
import ReactDOM from 'react-dom';
import './FilesDropdownPrimitives.css';
import './ElementCreator.css';
import { useShallow } from 'zustand/react/shallow';
import { roundToTwoDecimals, pitchFacing } from '../geometry/constants';
import {
  useGeometryStore,
  useGeometryStoreApi,
  APPLIANCE_KEYS,
  WET_EMITTER_TYPES,
  validateZone,
  isGlobalObject,
  getAdjacentPartyWallUiToggleLabel,
} from '../stores/geometryStore';
import { besideOnStorey, clearOfPoints } from '../lib/roofPart';
import { overStoreyWall } from '../lib/roofWallConstruction';
import { defaultCoordsMarker, WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR } from '../lib/overrideProvenance';
import {
  bindElementFormModule,
  type ElementFormInstance,
  type ElementFormMore,
  type ElementFormRenderCtx,
  type FieldId,
  type FieldLabelTarget,
  type FieldSourceOptions,
  type RenderFieldLabel,
} from './elementForms/types';
import { electricBatteryFormModule } from './elementForms/electricBattery';
import { elementTypeAvailability, simplifiedThermalBridgingOffered } from '../lib/schemaCache';
import { fieldLabel, sentenceCaseLabel, valueLabel } from '../lib/fieldPresentation';
import { plainLabel, resolveFieldLabelContent } from '../lib/schemaDescriptionOverrides';
import { thermalBridgeLinearFormModule } from './elementForms/thermalBridgeLinear';
import { thermalBridgePointFormModule } from './elementForms/thermalBridgePoint';
import { buildLightingPatch, lightingFormModule } from './elementForms/lighting';
import { applianceFormModule } from './elementForms/appliance';
import { hotWaterDemandFormModule } from './elementForms/hotWaterDemand';
import { onSiteGenerationFormModule } from './elementForms/onSiteGeneration';
import { windowShadingFormModule } from './elementForms/windowShading';
import { contextShadingFormModule } from './elementForms/contextShading';
import { ventsFormModule } from './elementForms/vents';
import { mechanicalVentilationFormModule } from './elementForms/mechanicalVentilation';
import { mechanicalVentilationDuctworkFormModule } from './elementForms/mechanicalVentilationDuctwork';
import { mechanicalVentilationTerminalFormModule } from './elementForms/mechanicalVentilationTerminal';
import { waterPipeworkFormModule } from './elementForms/waterPipework';
import { wetEmitterFormModule } from './elementForms/wetEmitter';
import { systemPresetLabel, systemFormModule } from './elementForms/system';
import { positiveMessage, rangeMessage } from '../lib/rangeMessage';
import { useServiceLineFormState } from './elementForms/serviceLine';
import { primaryPipeJoinsPlant } from '../lib/mvhrDuctwork';
import { useWallSharedFormState } from './elementForms/wallShared';
import { buildingElementGroundFormModule } from './elementForms/buildingElementGround';
import { adjacentLikeElementFormModule } from './elementForms/adjacentLikeElement';
import { buildingElementTransparentFormModule } from './elementForms/buildingElementTransparent';
import { WindowWallLink } from './WindowWallLink';
import { getElementTypeMenuOption } from '../lib/elementTypeMetadata';
import { canChangeType, PART_NOT_COPIED, partDuplicateRefusal, typesKeepingPartShape } from '../lib/partGeometryLock';
import { DOOR_HOST_TYPES, openingHostTypes } from '../lib/snapUtils';
import { partOpeningRefusal, OPENING_TYPE_OPTIONS, wallOpeningKind, windowSections, withOpeningType } from '../lib/hemieBundles';
import { carryChangeLabel, carryChanges, carryPatch, matchingOpenings, openingKind } from '../lib/windowCarry';
import { buildingElementOpaqueFormModule } from './elementForms/buildingElementOpaque';
import { useWallFamilyFormState } from './elementForms/wallFamily';
import { useDormerBundleEditor } from './DormerBundleEditor';
import {
  useDecimalInput,
  numericInputProps,
  readExtraJsonRecord,
  formatToTwoDecimals,
} from './elementForms/formPrimitives';
// PR #31's pitchDraftInput/commitTypedPitch (useNumericDraftInput) landed in
// elementForms/wallShared.tsx instead of here — see that file's own import comment for why.
import { SecurityRiskField } from './elementForms/WindowOpeningParts';
import {
  useGeometrySchemaPort,
  useGeometrySourceComparisonPort,
} from '../../../geometry-editor-host/src/editorServicePorts';
import type { GeometrySourceComparisonPort } from '../../../geometry-editor-host/src/sourceComparisonPort';
import { getElementShape, isTypeShapeCompatible, convertShapeCoordinates, typeChangePatch, type CanvasShape } from '../lib/shapeUtils';
import { isOrientationPitchAxis } from '../lib/slopePitchAxis';
import { resolveIssueTarget } from '../lib/issueTarget';
import { targetBlockedFields, targetValidationIssues } from '../lib/buildErrorDisplay';
import { changedSinceCheck, drawingChangedSinceCheck, pvShadingNow } from '../types/buildErrors';
import { fabricPresetForTarget } from '../lib/fabricPreset';
import { elementFieldIssues, elementIssues } from '../lib/elementIssues';
import {
  isVulcanUiPartyFloorElement,
  VULCAN_UI_PARTY_ELEMENT_KEY,
} from '../lib/assemblyMaterialFabric';
import { useHeatSourceLink } from './useHeatSourceLink';
import { generateUniqueElementName } from '../lib/elementAutoNaming';
import {
  ADJACENT_LIKE_ELEMENT_TYPES,
  isAdjacentLikeElement,
} from '../lib/elementArea';
import {
  isLibraryPresetName,
  presetFileStem,
  presetNameNoLettersMessage,
  presetSameFileMessage,
  readPresetLabel,
  samePresetName,
  libraryPresetNameMessage,
  listElementPresetOptions,
  presetNameExistsMessage,
} from '../geometry/parameterLibraryCatalog';
import {
  calculateDerivedFloorArea,
  partyElementPitchKeepingSurface,
  calculateDerivedBaseHeight,
  calculateBaseHeightPatchForFloorMove,
  withEffectiveStoreyHeights,
  LABEL_AREA_SOURCE,
  ZONE_SOURCES,
} from '../lib/zoneDerivation';
import {
  deriveTransparentOpeningDerivedValues,
} from '../lib/transparentOpeningDerivedFields';
import { presetFileOf, presetValuesFor } from '../lib/elementPresetFields';
import { PresetChooser } from './PresetChooser';
import { useModelPresetChooser } from '../hooks/useModelPresetChooser';
import { elementBaseElevationMForTb } from '../lib/geometry3dMapper';
import {
  GROUND_U_VALUE_MANUAL_KEY,
} from '../lib/groundSuspendedFabricSync';
import {
  computeGroundUValueFromElementModel,
  groundUWholeBasement,
} from '../lib/groundFloor';
import { groundUValueBasis } from '../lib/groundFloorArea';
import type {
  BuildingElementOpaque,
  BuildingElementTransparent,
  OnSiteGeneration,
  SpaceLabel,
  ThermalBridgeLinear,
  ElementType,
  Element,
  WetEmitter,
  Zone,
} from '../geometry/types';
import {
  thermalBridgeLinearHasPositiveRun,
} from '../lib/thermalBridgeLinearGeometry';
import {
  isServiceLineElementType,
  serviceLineModeFromShapeValue,
  serviceLineShapeValueForMode,
} from '../lib/serviceLineDrawModes';
import { coordinateZForFloor, getElementCanvasFloorZValue, mergeServiceLineExtraJsonFloorId } from '../lib/elementCanvasFloor';
import {
  getParentControlledFloorZ,
  isElementFloorControlledByParent,
} from '../lib/parentControlledFloor';
import { useKeyedState } from '../hooks/useKeyedState';
import { useFabricPresetRulesVersion } from '../hooks/useFabricPresetRulesVersion';
import { Labelled } from './PartFieldLabel';
import { entryMethod, hemieWallFieldPlacement, hemieWallMoreLabels, inferThermalEntry, statesThermalValue, switchClears, takesConstructionResistance, thermalEntries, thermalEntrySwitchPatch, thermalMethodElementType, thermalMethods, windowEnteredFields, type ThermalEntry, type ThermalMethod } from '../lib/thermalMethod';
import { ResetFieldButton } from './ResetFieldButton';
import { assemblyPitchDegForElement, inferOpaqueSubtype } from '../lib/assemblyFabric';
import { ThermalMethodControl } from './ThermalMethodControl';
import { BackToAll } from './BackToAll';
import { changeWithUndo, showNotice } from '../lib/undoToast';
import { elementIssueActions, takeSpaceLabels } from '../lib/elementIssueActions';
import { presetFailureReason } from '../geometry/parameterLibraryCatalog';
import { usesEpcGlobalValues } from '../lib/globalSettingsValidation';
import { useTargetRules, useTargetValidationFlags } from '../hooks/useTargetRules';
import { fabricRow } from '../lib/fabricRows';
import { fabricModelOf, isHemieLayeredWall, hemieConstructionType, hemieElementDefaults, hemieHeatCapacityBands, hemieMoreKeys, hemieMoreLabels, hemieOutsideSurface, sharedRoofPlanes, statedBuildType } from '../lib/hemieFabric';
import { windowSourceValue, withoutUnchosenRisk } from '../lib/windowSecurityRisk';
import { backWords, lowerFirst } from '../lib/bulkValues';
import {
  drawnLineBearing360,
  effectiveDrawnBearing,
  orientation360SlopedFromFirstEdge,
} from '../lib/openingSegmentOutward';
import {
  getPvFootprintDimensionsFromPreset,
  readPvFootprintFlags,
  rebuildPvRectangleFromBottomEdge,
  pvDimensionNotes,
} from '../lib/pvPanelFootprint';
import { deriveFromHostRoof } from '../lib/pvHostDerivation';
import { moveOpeningToHost } from '../lib/openingMove';
import { fhsFloorCodeForCanvasFloor } from '../lib/storeySemantics';
import { useFloorLabel } from '../hooks/useFloorLabel';
import {
  baseForHeightOnWall,
  getParentByName,
  buildHostedLinearParentPatch,
  heightOnWall,
  hostFacing,
  openingTooWide,
} from '../lib/parentOrientation';
import type { MvhrDuctRole, MvhrTerminalRole } from '../lib/mvhrRoles';
import { useMvhrDuctTerminalManager } from './MvhrDuctTerminalManager';
import {
  computeAutoDormerBundleName,
  getDormerBundleElementIds,
  DORMER_SECTION_ROLES,
  getDormerBundleInfo,
  getDormerBundleMetadata,
  getDormerBundleName,
  getDormerThermalOverrideExtraJson,
  getDormerWindowMembers,
  dormerThermalOverrideAfterEdit,
  isDormerAnchorElement,
  isDormerBundleNameManual,
  type DormerBundleRole,
  type DormerThermalOverrides,
  type DormerThermalSectionKey,
} from '../lib/dormerGeometry';
import {
  emptyGeometryInspectorContributions,
  GeometryInspectorEvidenceContext,
  targetSchemaMode,
  unavailableGeometryWorkspaceResourcePort,
  type GeometryFieldPut,
  type GeometryInspectorContributions,
  type GeometryWorkspaceResourcePort,
} from '../../../geometry-editor-host/src';
import {
  type ExternalDetailCataloguePort,
} from '../geometry/thermalBridge/externalDetailContracts';

const ELEMENT_NAME_INPUT_ID = 'geometry-element-name-input';
const CREATE_SPACE_HEAT_SYSTEM_OPTION = '__create_space_heat_system__';
const DEFAULT_WET_DISTRIBUTION_PRESET_ID = 'wet_distribution';

type SpaceHeatSystemEmitterDropdownProps = {
  linkedEmitters: Element[];
  availableEmitters: Element[];
  onToggleEmitter: (emitterId: string, checked: boolean) => void;
  onCreateEmitter: (subcategory: WetEmitterSubcategory) => void;
};

type WetEmitterSubcategory = WetEmitter['subcategory'];

/** An emitters menu row: hover or focus lights its emitter (the standard link's hover). */
function EmitterRow({ emitterId, label, checked, onToggle }: { emitterId: string; label: string; checked: boolean; onToggle: (checked: boolean) => void }) {
  return (
    <ContainedClickLabel
      className={`files-dropdown-item space-heat-emitter-dropdown__row${checked ? ' space-heat-emitter-dropdown__row--checked' : ''}`}
      {...useLinkLight([emitterId])}
    >
      {/* react-doctor-disable-next-line react-doctor/control-has-associated-label -- the ContainedClickLabel around it is a <label>; React Doctor does not read it as one. */}
      <input // eslint-disable-line vulcan/design-system-controls -- a multi-select list: each row links an emitter
        type="checkbox"
        checked={checked}
        onChange={(event) => onToggle(event.currentTarget.checked)}
      />
      <span className="space-heat-emitter-dropdown__label">{label}</span>
    </ContainedClickLabel>
  );
}

const SpaceHeatSystemEmitterDropdown: React.FC<SpaceHeatSystemEmitterDropdownProps> = ({
  linkedEmitters,
  availableEmitters,
  onToggleEmitter,
  onCreateEmitter,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const unsupportedChoices = useUnsupportedChoices();
  const [menuPosition, setMenuPosition] = useState({ x: 0, y: 0, width: 0, maxHeight: 320 });
  const [isPositioned, setIsPositioned] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const linkedIds = useMemo(() => new Set(linkedEmitters.map((emitter) => emitter.id)), [linkedEmitters]);
  // Hover or focus on the trigger lights the linked emitters; on a row, that emitter (the standard link's hover).
  const lightLinked = useLinkLight([...linkedIds]);
  const emitterRows = useMemo(() => {
    const seen = new Set<string>();
    return [...linkedEmitters, ...availableEmitters].filter((emitter) => {
      if (seen.has(emitter.id)) return false;
      seen.add(emitter.id);
      return true;
    });
  }, [availableEmitters, linkedEmitters]);

  const triggerText = linkedEmitters.length > 0
    ? `${linkedEmitters.length} emitter${linkedEmitters.length === 1 ? '' : 's'} linked`
    : emitterRows.length > 0 ? 'Select linked emitters' : 'No emitters linked';

  const updateMenuPosition = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const viewportMargin = 12;
    const menuGap = 4;
    const maxHeight = Math.min(360, Math.max(220, window.innerHeight - rect.bottom - viewportMargin - menuGap));
    setMenuPosition({
      x: Math.max(viewportMargin, Math.min(rect.left, window.innerWidth - rect.width - viewportMargin)),
      y: rect.bottom + menuGap,
      width: rect.width,
      maxHeight,
    });
    setIsPositioned(true);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const t = setTimeout(updateMenuPosition, 0);
    window.addEventListener('scroll', updateMenuPosition, true);
    window.addEventListener('resize', updateMenuPosition);
    return () => {
      clearTimeout(t);
      window.removeEventListener('scroll', updateMenuPosition, true);
      window.removeEventListener('resize', updateMenuPosition);
    };
  }, [isOpen, updateMenuPosition]);

  useEffect(() => {
    if (!isOpen) return;
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setIsOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const menu = isOpen ? (
    <div
      ref={menuRef}
      className="files-dropdown space-heat-emitter-dropdown"
      style={{
        left: isPositioned ? menuPosition.x : -9999,
        top: isPositioned ? menuPosition.y : -9999,
        width: menuPosition.width,
        minWidth: menuPosition.width,
        maxWidth: menuPosition.width,
        maxHeight: menuPosition.maxHeight,
        position: 'fixed',
        zIndex: 10000,
        opacity: isPositioned ? 1 : 0,
        pointerEvents: isPositioned ? 'auto' : 'none',
        display: 'flex',
        flexDirection: 'column',
        boxSizing: 'border-box',
      }}
    >
      <div className="files-dropdown-content space-heat-emitter-dropdown__content">
        {emitterRows.length === 0 ? (
          <div className="files-dropdown-empty space-heat-emitter-dropdown__empty">
            No wet emitters in this zone.
          </div>
        ) : (
          emitterRows.map((emitter) => {
            const checked = linkedIds.has(emitter.id);
            const label = emitter.name?.trim() || 'WetEmitter';
            return (
              <EmitterRow
                key={emitter.id}
                emitterId={emitter.id}
                label={label}
                checked={checked}
                onToggle={(next) => onToggleEmitter(emitter.id, next)}
              />
            );
          })
        )}
      </div>
      <div className="space-heat-emitter-dropdown__footer">
        {WET_EMITTER_TYPES.map((subcategory) => {
          const unsupported = unsupportedReason(unsupportedChoices, 'WetEmitter', 'subcategory', subcategory);
          return (
            <Tooltip key={subcategory} tier="hint" text={unsupported ?? null}>
              <button
                type="button"
                className="files-dropdown-item space-heat-emitter-dropdown__create"
                // A type the target cannot run is not created, and says why.
                aria-disabled={unsupported ? true : undefined}
                onClick={() => {
                  if (unsupported) return;
                  onCreateEmitter(subcategory);
                  setIsOpen(false);
                }}
              >
                Create {valueLabel(subcategory).toLowerCase()}
              </button>
            </Tooltip>
          );
        })}
      </div>
    </div>
  ) : null;

  return (
    <div className="space-heat-emitter-dropdown__container">
      <button
        type="button"
        ref={triggerRef}
        className={`standard-dropdown standard-dropdown-md standard-dropdown-ghost space-heat-emitter-dropdown__trigger${isOpen ? ' space-heat-emitter-dropdown__trigger--open' : ''}`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={() => {
          if (!isOpen) setIsPositioned(false);
          setIsOpen(!isOpen);
        }}
        {...lightLinked}
      >
        <span className="space-heat-emitter-dropdown__trigger-text">{triggerText}</span>
      </button>
      {typeof document !== 'undefined' && menu ? ReactDOM.createPortal(menu, document.body) : null}
    </div>
  );
};

// formatToTwoDecimals moved to elementForms/formPrimitives.ts (slice-6 brief
// STAGE 6 constants dedup — imported above); was duplicated across four
// wall-family modules, see that file's own comment.

const calculateZoneVolume = (
  floorArea: number | string | undefined,
  height: number | string | undefined,
): number | undefined => {
  const parsedFloorArea = typeof floorArea === 'number' ? floorArea : parseFloat(String(floorArea ?? '')) || 0;
  const parsedHeight = typeof height === 'number' ? height : parseFloat(String(height ?? '')) || 0;

  if (!(parsedFloorArea > 0) || !(parsedHeight > 0)) {
    return undefined;
		      }

  return roundToTwoDecimals(parsedFloorArea * parsedHeight);
};

const readPositiveZoneNumber = (value: number | ''): number | null => {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
};

/** Building part names in a sentence: 'Main', 'Main and Extension 1'. */
const partNames = (names: string[]) => names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

// INLINE_FIELD_NOTE_STYLE (now the field-source-note class) moved to elementForms/formPrimitives.ts (slice-6
// brief STAGE 6 constants dedup — imported above); see that file's comment.
const EDITOR_FIELD_ACTION_ROW_STYLE: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  width: '100%',
};
const EDITOR_FIELD_ACTION_FIELD_STYLE: React.CSSProperties = {
  flex: '1 1 auto',
  minWidth: 0,
};
// MVHR_MANAGER_* styles and LucideSvgIcon moved to MvhrDuctTerminalManager.tsx
// with the manager cluster itself — see that file's header comment.

function areDormerThermalOverridesEqual(
  left: Record<string, unknown> | undefined,
  right: Record<string, unknown> | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return !left && !right;

  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  if (leftKeys.length !== rightKeys.length) return false;
  if (leftKeys.some((key, index) => key !== rightKeys[index])) return false;

  return leftKeys.every((key) => {
    const leftValue = left[key];
    const rightValue = right[key];

    if (Array.isArray(leftValue) || Array.isArray(rightValue)) {
      if (!Array.isArray(leftValue) || !Array.isArray(rightValue)) return false;
      if (leftValue.length !== rightValue.length) return false;
      return leftValue.every((item, index) => {
        const otherItem = rightValue[index];
        if (item && typeof item === 'object' && otherItem && typeof otherItem === 'object') {
          return areDormerThermalOverridesEqual(
            item as Record<string, unknown>,
            otherItem as Record<string, unknown>,
          );
        }
        return item === otherItem;
      });
    }

    if (leftValue && typeof leftValue === 'object' && rightValue && typeof rightValue === 'object') {
      return areDormerThermalOverridesEqual(
        leftValue as Record<string, unknown>,
        rightValue as Record<string, unknown>,
      );
    }

    return leftValue === rightValue;
  });
}


import { FieldValidationIndicator, ValidationIndicator, ValidationPill } from './ValidationIndicator';
import { FieldIssueMessages, type FieldIssue } from './FieldIssueMessages';
import { fieldControl, fieldRowNode, toCamelCase } from '../lib/fieldKey';
import { useGoToLanding } from '../lib/useGoToLanding';
import { ProductSlotChips } from './ProductSlotChips';
import { HeatingSizingBlock } from './HeatingSizingBlock';
import { StandardCard } from './StandardCard';
import { StandardInput } from './StandardInput';
import { readNumberText } from './numericDraftInput';
import { RoofWallSource } from './RoofWallSource';
import { DerivedSource, FieldLabelRow, FieldLabelWords, LitButton, PresetSourceTag, Readout, SourceNote } from './FieldSource';
import { deletionSet } from '../lib/deletionSet';
import { useLinkLight } from '../hooks/useLinkLight';
import { YesNoControl } from './WindowDetailControls';
import { aggregateSpaceLabelsForZone, formatTreatedFloorAreaMismatch, getTreatedFloorAreaLabelMismatch, TREATED_FLOOR_AREA_FIELD, USE_SPACE_LABELS } from '../lib/spaceLabelDerivation';
import { ZoneLivingRoomAreaInput } from './ZoneLivingRoomAreaInput';
import { formatSourceValue } from '../lib/fieldSource';
import { analyzeZoneSpaceLabels } from '../lib/spaceLabelGeometry';
import { StandardDropdown } from './StandardDropdown';
import { ElementTypePicker } from './ElementTypePicker';
import { DeleteConfirmModal } from './DeleteConfirmModal';
import { contextGeneratedNote, isContextGeneratedElement } from '../lib/developmentContextShading';
import { LazyInlineFallback } from './LazyModuleFallback';
import type { AssemblyElementMode } from '../lib/assemblyTypes';
import { layersToLike, layersToLikeText } from '../lib/layersToLike';
import { ASSEMBLY_SET_ASIDE_KEY, layersRemovedPatch, parseVulcanAssemblyV1FromExtraJson, setAsideAssemblyEnvelope, typedFabricOverride } from '../lib/assemblyAppliedUi';
import type { GroundFloorType } from '../lib/groundFloor';
import { useKeepMaterial } from './MaterialSelect';
import { libraryOfModel } from '../lib/materialList';
import { PanelTitleHelp, Tooltip } from './Tooltip';
import { createElementCreatorFieldPresentationResolver } from './elementCreatorFieldPresentation';
import { onlyHeatingCircuit, syncSpaceHeatSystemZoneNameInExtraJson } from '../lib/spaceHeatSystemSync';
import { FieldHelpWords } from './ResolvedFieldLabel';
import {
  buildSpaceHeatSystemPresetExtraJson,
  firstSpaceHeatSystemType,
  firstRecordEntry,
  getSystemElementSourceFromState,
  isWetDistributionSpaceHeatSystem,
  spaceHeatSystemUsesHeatSourceWet,
  SYSTEM_SOURCE_META_KEY,
  readSelectedSystemElement,
  SYSTEM_SUBCATEGORY_TO_DIR,
  type SystemElementSource,
  updateSpaceHeatSystemHeatSourceNameInExtraJson,
  ONLY_HEAT_SOURCE_NOTE,
  onlyHeatSourceName,
} from './systemEditorUtils';
import { groundFloorTypeSupportsViewerElevation } from '../lib/groundFloorSubtype';
import { ColleagueDiscs } from './canvas/ColleagueDiscs';
import type { GeometryCanvasRemoteSelection } from './canvas/RemotePresenceLayer';
import type { Selection } from '../stores/geometryStore/slices/selectionSlice';
import { ContainedClickLabel } from './ContainedClickLabel';
/** Duplicate's hint where one element is selected: a part copies only with its wall, from the multiple element editor. */
const PART_COPY_HOW = 'To copy a bay or conservatory, select it and the wall it is on in the drawing, then use Duplicate in Edit multiple elements.';

const loadAdvancedFieldsEditor = () => import('./AdvancedFieldsEditor');
/** The Mores a layer editor's corrections show in: the selected element's, and each dormer section's. */
const ASSEMBLY_MORE_KEYS = ['element', 'front_wall', 'cheek_walls', 'roofs'] as const;
type AssemblyMoreKey = typeof ASSEMBLY_MORE_KEYS[number];

/** Two shares of an element's More, in one. */
function joinMore(a: ElementFormMore | null | undefined, b: ElementFormMore | undefined): ElementFormMore | undefined {
  if (!a || !b) return a ?? b;
  return { fields: <>{a.fields}{b.fields}</>, stated: a.stated || b.stated, labels: [...a.labels, ...b.labels], keys: [...(a.keys ?? []), ...(b.keys ?? [])],
    reveal: [a.reveal, b.reveal].filter(Boolean).join(' ') || undefined };
}

const loadAssemblyLayers = () => import('./AssemblyLayers');

const prefetchAdvancedFieldsEditor = () => {
  void loadAdvancedFieldsEditor();
};

/** A window's U- and g-value, shown with its other thermal values. */
const WINDOW_THERMAL_FIELDS = ['u_value', 'g_value'] as const;
/** A linear bridge's junction type, first in its form: its ψ follows from it. */
const JUNCTION_TYPE_FIELDS = ['junction_type'] as const;
/** An existing building's PV states its inverter as one choice in its own form. */
const PV_FORM_FIELDS = ['inverter_type', 'inverter_is_inside'] as const;
/** An existing building's outside surface: the host's "Outside surface from" shows the coefficient. */
const HOSTED_OUTSIDE_SURFACE_FIELDS = ['solar_absorption_coeff'] as const;
/** An existing wall on HEMIE's rows: their U-value field is the host's (`hemieWallLayers`). */
const HEMIE_LAYERS_U_FIELDS = ['u_value', 'thermal_resistance_construction'] as const;
const HEMIE_LAYERS_HOSTED_FIELDS = [...HOSTED_OUTSIDE_SURFACE_FIELDS, ...HEMIE_LAYERS_U_FIELDS] as const;
/**
 * A field's row in the editor: a row the form registered (`registerBaseFieldRefs`), else one marked in the markup (a
 * host field, the window's host; see GeometryInspectorOpeningFieldsContribution). Null when no row shows. A ground
 * floor on Layers shows no U-value: its construction resistance gives it, so the U-value's row is the resistance's.
 */
function fieldRowIn(root: ParentNode, registered: ReadonlyMap<string, HTMLElement>, fieldKey: string, elementType?: string): HTMLElement | null {
  const row = (key: string) => registered.get(key) ?? registered.get(toCamelCase(key)) ?? fieldRowNode(root, key);
  const found = row(fieldKey) ?? (elementType === 'BuildingElementGround' && fieldKey === 'u_value' ? row('thermal_resistance_floor_construction') : null);
  if (found || elementType !== 'System') return found;
  // A heat battery's form shows its figures once its battery type is chosen: until then the type is the field to enter.
  const batteryType = row('battery_type');
  return batteryType && fieldControl(batteryType)?.matches('select') && !(fieldControl(batteryType) as HTMLSelectElement).value ? batteryType : null;
}

/** An existing ground floor's construction resistance: the host's fabric fields show it beside the insulation thickness. */
const HEMIE_GROUND_FIELDS = ['thermal_resistance_floor_construction'] as const;

const AdvancedFieldsEditor = React.lazy(async () => {
  const module = await loadAdvancedFieldsEditor();
  return { default: module.AdvancedFieldsEditor };
});

const AssemblyLayers = React.lazy(async () => {
  const module = await loadAssemblyLayers();
  return { default: module.AssemblyLayers };
});

// PendingSystemAction moved to elementForms/system.tsx with the rest of
// System's exclusive state — imported back only where the modal's title/
// message ternaries need to read `.kind`/`.value`/`.target`, via
// systemFormState.pendingSystemAction's own inferred type.

type AdvancedFieldsElementPatch = Partial<Element> & {
  extra_json?: unknown;
  subcategory?: unknown;
  system_preset?: unknown;
  zoneId?: unknown;
};
// ElementOfType<T> (the WetEmitter subcategory dropdown's value-cast helper)
// moved to elementForms/wetEmitter.tsx with its only remaining call site —
// grep-verified zero other callers in this file.

// formatSystemPresetName moved to elementForms/system.tsx with the rest of
// System's exclusive state — imported back above for the DeleteConfirmModal's
// message text (its one remaining orchestrator call site).

// readFiniteNumber moved to elementForms/formPrimitives.ts (slice-6 brief
// STAGE 6 constants dedup — imported above); see that file's comment.

// unheatedPitchedRoofCeilingElevationSourceLabel moved to elementForms/
// buildingElementOpaque.tsx (slice-6 brief STAGE 4) — its only consumer was
// Opaque's own render.


// PV keeps its preset files, copied into the panel; walls, roofs, doors and windows follow the
// dwelling's presets (`useModelPresetChooser`).
const PRESET_ELEMENT_TYPES = ['OnSiteGeneration'];

const SCHEMA_BASE_HEIGHT_ELEVATION_TYPES = new Set<ElementType>([
  'BuildingElementOpaque',
  'BuildingElementTransparent',
  'OnSiteGeneration',
]);

const BUILDING_FABRIC_LINE_PITCH_TYPES = new Set<ElementType>([
  'BuildingElementOpaque',
  'BuildingElementTransparent',
  'BuildingElementGround',
  'BuildingElementAdjacentConditionedSpace',
  'BuildingElementAdjacentUnconditionedSpace_Simple',
  'BuildingElementPartyWall',
]);

const VIEWER_ELEVATION_ENDPOINT_TYPES = new Set<ElementType>([
  'ThermalBridgeLinear',
  'WaterPipework',
  'MechanicalVentilationDuctwork',
]);

const EXISTING_VIEWER_ELEVATION_FIELD_TYPES = new Set<ElementType>([
  'BuildingElementAdjacentConditionedSpace',
  'BuildingElementAdjacentUnconditionedSpace_Simple',
  'BuildingElementPartyWall',
]);

const DOMAIN_ELEVATION_FIELD_TYPES = new Set<ElementType>([
  'Vents',
  'MechanicalVentilation',
  'MechanicalVentilationTerminal',
]);

function elementUsesDedicatedElevationControls(type: ElementType): boolean {
  return (
    SCHEMA_BASE_HEIGHT_ELEVATION_TYPES.has(type) ||
    VIEWER_ELEVATION_ENDPOINT_TYPES.has(type) ||
    EXISTING_VIEWER_ELEVATION_FIELD_TYPES.has(type) ||
    DOMAIN_ELEVATION_FIELD_TYPES.has(type)
  );
}

function elementSupportsGenericElevationControl(
  type: ElementType,
  element?: Element | null,
  draftGroundFloorType?: unknown,
): boolean {
  if (elementUsesDedicatedElevationControls(type)) return false;
  if (type !== 'BuildingElementGround') return true;
  const floorType = draftGroundFloorType || (element as { floor_type?: unknown } | null | undefined)?.floor_type;
  return groundFloorTypeSupportsViewerElevation(floorType);
}

function readViewerElevationValue(element: Element): number | '' {
  const viewer = (element as { _base_height?: unknown })._base_height;
  if (typeof viewer === 'number' && Number.isFinite(viewer)) return roundToTwoDecimals(viewer);
  if (element.type === 'ThermalBridgePoint') {
    const z = element.coordinates?.[0]?.z;
    return typeof z === 'number' && Number.isFinite(z) ? roundToTwoDecimals(z) : '';
  }
  return '';
}

// ADJACENT_LIKE_ELEMENT_TYPES / AdjacentLikeElement / isAdjacentLikeElement
// moved to lib/elementArea.ts (slice-6 brief STAGE 6 constants dedup) —
// imported above. That file has zero imports from components/, so it's
// cycle-free for both this orchestrator and the wall-family modules that
// used to carry their own duplicate (wallShared.tsx, adjacentLikeElement.tsx,
// contextShading.tsx); see its own comment for the full writeup. NOT moved:
// elementSupportsGenericElevationControl above is genuinely orchestrator-wide
// (every family's "Elevation above model ground" field, including non-wall
// types like Vents/MechanicalVentilation via DOMAIN_ELEVATION_FIELD_TYPES) —
// verified it has no wall-exclusive shape, so it stays here rather than
// moving alongside the adjacent-like trio.

// PARTY_WALL_LINING_CAVITY_TYPES lives in lib/assemblyMaterialFabric.ts; its callers moved to elementForms/
// adjacentLikeElement.tsx (slice-6 brief STAGE 2) — grep-verified its only
// callers were both inside the adjacent-like renderAttributePanel case that
// moved with it.

interface ElementCreatorProps {
  selection: Selection;
  selectionContext?: Selection;
  setSelection: (selection: Selection) => void;
  /**
   * When false, renders without StandardCard chrome so it can be embedded in CanvasPanel.
   * Defaults to true for backwards compatibility.
   */
  useCard?: boolean;
  /**
   * When true, renders AdvancedFieldsEditor without inner borders/backgrounds.
   */
  advancedFlat?: boolean;
  // Modal state and handlers for external management
  zoneDeleteModal?: {
    isOpen: boolean;
    zoneId: string | null;
    zoneName: string | null;
    childElements: Array<{ name: string; type: string }>;
  };
  onZoneDelete?: () => void;
  onConfirmZoneDelete?: () => void;
  onCancelZoneDelete?: () => void;
  onElementDelete?: () => void;
  /** An object from another plot of the model's Development project: Leave out takes the place of Delete. */
  onElementLeaveOut?: () => void;
  /** Opens Space Labeller (replaces details panel) for the given zone. */
  onOpenSpaceLabeller?: (zoneId: string) => void;
  onStartMvhrDuctDraw?: (args: { role: MvhrDuctRole; parentName: string }) => void;
  onStartMvhrTerminalDraw?: (args: { role: MvhrTerminalRole; parentName: string }) => void;
  /** Canonical document-host filename for validation and evidence lookups. */
  documentFileName?: string;
  inspectorContributions?: GeometryInspectorContributions;
  workspaceResourcePort?: GeometryWorkspaceResourcePort;
  externalDetailCataloguePort?: ExternalDetailCataloguePort;
  /** Colleagues' selections: theirs on this element show beside the header. */
  remoteSelections?: readonly GeometryCanvasRemoteSelection[];
}


// Helper function to check if element type is global
const isGlobalElementType = (type: ElementType): boolean => {
  return ['WaterPipework', 'Appliance', 'HotWaterDemand', 'ContextShading', 'Vents', 'MechanicalVentilation', 'MechanicalVentilationDuctwork', 'MechanicalVentilationTerminal'].includes(type);
};

const SelectedElementValidationRows = React.memo(function SelectedElementValidationRows({
  activeFilename,
  fieldRoot,
  badgeSlot,
  onFocusField,
  sourceComparisonPort,
  selectionId,
  nameIssue,
}: {
  activeFilename: string;
  /** The name field's own message (a blank name, or one in use): the store refuses it, so only the form knows. */
  nameIssue: string | null;
  /** The editor's form, where each issue's message goes under its field. */
  fieldRoot: HTMLElement | null;
  /** Beside the element's name: the issue count badges. */
  badgeSlot: HTMLElement | null;
  onFocusField: (fieldKey: string) => void;
  sourceComparisonPort: GeometrySourceComparisonPort;
  selectionId: string;
}) {
  // HEM:EPC words a missing field from the core schema (missingFieldKindFor).
  const targetRules = useTargetRules();
  const epcForm = usesEpcGlobalValues(targetRules.requiredMetadataRows);
  const store = useGeometryStoreApi();
  const sourceComparisonSnapshot = useSyncExternalStore(
    sourceComparisonPort.subscribe,
    sourceComparisonPort.getSnapshot,
    sourceComparisonPort.getSnapshot,
  );
  const { selectedElement, elementsById, zones, activeCsvValidationInfo, targetValidation, hostValidationFindings, heatingSizing, validateElement, hemieSettings, fabricPreset } = useGeometryStore(
    useShallow((s) => ({
      hemieSettings: s.complianceSettings.hemieSettings,
      fabricPreset: s.fabricPreset,
      selectedElement: s.elementsById[selectionId] ?? null,
      elementsById: s.elementsById,
      zones: s.zones,
      activeCsvValidationInfo: activeFilename ? s.csvValidationCache[activeFilename] : undefined,
      targetValidation: s.targetValidation,
      hostValidationFindings: s.hostValidationFindings,
      heatingSizing: s.heatingSizing,
      validateElement: s.validateElement,
    })),
  );

  const validationRows = useMemo(() => {
    void sourceComparisonSnapshot.revision;
    void hostValidationFindings; // validateElement reads it and heatingSizing from the store
    void heatingSizing;
    if (!selectedElement) return null;
    const issues = elementIssues(selectedElement, {
      elementsById, zones, validateElement, targetValidation,
      targetIssues: targetValidationIssues(targetValidation, { zones, elements: Object.values(elementsById) }, { epcForm }).elements,
      savedErrors: activeFilename ? activeCsvValidationInfo?.wasmValidation?.errors ?? [] : undefined,
      hemieSettings, preset: fabricPresetForTarget(fabricPreset, targetRules),
    });
    const comparisonInfoPillItems = sourceComparisonPort.elementInfo(selectedElement.id)?.items ?? [];
    return { issues, comparisonInfoPillItems };
  }, [activeCsvValidationInfo, activeFilename, elementsById, epcForm, selectedElement, sourceComparisonPort, sourceComparisonSnapshot.revision, targetValidation, hostValidationFindings, heatingSizing, validateElement, zones, hemieSettings, fabricPreset, targetRules]);

  if (!selectedElement || !validationRows) return null;
  const { issues, comparisonInfoPillItems } = validationRows;
  const { validation, warnings } = issues;
  const focus = (fieldKey?: string) => (fieldKey ? () => onFocusField(fieldKey) : undefined);
  const compact = (message: string) => compactElementMessage(message, selectedElement);
  const fieldIssues: FieldIssue[] = [
    ...(nameIssue ? [{ message: nameIssue, fieldKey: 'name', variant: 'error' as const }] : []),
    ...elementFieldIssues(selectedElement, issues),
  ];

  const actions = elementIssueActions(store, selectedElement, { issues: validation.issues, warnings }, targetRules.constructionBands);

  return (
    <>
      <FieldIssueMessages key={selectionId} root={fieldRoot} badgeSlot={badgeSlot} issues={fieldIssues} onFocusField={onFocusField} actions={actions} />
      {comparisonInfoPillItems.length > 0 && (
        <div className="element-editor-status-row">
          <div className="element-editor-pill-row">
            {comparisonInfoPillItems.map((info) => (
              <ValidationPill key={`comparison-${info.fieldKey}-${info.message}`} message={compact(info.message)} hint={info.message} variant="info" onClick={focus(info.fieldKey)} />
            ))}
          </div>
        </div>
      )}
    </>
  );
});

export const ElementCreator = React.memo(function ElementCreator(props: ElementCreatorProps) {
  if (!props.selection) {
    const content = (
      <div className="element-creator empty">Select an element, or draw walls to begin.</div>
    );
    return props.useCard !== false ? (
      <StandardCard title="Element creator">{content}</StandardCard>
    ) : content;
  }

  const content = <ElementCreatorContent {...props} selection={props.selection} />;
  const EvidenceProvider = props.inspectorContributions?.evidence?.Provider;
  return EvidenceProvider ? (
    <EvidenceProvider
      selection={props.selection}
      documentFileName={props.documentFileName}
    >
      {content}
    </EvidenceProvider>
  ) : content;
});

/** A dormer's parts, each with the members its fabric applies to. */
const DORMER_PARTS: { key: DormerThermalSectionKey; of: 'frontWall' | 'cheekWalls' | 'roofs' | 'window'; label: string; description?: string }[] = [
  { key: 'front_wall', of: 'frontWall', label: 'Front' },
  { key: 'cheek_walls', of: 'cheekWalls', label: 'Cheeks', description: 'Applies to both cheek walls together.' },
  { key: 'roofs', of: 'roofs', label: 'Roof', description: 'Applies to all dormer roof planes together.' },
  { key: 'window', of: 'window', label: 'Window' },
];

const ElementCreatorContent: React.FC<ElementCreatorProps & { selection: NonNullable<ElementCreatorProps['selection']> }> = ({
  selection,
  selectionContext,
  setSelection,
  useCard = true,
  advancedFlat = false,
  onZoneDelete,
  onElementDelete,
  onElementLeaveOut,
  onOpenSpaceLabeller,
  onStartMvhrDuctDraw,
  onStartMvhrTerminalDraw,
  documentFileName,
  inspectorContributions = emptyGeometryInspectorContributions,
  workspaceResourcePort = unavailableGeometryWorkspaceResourcePort,
  externalDetailCataloguePort,
  remoteSelections,
}) => {
  const geometryStore = useGeometryStoreApi();
  const schemaPort = useGeometrySchemaPort();
  // The selected target decides the schema, the tooltips and which checks apply.
  const schemaMode = targetSchemaMode(schemaPort);
  const useFHSSchema = schemaMode === 'fhs';
  const { complianceValidationEnabled } = useTargetValidationFlags();
  const modelSettings = useGeometryStore((s) => s.complianceSettings);
  // Until the target's element type refusals are read, an element's type is not changed (`placementWait`).
  const placementChoices = usePlacementChoices();
  const placementWait = usePlacementWait();
  const excludedTypes = useMemo(() => excludedElementTypes(placementChoices), [placementChoices]);
  const sourceComparisonPort = useGeometrySourceComparisonPort();
  const sourceComparisonSnapshot = useSyncExternalStore(
    sourceComparisonPort.subscribe,
    sourceComparisonPort.getSnapshot,
    sourceComparisonPort.getSnapshot,
  );
  const evidenceBridge = useContext(GeometryInspectorEvidenceContext);
  // A field key names one control: keep keys unique across the shared fields (header, elevation, space heating)
  // and every form that shows with them. The prefix keeps two editors' ids apart.
  const fieldIdPrefix = useId();
  const fieldId = (fieldKey: string) => `${fieldIdPrefix}field-${fieldKey}` as FieldId;
  const DetailedJunctionControl =
    inspectorContributions.detailedJunctionSolver?.Control;
  const targetRulesNow = useTargetRules();
  const { hemDatabaseProducts, constructionBands, zoneAreaSplit } = targetRulesNow;
  const wholeBasement = groundUWholeBasement(targetRulesNow);
  const existingBuilding = targetRulesNow.constructionBands;
  const bundledAssemblyLibrary = useGeometryStore((s) => s.bundledAssemblyLibrary);
  const setBundledAssemblyLibrary = useGeometryStore((s) => s.setBundledAssemblyLibrary);
  // On a target whose systems take HEM Database products, the product slot picker is the only
  // product source: the host's sample/catalogue source switch does not apply.
  const productCatalogue = hemDatabaseProducts ? null : inspectorContributions.productCatalogue;
  const productSlots = useGeometryStore((s) => s.targetValidation?.productSlots);
  const derivedDefaults = useGeometryStore((s) => s.targetValidation?.systemDefaults?.derived);
  const pvShadingStale = useGeometryStore((s) => drawingChangedSinceCheck(s.targetValidation, s.elementsById));

  useEffect(() => {
    const handle = window.setTimeout(prefetchAdvancedFieldsEditor, 250);
    return () => {
      window.clearTimeout(handle);
    };
  }, []);

  // Geometry store: data via shallow selector, stable function refs individually
  const { zones, elementsById, elementIds, floors, globalOrientationOffset } = useGeometryStore(
    useShallow((s) => ({
      zones: s.zones,
      elementsById: s.elementsById,
      elementIds: s.elementIds,
      floors: s.floors,
      globalOrientationOffset: s.globalOrientationOffset,
    }))
  );
  // A live target check owns which system fields are required: those it blocks the run on, pending until it has
  // checked the element as it now is (a building element's show as its issues on the field).
  const targetValidationNow = useGeometryStore((s) => s.targetValidation);
  const changedSinceTargetCheck = useGeometryStore((s) => changedSinceCheck(s.targetValidation, s.elementsById, selection.id ?? ''));
  const targetBlocked = useMemo(() => (!targetRulesNow.liveTargetCheck ? undefined : changedSinceTargetCheck ? 'pending' as const
    : targetBlockedFields(targetValidationNow, { zones, elements: Object.values(elementsById) })), [targetRulesNow.liveTargetCheck, changedSinceTargetCheck, targetValidationNow, zones, elementsById]);
  const addZone = useGeometryStore((s) => s.addZone);
  const addElement = useGeometryStore((s) => s.addElement);
  const updateElement = useGeometryStore((s) => s.updateElement);
  const updateElementsFloor = useGeometryStore((s) => s.updateElementsFloor);
  const setSlopePitchAxis = useGeometryStore((s) => s.setSlopePitchAxis);
  const flipElementOrientation = useGeometryStore((s) => s.flipElementOrientation);
  const isElementNameManual = useGeometryStore((s) => s.isElementNameManual);
  const resetElementNameToAuto = useGeometryStore((s) => s.resetElementNameToAuto);
  const convertServiceLineMode = useGeometryStore((s) => s.convertServiceLineMode);
  const getElementById = useGeometryStore((s) => s.getElementById);
  const getZoneById = useGeometryStore((s) => s.getZoneById);
  const spaceLabelIds = useGeometryStore((s) => s.spaceLabelIds);
  const spaceLabelsById = useGeometryStore((s) => s.spaceLabelsById);
  const removePlaceholder = useGeometryStore((s) => s.removePlaceholder);
  const updateZone = useGeometryStore((s) => s.updateZone);
  const duplicateElement = useGeometryStore((s) => s.duplicateElement);
  const setSelectedElementIds = useGeometryStore((s) => s.setSelectedElementIds);
  const setCurrentFloorZ = useGeometryStore((s) => s.setCurrentFloorZ);
  const validateElement = useGeometryStore((s) => s.validateElement);
  const hostValidationFindings = useGeometryStore((s) => s.hostValidationFindings);
  const resolvedSelectionContext = selectionContext ?? selection;
  // Stable version counter for the currently selected element.
  // This replaces the unstable `elementsById[selection?.id || '']` dependency
  // in the data-loading useEffect, so it only re-fires when the *selected*
  // element changes — not when any other element is modified.
  const selectedElementV = useGeometryStore(
    (s) => selection?.id ? (s.elementsById[selection.id]?._v ?? 0) : -1
  );
  const allElements = useMemo(() => Object.values(elementsById) as Element[], [elementsById]);
  const modelLibrary = useMemo(() => libraryOfModel(bundledAssemblyLibrary, allElements), [bundledAssemblyLibrary, allElements]);
  const keepMaterial = useKeepMaterial();
  // Under construction bands, only the heat capacity bands this element's construction takes.
  const selectedId = selection?.id;
  const buildType = statedBuildType(modelSettings);
  const floorLabel = useFloorLabel();
  const csvVersion = useGeometryStore((s) => fabricModelOf(s).csvVersion);
  const arealHeatCapacityBands = useMemo(() => {
    const element = selectedId ? elementsById[selectedId] : undefined;
    // null: the converter takes no heat capacity from this element, so the field is not offered.
    return constructionBands && element ? hemieHeatCapacityBands(hemieConstructionType(element, allElements, buildType)) ?? null : undefined;
  }, [constructionBands, selectedId, elementsById, allElements, buildType]);

  const primaryFhsZoneId = useMemo(
    () => zones.find((zone) => !zone.isPlaceholder)?.id,
    [zones],
  );

  const targetAcceptsThermalBridgingTotal = simplifiedThermalBridgingOffered(schemaPort, schemaMode);
  const selectedZoneValidation = useMemo(() => {
    if (selection?.type !== 'zone') return null;
    const zone = getZoneById(selection.id);
    if (!zone) return null;
    return validateZone(zone, {
      elementsById,
      floors,
      globalOrientationOffset,
      complianceValidationEnabled,
      primaryFhsZoneId,
      simplifiedThermalBridgingOffered: targetAcceptsThermalBridgingTotal,
      constructionBands,
    });
  }, [
    selection,
    getZoneById,
    elementsById,
    floors,
    globalOrientationOffset,
    complianceValidationEnabled,
    primaryFhsZoneId,
    targetAcceptsThermalBridgingTotal,
    constructionBands,
  ]);

  /** Space footprints in the selected zone with no `room_type` — shown next to Space Labeller (critical chip). */
  const zoneUnlabeledSpaceFootprintCount = useMemo(() => {
    if (selection?.type !== 'zone' || !selection.id) return 0;
    const zone = getZoneById(selection.id);
    if (!zone) return 0;
    return spaceLabelIds
      .map((id) => spaceLabelsById[id])
      .filter((sl): sl is SpaceLabel => Boolean(sl) && sl.zoneId === zone.id)
      .filter((sl) => !String(sl.room_type || '').trim()).length;
  }, [selection, getZoneById, spaceLabelIds, spaceLabelsById]);

  const activeFilename = documentFileName ??
    sessionStorage.getItem('geometry-builder-filename') ??
    '';

  // The persisted element name from the store (not the local editing state)
  const persistedElementName = useMemo(() => {
    void selectedElementV;
    if (selection?.type !== 'element' && selection?.type !== 'global') return '';
    return selection?.id ? getElementById(selection.id)?.name || '' : '';
  }, [selection?.id, selection?.type, getElementById, selectedElementV]);

  const applianceKeyOptions = useMemo(() => {
    const schemaKeys = schemaPort.availability === 'available'
      ? schemaPort.getApplianceKeys(schemaMode)
      : [];
    if (schemaKeys.length > 0) return schemaKeys;
    // The canonical base vocabulary remains available before an injected schema is loaded.
    return [...(APPLIANCE_KEYS as readonly string[])];
  }, [schemaPort, schemaMode]);

  const zoneComparisonInfoPillItems = useMemo(
    () => {
      void sourceComparisonSnapshot.revision;
      return selection?.type === 'zone'
        ? sourceComparisonPort.zoneInfo(selection.id)?.items ?? []
        : [];
    },
    [selection?.id, selection?.type, sourceComparisonPort, sourceComparisonSnapshot.revision],
  );

  const comparisonFieldIndicators = useMemo(() => {
    void sourceComparisonSnapshot.revision;
    if (!(selection?.type === 'element' || selection?.type === 'global')) return {};
    return sourceComparisonPort.elementInfo(selection.id)?.fieldIndicators ?? {};
  }, [selection?.id, selection?.type, sourceComparisonPort, sourceComparisonSnapshot.revision]);

  const globalComparisonFieldIndicators = useMemo(
    () => {
      void sourceComparisonSnapshot.revision;
      return sourceComparisonPort.globalInfo()?.fieldIndicators ?? {};
    },
    [sourceComparisonPort, sourceComparisonSnapshot.revision],
  );

  const zoneComparisonFieldIndicators = useMemo(
    () => {
      void sourceComparisonSnapshot.revision;
      return selection?.type === 'zone'
        ? sourceComparisonPort.zoneInfo(selection.id)?.fieldIndicators ?? {}
        : {};
    },
    [selection?.id, selection?.type, sourceComparisonPort, sourceComparisonSnapshot.revision],
  );

  // A go-to to this element's field: More opens at it when the field is under More (`useGoToLanding` lands it).
  const goToHere = useGeometryStore((state) => (state.goToRequest?.id === selection.id ? state.goToRequest : null));
  const requestGoTo = useGeometryStore((state) => state.requestGoTo);
  const [baseFieldNodes] = useState(() => new Map<string, HTMLDivElement>());
  // The form's root: each issue's message goes under its field in it (FieldIssueMessages).
  const [editorRoot, setEditorRoot] = useState<HTMLDivElement | null>(null);
  // Beside the element's or zone's name: its issue count badges (FieldIssueMessages).
  const [issueBadgeSlot, setIssueBadgeSlot] = useState<HTMLSpanElement | null>(null);
  // Each layer editor's place in its element's More (`assemblyMore`), while that More is open.
  const [assemblyMoreSlots, setAssemblyMoreSlots] = useState<Record<string, HTMLElement | null>>({});
  const assemblyMoreSlotRefs = useMemo(() => Object.fromEntries(ASSEMBLY_MORE_KEYS.map((key) => [key,
    (node: HTMLElement | null) => setAssemblyMoreSlots((slots) => (slots[key] === node ? slots : { ...slots, [key]: node }))])) as
    Record<AssemblyMoreKey, (node: HTMLElement | null) => void>, []);
  const sourceAssignment = useMemo(
    () => {
      void sourceComparisonSnapshot.revision;
      return selection?.type === 'element' && persistedElementName
        ? sourceComparisonPort.assignmentForElement(persistedElementName)
        : null;
    },
    [persistedElementName, selection?.type, sourceComparisonPort, sourceComparisonSnapshot.revision],
  );
  const comparisonDerivedBadge = useMemo(
    () => {
      void sourceComparisonSnapshot.revision;
      return selection?.type === 'element'
        ? sourceComparisonPort.elementInfo(selection.id)?.derivedBadge ?? null
        : null;
    },
    [selection?.id, selection?.type, sourceComparisonPort, sourceComparisonSnapshot.revision],
  );

  const registerBaseFieldRef = (fieldKey: string) => (node: HTMLDivElement | null) => {
    if (node) {
      baseFieldNodes.set(fieldKey, node);
      if (node.dataset.fieldKey !== fieldKey) node.dataset.fieldKey = fieldKey;
    } else baseFieldNodes.delete(fieldKey);
  };

  const registerBaseFieldRefs = (fieldKeys: string | string[]) => (node: HTMLDivElement | null) => {
    const keys = Array.isArray(fieldKeys) ? fieldKeys : [fieldKeys];
    // Every key names the row, for its field message (FieldIssueMessages).
    const named = [...new Set(keys.flatMap((key) => [key, toCamelCase(key)]))].join(' ');
    // Written only when it changes: the field messages watch it (FieldIssueMessages).
    if (node && node.dataset.fieldKeys !== named) node.dataset.fieldKeys = named;
    for (const key of keys) {
      const camelKey = toCamelCase(key);
      if (node) {
        baseFieldNodes.set(key, node);
        baseFieldNodes.set(camelKey, node);
        if (node.dataset.fieldKey !== keys[0]) node.dataset.fieldKey = keys[0];
      } else {
        baseFieldNodes.delete(key);
        baseFieldNodes.delete(camelKey);
      }
    }
  };

  const handleSourceUnassign = async () => {
    if (!sourceAssignment || !persistedElementName) return;
    try {
      await sourceComparisonPort.unassignElement(persistedElementName);
    } catch (error) {
      console.error(error);
      showNotice(shownErrorText(error, 'The source assignment was not changed. Try again.'), { error: true });
    }
  };

  const renderFieldLabelWithComparisonIndicator = (
    target: FieldLabelTarget,
    label: string,
    elementType: string,
    indicatorMessages?: readonly string[],
    evidenceFieldKey?: string,
    source?: React.ReactNode,
  ) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
      {renderFieldLabel(target, label, elementType, evidenceFieldKey, source)}
      {indicatorMessages && indicatorMessages.length > 0 && (
        <ValidationIndicator
          hasIssues
          issues={indicatorMessages}
          size="small"
          variant="info"
        />
      )}
    </div>
  );

  // Zone creation state
  const [zoneName, setZoneName] = useState('');
  const zoneFloorAreaInput = useDecimalInput('', undefined, { commitOnChange: true, formatOnBlur: 'preserve' });
  const zoneHeightInput = useDecimalInput('', undefined, { commitOnChange: true, formatOnBlur: 'preserve' });
  const syncZoneFloorAreaValue = zoneFloorAreaInput.syncValue;
  const syncZoneHeightValue = zoneHeightInput.syncValue;
  const zoneFloorArea = zoneFloorAreaInput.value;
  const zoneHeight = zoneHeightInput.value;
  // Per-field touch tracking for the zone form's authored-override flags
  // (override-provenance parity with the SLOPE/PV forms): only a user
  // keystroke in one of these two inputs — never a programmatic prefill or
  // reset — should be able to pin _floorAreaUserOverride/_heightUserOverride
  // true on submit. Keyed by selection id, same idiom as
  // profileHeightsPopoverOpen above: switching zones (or away and back)
  // resets both flags to untouched.
  const [zoneFieldsTouched, setZoneFieldsTouched] = useKeyedState<{ floorArea: boolean; height: boolean }>(
    selection?.id ?? 'none',
    { floorArea: false, height: false },
  );
  const [simplifiedThermalBridging, setSimplifiedThermalBridging] = useState<boolean>(false);
  const zoneVolume = useMemo(
    () => calculateZoneVolume(zoneFloorArea, zoneHeight),
    [zoneFloorArea, zoneHeight],
  );
  const isPrimaryFhsZoneSelection =
    selection?.type === 'zone'
    && (
      (primaryFhsZoneId ? selection.id === primaryFhsZoneId : zones.every((zone) => zone.isPlaceholder))
    );
  const showFhsAreaSplit = zoneAreaSplit && isPrimaryFhsZoneSelection;
  const showFhsPrimaryZoneNote = useFHSSchema && selection?.type === 'zone' && !isPrimaryFhsZoneSelection;
  const treatedAreaLabelMismatch = useMemo(() => {
    // The run check's (validateSpaceLabels): the primary zone on every target.
    if (selection?.type !== 'zone' || !isPrimaryFhsZoneSelection) return null;
    const zone = getZoneById(selection.id);
    if (!zone) return null;
    const list = spaceLabelIds
      .map((id) => spaceLabelsById[id])
      .filter((sl): sl is SpaceLabel => !!sl && sl.zoneId === selection.id);
    const elements = Object.values(elementsById) as import('../geometry/types').Element[];
    return getTreatedFloorAreaLabelMismatch(zone, list, analyzeZoneSpaceLabels(zone.id, list, elements));
  }, [selection, isPrimaryFhsZoneSelection, getZoneById, spaceLabelIds, spaceLabelsById, elementsById]);
  // The treated floor area the labels disagree with, and the button that takes theirs (`takeSpaceLabels`), under the
  // zone's floor area on every target.
  // The Elements panel's mismatch row goes here (`TREATED_FLOOR_AREA_FIELD`): its fix is Use the space labels.
  const treatedAreaMismatchRow = treatedAreaLabelMismatch && selection?.type === 'zone' ? (
    <div className="element-editor-inline-actions" ref={registerBaseFieldRef(TREATED_FLOOR_AREA_FIELD)}>
      <div style={{ fontSize: 11, color: 'var(--error-text, var(--error-text))' }}>
        {formatTreatedFloorAreaMismatch(treatedAreaLabelMismatch)}
      </div>
      <button
        type="button"
        className="btn editor-action-btn editor-action-btn--secondary"
        onClick={() => takeSpaceLabels(geometryStore, getZoneById(selection.id)?.name ?? 'Zone')}
      >
        {USE_SPACE_LABELS}
      </button>
    </div>
  ) : null;
  // A space labelled living room gives the zone's living room area; else the assessor enters it.
  const livingRoomAreaFromLabels = useMemo(() => {
    if (selection?.type !== 'zone' || !showFhsAreaSplit) return false;
    const list: SpaceLabel[] = [];
    for (const id of spaceLabelIds) {
      const sl = spaceLabelsById[id];
      if (sl?.zoneId === selection.id) list.push(sl);
    }
    if (list.length === 0) return false;
    // Measured on the drawn floors, as the store measures them.
    const analysis = analyzeZoneSpaceLabels(selection.id, list, Object.values(elementsById) as import('../geometry/types').Element[]);
    return aggregateSpaceLabelsForZone(list, selection.id, undefined, analysis).livingLabelled;
  }, [selection, showFhsAreaSplit, spaceLabelIds, spaceLabelsById, elementsById]);

  const isExistingZoneSelection = useCallback((target: Selection = selection): target is NonNullable<Selection> & { type: 'zone' } => {
    return !!target && target.type === 'zone' && !target.isPlaceholder;
  }, [selection]);

  const isExistingElementSelection = useCallback((target: Selection = selection): target is NonNullable<Selection> & { type: 'element' | 'global' } => {
    return !!target && (target.type === 'element' || target.type === 'global');
  }, [selection]);

  const getZoneNameForElementZoneId = useCallback((zoneId: unknown): string | null => {
    if (typeof zoneId !== 'string' || !zoneId.trim()) return null;
    return getZoneById(zoneId)?.name?.trim() || null;
  }, [getZoneById]);

  function withSyncedSpaceHeatSystemZone(
    existingElement: Element,
    overrides: Partial<Element>,
  ): Partial<Element> {
    if (existingElement.type !== 'System') return overrides;

    const nextSubcategory = Object.prototype.hasOwnProperty.call(overrides, 'subcategory')
      ? (overrides as Record<string, unknown>).subcategory
      : existingElement.subcategory;
    if (nextSubcategory !== 'SpaceHeatSystem') return overrides;

    const nextZoneId = Object.prototype.hasOwnProperty.call(overrides, 'zoneId')
      ? (overrides as Record<string, unknown>).zoneId
      : existingElement.zoneId;
    const sourceExtraJson = Object.prototype.hasOwnProperty.call(overrides, 'extra_json')
      ? (overrides as Record<string, unknown>).extra_json
      : existingElement.extra_json;
    const syncedExtraJson = syncSpaceHeatSystemZoneNameInExtraJson(
      sourceExtraJson,
      getZoneNameForElementZoneId(nextZoneId),
    );
    if (!syncedExtraJson) return overrides;
    if (
      syncedExtraJson === sourceExtraJson &&
      !Object.prototype.hasOwnProperty.call(overrides, 'extra_json')
    ) {
      return overrides;
    }
    return {
      ...overrides,
      extra_json: syncedExtraJson,
    };
  }

  const getDuplicateNameIssueRef = useRef<() => string | null>(() => null);

  function commitExistingZoneDraft(overrides: Partial<Zone> = {}) {
    if (!isExistingZoneSelection()) return;
    const currentSelection = selection as Exclude<Selection, null>;
    if (Object.prototype.hasOwnProperty.call(overrides, 'name') && (!String(overrides.name ?? '').trim() || getDuplicateNameIssueRef.current())) return;
    try {
      updateZone(currentSelection.id, overrides);
    } catch { /* swallow: best-effort */ }
  }

  function commitExistingElementDraft(overrides: Partial<Element> = {}) {
    if (!isExistingElementSelection()) return;
    const currentSelection = selection as Exclude<Selection, null>;
    // The name field shows why: a blank name or one another element has.
    if (Object.prototype.hasOwnProperty.call(overrides, 'name') && (!String(overrides.name ?? '').trim() || getDuplicateNameIssueRef.current())) return;

    const existingElement = getElementById(currentSelection.id);
    if (!existingElement) return;

    const next = { ...overrides } as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(next, 'parent_element')) {
      next.parent_element = next.parent_element ? next.parent_element : null;
    }

    const isLightingCommit = existingElement.type === 'Lighting'
      && ['efficacy', 'count', 'power', 'simplified_lighting'].some((field) =>
        Object.prototype.hasOwnProperty.call(next, field),
      );
    const patch = isLightingCommit
      ? buildLightingPatch(existingElement, next as Partial<Element>, { positiveValues: true })
      : withSyncedSpaceHeatSystemZone(existingElement, next as Partial<Element>);

    try {
      updateElement(currentSelection.id, patch);
    } catch (error) {
      showNotice(shownErrorText(error, 'Vulcan could not save this change. Report it to Vulcan support with this model.'), { error: true });
    }
  }
  const commitExistingElementDraftRef = useRef(commitExistingElementDraft);
  useEffect(() => {
    commitExistingElementDraftRef.current = commitExistingElementDraft;
  });

  const commitElementNumericField = (field: string) => (value: number | '') => {
    commitExistingElementDraft({ [field]: value } as Partial<Element>);
  };

  // isSelectedSlopedFabricPolygon/widthInputValueForCommitRef/
  // heightInputValueForCommitRef/commitElementWidthField/
  // commitElementHeightField now live in elementForms/wallShared.tsx (moved
  // verbatim as part of useWallSharedFormState — see that file's header).

  // Element creation state
  const [elementName, setElementName] = useState('');
  const elementNameEditingRef = useRef(false);
  const [elementType, setElementType] = useState<ElementType>('BuildingElementOpaque');

  /** A field message's link in this form: the same go-to as from any other surface. */
  const goToField = useCallback((fieldKey: string) => requestGoTo(selection.id, fieldKey), [requestGoTo, selection.id]);
  const findFieldRow = useCallback((root: HTMLElement, fieldKey: string) => fieldRowIn(root, baseFieldNodes, fieldKey, elementType),
    [baseFieldNodes, elementType]);
  // The form shows the element's own type only once it has read it, a render after the selection.
  const selectedType = getElementById(selection.id)?.type;
  useGoToLanding(editorRoot, selection.id, findFieldRow, !selectedType || selectedType === elementType);

  const elementTypeOptions = useElementTypeOptions(elementType);
  // Why the element's own type is excluded.
  const elementTypeExclusion = useMemo(() => {
    const own = elementTypeAvailability(schemaPort, elementType, placementChoices);
    return 'reason' in own ? own.reason : null;
  }, [elementType, placementChoices, schemaPort]);
  // After a failed read of the target's refused choices, another element type in view asks again.
  const retryTargetChoices = useTargetChoicesRetry();
  const retriedForType = useRef(elementType);
  useEffect(() => {
    if (retriedForType.current === elementType) return;
    retriedForType.current = elementType;
    retryTargetChoices?.();
  }, [elementType, retryTargetChoices]);
  const [elementZoneId, setElementZoneId] = useState<string>('');
  const [elementFloorId, setElementFloorId] = useState<string>('');

  // Calculate current orientation based on global offset. Relocated here
  // (verbatim; was originally declared much further down, right before the
  // old orientation360 useKeyedState) so useWallSharedFormState below — which
  // needs it to compute orientation360's initial value — can be the group's
  // single call site while every other not-yet-moved declaration keeps its
  // original relative order. Depends on nothing declared between the old and
  // new position (only `geometryStore`, in scope since line ~1002, and
  // imported pure functions), so this is a pure reordering with identical
  // per-render output — see wallShared.tsx's header, adaptation 2.
  const getCurrentOrientation = (element: Element): number | undefined => {
    const stated = 'orientation360' in element && typeof element.orientation360 === 'number' ? element.orientation360 : undefined;
    // A line wall or window, or a sloped polygon's first edge, faces as drawn, unless its stated
    // bearing is within the drawing's tolerance: then the stated one, which HEM gets
    // (effectiveDrawnBearing). With no direction it keeps its stated bearing, or none (the field
    // shows blank and validation says it is required).
    const offset = geometryStore.getState().globalOrientationOffset;
    const [start, end] = element.coordinates ?? [];
    let drawn: number | null = null;
    if (start && end && !isOrientationPitchAxis(element)) {
      if ((element.type === 'BuildingElementOpaque' || element.type === 'BuildingElementTransparent') && element.coordinates.length === 2) {
        drawn = drawnLineBearing360(start, end, offset);
      } else if (element.type === 'OnSiteGeneration' || element.type === 'BuildingElementOpaque' || element.type === 'BuildingElementTransparent') {
        const pitch = (element as { pitch?: number }).pitch;
        if (pitch !== undefined && pitch > 0 && pitchFacing(pitch) === 'up') drawn = orientation360SlopedFromFirstEdge(start.x, start.y, end.x, end.y, offset);
      }
    }
    return drawn === null || !start || !end ? stated : effectiveDrawnBearing(stated, drawn, start, end);
  };

  // Form fields for different element types — see elementForms/wallShared.tsx
  // for the moved declarations (widthInput/heightInput/areaInput/
  // baseHeightInput/parentElement/pitch/pitchDraftInput/commitTypedPitch/
  // orientation360/applyOrientationToGeometry and their shared internals) and its
  // header for the full verbatim-move writeup. pitchDraftInput/
  // commitTypedPitch (origin/main PR #31, "Let pitch carry decimals") were
  // ported straight into wallShared rather than landing here inline: they
  // close over selection/getElementById/updateElement/setPitch, all already
  // threaded into useWallSharedFormState's args, and — same reasoning as
  // getCurrentOrientation's relocation above — must be a single,
  // unconditionally-called hook instance shared by all three wall-family
  // pitch fields, which is exactly what this single-instance group hook is
  // for.
  const wallShared = useWallSharedFormState({
    elementType,
    selection,
    isExistingElementSelection,
    getElementById,
    commitExistingElementDraft,
    commitElementNumericField,
    selectedElementV,
    updateElement,
    getGlobalOrientationOffset: () => geometryStore.getState().globalOrientationOffset,
    getCurrentOrientation,
  });
  // commitUnheatedPitchedRoofCeilingElevation/unheatedPitchedRoofCeilingElevationInput
  // moved to elementForms/buildingElementOpaque.tsx (slice-6 brief STAGE 4)
  // — Opaque-exclusive state (decision 7).
  // commitAdjacentViewerBaseHeight/adjacentViewerBaseHeightInput moved to
  // elementForms/adjacentLikeElement.tsx (slice-6 brief STAGE 2) — the
  // orchestrator's own syncFloorMoveHeightInputs now reads
  // adjacentLikeElementFormState.adjacentViewerBaseHeightInput directly
  // (see that module's header for the precedent).
  const commitElementElevation = (value: number | '') => {
    if (!isExistingElementSelection()) return;
    const currentSelection = selection as Exclude<Selection, null>;
    const el = getElementById(currentSelection.id);
    if (!el) return;
    const elevation = typeof value === 'number' && Number.isFinite(value) ? roundToTwoDecimals(value) : '';
    const hasAuthoredViewerElevation = Object.prototype.hasOwnProperty.call(el, '_base_height');

    if (elevation === '' && el.type !== 'ThermalBridgePoint' && !hasAuthoredViewerElevation) {
      return;
    }

    if (el.type === 'ThermalBridgePoint') {
      const coords = Array.isArray(el.coordinates) && el.coordinates.length > 0
        ? el.coordinates
        : [{ x: 0, y: 0, z: 0 }];
      const [first, ...rest] = coords;
      const prevZ = typeof first?.z === 'number' && Number.isFinite(first.z) ? first.z : 0;
      const nextZ = elevation === '' ? prevZ : elevation;
      commitExistingElementDraft({
        coordinates: [{ ...first, z: nextZ }, ...rest],
      } as Partial<Element>);
      return;
    }

    if (SCHEMA_BASE_HEIGHT_ELEVATION_TYPES.has(el.type)) {
      commitExistingElementDraft({
        base_height: elevation === '' ? undefined : elevation,
      } as Partial<Element>);
      return;
    }

    commitExistingElementDraft({
      _base_height: elevation === '' ? undefined : elevation,
      ...(isAdjacentLikeElement(el) ? { base_height: undefined } : {}),
    } as Partial<Element>);
  };
  const elementElevationInput = useDecimalInput(
    '',
    commitElementElevation,
    { commitOnChange: true },
  );
  // commitPartyWallCavityResistance/partyWallCavityResistanceInput moved to
  // elementForms/adjacentLikeElement.tsx (slice-6 brief STAGE 2).
  // isUnheatedPitchedRoof/isExternalDoor moved to elementForms/
  // buildingElementOpaque.tsx (slice-6 brief STAGE 4, decision 7) — the
  // orchestrator's own elementFieldPresentation call below now reads
  // buildingElementOpaqueFormState.isExternalDoor directly (same
  // "read the module's own useFormState return value directly" precedent
  // documented in buildingElementGround.tsx's header).
  // selectedParentElementValue/parentElement/setParentElement now live in
  // elementForms/wallShared.tsx (wallShared.parentElement/setParentElement).
  // selectedDormerType/dormerDepth/dormerRoofIsUnheatedPitchedRoof moved to
  // components/DormerBundleEditor.tsx (slice-6 brief STAGE 5) — dormer-
  // exclusive state, nothing outside the dormer cluster read or wrote them.
  // freeAreaHeightInput/midHeightInput/maxWindowOpenAreaInput (+ the
  // midHeight/maxWindowOpenArea SetValueRef pair and their slice of this
  // combined effect) now live in elementForms/buildingElementTransparent.tsx
  // (slice-6 brief, Stage 3) — same "split the combined effect" precedent
  // slice 3 set for serviceLine.tsx.
  // totalAreaInput/commitGroundPerimeter/perimeterInput/floorType/
  // depthBasementFloorInput/thicknessWallsInput/groundLineHeightInput now
  // live in elementForms/buildingElementGround.tsx (slice-6 brief, Stage 1).
  const serviceLine = useServiceLineFormState({
    commitElementNumericField,
    selection,
    isExistingElementSelection,
    getElementById,
    commitExistingElementDraftRef,
    selectedElementV,
    joinsPlant: (el) => primaryPipeJoinsPlant(el, allElements, withEffectiveStoreyHeights(floors, allElements)),
  });
  // widthInputSetValueRef/heightInputSetValueRef/areaInputSetValueRef now live
  // in elementForms/wallShared.tsx (wallShared.widthInputSetValueRef etc.).

  // totalAreaInputSetValueRef (+ its slice of this effect) and numbersClose
  // now live in elementForms/buildingElementGround.tsx (slice-6 brief, Stage
  // 1) — numbersClose had zero callers left outside Ground's own U-value
  // sync effect.

  const handleDetailedJunctionHostReadinessAction = useCallback(
    (action: {
      elementId: string;
      kind: 'assembly_calculator' | 'open_host_element';
    }) => {
      const el = elementsById[action.elementId];
      if (!el) return;
      const selectionType = isGlobalObject(el) ? ('global' as const) : ('element' as const);
      setSelection({ type: selectionType, id: action.elementId });
      setSelectedElementIds([action.elementId]);
      requestGoTo(action.elementId, action.kind === 'assembly_calculator' ? 'vulcan_assembly_v1' : 'u_value');
    },
    [
      elementsById,
      requestGoTo,
      setSelection,
      setSelectedElementIds,
    ],
  );

  // Derived base_height from floor Z-level and cumulative floor heights below.
  // Effective storey heights bake in wall-derived heights + user overrides.
  // A wall's own panel offers storeyBaseWithout instead, so its own base never sets it.
  const derivedBaseHeight = useMemo(() => {
    const z = parseInt(elementFloorId, 10);
    if (isNaN(z) || z <= 0) return 0;
    return calculateDerivedBaseHeight(z, withEffectiveStoreyHeights(floors, allElements));
  }, [elementFloorId, floors, allElements]);

  // baseHeightResetTarget moved to elementForms/buildingElementOpaque.tsx
  // (slice-6 brief STAGE 4) — Opaque-exclusive (decision 7), computed inline
  // in that module's renderPanel (no useMemo — same "renderPanel is a plain
  // function" precedent buildingElementTransparent.tsx's header documents)
  // from ElementFormRenderCtx.selection/elementsById/elementIds/
  // derivedBaseHeight, none of which are new ctx surface.

  // Soft host link: when the selected element is an OnSiteGeneration with `_pvHostRoofId`, expose
  // the derived base_height/pitch/orientation360 from that host roof so the UI can show a "From
  // <roof name>" hint and a Reset button.
  const onSiteHostDerivation = useMemo(() => {
    if (!selection || (selection.type !== 'element' && selection.type !== 'global')) return null;
    const el = elementsById[selection.id];
    if (!el || el.type !== 'OnSiteGeneration') return null;
    const panel = el as OnSiteGeneration;
    const hostId = panel._pvHostRoofId;
    if (!hostId) return null;
    const host = elementsById[hostId];
    if (!host || !isRoofPlane(host)) return null;
    const derived = deriveFromHostRoof(
      panel,
      host as BuildingElementOpaque,
      elementsById,
      withEffectiveStoreyHeights(floors, allElements),
      geometryStore.getState().globalOrientationOffset,
    );
    return { hostId, hostName: host.name, derived };
  }, [selection, elementsById, floors, allElements, geometryStore]);

  // derivedWindowMidHeight/derivedWindowMaxOpenArea and the auto-sync effect
  // that writes them now live inside buildingElementTransparentFormState
  // (elementForms/buildingElementTransparent.tsx, slice-6 brief STAGE 3) —
  // ElementFormStateCtx.derivedBaseHeight/getTransparentOpeningDerivedValues
  // thread through what that module needs from here.

  // Auto-fill base_height when floor changes and current value is 0 (new element or unset).
  // An edit to the field itself does not refill it.
  const autoFillBaseHeight = useEffectEvent(() => {
    const z = parseInt(elementFloorId, 10);
    if (isNaN(z) || z <= 0) return;
    if (wallShared.baseHeightInput.isEditing) return;
    if (wallShared.baseHeightInput.value !== 0 && wallShared.baseHeightInput.value !== '') return;
    if (derivedBaseHeight > 0) {
      wallShared.baseHeightInput.setValue(derivedBaseHeight);
    }
  });
  useEffect(() => {
    autoFillBaseHeight();
  }, [elementFloorId, derivedBaseHeight]);

  // Calculate current orientation based on global offset
  // getCurrentOrientation moved up (see the copy just above
  // useWallSharedFormState); orientation360/setOrientation360/
  // applyOrientationToGeometry now live in elementForms/wallShared.tsx
  // (wallShared.orientation360 etc.).

  // NEW: CSV v3 element state variables
  // WindowShading's own exclusive state (linkedWindow/shadingType/depthInput/
  // transparencyInput) now lives in its module (elementForms/windowShading.tsx).
  // distanceInput is shared with ContextShading and the not-yet-extracted wall
  // family (see ElementFormSharedCtx) and stays here.
  const distanceInput = useDecimalInput('', commitElementNumericField('distance'), { commitOnChange: true });

  // MechanicalVentilationDuctwork's exclusive state now lives in its module
  // (elementForms/mechanicalVentilationDuctwork.tsx).

  // MechanicalVentilationTerminal's exclusive state now lives in its module
  // (elementForms/mechanicalVentilationTerminal.tsx).

  // WetEmitter's subcategory/unitNumberInput exclusive state now lives in its
  // module (elementForms/wetEmitter.tsx). spaceHeatSystem stays here, bridged
  // to that module via ElementFormSharedCtx (see that field's doc comment and
  // the module's header "SEAM RESOLUTION" note): the picker callback below
  // both displays and writes it, and is defined/depended-on before the
  // module's own state would exist in render order, so it cannot receive that
  // state as a call-time argument. spaceHeatSystemOptions/
  // selectedSpaceHeatSystemForEmitter/handleEditSelectedWetEmitterSpaceHeatSystem
  // also stay here: they are consumed only by the orchestrator-owned
  // renderSpaceHeatSystemPicker callback (slice-5 brief decision (f).1), never
  // by the module's own renderPanel.
  const [spaceHeatSystem, setSpaceHeatSystem] = useState<string>('');
  const spaceHeatSystemOptions = useMemo(() => {
    const options = [{ value: '', label: 'Choose' }];
    for (const element of allElements) {
      if (
        element.type === 'System'
        && element.subcategory === 'SpaceHeatSystem'
        && !element.isPlaceholder
        && element.name
      ) {
        options.push({ value: element.name, label: element.name });
      }
    }
    if (spaceHeatSystem && !options.some((option) => option.value === spaceHeatSystem)) {
      options.push({ value: spaceHeatSystem, label: `${spaceHeatSystem} (missing)` });
    }
    options.push({ value: CREATE_SPACE_HEAT_SYSTEM_OPTION, label: 'Create space heating' });
    return options;
  }, [allElements, spaceHeatSystem]);
  const selectedSpaceHeatSystemForEmitter = useMemo(() => {
    const systemName = spaceHeatSystem.trim();
    if (!systemName) return null;
    return allElements.find((element) => (
      element.type === 'System'
      && (element as { subcategory?: unknown }).subcategory === 'SpaceHeatSystem'
      && element.name === systemName
      && !element.isPlaceholder
    )) ?? null;
  }, [allElements, spaceHeatSystem]);
  const handleEditSelectedWetEmitterSpaceHeatSystem = useCallback(() => {
    if (!selectedSpaceHeatSystemForEmitter) return;
    setSelection({ type: 'element', id: selectedSpaceHeatSystemForEmitter.id });
    setSelectedElementIds([selectedSpaceHeatSystemForEmitter.id]);
  }, [selectedSpaceHeatSystemForEmitter, setSelection, setSelectedElementIds]);

  // WaterPipework's exclusive state now lives in its module
  // (elementForms/waterPipework.tsx).

  // ContextShading's exclusive state now lives in its module
  // (elementForms/contextShading.tsx).

  // Vents' exclusive state now lives in its module (elementForms/vents.tsx).

  // MechanicalVentilation's exclusive state now lives in its module
  // (elementForms/mechanicalVentilation.tsx).

  // MechanicalVentilationTerminal's own commit helpers/inputs now live in its
  // module (elementForms/mechanicalVentilationTerminal.tsx).

  const elementFormStateCtx = {
    schemaPort,
    schemaMode,
    elementType,
    commitElementNumericField,
    commitExistingElementDraft,
    applianceKeyOptions,
    selection,
    getElementById,
    updateElement,
    setSlopePitchAxis,
    getGlobalOrientationOffset: () => geometryStore.getState().globalOrientationOffset,
    floors,
    getCurrentOrientation,
    selectedElementV,
    shared: {
      heightInput: wallShared.heightInput,
      distanceInput,
      widthInput: wallShared.widthInput,
      areaInput: wallShared.areaInput,
      parentElement: wallShared.parentElement,
      setParentElement: wallShared.setParentElement,
      pitch: wallShared.pitch,
      setPitch: wallShared.setPitch,
      pitchDraftInput: wallShared.pitchDraftInput,
      orientation360: wallShared.orientation360,
      setOrientation360: wallShared.setOrientation360,
      applyOrientationToGeometry: wallShared.applyOrientationToGeometry,
      // Transparent's first ctx.shared consumer (slice-6 brief STAGE 3) — see
      // ElementFormSharedCtx.baseHeightInput's doc comment in types.ts.
      baseHeightInput: wallShared.baseHeightInput,
      setSpaceHeatSystem,
    },
    elementIds,
    elementsById,
    serviceLine,
    workspaceResourcePort,
    getZoneNameForElementZoneId,
    derivedBaseHeight,
    getTransparentOpeningDerivedValues: (element: BuildingElementTransparent) => {
      const storeSnapshot = geometryStore.getState();
      return deriveTransparentOpeningDerivedValues(
        element,
        {},
        {
          effectiveFloors: withEffectiveStoreyHeights(
            storeSnapshot.floors || [],
            Object.values(storeSnapshot.elementsById || {}),
          ),
        },
      );
    },
  };
  // ElectricBattery
  const electricBatteryFormState = electricBatteryFormModule.useFormState(elementFormStateCtx);
  // ThermalBridgeLinear
  const thermalBridgeLinearFormState = thermalBridgeLinearFormModule.useFormState(elementFormStateCtx);
  // ThermalBridgePoint
  const thermalBridgePointFormState = thermalBridgePointFormModule.useFormState(elementFormStateCtx);
  // Lighting
  const lightingFormState = lightingFormModule.useFormState(elementFormStateCtx);
  // Appliance
  const applianceFormState = applianceFormModule.useFormState(elementFormStateCtx);
  // HotWaterDemand
  const hotWaterDemandFormState = hotWaterDemandFormModule.useFormState(elementFormStateCtx);
  // OnSiteGeneration
  const onSiteGenerationFormState = onSiteGenerationFormModule.useFormState(elementFormStateCtx);
  // WindowShading
  const windowShadingFormState = windowShadingFormModule.useFormState(elementFormStateCtx);
  // ContextShading
  const contextShadingFormState = contextShadingFormModule.useFormState(elementFormStateCtx);
  // Vents
  const ventsFormState = ventsFormModule.useFormState(elementFormStateCtx);
  // MechanicalVentilation
  const mechanicalVentilationFormState = mechanicalVentilationFormModule.useFormState(elementFormStateCtx);
  // MechanicalVentilationDuctwork
  const mechanicalVentilationDuctworkFormState = mechanicalVentilationDuctworkFormModule.useFormState(elementFormStateCtx);
  // MechanicalVentilationTerminal
  const mechanicalVentilationTerminalFormState = mechanicalVentilationTerminalFormModule.useFormState(elementFormStateCtx);
  // WaterPipework
  const waterPipeworkFormState = waterPipeworkFormModule.useFormState(elementFormStateCtx);
  // WetEmitter
  const wetEmitterFormState = wetEmitterFormModule.useFormState(elementFormStateCtx);
  // System
  const systemFormState = systemFormModule.useFormState(elementFormStateCtx);
  // BuildingElementGround
  const buildingElementGroundFormState = buildingElementGroundFormModule.useFormState(elementFormStateCtx);
  // BuildingElementTransparent
  const buildingElementTransparentFormState = buildingElementTransparentFormModule.useFormState(elementFormStateCtx);
  // BuildingElementOpaque (dormer bundle machinery excluded — decision 2,
  // stage 5 territory)
  const buildingElementOpaqueFormState = buildingElementOpaqueFormModule.useFormState(elementFormStateCtx);
  // Adjacent-like trio (BuildingElementPartyWall / AdjacentConditionedSpace /
  // AdjacentUnconditionedSpace_Simple) — ONE state instance, bound ONCE below
  // and registered under all three elementFormInstances keys (slice-6 brief
  // STAGE 2, decision 4 — see adjacentLikeElement.tsx's header for the full
  // "first multi-key module" writeup).
  const adjacentLikeElementFormState = adjacentLikeElementFormModule.useFormState(elementFormStateCtx);
  const adjacentLikeElementFormInstance = bindElementFormModule(adjacentLikeElementFormModule, adjacentLikeElementFormState);
  const elementFormInstances = {
    ElectricBattery: bindElementFormModule(electricBatteryFormModule, electricBatteryFormState),
    BuildingElementGround: bindElementFormModule(buildingElementGroundFormModule, buildingElementGroundFormState),
    BuildingElementTransparent: bindElementFormModule(buildingElementTransparentFormModule, buildingElementTransparentFormState),
    BuildingElementOpaque: bindElementFormModule(buildingElementOpaqueFormModule, buildingElementOpaqueFormState),
    // Same bound instance under all three keys — see comment above.
    BuildingElementPartyWall: adjacentLikeElementFormInstance,
    BuildingElementAdjacentConditionedSpace: adjacentLikeElementFormInstance,
    BuildingElementAdjacentUnconditionedSpace_Simple: adjacentLikeElementFormInstance,
    ThermalBridgeLinear: bindElementFormModule(thermalBridgeLinearFormModule, thermalBridgeLinearFormState),
    ThermalBridgePoint: bindElementFormModule(thermalBridgePointFormModule, thermalBridgePointFormState),
    Lighting: bindElementFormModule(lightingFormModule, lightingFormState),
    Appliance: bindElementFormModule(applianceFormModule, applianceFormState),
    HotWaterDemand: bindElementFormModule(hotWaterDemandFormModule, hotWaterDemandFormState),
    OnSiteGeneration: bindElementFormModule(onSiteGenerationFormModule, onSiteGenerationFormState),
    WindowShading: bindElementFormModule(windowShadingFormModule, windowShadingFormState),
    ContextShading: bindElementFormModule(contextShadingFormModule, contextShadingFormState),
    Vents: bindElementFormModule(ventsFormModule, ventsFormState),
    MechanicalVentilation: bindElementFormModule(mechanicalVentilationFormModule, mechanicalVentilationFormState),
    MechanicalVentilationDuctwork: bindElementFormModule(
      mechanicalVentilationDuctworkFormModule,
      mechanicalVentilationDuctworkFormState,
    ),
    MechanicalVentilationTerminal: bindElementFormModule(
      mechanicalVentilationTerminalFormModule,
      mechanicalVentilationTerminalFormState,
    ),
    WaterPipework: bindElementFormModule(waterPipeworkFormModule, waterPipeworkFormState),
    WetEmitter: bindElementFormModule(wetEmitterFormModule, wetEmitterFormState),
    System: bindElementFormModule(systemFormModule, systemFormState),
  } satisfies Record<ElementType, ElementFormInstance>;

  // Floor-move base-height sync, shared across several families; OnSiteGeneration's
  // share now writes through its module state (see onSiteGeneration.tsx header).
  // Adjacent-like's share likewise now writes through adjacentLikeElementFormState
  // (elementForms/adjacentLikeElement.tsx, slice-6 brief STAGE 2) — same
  // "read the module's own useFormState return value directly" precedent
  // buildingElementGround.tsx's header documents for systemFormState.systemSubcategory
  // / wetEmitterFormState.subcategory.
  const syncFloorMoveHeightInputs = useCallback((heightPatch: {
    base_height?: number;
    _base_height?: number;
    mid_height?: number;
  } | null) => {
    if (!heightPatch) return;
    if (typeof heightPatch.base_height === 'number') {
      const nextBaseHeight = roundToTwoDecimals(heightPatch.base_height);
      wallShared.baseHeightInput.setValue(nextBaseHeight);
      onSiteGenerationFormState.onSiteBaseHeightInput.setValue(nextBaseHeight);
    }
    if (typeof heightPatch._base_height === 'number') {
      adjacentLikeElementFormState.adjacentViewerBaseHeightInput.setValue(roundToTwoDecimals(heightPatch._base_height));
    }
    if (typeof heightPatch.mid_height === 'number') {
      buildingElementTransparentFormState.midHeightInput.setValue(roundToTwoDecimals(heightPatch.mid_height));
    }
  }, [
    adjacentLikeElementFormState.adjacentViewerBaseHeightInput,
    wallShared.baseHeightInput,
    buildingElementTransparentFormState.midHeightInput,
    onSiteGenerationFormState.onSiteBaseHeightInput,
  ]);

  // System's own exclusive state now lives in its module (via systemFormState
  // above, elementForms/system.tsx) — see that module's header for the full
  // memo-partition writeup. isSystemElementType stays here (below) since
  // handleAdvancedFieldsChange (orchestrator-retained) still needs it.
  const elementFieldPresentation = createElementCreatorFieldPresentationResolver({
    mode: schemaMode,
    schemaPort,
    elementType,
    floorType: buildingElementGroundFormState.floorType || undefined,
    wetEmitterSubtype: wetEmitterFormState.subcategory || undefined,
    hotWaterSubtype: hotWaterDemandFormState.hotWaterSubcategory || undefined,
    ventilationSubtype: mechanicalVentilationFormState.ventType || undefined,
    systemSubtype: systemFormState.systemSubcategory || undefined,
    pitch: wallShared.pitch,
    isExternalDoor: buildingElementOpaqueFormState.isExternalDoor,
  });
  const resolveElementFieldPresentation = elementFieldPresentation.resolve;
  const fieldUnit = elementFieldPresentation.unit;

  // A field label with its tooltip and the host's evidence line. Its words are the control's <label> (or the
  // group's name), so a screen reader reads them as the field's name; the evidence line stays outside the name.
  const renderFieldLabel: RenderFieldLabel = (target, fieldLabel, targetElementType, evidenceFieldKey, source, options?: FieldSourceOptions) => {
    const presentation = resolveElementFieldPresentation(
      fieldLabel,
      targetElementType,
      evidenceFieldKey,
    );
    const evidenceLine = evidenceFieldKey
      ? evidenceBridge.renderFieldIndicator(evidenceFieldKey)
      : null;
    const words = sentenceCaseLabel(presentation?.label ?? fieldLabel);
    // The stored value of this field on the selected element: a choice field's diagram marks it.
    const element: Readonly<Record<string, unknown>> | undefined = selection?.type === 'element' ? { ...elementsById[selection.id] } : undefined;
    const value = presentation && element && element.type === presentation.context.elementType ? element[presentation.context.propertyKey] : undefined;

    // The words open the field's help, inside the label: the control's name stays the words alone.
    const label = (
      <div className="element-label" style={{ fontWeight: 500, marginBottom: '0.25rem', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4 }}>
        {typeof target === 'string'
          ? <FieldLabelWords htmlFor={target}><FieldHelpWords presentation={presentation} words={words} value={value} /></FieldLabelWords>
          : <span id={target.group}><FieldHelpWords presentation={presentation} words={words} value={value} /></span>}
        {evidenceLine}
      </div>
    );
    // Where the value comes from sits at the right of the label row (FieldSource.tsx); the host may name it.
    const hostSource = evidenceFieldKey && !options?.inRow ? evidenceBridge.renderFieldSource?.([evidenceFieldKey], source, options?.put) : null;
    return <FieldLabelRow label={label} labelExtra={hostSource ?? source} />;
  };
  const renderRowSource = (fieldKeys: readonly string[], put: GeometryFieldPut) => evidenceBridge.renderFieldSource?.(fieldKeys, null, put) ?? null;

  // Orchestrator-invoked dormer bundle machinery (slice-6 brief STAGE 5,
  // decision 2) — same useMvhrDuctTerminalManager/useServiceLineFormState
  // single-call precedent. Called here (after renderFieldLabel/fieldUnit
  // exist, before the "load element data" effect and resetFormFields below,
  // both of which call into its hydrateDormerMetadata/resetDormer) so no
  // declaration-order ref indirection is needed on this side either — see
  // DormerBundleEditor.tsx's header for the full classification writeup, the
  // ~12-grouped-arg accounting, and the (g).2 investigation verdict.
  const dormerBundleEditor = useDormerBundleEditor({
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
    renderFieldLabel,
  });
  const {
    renderDormerBundleEditor,
    commitDormerAnchorChanges,
    handleDuplicateDormerBundle,
    getDormerBundleNameIssue,
  } = dormerBundleEditor;

  // traceSystemFlow moved into elementForms/system.tsx's useFormState per
  // slice-5 brief decision (f).2 — that's now the primary/canonical copy,
  // used by the moved store-sync effect/commitSystemSelectionUpdate/
  // handlePcdbSystemApply. This reduced copy stays here only for
  // handleAdvancedFieldsChange below (CRITICAL EXCLUSION, orchestrator-
  // retained): it drops the localUiMode/localSubcategory/localSystemPreset
  // debug fields, which now live exclusively in the module's state and
  // aren't reachable from here. Dev-only console.debug instrumentation
  // behind window.__TRACE_SYSTEM_PCDB, no test coverage — see system.tsx's
  // module header for the full writeup of this one non-verbatim deviation.
  const traceSystemFlow = useCallback(
    (event: string, payload?: Record<string, unknown>) => {
      if (typeof window === 'undefined') return;
      if (((window as unknown) as Record<string, unknown>).__TRACE_SYSTEM_PCDB !== true) return;
      const currentSelection = selection;
      const selected = readSelectedSystemElement(
        currentSelection,
        (id) => getElementById(id) as {
          type?: unknown;
          extra_json?: unknown;
          system_preset?: unknown;
          subcategory?: unknown;
        } | undefined,
      );
      const selectedExtra =
        selected &&
        selected.extra_json &&
        typeof selected.extra_json === 'object' &&
        !Array.isArray(selected.extra_json)
          ? (selected.extra_json as Record<string, unknown>)
          : null;
      const hasStorePcdb =
        !!selectedExtra &&
        !!selectedExtra._pcdb &&
        typeof selectedExtra._pcdb === 'object' &&
        !Array.isArray(selectedExtra._pcdb);
      console.debug('[SystemTrace]', event, {
        at: new Date().toISOString(),
        selectionId: currentSelection?.id ?? null,
        selectionType: currentSelection?.type ?? null,
        selectionPlaceholder: !!currentSelection?.isPlaceholder,
        storeSystemPreset: selected ? (selected.system_preset ?? null) : null,
        storeHasPcdb: hasStorePcdb,
        ...payload,
      });
    },
    [selection, getElementById],
  );
  // selectedSystemElement (the narrower memo) moved entirely into
  // elementForms/system.tsx — its only consumers (systemSourceFromStore, the
  // store-sync effect) moved with it. selectedSystemElementFull stays here
  // too: the six selectedSpaceHeatSystem* memos below (all orchestrator-
  // retained — see system.tsx's module header for why) derive from it, while
  // the module re-derives its own separate copy for its renderPanel's PCDB
  // branch. See system.tsx's header for the full memo-partition table.
  const selectedSystemElementFull = useMemo(() => {
    void selectedElementV;
    if (elementType !== 'System') return null;
    if (!selection?.id) return null;
    if (selection.type !== 'element' && selection.type !== 'global') return null;
    const element = getElementById(selection.id);
    return element?.type === 'System' ? element : null;
  }, [elementType, selection?.id, selection?.type, selectedElementV, getElementById]);
  const heatSourceLink = useHeatSourceLink(selectedSystemElementFull);
  // The model's only heat source: the one candidate a link takes, and the note beside it (`onlyHeatSourceName`).
  const singleHeatSourceWetReferenceName = useMemo(() => onlyHeatSourceName(elementsById), [elementsById]);
  const selectedSpaceHeatSystemHeatSourceName = useMemo(() => {
    if (!selectedSystemElementFull || selectedSystemElementFull.subcategory !== 'SpaceHeatSystem') return '';
    const entry = firstRecordEntry(readExtraJsonRecord(selectedSystemElementFull.extra_json).SpaceHeatSystem);
    const heatSource = readExtraJsonRecord(entry?.[1]?.HeatSource);
    return typeof heatSource.name === 'string' ? heatSource.name : '';
  }, [selectedSystemElementFull]);
  const selectedSpaceHeatSystemType = useMemo(() => {
    if (!selectedSystemElementFull || selectedSystemElementFull.subcategory !== 'SpaceHeatSystem') return null;
    return firstSpaceHeatSystemType(selectedSystemElementFull.extra_json);
  }, [selectedSystemElementFull]);
  const selectedSpaceHeatSystemIsWetDistribution = useMemo(() => {
    if (!selectedSystemElementFull || selectedSystemElementFull.subcategory !== 'SpaceHeatSystem') return false;
    return (
      isWetDistributionSpaceHeatSystem(selectedSystemElementFull.extra_json) ||
      (
        selectedSpaceHeatSystemType === null &&
        selectedSystemElementFull.system_preset === DEFAULT_WET_DISTRIBUTION_PRESET_ID
      )
    );
  }, [selectedSpaceHeatSystemType, selectedSystemElementFull]);
  const selectedSpaceHeatSystemUsesHeatSourceWet = useMemo(() => {
    if (!selectedSystemElementFull || selectedSystemElementFull.subcategory !== 'SpaceHeatSystem') return false;
    return (
      selectedSpaceHeatSystemIsWetDistribution ||
      spaceHeatSystemUsesHeatSourceWet(selectedSystemElementFull.extra_json)
    );
  }, [selectedSpaceHeatSystemIsWetDistribution, selectedSystemElementFull]);
  const selectedSpaceHeatSystemLinkedEmitterElements = useMemo(() => {
    if (!selectedSpaceHeatSystemIsWetDistribution) return [];
    if (!selectedSystemElementFull || selectedSystemElementFull.subcategory !== 'SpaceHeatSystem') return [];
    const systemName = selectedSystemElementFull.name;
    return allElements
      .filter((element) => element.type === 'WetEmitter' && (element as { space_heat_system?: string }).space_heat_system === systemName)
      .filter((element) => !element.isPlaceholder);
  }, [allElements, selectedSpaceHeatSystemIsWetDistribution, selectedSystemElementFull]);
  const selectedSpaceHeatSystemAvailableEmitterElements = useMemo(() => {
    if (!selectedSpaceHeatSystemIsWetDistribution) return [];
    if (!selectedSystemElementFull || selectedSystemElementFull.subcategory !== 'SpaceHeatSystem') return [];
    const systemZoneId = selectedSystemElementFull.zoneId || '';
    return allElements.filter((element) => {
      if (element.type !== 'WetEmitter' || element.isPlaceholder) return false;
      if (systemZoneId && element.zoneId !== systemZoneId) return false;
      const linkedSystem = (element as { space_heat_system?: string }).space_heat_system?.trim() ?? '';
      return linkedSystem === '';
    });
  }, [allElements, selectedSpaceHeatSystemIsWetDistribution, selectedSystemElementFull]);
  // systemSourceFromStore/systemUiModeFromStore, commitSystemSelectionUpdate,
  // and the "System UI mode follows persisted source-of-truth" store-sync
  // effect all moved into elementForms/system.tsx's useFormState (slice-5
  // brief decision (f).2) — see that module's header. withSystemSourceMeta
  // serves createSpaceHeatSystemForCurrentEmitter just below, which stays
  // orchestrator-owned per decision (f).1's CONSERVATIVE six.
  const withSystemSourceMeta = useCallback(
    (extraJson: Record<string, unknown> | null | undefined, source: SystemElementSource): Record<string, unknown> | null => {
      if (!extraJson || typeof extraJson !== 'object' || Array.isArray(extraJson)) return null;
      return { ...extraJson, [SYSTEM_SOURCE_META_KEY]: source };
    },
    [],
  );

  const createSpaceHeatSystemForCurrentEmitter = useCallback(async () => {
    if (!isExistingElementSelection()) return;
    const current = getElementById(selection.id);
    if (!current || current.type !== 'WetEmitter') return;

    const currentZone = current.zoneId ? getZoneById(current.zoneId) : undefined;
    const zonePrefix = currentZone?.name?.trim() ? `${currentZone.name.trim()} ` : '';
    const emitterTypeLabel =
      current.subcategory === 'ufh'
        ? 'UFH'
        : current.subcategory === 'fancoil'
          ? 'fan coil'
          : 'radiator';
    const existingSystemNames = allElements
      .filter((element) => element.type === 'System')
      .map((element) => element.name)
      .filter(Boolean);
    const systemName = generateUniqueElementName(
      `${zonePrefix}${emitterTypeLabel} system`,
      existingSystemNames,
    );

    const dir = SYSTEM_SUBCATEGORY_TO_DIR.SpaceHeatSystem;
    try {
      const raw = await workspaceResourcePort.readText(
        `input/batch_parameters/${dir}/${DEFAULT_WET_DISTRIBUTION_PRESET_ID}.json`,
      );
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const zoneName = currentZone?.name?.trim() || null;
      const extraJson = withSystemSourceMeta(
        buildSpaceHeatSystemPresetExtraJson(
          parsed,
          systemName,
          zoneName,
          singleHeatSourceWetReferenceName,
        ),
        'presets',
      ) ?? {
        [SYSTEM_SOURCE_META_KEY]: 'presets',
      };
      const anchor = current.coordinates?.[0] ?? { x: 0, y: 0, z: 0 };
      addElement({
        name: systemName,
        type: 'System',
        subcategory: 'SpaceHeatSystem',
        system_preset: DEFAULT_WET_DISTRIBUTION_PRESET_ID,
        zoneId: current.zoneId,
        coordinates: [clearOfPoints(allElements, '', besideOnStorey(allElements, { ...anchor, z: anchor.z ?? 0 }, [{ x: 0.75, y: 0.75 }])[0]!, null)],
        parent_element: null,
        extra_json: extraJson,
      } as Omit<Element, 'id'>);
      setSpaceHeatSystem(systemName);
      updateElement(current.id, { space_heat_system: systemName } as Partial<Element>);
      // The model's first circuit is the only link its other emitters can take: they take it too.
      if (!allElements.some((element) => element.type === 'System' && element.subcategory === 'SpaceHeatSystem' && !element.isPlaceholder && element.name)) {
        for (const emitter of allElements) {
          if (emitter.type === 'WetEmitter' && emitter.id !== current.id && !emitter.space_heat_system?.trim()) {
            updateElement(emitter.id, { space_heat_system: systemName } as Partial<Element>);
          }
        }
      }
    } catch (error) {
      console.warn('[WetEmitter] Failed to create SpaceHeatSystem from preset', error);
      showNotice('Vulcan could not add space heating from the Wet distribution preset.', { error: true });
    }
  }, [
    addElement,
    allElements,
    getElementById,
    getZoneById,
    selection,
    isExistingElementSelection,
    singleHeatSourceWetReferenceName,
    updateElement,
    withSystemSourceMeta,
    workspaceResourcePort,
  ]);

  const handleSpaceHeatSystemDropdownChange = useCallback(
    (value: string) => {
      if (value === CREATE_SPACE_HEAT_SYSTEM_OPTION) {
        void createSpaceHeatSystemForCurrentEmitter();
        return;
      }
      const nextValue = value || '';
      setSpaceHeatSystem(nextValue);
      commitExistingElementDraftRef.current({ space_heat_system: nextValue || undefined } as Partial<Element>);
    },
    [createSpaceHeatSystemForCurrentEmitter],
  );

  // The preset-options-loading effect and systemPresetDropdownOptions
  // moved into elementForms/system.tsx's
  // useFormState — their only consumer was System's own renderPanel, now
  // module-owned.

  const isSystemElementType = elementType === 'System';

  // systemSwitchNeedsWarning, applySystemSubcategoryChange/
  // handleSystemSubcategoryChange, applySystemPresetChange/
  // handleSystemPresetChange all moved into elementForms/system.tsx's
  // useFormState — see that module's header.
  //
  // handleSpaceHeatSystemHeatSourceChange below is a deliberate exception to
  // the brief's per-family inventory (which listed it as moving too): it
  // shares one JSX flex-row with the heat source's Edit button (`useHeatSourceLink`)
  // (decision (f).1's CONSERVATIVE six, orchestrator-only) and can't be
  // split from it without fragmenting that row across the module boundary —
  // see the widened renderSpaceHeatSystemEmitterManager below and
  // system.tsx's module header for the full writeup.
  const handleSpaceHeatSystemHeatSourceChange = useCallback(
    (value: string) => {
      if (!selectedSystemElementFull || selectedSystemElementFull.subcategory !== 'SpaceHeatSystem') return;
      if (!selectedSpaceHeatSystemUsesHeatSourceWet) return;
      const nextExtraJson = updateSpaceHeatSystemHeatSourceNameInExtraJson(
        selectedSystemElementFull.extra_json,
        selectedSystemElementFull.name || 'Space heating',
        value,
      );
      nextExtraJson[SYSTEM_SOURCE_META_KEY] = 'custom';
      updateElement(selectedSystemElementFull.id, {
        extra_json: nextExtraJson,
      } as Partial<Element>);
    },
    [selectedSpaceHeatSystemUsesHeatSourceWet, selectedSystemElementFull, updateElement],
  );

  const handleSpaceHeatSystemEmitterToggle = useCallback(
    (emitterId: string, checked: boolean) => {
      if (!selectedSystemElementFull || selectedSystemElementFull.subcategory !== 'SpaceHeatSystem') return;
      if (!selectedSpaceHeatSystemIsWetDistribution) return;
      const emitter = allElements.find((element) => element.id === emitterId && element.type === 'WetEmitter');
      if (!emitter) return;
      updateElement(emitter.id, {
        space_heat_system: checked ? selectedSystemElementFull.name : undefined,
      } as Partial<Element>);
    },
    [allElements, selectedSpaceHeatSystemIsWetDistribution, selectedSystemElementFull, updateElement],
  );

  const handleCreateEmitterForSelectedSpaceHeatSystem = useCallback((subcategory: WetEmitterSubcategory) => {
    if (!selectedSystemElementFull || selectedSystemElementFull.subcategory !== 'SpaceHeatSystem') return;
    if (!selectedSpaceHeatSystemIsWetDistribution) return;
    const systemName = selectedSystemElementFull.name?.trim();
    if (!systemName) return;

    const anchor = selectedSystemElementFull.coordinates?.[0] ?? { x: 0, y: 0, z: 0 };
    const z = typeof anchor.z === 'number' && Number.isFinite(anchor.z) ? anchor.z : 0;
    const y = typeof anchor.y === 'number' && Number.isFinite(anchor.y) ? anchor.y : 0;
    const x = typeof anchor.x === 'number' && Number.isFinite(anchor.x) ? anchor.x : 0;
    const zoneId = selectedSystemElementFull.zoneId || elementZoneId || undefined;
    const floorId = selectedSystemElementFull.floorId || elementFloorId || undefined;

    // No name: the store names it from its kind, as for a drawn emitter, so the name follows a later kind change.
    // Underfloor heating is drawn as an area, a radiator or fan coil as a line: a default one beside
    // the system, not drawn until the user moves or resizes it.
    const coordinates = besideOnStorey(allElements, { x, y, z }, subcategory === 'ufh'
      ? [{ x: 0.75, y: 0 }, { x: 2.75, y: 0 }, { x: 2.75, y: 1 }, { x: 0.75, y: 1 }]
      : [{ x: 0.75, y: 0 }, { x: 1.75, y: 0 }]);
    const [createdId] = geometryStore.getState().addElements([{
      name: '',
      type: 'WetEmitter',
      subcategory,
      zoneId,
      floorId,
      parent_element: null,
      coordinates,
      extra_json: defaultCoordsMarker(coordinates),
      unit_number: 1,
      space_heat_system: systemName,
    } as Omit<Element, 'id'>]);
    if (!createdId) return;
    setTimeout(() => {
      const state = geometryStore.getState();
      state.setSelection({ type: 'element', id: createdId });
      state.setSelectedElementIds([createdId]);
    }, 0);
  }, [
    allElements,
    elementFloorId,
    elementZoneId,
    geometryStore,
    selectedSpaceHeatSystemIsWetDistribution,
    selectedSystemElementFull,
  ]);

  // handlePcdbSystemApply, clearSystemToPcdbShell,
  // applyFirstSamplePresetAfterPcdb, requestSystemUiMode, and
  // confirmSystemSourceSwitch all moved into elementForms/system.tsx's
  // useFormState — see that module's header. The orchestrator reads the
  // module's own confirmSystemSourceSwitch via systemFormState (see the
  // DeleteConfirmModal in the JSX tail below).

  const hasAppliedPcdbSystemData = useMemo(() => {
    void selectedElementV;
    const productCatalogue = inspectorContributions.productCatalogue;
    if (elementType !== 'System' || !productCatalogue) return false;
    if (!selection?.id) return false;
    if (selection.type !== 'element' && selection.type !== 'global') return false;
    const el = getElementById(selection.id) as { type?: string; extra_json?: unknown } | undefined;
    if (!el || el.type !== 'System') return false;
    return productCatalogue.hasAppliedSystemData(el.extra_json);
  }, [
    elementType,
    inspectorContributions.productCatalogue,
    selection?.id,
    selection?.type,
    selectedElementV,
    getElementById,
  ]);

  // ── Element presets (for Opaque / Transparent) ──────────────────────────────
  const [elementPreset, setElementPreset] = useState<string>('');
  const [elementPresetOptionsVersion, setElementPresetOptionsVersion] = useState(0);
  const elementPresetOptionsKey = PRESET_ELEMENT_TYPES.includes(elementType)
    ? `${elementType}\0${elementPresetOptionsVersion}`
    : 'unsupported';
  const emptyElementPresetOptions = useMemo<Array<{
    value: string;
    label: string;
    source: 'system' | 'user';
  }>>(() => [], []);
  const [elementPresetOptions, setElementPresetOptions] = useKeyedState(
    elementPresetOptionsKey,
    emptyElementPresetOptions,
  );
  // The preset files left out of the list, with the reason (a file that could not be read).
  const emptyElementPresetProblems = useMemo<string[]>(() => [], []);
  const [elementPresetProblems, setElementPresetProblems] = useKeyedState(
    elementPresetOptionsKey,
    emptyElementPresetProblems,
  );
  const prevLoadedSelectionIdRef = useRef<string | null>(null);
  // freeAreaFraction's slot was removed (slice-6 brief STAGE 3): it existed
  // only for the hydrate-effect declaration-order problem
  // buildingElementTransparent.tsx's header describes, which doesn't apply
  // once freeAreaFractionInput is module-owned and constructed inside a
  // single useFormState call. lateNumericInputSettersRef itself is now
  // REMOVED (slice-6 brief STAGE 5): its last 8 slots (dormer-exclusive) are
  // gone the same way — DormerBundleEditor.tsx's hydrateDormerMetadata is
  // defined after its own useDecimalInput calls, in the same hook body, so it
  // calls .setValue directly (grep-verified zero remaining callers of this
  // ref).
  const resetFormFieldsRef = useRef<() => void>(() => undefined);

  // Build preset options by scanning files. The manifest only marks library-owned files.
  useEffect(() => {
    if (!PRESET_ELEMENT_TYPES.includes(elementType)) return;
    let cancelled = false;
    (async () => {
      const catalog = await listElementPresetOptions(workspaceResourcePort, elementType);
      const options = catalog.options.map((option) => ({
        value: option.id,
        label: option.label,
        source: option.source === 'library' ? 'system' as const : 'user' as const,
      }));
      if (!cancelled) {
        setElementPresetOptions(options);
        setElementPresetProblems(catalog.problems);
        // Don't clear elementPreset here — the "load element data" effect
        // already restores/clears it based on extra_json._element_preset.
        // Clearing here would race with the restore and wipe a valid preset.
      }
    })();
    return () => { cancelled = true; };
  }, [elementPresetOptionsKey, elementType, setElementPresetOptions, setElementPresetProblems, workspaceResourcePort]);

  // A preset's name in a message: its label, else its file's name.
  const presetName = (presetKey: string) => elementPresetOptions.find((option) => option.value === presetKey)?.label ?? `${presetKey}.json`;

  // Apply element preset: load file on-demand, write to store immediately,
  // and keep the local form state aligned with the applied values.
  const applyElementPreset = async (presetKey: string) => {
    if (!selection || !(selection.type === 'element' || selection.type === 'global') || !selection.id) return;

    try {
      const raw = await workspaceResourcePort.readText(
        `input/batch_parameters/element_presets/${presetKey}.json`,
      );
      const data = JSON.parse(raw);

      // The preset gives the fields of the element's kind (PRESET_FIELDS); nothing else in the file.
      const existingElement = getElementById(selection.id);
      const { fields, extra } = presetValuesFor(
        data,
        (existingElement as unknown as Record<string, unknown> | undefined) ?? { type: data.type },
        (existingElement as { height?: number } | undefined)?.height,
      );
      const storeUpdate: Record<string, unknown> = fields;
      // A window preset's sill goes above the window's own wall.
      if (existingElement && data.type === 'BuildingElementTransparent' && typeof storeUpdate.base_height === 'number') {
        storeUpdate.base_height = baseForHeightOnWall(existingElement, storeUpdate.base_height, geometryStore.getState());
      }

      // Auto-compute area for transparent elements (width * height)
      if (data.type === 'BuildingElementTransparent' && data.width != null && data.height != null) {
        storeUpdate.area = data.width * data.height;
      }

      // Deep-merge preset extra_json with existing element extra_json (preserve user edits)
      // Also persist the preset key so the dropdown can be restored on re-select
      const existingExtraJson = existingElement?.extra_json || {};
      const extraJson = {
        ...existingExtraJson,
        ...extra,
        _element_preset: presetKey,
      };
      storeUpdate.extra_json = extraJson;

      if (
        data.type === 'OnSiteGeneration' &&
        existingElement &&
        existingElement.coordinates?.length >= 2
      ) {
        const { longM, shortM } = getPvFootprintDimensionsFromPreset(data);
        const flags = readPvFootprintFlags(extraJson);
        storeUpdate.coordinates = rebuildPvRectangleFromBottomEdge(
          existingElement.coordinates[0],
          existingElement.coordinates[1],
          longM,
          shortM,
          flags.flipUpslope,
          flags.bottomIsLong,
          typeof storeUpdate.pitch === 'number'
            ? storeUpdate.pitch
            : 'pitch' in existingElement && typeof existingElement.pitch === 'number'
              ? existingElement.pitch
              : undefined,
        );
      }

      // The preset's fields of the element's kind (PRESET_FIELDS), read by name from the file.
      updateElement(selection.id, storeUpdate as Partial<Element>);
      setElementPreset(presetKey);
      showPatchInForm(storeUpdate);
    } catch (e) {
      showNotice(`Vulcan could not open the preset ${presetName(presetKey)}: ${presetFailureReason(e)}.`, { error: true });
    }
  };

  /**
   * The editor's fields after a preset changed the element outside them: each field the patch
   * sets shows its value, and each it clears shows blank, so a later blur never writes back the old one.
   */
  const showPatchInForm = (storeUpdate: Readonly<Record<string, unknown>>) => {
    const number = (key: string) => {
      const value = storeUpdate[key];
      return typeof value === 'number' ? roundToTwoDecimals(value) : key in storeUpdate && (value === undefined || value === '') ? '' : null;
    };
    const show = (key: string, input: { setValue: (value: number | '') => void }) => {
      const value = number(key);
      if (value !== null) input.setValue(value);
    };
    if (typeof storeUpdate.width === 'number') wallShared.widthInput.setValue(roundToTwoDecimals(storeUpdate.width));
      if (typeof storeUpdate.height === 'number') wallShared.heightInput.setValue(roundToTwoDecimals(storeUpdate.height));
      if (typeof storeUpdate.pitch === 'number') wallShared.setPitch(storeUpdate.pitch);
      if (typeof storeUpdate.base_height === 'number') wallShared.baseHeightInput.setValue(roundToTwoDecimals(storeUpdate.base_height));
      show('frame_area_fraction', buildingElementTransparentFormState.freeAreaFractionInput);
      show('free_area_height', buildingElementTransparentFormState.freeAreaHeightInput);
      if (typeof storeUpdate.mid_height === 'number') buildingElementTransparentFormState.midHeightInput.setValue(roundToTwoDecimals(storeUpdate.mid_height));
      // A cleared open area (How it opens chosen over an old-rule value) shows blank: the table value is its placeholder.
      show('max_window_open_area', buildingElementTransparentFormState.maxWindowOpenAreaInput);
      if (typeof storeUpdate.is_unheated_pitched_roof === 'boolean' || ('is_unheated_pitched_roof' in storeUpdate && storeUpdate.is_unheated_pitched_roof === undefined)) {
        buildingElementOpaqueFormState.setIsUnheatedPitchedRoof(storeUpdate.is_unheated_pitched_roof);
      }
      if (typeof storeUpdate.is_external_door === 'boolean') buildingElementOpaqueFormState.setIsExternalDoor(storeUpdate.is_external_door);
      if (elementType === 'OnSiteGeneration') {
        if (typeof storeUpdate.peak_power === 'number') onSiteGenerationFormState.peakPowerInput.setValue(roundToTwoDecimals(storeUpdate.peak_power));
        if (typeof storeUpdate.pitch === 'number') onSiteGenerationFormState.onSitePitchInput.setValue(storeUpdate.pitch);
        if (typeof storeUpdate.orientation360 === 'number') onSiteGenerationFormState.onSiteOrientationInput.setValue(roundToTwoDecimals(storeUpdate.orientation360));
        if (typeof storeUpdate.base_height === 'number') onSiteGenerationFormState.onSiteBaseHeightInput.setValue(roundToTwoDecimals(storeUpdate.base_height));
        if (typeof storeUpdate.width === 'number') onSiteGenerationFormState.onSiteWidthInput.setValue(roundToTwoDecimals(storeUpdate.width));
        if (typeof storeUpdate.height === 'number') onSiteGenerationFormState.onSiteHeightInput.setValue(roundToTwoDecimals(storeUpdate.height));
      }
  };

  // The dwelling's presets of the selected element's kind: the chooser in the header's second row.
  const presetChooserElement = useGeometryStore((s) => (selection && (selection.type === 'element' || selection.type === 'global') && selection.id ? s.elementsById[selection.id] : undefined));
  // After a preset action every field shows the element as the store now holds it.
  // A toast's action can come after another element is selected: only the open element's form is filled.
  const openElementIdRef = useRef<string | undefined>(undefined);
  useEffect(() => { openElementIdRef.current = selection?.id; });
  const showElementInForm = (elementId: string) => {
    if (openElementIdRef.current !== elementId) return;
    const element = getElementById(elementId);
    if (element) elementFormInstances[element.type]?.hydrate(element);
  };
  // A dormer's anchor edits the whole dormer: it takes no preset of its own here.
  const presetChooser = useModelPresetChooser(isDormerAnchorElement(presetChooserElement) ? undefined : presetChooserElement, workspaceResourcePort, showElementInForm);

  // ── Save / update element presets ───────────────────────────────────────────
  const [isSavingPreset, setIsSavingPreset] = useState(false);
  const [presetLabelInput, setPresetLabelInput] = useState('');

  // The preset file from the element: its kind's fields (PRESET_FIELDS). A window keeps its sill, not its height above the ground.
  const buildPresetJson = (el: Element, label: string): Record<string, unknown> | null => presetFileOf(
    // An element read by field name, as a preset file holds it.
    el as unknown as Readonly<Record<string, unknown>>, label, el.type === 'BuildingElementTransparent' ? heightOnWall(el, geometryStore.getState()) : undefined,
  );

  const handleSaveAsPreset = () => {
    if (!selection || !selection.id) return;
    setPresetLabelInput('');
    setIsSavingPreset(true);
  };

  const confirmSavePreset = async () => {
    const label = presetLabelInput.trim();
    if (!label || !selection?.id) {
      setIsSavingPreset(false);
      return;
    }
    // A refused name keeps the name box open with the name in it, so the user can change it.
    let refused = false;
    const refuse = (message: string) => {
      refused = true;
      showNotice(message, { error: true });
    };
    try {
      const element = getElementById(selection.id);
      if (!element) {
        showNotice(`The preset ${label} was not saved: the element is no longer in the model.`, { error: true });
        return;
      }
      const el = element;

      // A name is one preset, whatever its file: a library or user preset with this name refuses it.
      const sameName = elementPresetOptions.find((option) => samePresetName(option.label, label));
      if (sameName) {
        refuse(sameName.source === 'system' ? libraryPresetNameMessage(label) : presetNameExistsMessage(label));
        return;
      }
      const presetKey = presetFileStem(label);
      if (!presetKey) {
        refuse(presetNameNoLettersMessage);
        return;
      }
      // Library presets are read-only, and Save as new never replaces a file (Update does).
      if (await isLibraryPresetName(workspaceResourcePort, 'element_presets', presetKey)) {
        refuse(libraryPresetNameMessage(label));
        return;
      }
      const filename = presetKey + '.json';
      if (await workspaceResourcePort.exists(`input/batch_parameters/element_presets/${filename}`)) {
        const other = await readPresetLabel(workspaceResourcePort, `input/batch_parameters/element_presets/${filename}`);
        refuse(other === null || samePresetName(other, label)
          ? presetNameExistsMessage(label)
          : presetSameFileMessage(label, other));
        return;
      }
      const presetJson = buildPresetJson(el, label);
      if (!presetJson) { setIsSavingPreset(false); return; }

      await workspaceResourcePort.ensureDirectory('input/batch_parameters/element_presets');
      await workspaceResourcePort.writeText(
        `input/batch_parameters/element_presets/${filename}`,
        JSON.stringify(presetJson, null, 2)
      );

      /**
       * Re-read at apply time. `el` was read before the two awaited workspace writes above, so
       * merging the preset key into *its* `extra_json` would revert anything written during that
       * window (an adopted thermal-bridge solve, an assembly apply, a JsonForms edit).
       */
      const existingExtraJson = readExtraJsonRecord(getElementById(selection.id)?.extra_json);
      updateElement(selection.id, {
        extra_json: { ...existingExtraJson, _element_preset: presetKey },
      });
      setElementPresetOptionsVersion((version) => version + 1);
      setElementPreset(presetKey);
    } catch (e) {
      showNotice(`The preset ${label} was not saved: ${presetFailureReason(e)}.`, { error: true });
    } finally {
      if (!refused) setIsSavingPreset(false);
    }
  };

  // Update the currently selected user preset in-place with current element values
  const handleUpdatePreset = async () => {
    if (!elementPreset || !selection?.id) return;
    const opt = elementPresetOptions.find(o => o.value === elementPreset);
    if (!opt || opt.source !== 'user') return;
    try {
      const element = getElementById(selection.id);
      if (!element) return;
      const presetJson = buildPresetJson(element, opt.label);
      if (!presetJson) return;

      await workspaceResourcePort.writeText(
        `input/batch_parameters/element_presets/${elementPreset}.json`,
        JSON.stringify(presetJson, null, 2)
      );
      // Refresh options so the dropdown reflects any field changes
      setElementPresetOptionsVersion((version) => version + 1);
    } catch (e) {
      showNotice(`The preset ${opt.label} was not updated: ${presetFailureReason(e)}.`, { error: true });
    }
  };

  // ── Delete a user preset ───────────────────────────────────────────────────
  const [presetToDelete, setPresetToDelete] = useState<string | null>(null);

  const handleDeletePreset = (presetKey: string) => {
    setPresetToDelete(presetKey);
  };

  const confirmDeletePreset = async () => {
    const presetKey = presetToDelete;
    if (!presetKey) return;
    setPresetToDelete(null);
    try {
      const filename = presetKey + '.json';

      // Delete the file
      // A file already gone (another tab, a cloud sync) is deleted: go on to clear and list again.
      await workspaceResourcePort.removeFile(
        `input/batch_parameters/element_presets/${filename}`,
      ).catch((error: unknown) => {
        if ((error as { name?: unknown } | null)?.name !== 'NotFoundError') throw error;
      });

      // Clear selection if this was the active preset
      if (elementPreset === presetKey) {
        setElementPreset('');
        if (selection?.id) {
          const el = getElementById(selection.id);
          if (el?.extra_json?._element_preset === presetKey) {
            const rest = { ...el.extra_json };
            delete rest._element_preset;
            updateElement(selection.id, { extra_json: rest });
          }
        }
      }

      setElementPresetOptionsVersion((version) => version + 1);
    } catch (e) {
      showNotice(`The preset ${presetName(presetKey)} was not deleted: ${presetFailureReason(e)}.`, { error: true });
    }
  };

  // Load element data when selected
  /* eslint-disable react-hooks/set-state-in-effect -- Selection changes intentionally hydrate the complete inspector draft in one transaction. */
  const hydrateFromSelection = useEffectEvent(() => {
    if (!selection) {
      return;
    }
    // A newly selected element shows the preset it was drawn or edited with. Zoned elements and
    // global ones (PV) alike: the global branch below once skipped this, so a drawn PV panel's
    // toolbar preset read "None (manual)".
    const presetElement = (selection.type === 'element' || selection.type === 'global') && selection.id
      ? getElementById(selection.id)
      : undefined;
    if (presetElement && selection.id !== prevLoadedSelectionIdRef.current) {
      const storedPreset = presetElement.extra_json?._element_preset;
      setElementPreset(typeof storedPreset === 'string' ? storedPreset : '');
      prevLoadedSelectionIdRef.current = selection.id;
    }
    if (selection.type === 'element' && selection.id) {
      const element = getElementById(selection.id);

      if (element) {
        // Reset all fields first, before setting any values
        resetFormFieldsRef.current();

        // Now set the element data
        setElementName(getDormerBundleName(element) || element.name);
        setElementType(element.type as ElementType);
        if (element.type !== 'Vents') {
          setElementZoneId(element.zoneId || ''); // Handle undefined zoneId
        }
        setElementFloorId(element.floorId || ''); // Set floor assignment
        elementElevationInput.setValue(readViewerElevationValue(element));
        // Keep floorId aligned with the element geometry on load so the visible floor row
        // and the derived base-height helper use the same source of truth.
        try {
          const buildingElementTypes: ElementType[] = ['BuildingElementOpaque','BuildingElementTransparent','BuildingElementGround','BuildingElementAdjacentConditionedSpace','BuildingElementAdjacentUnconditionedSpace_Simple','BuildingElementPartyWall'];
          if (buildingElementTypes.includes(element.type as ElementType)) {
            const z = element?.coordinates?.[0]?.z;
            const zInt = typeof z === 'number' ? Math.floor(z) : undefined;
            if (zInt !== undefined) {
              const syncedFloorId = String(zInt);
              const storedZ = geometryStore.getState().floors.find((floor) => floor.id === element.floorId)?.zIndex;
              if (storedZ !== zInt && element.floorId !== syncedFloorId) {
                updateElement(element.id, { floorId: syncedFloorId });
              }
              setElementFloorId(syncedFloorId);
            }
          }
        } catch { /* swallow: best-effort */ }

        elementFormInstances[element.type]?.hydrate(element);
        if (element.type === 'BuildingElementOpaque') {
          dormerBundleEditor.hydrateDormerMetadata(element);
        }
      }
    } else if (selection.type === 'global' && selection.id) {
      const element = getElementById(selection.id);

      if (element) {
        // Set the element data directly without resetting all fields
        setElementName(element.name);
        setElementType(element.type as ElementType);
        // System / on-site / battery can still carry a zoneId for FHS; other legacy "global" types do not
        if (
          element.type === 'System' ||
          element.type === 'OnSiteGeneration' ||
          element.type === 'ElectricBattery'
        ) {
          setElementZoneId(element.zoneId || '');
        } else {
          setElementZoneId(''); // Global objects don't have zoneId
        }
        setElementFloorId(element.floorId || ''); // Set floor assignment
        elementElevationInput.setValue(readViewerElevationValue(element));

        // Keep the global-selection hydration scope unchanged.
        switch (element.type) {
          case 'WaterPipework':
          case 'Appliance':
          case 'HotWaterDemand':
          case 'ContextShading':
          case 'Vents':
          case 'MechanicalVentilationDuctwork':
          case 'MechanicalVentilationTerminal':
          case 'MechanicalVentilation':
          case 'OnSiteGeneration':
          case 'ElectricBattery':
          case 'System':
            elementFormInstances[element.type].hydrate(element);
        }
      }
    } else if (selection.type === 'zone' && selection.id) {
      const zone = getZoneById(selection.id);

      if (zone) {
        setZoneName(zone.name);
        zoneFloorAreaInput.setValue(zone.floorArea);
        zoneHeightInput.setValue(zone.height);
        setSimplifiedThermalBridging(zone.simplifiedThermalBridging || false);
      }
    }
  });
  // This is selection-keyed form hydration. Re-running on every input-controller identity change
  // would overwrite in-progress edits; targeted sync effects below handle store mutations.
  useEffect(() => {
    hydrateFromSelection();
  }, [selection?.id, selection?.type, getElementById, getZoneById, geometryStore]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const selectedZoneSyncMetrics = useGeometryStore(
    useShallow((s) => {
      if (selection?.type !== 'zone' || !selection.id) return null;
      const z = s.zones.find((zz) => zz.id === selection.id);
      if (!z) return null;
      return {
        floorArea: z.floorArea,
        height: z.height,
      };
    }),
  );

  useEffect(() => {
    if (selection?.type !== 'zone' || !selectedZoneSyncMetrics) return;
    // react-doctor-disable-next-line react-doctor/no-pass-data-to-parent -- local draft-input state setter, not a parent callback.
    syncZoneFloorAreaValue(selectedZoneSyncMetrics.floorArea);
    // react-doctor-disable-next-line react-doctor/no-pass-data-to-parent -- local draft-input state setter, not a parent callback.
    syncZoneHeightValue(selectedZoneSyncMetrics.height);
  }, [
    selectedZoneSyncMetrics,
    selection?.id,
    selection?.type,
    syncZoneFloorAreaValue,
    syncZoneHeightValue,
  ]);

  // The suspended-ground wall-thickness store-alignment effect and the
  // "auto-calculate total_area" effect now live inside
  // buildingElementGroundFormState's useFormState (elementForms/
  // buildingElementGround.tsx, slice-6 brief Stage 1).


  // getDormerBundleNameIssue moved to components/DormerBundleEditor.tsx
  // (slice-6 brief STAGE 5); destructured from dormerBundleEditor above.

  function getDuplicateNameIssue(): string | null {
    if (!selection) return null;

    if (selection.type === 'zone') {
      const trimmed = zoneName.trim();
      if (!trimmed) return null;
      const duplicate = zones.some((zone) => zone.id !== selection.id && zone.name === trimmed);
      return duplicate ? `Zone name "${trimmed}" already exists` : null;
    }

    const trimmed = elementName.trim();
    if (!trimmed) return null;
    const currentElement = getElementById(selection.id);
    if (!currentElement) return null;
    const currentDormerMetadata = getDormerBundleMetadata(currentElement);
    if (resolvedSelectionContext?.type === 'dormer' && currentDormerMetadata) {
      return getDormerBundleNameIssue(trimmed, currentDormerMetadata.bundle_id);
    }
    const isGlobalElement = isGlobalElementType(currentElement.type as ElementType);
    const duplicate = Object.values(elementsById).some((element) => {
      if (element.id === selection.id) return false;
      if (element.name !== trimmed) return false;
      if (isGlobalElement) {
        return element.type === currentElement.type && isGlobalElementType(element.type as ElementType);
      }
      return element.zoneId === currentElement.zoneId;
    });
    return duplicate ? `Element name "${trimmed}" already exists${isGlobalElement ? ' for this type' : ' in this zone'}` : null;
  }
  useEffect(() => {
    getDuplicateNameIssueRef.current = getDuplicateNameIssue;
  });

  // Helper function to check field validation issues
  //
  // LEFT CENTRALIZED (slice-6 brief decision 5): this is the sixth parallel
  // structure the scoping pass found, after hydrate/
  // renderAttributePanel/resetFormFields/getElementSubtype — but unlike
  // those four, the ElementFormModule contract has no `validate` method, and
  // every one of the 17 families extracted before the wall family (System,
  // WetEmitter, Vents, etc.) left its own field-validation cases inline here
  // rather than growing one. The wall-family cases below (width/height/area/
  // totalArea/perimeter keyed off elementType, including
  // ADJACENT_LIKE_ELEMENT_TYPES) follow that same precedent: deliberate, not
  // an oversight, and not something stage 6 splits out.
  const getFieldValidationIssue = (fieldName: string, value: unknown): string | null => {
    const numericValue =
      typeof value === 'number'
        ? value
        : typeof value === 'string' && value.trim() !== ''
          ? Number(value)
          : NaN;
    if (!selection || selection.type === 'zone') {
      // Zone validation
      switch (fieldName) {
	        case 'name':
	          return !zoneName || zoneName.trim() === '' ? 'Enter a name for the zone.' : getDuplicateNameIssue();
	        case 'floorArea':
	          return !Number.isFinite(numericValue) || numericValue <= 0 ? positiveMessage('Floor area', value) : null;
        case 'livingroom_area':
        case 'restofdwelling_area':
          return null; // FHS split comes from space labels; validate at zone level
	        case 'height':
	          return !Number.isFinite(numericValue) || numericValue <= 0 ? positiveMessage('Height', value) : null;
        case 'volume':
          return null; // Derived field, no validation needed
        default:
          return null;
      }
    } else {
      // Element validation
      switch (fieldName) {
        case 'name':
          return !elementName || elementName.trim() === '' ? 'Enter a name for the element.' : getDuplicateNameIssue();
        case 'width':
          return (!value || value === 0) && ['BuildingElementOpaque', 'BuildingElementTransparent', ...ADJACENT_LIKE_ELEMENT_TYPES].includes(elementType) ? positiveMessage('Width', value) : null;
        case 'height':
          if (elementType === 'ContextShading') {
            return typeof value !== 'number' || !Number.isFinite(value) || value <= 0 ? 'Height must be greater than 0' : null;
          }
          if (!value && ['BuildingElementOpaque', 'BuildingElementTransparent', ...ADJACENT_LIKE_ELEMENT_TYPES].includes(elementType)) {
            return positiveMessage('Height', wallShared.heightInput.inputValue.trim() === '' ? undefined : value);
          }
          return null;
        case 'area':
          // Ground slabs store authoritative area; opaque/transparent/adjacent fabric derive from width×height (line) or footprint (polygon).
          if (elementType === 'BuildingElementGround') {
            return !value ? positiveMessage('Area', value) : null;
          }
          return null;
        case 'freeAreaHeight':
          return value === 0 && ['BuildingElementOpaque', 'BuildingElementTransparent'].includes(elementType) ? positiveMessage('Free area height', value) : null;
        case 'midHeight':
          return value === 0 && ['BuildingElementOpaque', 'BuildingElementTransparent'].includes(elementType) ? positiveMessage('Mid height', value) : null;
        case 'maxWindowOpenArea':
          return value === 0 && ['BuildingElementOpaque', 'BuildingElementTransparent'].includes(elementType) ? positiveMessage('Open area', value) : null;
        case 'totalArea':
          return (!value || value === 0) && elementType === 'BuildingElementGround' ? positiveMessage('Total area', value) : null;
        case 'length':
          if (elementType === 'ThermalBridgeLinear' && selection?.type === 'element') {
            const el = getElementById(selection.id) as ThermalBridgeLinear | undefined;
            const lenVal = typeof value === 'number' ? value : 0;
            if (el && thermalBridgeLinearHasPositiveRun({ ...el, length: lenVal })) return null;
            return positiveMessage('Length', value);
          }
          return (!value || value === 0) && ['MechanicalVentilationDuctwork', 'WaterPipework'].includes(elementType)
            ? positiveMessage('Length', value)
            : null;
        case 'distance':
          return (!value || value === 0) && ['WindowShading', 'ContextShading'].includes(elementType) ? positiveMessage('Distance', value) : null;
        case 'windowShadingHeight':
          return (!value || value === 0) && elementType === 'WindowShading' && windowShadingFormState.shadingType === 'object' ? positiveMessage('Height', value) : null;
        case 'windowShadingTransparency':
          return (
            value === '' ||
            value === undefined ||
            numericValue < 0 ||
            numericValue > 1
          ) && elementType === 'WindowShading' && windowShadingFormState.shadingType === 'object' ? rangeMessage('Transparency', { min: 0, max: 1 }) : null;
        case 'windowShadingDepth':
          return (!value || value === 0) && elementType === 'WindowShading' && windowShadingFormState.shadingType !== 'object' ? positiveMessage('Depth', value) : null;
        case 'unitNumber':
          // Blank is one radiator; a blank fan coil shows the converter's requirement under the field (E_FAN_COIL_UNITS).
          return value === 0 && elementType === 'WetEmitter' && ['radiator', 'fancoil'].includes(wetEmitterFormState.subcategory) ? positiveMessage(fieldLabel('unit_number'), value) : null;
        case 'flowrate':
          if (
            elementType === 'HotWaterDemand' &&
            hotWaterDemandFormState.hotWaterSubcategory !== 'InstantElecShower' &&
            hotWaterDemandFormState.hotWaterSubcategory !== 'Bath'
          ) {
            if (!value) {
              return positiveMessage('Flow rate', value);
            }
            // Core schema validations (red errors)
            if (hotWaterDemandFormState.hotWaterSubcategory === 'OtherWaterUseDetails' && numericValue < 0.1) {
              return 'Flowrate must be at least 0.1 L/min';
            }
            if (numericValue > 15) {
              return 'Flowrate cannot exceed 15 L/min';
            }
            // Note: FHS wrapper requirement (flowrate < 8.0 for MixerShower) is handled
            // as a warning in validateElement(), not as a field-level error
          }
          return null;
        case 'size':
          return (!value || value === 0) && elementType === 'HotWaterDemand' && hotWaterDemandFormState.hotWaterSubcategory === 'Bath' ? positiveMessage('Size', value) : null;
        case 'ratedPower':
          return (!value || value === 0) && elementType === 'HotWaterDemand' && hotWaterDemandFormState.hotWaterSubcategory === 'InstantElecShower' ? positiveMessage('Rated power', value) : null;
        case 'midHeightAirFlowPath':
          return (!value || value === 0) && elementType === 'Vents' ? positiveMessage('Mid height air flow path', value) : null;
        case 'areaCm2':
          return (!value || value === 0) && elementType === 'Vents' ? positiveMessage('Area', value) : null;
        case '_base_height':
          return null;
        default:
          return null;
      }
    }
  };

  function resetFormFields() {
    setElementName('');
    setElementType('BuildingElementOpaque');
    wallShared.widthInput.setValue('');
    wallShared.heightInput.setValue('');
    wallShared.areaInput.setValue('');
    wallShared.setPitch(90);
    wallShared.setOrientation360(0);
    wallShared.baseHeightInput.setValue('');
    // unheatedPitchedRoofCeilingElevationInput/isUnheatedPitchedRoof/
    // isExternalDoor reset lines now live in buildingElementOpaqueFormModule.
    // reset() (via the elementFormInstances loop below) — slice-6 brief
    // STAGE 4.
    // adjacentViewerBaseHeightInput's reset line now lives in
    // adjacentLikeElementFormModule.reset() (via the elementFormInstances
    // loop below) — slice-6 brief STAGE 2. partyWallCavityResistanceInput
    // was never reset here in the legacy code either; STAGE 6's investigation
    // (adjacentLikeElement.tsx's header, "THE RESET-GAP INVESTIGATION")
    // found this real but NOT REACHABLE as a leak — preserved verbatim.
    elementElevationInput.setValue('');
    // dormerBundleEditor.resetDormer() clears dormerRoofIsUnheatedPitchedRoof
    // (slice-6 brief STAGE 5) — it's the ONLY dormer field resetFormFields
    // ever cleared; the (g).2 investigation (DormerBundleEditor.tsx's header)
    // found the 8 draft inputs/selectedDormerType/dormerDepth staying
    // uncleared here is real but NOT REACHABLE as a bug (a brand-new dormer's
    // hydrate always resyncs them before any edit can occur), so this stays
    // verbatim rather than being widened speculatively.
    dormerBundleEditor.resetDormer();
    wallShared.setParentElement('');
    // freeAreaFraction/freeAreaHeight/midHeight/maxWindowOpenArea reset
    // lines now live in buildingElementTransparentFormModule.reset() (via
    // the elementFormInstances loop below) — slice-6 brief STAGE 3.
    // totalAreaInput/perimeterInput/floorType/groundLineHeightInput/
    // depthBasementFloorInput/thicknessWallsInput reset lines now live in
    // buildingElementGroundFormModule.reset() (via the elementFormInstances
    // loop below).
    // ThermalBridgeLinear/MechanicalVentilationDuctwork/WaterPipework each call
    // resetServiceLine(state.serviceLine) from their own module reset() (via the
    // elementFormInstances loop below); no direct call needed here now that all
    // three of the group's readers own their own reset.

    // NEW: CSV v3 element state variables
    // WindowShading's own reset lines now live in its module (via the
    // elementFormInstances loop below). distanceInput is shared with
    // ContextShading and the not-yet-extracted wall family; stays here.
    distanceInput.setValue('');

    // MechanicalVentilationDuctwork's own reset lines now live in its module
    // (via the elementFormInstances loop below).

    // MechanicalVentilationTerminal's own reset lines now live in its module
    // (via the elementFormInstances loop below).

    // WetEmitter's subcategory/unitNumberInput reset lines now live in its
    // module (via the elementFormInstances loop below). spaceHeatSystem is
    // shared with the orchestrator-owned System<->WetEmitter bridge (see
    // ElementFormSharedCtx) and is reset directly here, like parentElement/
    // distanceInput above.
    setSpaceHeatSystem('');

    // WaterPipework's own reset lines now live in its module (via the
    // elementFormInstances loop below).

    // ContextShading's own reset lines now live in its module (via the
    // elementFormInstances loop below).

    // NEW: InfiltrationVentilation element state variables
    // Vents' own reset lines now live in its module (via the
    // elementFormInstances loop below).

    // MechanicalVentilation's own reset lines now live in its module (via the
    // elementFormInstances loop below).

    // System's own reset lines now live in its module (via the
    // elementFormInstances loop below).

    // Floor assignment
    setElementFloorId('');

    // Zone properties
    zoneFloorAreaInput.setValue('');
    zoneHeightInput.setValue('');
    setSimplifiedThermalBridging(false);

    // Extracted form families own their share of the reset.
    for (const instance of Object.values(elementFormInstances)) {
      instance.reset();
    }
  }
  useLayoutEffect(() => {
    resetFormFieldsRef.current = resetFormFields;
  });

	  const handleAddZone = () => {
	    if (!zoneName) {
	      showNotice('Enter a zone name.', { error: true });
	      return;
	    }
	    try {
	      const submittedFloorArea = readPositiveZoneNumber(zoneFloorArea);
	      if (submittedFloorArea == null) {
	        showNotice('Enter a floor area above 0.', { error: true });
	        return;
	      }
	      const submittedHeight = readPositiveZoneNumber(zoneHeight);
	      if (submittedHeight == null) {
	        showNotice('Enter a height above 0.', { error: true });
	        return;
	      }
	      const submittedLivingroomArea: number | undefined = undefined;
	      const submittedRestOfDwellingArea: number | undefined = undefined;

      // Author the override flags from what the user actually EDITED this
      // form session (zoneFieldsTouched), not from comparing the submitted
      // value to the live geometry-derived value — typing the exact derived
      // number must still pin it (override-provenance parity with the
      // SLOPE/PV forms). A field the user never touched is omitted from the
      // patch entirely, value and flag alike, so updateZone's own
      // derived-vs-submitted inference (still in place for flag-less
      // callers) is never even asked to run for it.
      const zoneOverridePatch: Partial<Zone> = {};
      if (zoneFieldsTouched.floorArea) {
        zoneOverridePatch.floorArea = submittedFloorArea;
        zoneOverridePatch._floorAreaUserOverride = true;
      }
      if (zoneFieldsTouched.height) {
        zoneOverridePatch.height = submittedHeight;
        zoneOverridePatch._heightUserOverride = true;
      }

      if (selection && selection.type === 'zone') {
        if (selection.isPlaceholder) {
	          updateZone(selection.id, {
	            name: zoneName,
	            volume: zoneVolume,
            livingroom_area: submittedLivingroomArea,
            restofdwelling_area: submittedRestOfDwellingArea,
            isPlaceholder: false,
            simplifiedThermalBridging: simplifiedThermalBridging,
            ...zoneOverridePatch,
          });
          setSelection({ type: 'zone', id: selection.id });
        } else {
	          updateZone(selection.id, {
	            name: zoneName,
	            volume: zoneVolume,
            livingroom_area: submittedLivingroomArea,
            restofdwelling_area: submittedRestOfDwellingArea,
            simplifiedThermalBridging: simplifiedThermalBridging,
            ...zoneOverridePatch,
          });
        }
      } else {
	        addZone({
	          name: zoneName,
	          floorArea: submittedFloorArea,
	          height: submittedHeight,
	          volume: zoneVolume,
          livingroom_area: submittedLivingroomArea,
          restofdwelling_area: submittedRestOfDwellingArea,
          simplifiedThermalBridging: simplifiedThermalBridging
        });
        setZoneName('');
        zoneFloorAreaInput.setValue('');
      }
    } catch (error) {
      console.error(error);
      showNotice(shownErrorText(error, 'The zone was not saved. Try again.'), { error: true });
    }
  };

  const handleZoneDelete = () => {
    onZoneDelete?.();
  };

  // Element delete handlers
  const handleElementDelete = () => {
    onElementDelete?.();
  };
  // Hover on Delete lights what it would remove: the selection (or the shown element) and what goes with it.
  const deleteLightIds = () => {
    const state = geometryStore.getState();
    const chosen = state.selectedElementIds.length > 1 ? state.selectedElementIds : selection ? [selection.id] : [];
    return deletionSet(state.elementsById, chosen.filter((id) => state.elementsById[id])).ids;
  };

  // mergeDormerExtraJson/regenerateDormerAnchor/
  // handleSaveDormerAnchor/handleDuplicateDormerBundle moved to
  // components/DormerBundleEditor.tsx (slice-6 brief STAGE 5); the latter
  // three are destructured from dormerBundleEditor above.
  // getDormerBundleElements STAYS here (reclassified orchestrator-shared —
  // its only reader is selectedDormerBundleElements below, which feeds the
  // thermal-accordion + assembly-modal wiring that also stays here per
  // decision 10 — see DormerBundleEditor.tsx's header for the full
  // classification writeup).
  const getDormerBundleElements = useCallback((bundleId: string) =>
    getDormerBundleElementIds(elementsById, bundleId)
      .map((id) => elementsById[id])
      .filter((element): element is Element => Boolean(element)), [elementsById]);

  const handleAddZoneRef = useRef(handleAddZone);
  useEffect(() => {
    handleAddZoneRef.current = handleAddZone;
  });

  // Submit on Enter: Update Zone or Update Element depending on selection
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        if (selection?.type === 'zone' && selection.isPlaceholder) {
          e.preventDefault();
          handleAddZoneRef.current();
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [selection, zoneName, zoneFloorArea, zoneHeight, zoneVolume, elementName, elementType, elementZoneId]);

  // ── Memoised selected-element derivations ──
  // These are used repeatedly in JSX, so we compute them once per render
  // instead of calling getElementById + calculatePolygonArea multiple times.

  const selectedElement = useMemo(() => {
    void selectedElementV;
    if (!selection?.id) return null;
    return getElementById(selection.id) ?? null;
  }, [selection?.id, getElementById, selectedElementV]);
  // One array for the kept-values line, so its lists are worked out again only when the element changes.
  const keptElements = useMemo(() => (selectedElement ? [selectedElement] : []), [selectedElement]);
  const ElementFieldsRenderer = inspectorContributions.elementFields?.render;
  const OpeningFieldsRenderer = inspectorContributions.openingFields?.render;
  const OpeningPartFieldsRenderer = inspectorContributions.openingPartFields?.render;

  const selectedDormerMetadata = getDormerBundleMetadata(selectedElement);
  const selectedIsDormerAnchor = isDormerAnchorElement(selectedElement);

  // "Thermal values from" (lib/thermalMethod.ts): the stored values say which method an element
  // uses; a switch is the user's choice until the next element is selected.
  const thermalElement = selection?.type === 'element' && !selectedIsDormerAnchor
    && selectedElement && thermalMethodElementType(selectedElement.type, constructionBands) ? selectedElement : null;
  const thermalGroundU = useMemo(() => (thermalElement?.type === 'BuildingElementGround'
    ? computeGroundUValueFromElementModel(thermalElement as unknown as Record<string, unknown>, readExtraJsonRecord(thermalElement.extra_json), thermalElement.floor_type, { wholeBasement, ...groundUValueBasis(elementsById, thermalElement.id) })
    : null), [thermalElement, wholeBasement, elementsById]);
  // An existing building's floor offers its calculation only when the drawing gives one (or an assembly already does).
  const thermalMethodOptions = thermalElement
    ? thermalMethods(thermalElement.type, constructionBands,
      (thermalGroundU != null && thermalGroundU > 0) || !!parseVulcanAssemblyV1FromExtraJson(thermalElement.extra_json))
    : [];
  // One list of how the thermal value is entered: the methods, with R-value where the element takes a resistance.
  const thermalTakesResistance = !!thermalElement && schemaPort.availability === 'available'
    && takesConstructionResistance(thermalElement.type, schemaPort.getElementSubschema(schemaMode, thermalElement.type, inferOpaqueSubtype(thermalElement)) as { properties?: Record<string, unknown> } | null);
  const thermalEntryOptions = thermalEntries(thermalMethodOptions, thermalTakesResistance);
  // A junction that needs its host's layers selects the host on Layers.
  const [thermalMethodChosen, setThermalMethodChosen] = useKeyedState<ThermalEntry | null>(thermalElement?.id ?? '',
    thermalElement && goToHere?.fieldKey === 'vulcan_assembly_v1' ? 'calculation' : null);
  const thermalEntry: ThermalEntry | undefined = !thermalElement ? undefined
    : thermalMethodChosen && thermalEntryOptions.some((option) => option.value === thermalMethodChosen)
      ? thermalMethodChosen
      : inferThermalEntry(thermalElement, constructionBands, thermalTakesResistance, thermalGroundU);
  const thermalMethod: ThermalMethod | undefined = thermalEntry && entryMethod(thermalEntry);
  // An existing building's construction type: its details and outside surface sit under More.
  const thermalConstructionType = constructionBands && thermalElement ? hemieConstructionType(thermalElement, allElements, buildType) : undefined;
  // What the element's own heat capacity and mass distribution take when blank: placeholders, never written.
  // What it takes of the Fabric tab's row first, as the converter builds it.
  const rowTakes = thermalConstructionType && thermalElement ? fabricRow(thermalElement, allElements, { settings: modelSettings.hemieSettings, buildType, csvVersion })?.takes : undefined;
  // HEMIE's defaults come with the host's rules, which may arrive after the first render.
  const fabricRulesVersion = useFabricPresetRulesVersion();
  const elementFabricDefaults = useMemo(() => {
    void fabricRulesVersion;
    return thermalElement && thermalElement.id === selectedElement?.id
      ? hemieElementDefaults(thermalConstructionType, rowTakes) : undefined;
  },
  [thermalElement, selectedElement?.id, thermalConstructionType, rowTakes, fabricRulesVersion]);
  // An existing wall on Layers with no build-up yet: its layers are HEMIE's rows (the host's, with
  // their U-value read-only), so neither empty build-up rows nor a second U-value field show until a
  // build-up is picked.
  const hemieWallLayers = isHemieLayeredWall(thermalConstructionType) && thermalMethod === 'calculation'
    && !parseVulcanAssemblyV1FromExtraJson(thermalElement?.extra_json);
  // The host describes the outside surface (by colour, material and finish, or coefficient), so the coefficient field is its.
  const outsideSurfaceHosted = !!hemieOutsideSurface(thermalConstructionType);
  // A roof plane that shares its construction with others: their stated values must match.
  const sharedRoof = useMemo(() => (constructionBands && thermalElement ? sharedRoofPlanes(thermalElement, allElements, buildType) : []),
    [constructionBands, thermalElement, allElements, buildType]);
  // The building part the target's conversion gives the element, on a drawing of more than one:
  // its elements' ids, from their paths. None before a check, on another target, or when the
  // conversion stops before it finds the parts.
  const buildingParts = useGeometryStore((s) => s.targetValidation?.buildingParts);
  // An element listed by two parts (a ground floor under both, a wall along both) is in each
  // part's selection, as the converter gives it to each with its one age band: the link says so.
  const thermalParts = useMemo(() => {
    if (!thermalElement || !buildingParts || buildingParts.length < 2) return [];
    const model = { zones, elements: allElements };
    const idOf = (path: string) => resolveIssueTarget(path, model).elementId;
    const all = buildingParts.map((part) => ({ name: part.name, ids: [...new Set(part.elements.flatMap((path) => idOf(path) ?? []))] }));
    return all.flatMap((part) => {
      if (!part.ids.includes(thermalElement.id)) return [];
      const others = all.filter((other) => other !== part);
      const shared = part.ids.filter((id) => others.some((other) => other.ids.includes(id)));
      const sharedWith = others.flatMap((other) => (shared.some((id) => other.ids.includes(id)) ? [other.name] : []));
      return [{ ...part, shared, sharedWith }];
    });
  }, [thermalElement, buildingParts, zones, allElements]);
  // Only while the layers show: they are what the run takes, not kept aside or unused on this target.
  const showsLayers = thermalMethod === 'calculation' || (selectedElement?.type === 'BuildingElementAdjacentConditionedSpace' && selectedElement.coordinates?.length > 2);
  const assemblyLibrary = useGeometryStore((s) => s.bundledAssemblyLibrary);
  const fabricPreset = useGeometryStore((s) => fabricPresetForTarget(s.fabricPreset, targetRulesNow));
  const likeLayers = useMemo(() => {
    void fabricRulesVersion;
    return showsLayers && selection?.type === 'element' && selectedElement && !selectedIsDormerAnchor
      ? layersToLike(selectedElement, allElements, { library: assemblyLibrary, arealHeatCapacity: targetRulesNow.arealHeatCapacity,
        bands: constructionBands ? { settings: modelSettings.hemieSettings, buildType, csvVersion } : null, preset: fabricPreset }) : null;
  }, [showsLayers, selection?.type, selectedElement, selectedIsDormerAnchor, allElements, assemblyLibrary, targetRulesNow.arealHeatCapacity, constructionBands, modelSettings.hemieSettings, buildType, csvVersion, fabricPreset, fabricRulesVersion]);
  const thermalSwitchPatch = (to: ThermalEntry) => thermalElement && thermalEntry ? thermalEntrySwitchPatch(thermalElement, thermalEntry, to, {
    constructionBands,
    constructionType: thermalConstructionType,
    groundComputedU: thermalGroundU,
  }) : null;
  const switchThermalMethod = (to: ThermalEntry) => {
    if (!thermalElement || !thermalEntry || to === thermalEntry) return;
    setThermalMethodChosen(to);
    const patch = thermalSwitchPatch(to)!;
    const { extra_json: nextExtra, ...top } = patch;
    // A switch with nothing to clear writes nothing.
    if (Object.keys(top).length || JSON.stringify(nextExtra) !== JSON.stringify(readExtraJsonRecord(thermalElement.extra_json))) {
      commitExistingElementDraft(patch);
    }
  };
  useEffect(() => {
    if (!selection || (selection.type !== 'element' && selection.type !== 'global')) return;
    if (selectedIsDormerAnchor) return;
    if (elementName === persistedElementName) return;
    if (typeof document !== 'undefined') {
      const activeEl = document.activeElement as HTMLElement | null;
      if (activeEl?.id === ELEMENT_NAME_INPUT_ID) return;
    }
    if (elementNameEditingRef.current) return;
    setElementName(persistedElementName);
  }, [selection, selectedIsDormerAnchor, elementName, persistedElementName]);
  // Whether the selected element's name is a manual override (auto-naming off).
  // Dormer anchors rename their whole bundle through a different path, so they
  // are excluded here.
  const selectedNameIsManual = useMemo(() => {
    if (!selectedElement || selectedIsDormerAnchor) return false;
    if (selection?.type !== 'element' && selection?.type !== 'global') return false;
    return isElementNameManual(selectedElement.id);
  }, [selectedElement, selectedIsDormerAnchor, selection?.type, isElementNameManual]);
  const handleResetNameToAuto = useCallback(() => {
    if (!selectedElement || selectedIsDormerAnchor) return;
    // Reset from persisted state, not the (possibly half-edited) input buffer.
    const nextName = resetElementNameToAuto(selectedElement.id);
    if (nextName != null) {
      elementNameEditingRef.current = false;
      setElementName(nextName);
    }
  }, [resetElementNameToAuto, selectedElement, selectedIsDormerAnchor, setElementName]);
  const selectionRepresentsDormer = resolvedSelectionContext?.type === 'dormer' && selectedIsDormerAnchor;
  // A whole dormer copies from here; a part's member, or an opening its part wall refuses again, does not.
  const selectedForDuplicate = selection ? elementsById[selection.id] : undefined;
  // A copy from another plot is read-only: its name and fields too.
  const selectedIsCopy = !!selectedForDuplicate && isContextGeneratedElement(selectedForDuplicate);
  // An object from another plot is that plot's: a copy here would be no one's.
  // One element is selected here: a part without its wall says how to select both.
  const partRefusal = selection ? partDuplicateRefusal([selection.id], elementsById as Record<string, Element>, existingBuilding) : null;
  const duplicateRefusal = selectionRepresentsDormer || !selection ? null
    : selectedForDuplicate && isContextGeneratedElement(selectedForDuplicate) ? contextGeneratedNote(selectedForDuplicate)
    : partRefusal === PART_NOT_COPIED ? PART_COPY_HOW : partRefusal;
  const selectedDormerBundleElements = useMemo(() => {
    if (!selectedDormerMetadata) return [] as Element[];
    return getDormerBundleElements(selectedDormerMetadata.bundle_id);
  }, [selectedDormerMetadata, getDormerBundleElements]);
  // commitDormerAnchorChanges/commitDormerNumericParameter and the 8 dormer
  // draft inputs moved to components/DormerBundleEditor.tsx (slice-6 brief
  // STAGE 5); commitDormerAnchorChanges is destructured from
  // dormerBundleEditor above (handleResetDormerNameToAuto below still calls
  // it — that helper stays orchestrator-owned, see the header writeup).
  // commitTransparentFrameAreaFraction/freeAreaFractionInput now live inside
  // buildingElementTransparentFormState (elementForms/
  // buildingElementTransparent.tsx, slice-6 brief STAGE 3).

  // Dormers have no `_nameAutoSync` flag, so the bundle name's auto/manual state
  // is inferred from its pattern. Resetting regenerates the whole bundle through
  // `regenerateDormerAnchor` rather than the normal element rename path.
  const selectedDormerNameIsManual = useMemo(() => {
    if (!selectedElement || !selectedIsDormerAnchor) return false;
    return isDormerBundleNameManual(selectedElement);
  }, [selectedElement, selectedIsDormerAnchor]);
  const handleResetDormerNameToAuto = () => {
    if (!selectedElement || !selectedIsDormerAnchor) return;
    const autoName = computeAutoDormerBundleName(selectedElement, elementsById);
    if (!autoName) return;
    elementNameEditingRef.current = false;
    commitDormerAnchorChanges({ bundleName: autoName });
    setElementName(autoName);
  };
  const showResetNameButton = selectedNameIsManual || selectedDormerNameIsManual;
  const handleResetName = () => {
    if (selectedIsDormerAnchor) {
      handleResetDormerNameToAuto();
    } else {
      handleResetNameToAuto();
    }
  };

  // The dormer part whose fabric is open under the Parts chips: none for each dormer opened.
  const [dormerPart, setDormerPart] = useKeyedState<DormerThermalSectionKey | null>(selectedIsDormerAnchor ? selection.id : '', null);
  const dormerThermalRepresentatives = useMemo(() => {
    if (!selectedDormerMetadata) {
      return {
        frontWall: null,
        cheekWalls: null,
        roofs: null,
        window: null,
      };
    }
    const pickByRoles = (roles: readonly DormerBundleRole[]) =>
      selectedDormerBundleElements.find((element) => {
        const role = getDormerBundleInfo(element)?.role;
        return role ? roles.includes(role) : false;
      }) ?? null;

    return {
      frontWall: pickByRoles(DORMER_SECTION_ROLES.front_wall),
      cheekWalls: pickByRoles(DORMER_SECTION_ROLES.cheek_walls),
      roofs: pickByRoles(DORMER_SECTION_ROLES.roofs),
      window: pickByRoles(DORMER_SECTION_ROLES.window),
    };
  }, [selectedDormerBundleElements, selectedDormerMetadata]);

  const buildDormerThermalEditorData = (
    sectionKey: DormerThermalSectionKey,
    element: Element | null,
  ): Element | null => {
    if (!selectedDormerMetadata || !element) return null;
    const metadataOverride = selectedDormerMetadata.thermal_overrides[sectionKey];
    const fallbackOverride = getDormerThermalOverrideExtraJson(
      element.extra_json as Record<string, unknown> | undefined,
    );
    return {
      ...element,
      extra_json: metadataOverride ?? fallbackOverride ?? {},
    };
  };

  const commitDormerThermalSectionChanges = (
    sectionKey: DormerThermalSectionKey,
    updatedData: Partial<Element> & { extra_json?: Record<string, unknown> },
    representative: Element | null,
  ) => {
    if (!selectedDormerMetadata || !selection?.id || !selectedIsDormerAnchor) return;
    const currentOverride = selectedDormerMetadata.thermal_overrides[sectionKey];
    const nextOverride = dormerThermalOverrideAfterEdit(
      String(updatedData.type),
      currentOverride,
      representative?.extra_json as Record<string, unknown> | undefined,
      updatedData.extra_json,
      targetRulesNow.arealHeatCapacity,
    );
    if (areDormerThermalOverridesEqual(currentOverride, nextOverride)) {
      return;
    }
    const nextThermalOverrides: DormerThermalOverrides = {
      ...selectedDormerMetadata.thermal_overrides,
      [sectionKey]: nextOverride,
    };
    // A part fabric edit types no size: one the dormer cannot take shows in the dormer's alert.
    commitDormerAnchorChanges({ thermalOverrides: nextThermalOverrides });
  };

  /**
   * An element's layers, inline under its thermal fields: each edit applies at once, with undo.
   * Layers a typed U-value set aside take the edit and stay aside (`ASSEMBLY_SET_ASIDE_KEY`).
   */
  const renderAssemblyLayers = (target: {
    element: Element;
    extra: unknown;
    pitchDeg: number;
    subtype: 'wall' | 'roof';
    groundFloorType?: GroundFloorType;
    apply: (patch: Record<string, unknown>, setAsideOnly: boolean) => void;
    /** Which More its corrections and detail profile show in (`assemblyMore`). */
    moreKey: AssemblyMoreKey;
  }) => {
    const envelope = parseVulcanAssemblyV1FromExtraJson(target.extra);
    const setAside = envelope ? null : setAsideAssemblyEnvelope(target.extra);
    // Layers given to an element on a typed U-value go aside (`typedFabricOverride`); on Layers a typed value is cleared.
    const aside = !!setAside || typedFabricOverride({ ...target.element, extra_json: target.extra });
    return (
      <React.Suspense fallback={<LazyInlineFallback label="Opening layers..." />}>
        <AssemblyLayers
          key={target.element.id}
          elementMode={target.element.type as AssemblyElementMode}
          elementPitchDeg={target.pitchDeg}
          appliedEnvelope={envelope ?? setAside}
          opaqueSubtype={target.subtype}
          groundFloorType={target.element.type === 'BuildingElementGround' ? target.groundFloorType : undefined}
          workspaceResourcePort={workspaceResourcePort}
          externalDetailCataloguePort={externalDetailCataloguePort}
          modelLibrary={modelLibrary}
          onLibrarySaved={setBundledAssemblyLibrary}
          onAddMaterial={keepMaterial}
          moreSlot={assemblyMoreSlots[target.moreKey] ?? null}
          hideEmptyRows={hemieWallLayers && target.element.id === thermalElement?.id}
          onApply={(patch) => target.apply(!patch ? layersRemovedPatch(readExtraJsonRecord(target.extra))
            : aside ? { [ASSEMBLY_SET_ASIDE_KEY]: patch.vulcan_assembly_v1 }
              // What the layers gave before goes with them: the height of a void that is removed.
              : { ...layersRemovedPatch(readExtraJsonRecord(target.extra)), ...patch }, aside)}
        />
      </React.Suspense>
    );
  };

  /**
   * The layers' share of an element's More: the fasteners (and a roof's inverted roof) and the
   * detail profile. They render there from `AssemblyLayers`, which holds their values with the layers.
   */
  const assemblyMore = (moreKey: AssemblyMoreKey, element: Element, extra: unknown, subtype: 'wall' | 'roof'): ElementFormMore | undefined => {
    const corrections = element.type === 'BuildingElementOpaque' || element.type === 'BuildingElementAdjacentConditionedSpace';
    const labels = [
      ...(corrections ? ['fasteners', ...(subtype === 'roof' ? ['inverted roof'] : [])] : []),
      ...(externalDetailCataloguePort ? ['detail profile'] : []),
    ];
    if (!labels.length) return undefined;
    const envelope = parseVulcanAssemblyV1FromExtraJson(extra) ?? setAsideAssemblyEnvelope(extra);
    const annex = envelope?.annexF_v1;
    return {
      fields: <div ref={assemblyMoreSlotRefs[moreKey]} />,
      labels,
      stated: !!annex && (annex.fastenerNf_per_m2 !== 0 || annex.fastenerChi_W_per_m2K !== 0 || annex.invertedRoof)
        || !!envelope?.assemblySnapshot?.externalDetailProfile,
    };
  };

  /** The selected element's own layers: a ground floor's U-value follows its build-up's resistance. */
  const applySelectedElementLayers = (patch: Record<string, unknown>, setAsideOnly: boolean) => {
    if (selection?.type !== 'element') return;
    const el = getElementById(selection.id);
    // With its layers gone, the element stays on Layers for the next one.
    setThermalMethodChosen(thermalEntry ?? null);
    const nextExtra = { ...readExtraJsonRecord(el?.extra_json), ...patch };
    if (!setAsideOnly && el?.type === 'BuildingElementGround') {
      // The converter works the U-value out from the build-up's resistance and the whole ground
      // floor, on every target: a calculated U-value is not stored as one the user typed.
      delete nextExtra.u_value;
      delete nextExtra[GROUND_U_VALUE_MANUAL_KEY];
    }
    updateElement(selection.id, { extra_json: nextExtra });
  };

  const selectedElementLayers = () => selectedElement ? renderAssemblyLayers({
    element: selectedElement,
    extra: selectedElement.extra_json,
    pitchDeg: elementType === 'BuildingElementGround' ? 180 : wallShared.pitch,
    subtype: inferOpaqueSubtype(selectedElement),
    groundFloorType: buildingElementGroundFormState.floorType || undefined,
    apply: applySelectedElementLayers,
    moreKey: 'element',
  }) : null;

  const selectedShape = useMemo(() => {
    return selectedElement ? getElementShape(selectedElement) : null;
  }, [selectedElement]);
  // canFlipSelectedWallOrientation moved to elementForms/
  // buildingElementOpaque.tsx (slice-6 brief STAGE 4) — Opaque-exclusive
  // (its only consumer was the Flip 180° button in Opaque's own render),
  // computed inline in that module's renderPanel from ctx.selection/
  // selectedElement/selectedShape (no useMemo, same renderPanel-is-a-plain-
  // function precedent as above). The click handler itself now calls the
  // new ElementFormRenderCtx.flipElementOrientation (this store action
  // can't be reconstructed generically — see types.ts).

  const selectedPvDimensionNotes = useMemo(() => {
    if (!selectedElement || selectedElement.type !== 'OnSiteGeneration') return null;
    const pitchValue = typeof selectedElement.pitch === 'number' ? selectedElement.pitch : wallShared.pitch;
    return pvDimensionNotes(
      selectedElement.coordinates,
      pitchValue,
      typeof selectedElement.orientation360 === 'number'
        ? selectedElement.orientation360 + geometryStore.getState().globalOrientationOffset
        : undefined,
    );
  }, [geometryStore, selectedElement, wallShared.pitch]);
  const selectedFieldValidationByKey = useMemo(() => {
    const result = new Map<string, { message: string; variant: 'error' | 'warning' }>();
    if (!selectedElement) return result;
    void hostValidationFindings; // validateElement reads it from the store
    const validation = validateElement(selectedElement, elementsById);
    for (const issue of validation.issues) {
      if (issue.fieldKey && !result.has(issue.fieldKey)) {
        result.set(issue.fieldKey, { message: issue.message, variant: 'error' });
      }
    }
    for (const warning of validation.warnings) {
      if (warning.fieldKey && !result.has(warning.fieldKey)) {
        result.set(warning.fieldKey, { message: warning.message, variant: 'warning' });
      }
    }
    return result;
  }, [elementsById, hostValidationFindings, selectedElement, validateElement]);
  const getFieldValidationState = (fieldName: string, value: unknown) => {
    const error = getFieldValidationIssue(fieldName, value);
    if (error) return { message: error, variant: 'error' as const };
    return selectedFieldValidationByKey.get(fieldName) ?? null;
  };

  const {
    horizontalPolygonControlPitch,
    derivedPolygonArea,
    liveWidthValue,
    liveHeightValue,
    liveRectArea,
    selectedSlopedDimensions,
    unheatedPitchedRoofCeilingElevationSuggestion,
    renderLinearDimensionsFields,
  } = useWallFamilyFormState({
    selection,
    selectedElement,
    selectedShape,
    wallShared,
    transparentMidHeightInput: buildingElementTransparentFormState.midHeightInput,
    getElementById,
    geometryStore,
    allElements,
    floors,
    commitExistingElementDraftRef,
    elementType,
    fieldId,
    renderFieldLabel,
    renderRowSource,
    fieldUnit,
    getFieldValidationState,
    focusRequest: goToHere,
  });

  // Helper functions for AdvancedFieldsEditor
  const getElementSubtype = (): string | undefined => elementFormInstances[elementType]?.subtype();

  const getCurrentElementData = () => {
    if (selection.type === 'element' || selection.type === 'global') {
      const element = getElementById(selection.id);
      return element || {};
    }
    return {};
  };

  // getCurrentElementExtraJson (formerly here) moved into elementForms/
  // adjacentLikeElement.tsx's renderPanel — it had exactly one caller, the
  // adjacent-like renderAttributePanel case that moved with it (slice-6
  // brief STAGE 2). getCurrentElementData stays: it has two other callers
  // below.

  // resyncGroundThicknessWallsFromAssemblies/groundWallThicknessAutofill/
  // liveThicknessWallsValue now live inside buildingElementGroundFormState
  // (elementForms/buildingElementGround.tsx, slice-6 brief Stage 1).

  const handleAdvancedFieldsChange = useCallback((updatedData: AdvancedFieldsElementPatch) => {
    let nextUpdatedData: AdvancedFieldsElementPatch = updatedData;
    // This will be called when advanced fields change
    // The data is already updated in the AdvancedFieldsEditor
    // We just need to trigger a re-render or update the store
    if (isSystemElementType) {
      const currentSystemElement = readSelectedSystemElement(
        selection,
        (id) => getElementById(id) as {
          type?: unknown;
          extra_json?: unknown;
          system_preset?: unknown;
          subcategory?: unknown;
        } | undefined,
      );
      const currentSystemSource =
        currentSystemElement
          ? getSystemElementSourceFromState(currentSystemElement.system_preset, currentSystemElement.extra_json)
          : 'presets';
      const updatedExtra =
        updatedData &&
        typeof updatedData === 'object' &&
        updatedData.extra_json &&
        typeof updatedData.extra_json === 'object' &&
        !Array.isArray(updatedData.extra_json)
          ? (updatedData.extra_json as Record<string, unknown>)
          : null;
      if (currentSystemSource === 'pcdb') {
        traceSystemFlow('advanced-fields-system-skipped-pcdb-source', {
          updatedHasPcdb:
            !!updatedExtra?._pcdb &&
            typeof updatedExtra._pcdb === 'object' &&
            !Array.isArray(updatedExtra._pcdb),
        });
        return;
      }
      if (currentSystemElement) {
        const currentExtra = readExtraJsonRecord(currentSystemElement.extra_json);
        const nextExtra = readExtraJsonRecord(updatedData?.extra_json);
        const extraUnchanged = areDormerThermalOverridesEqual(currentExtra, nextExtra);
        const presetUnchanged =
          (currentSystemElement.system_preset == null ? '' : String(currentSystemElement.system_preset)) ===
          (updatedData?.system_preset == null ? '' : String(updatedData.system_preset));
        const subcategoryUnchanged =
          (currentSystemElement.subcategory == null ? '' : String(currentSystemElement.subcategory)) ===
          (updatedData?.subcategory == null ? '' : String(updatedData.subcategory));
        if (extraUnchanged && presetUnchanged && subcategoryUnchanged) {
          traceSystemFlow('advanced-fields-system-noop-skipped');
          return;
        }
      }
      traceSystemFlow('advanced-fields-change', {
        updatedHasPcdb:
          !!updatedExtra?._pcdb &&
          typeof updatedExtra._pcdb === 'object' &&
          !Array.isArray(updatedExtra._pcdb),
        updatedExtraKeys: updatedExtra ? Object.keys(updatedExtra) : [],
      });
      if (currentSystemSource === 'presets' && updatedExtra) {
        nextUpdatedData = {
          ...updatedData,
          extra_json: {
            ...updatedExtra,
            [SYSTEM_SOURCE_META_KEY]: 'custom',
          },
        };
      }
    }
    if (
      isSystemElementType &&
      nextUpdatedData &&
      typeof nextUpdatedData === 'object' &&
      (selection.type === 'element' || selection.type === 'global')
    ) {
      const currentElement = getElementById(selection.id);
      if (currentElement?.type === 'System' && currentElement.subcategory === 'SpaceHeatSystem') {
        const sourceExtraJson = Object.prototype.hasOwnProperty.call(nextUpdatedData, 'extra_json')
          ? nextUpdatedData.extra_json
          : currentElement.extra_json;
        const nextZoneId = Object.prototype.hasOwnProperty.call(nextUpdatedData, 'zoneId')
          ? nextUpdatedData.zoneId
          : currentElement.zoneId;
        const syncedExtraJson = syncSpaceHeatSystemZoneNameInExtraJson(
          sourceExtraJson,
          getZoneNameForElementZoneId(nextZoneId),
        );
        if (syncedExtraJson && syncedExtraJson !== sourceExtraJson) {
          nextUpdatedData = {
            ...nextUpdatedData,
            extra_json: syncedExtraJson,
          };
        }
      }
    }
    if (selection.type === 'element' || selection.type === 'global') {

      updateElement(selection.id, nextUpdatedData);
    }
  }, [getElementById, getZoneNameForElementZoneId, isSystemElementType, selection, traceSystemFlow, updateElement]);

  // A thermal value that is cleared, often to type another, leaves the element on the method that takes it: read from the
  // values, the method would go to its default there, and the field with it.
  const handleElementFieldsChange = (updatedData: AdvancedFieldsElementPatch) => {
    if (thermalElement && thermalEntry && updatedData.extra_json && statesThermalValue(thermalElement)
      && !statesThermalValue({ ...thermalElement, extra_json: updatedData.extra_json } as Element)) setThermalMethodChosen(thermalEntry);
    handleAdvancedFieldsChange(updatedData);
  };

  const renderDormerThermalAccordionSection = (
    description: string | undefined,
    sectionKey: DormerThermalSectionKey,
    element: Element | null,
  ) => {
    const currentData = buildDormerThermalEditorData(sectionKey, element);
    if (!currentData) return null;

    return (
      <div key={sectionKey} className="dormer-editor-section">
        <div className="dormer-editor-section__body">
          {description && (
            <div className="dormer-editor-section__description field-source-note">
              {description}
            </div>
          )}
          {sectionKey !== 'window' &&
            element &&
              element.type !== 'BuildingElementTransparent' &&
              (element.type === 'BuildingElementOpaque' ||
                element.type === 'BuildingElementGround' ||
                ADJACENT_LIKE_ELEMENT_TYPES.includes(element.type)) && (
              <div className="dormer-editor-section__action">
                {renderAssemblyLayers({
                  element,
                  extra: currentData.extra_json,
                  pitchDeg: assemblyPitchDegForElement(element),
                  subtype: sectionKey === 'roofs' ? 'roof' : 'wall',
                  groundFloorType: (element as { floor_type?: GroundFloorType }).floor_type || buildingElementGroundFormState.floorType || undefined,
                  moreKey: sectionKey,
                  apply: (patch) => {
                    const prev = selectedDormerMetadata?.thermal_overrides[sectionKey]
                      ?? getDormerThermalOverrideExtraJson(element.extra_json as Record<string, unknown> | undefined) ?? {};
                    commitDormerThermalSectionChanges(sectionKey, { type: element.type, extra_json: { ...prev, ...patch } }, element);
                  },
                })}
              </div>
            )}
          {sectionKey === 'window' && element?.type === 'BuildingElementTransparent' && (
            <div className="element-form-grid">
              {/* HEM:EPC gives a window no default opening type; each of the dormer's windows takes this one. */}
              {constructionBands ? <>
                <div className="element-label" style={{ fontWeight: 500 }}>Opening type</div>
                <div className="element-input">
                  <StandardDropdown
                    value={windowSections(currentData)[0]?.windowType ?? ''}
                    onChange={(value) => {
                      if (value) commitDormerThermalSectionChanges(sectionKey, { ...currentData, extra_json: withOpeningType(currentData, value) }, element);
                    }}
                    options={[
                      { value: '', label: 'Choose' },
                      ...OPENING_TYPE_OPTIONS,
                    ]}
                    aria-label="Opening type"
                    variant="ghost"
                    size="md"
                  />
                </div>
              </> : null}
              <SecurityRiskField
                element={element}
                source={windowSourceValue(derivedDefaults, element, 'security_risk')}
                onReset={() => {
                  commitDormerThermalSectionChanges(sectionKey, { ...currentData, extra_json: withoutUnchosenRisk(currentData.extra_json ?? {}, false) }, element);
                  // A draw keeps what each window holds, so the choice goes from the windows too.
                  for (const window of getDormerWindowMembers(geometryStore.getState().elementsById, selectedDormerMetadata!.bundle_id, ['window', 'left-side-window', 'right-side-window'])) {
                    updateElement(window.id, { extra_json: withoutUnchosenRisk(window.extra_json ?? {}, false) } as Partial<Element>);
                  }
                }}
                commit={(securityRisk) => commitDormerThermalSectionChanges(
                  sectionKey,
                  { ...currentData, extra_json: { ...currentData.extra_json, security_risk: securityRisk, [WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR.key]: true } },
                  element,
                )}
              />
            </div>
          )}
          <React.Suspense fallback={<LazyInlineFallback label="Opening advanced fields..." />}>
            <AdvancedFieldsEditor
              elementType={currentData.type}
              subtype={getElementSubtype()}
              currentData={currentData}
              onChange={(updatedData) => {
                commitDormerThermalSectionChanges(
                  sectionKey,
                  updatedData as Partial<Element> & { extra_json?: Record<string, unknown> },
                  element,
                );
              }}
              collapsible={false}
              fieldIndicators={comparisonFieldIndicators}
              renderEvidence={evidenceBridge.renderFieldIndicator}
              focusFieldKey={goToHere?.fieldKey}
              focusFieldVersion={goToHere?.seq}
              flat={advancedFlat}
              useFHSSchema={useFHSSchema}
              inspectorContributions={inspectorContributions}
              workspaceResourcePort={workspaceResourcePort}
              className="advanced-fields-section"
              hostMoreFields={sectionKey !== 'window' && element && (element.type === 'BuildingElementOpaque'
                || element.type === 'BuildingElementGround' || ADJACENT_LIKE_ELEMENT_TYPES.includes(element.type))
                ? assemblyMore(sectionKey, element, currentData.extra_json, sectionKey === 'roofs' ? 'roof' : 'wall') : undefined}
            />
          </React.Suspense>
        </div>
      </div>
    );
  };

  const applyHostedParentElement = useCallback(
    (value: string, emptyParentValue: string | null): string | null => {
      const parent = getParentByName(elementsById, elementIds, value, elementZoneId);
      const current = selection?.type === 'element' ? getElementById(selection.id) : undefined;
      // A window or door goes where it stands on its new host (a party or unheated wall too), or says why it cannot and stays.
      const host = value && current && wallOpeningKind(current)
        ? allElements.find((el) => el.name === value && el.zoneId === elementZoneId && el.id !== current.id && DOOR_HOST_TYPES.has(el.type)) : undefined;
      const problem = host && current ? moveOpeningToHost(geometryStore, current.id, host) : undefined;
      if (problem) return problem;
      wallShared.setParentElement(value);
      if (selection?.type !== 'element' || problem === null) return null;
      // Its orientation and pitch are its host's (hostFacing); on detach the store keeps them as its own.
      updateElement(selection.id, buildHostedLinearParentPatch(current, parent, value, emptyParentValue));
      return null;
    },
    // wallShared is listed whole (it is a fresh object per render); every call site wraps this
    // callback in a fresh inline arrow, so nothing relies on its referential stability.
    [
      allElements,
      elementZoneId,
      elementIds,
      elementsById,
      geometryStore,
      getElementById,
      selection,
      wallShared,
      updateElement,
    ],
  );

  // MVHR duct/terminal manager cluster (selectedMvhrUnit, select/create/draw
  // helpers, the manager render function, MVHR_MANAGER_* styles) moved to
  // MvhrDuctTerminalManager.tsx — see that file's header comment. Called
  // unconditionally here, in the same position the inline block used to
  // occupy, so Rules of Hooks are satisfied exactly as before.
  const renderMvhrDuctAndTerminalManager = useMvhrDuctTerminalManager({
    selection,
    elementsById,
    getElementById,
    addElement,
    updateElement,
    setSelection,
    setSelectedElementIds,
    geometryStore,
    onStartMvhrDuctDraw,
    onStartMvhrTerminalDraw,
  });

  // System<->WetEmitter cross-creation bridge callbacks (slice-5 brief decision
  // (f).1, CONSERVATIVE option): the six handlers above (createSpaceHeat
  // SystemForCurrentEmitter, handleSpaceHeatSystemDropdownChange,
  // handleCreateEmitterForSelectedSpaceHeatSystem,
  // handleEditSelectedWetEmitterSpaceHeatSystem,
  // handleEditSelectedSpaceHeatSystemHeatSource,
  // handleSpaceHeatSystemEmitterToggle) stay orchestrator-owned — they read/
  // write allElements, addElement, setSelection/setSelectedElementIds, none of
  // which the generic ctx exposes — and are injected into the two per-family
  // form modules as zero-arg render callbacks, same precedent as
  // renderMvhrDuctAndTerminalManager above. Store-level cross-creation
  // consolidation (stage 4) is explicitly out of scope for this slice. These
  // wrap the exact JSX the legacy inline panels rendered, so
  // moving/registering them here is a zero-behaviour-change step.
  //
  // STAGE 3 WIDENING: decision (f).1's own text maps THREE handlers — not
  // just two — onto renderSpaceHeatSystemEmitterManager (handleEditSelected
  // SpaceHeatSystemHeatSource, handleSpaceHeatSystemEmitterToggle,
  // handleCreateEmitterForSelectedSpaceHeatSystem). Stage 1 only wired the
  // emitter-dropdown block below because System's own panel was still
  // inline then, so the heat-source dropdown + its "Edit" jump-link were
  // still directly reachable from the same scope. Now that
  // elementForms/system.tsx owns System's panel, handleEditSelectedSpace
  // HeatSystemHeatSource's call site (the "Edit" button beside the
  // heat-source dropdown) would otherwise sit inside module code with no
  // access to this orchestrator closure — so this callback's JSX boundary
  // widens to cover the whole "Heat source select + Edit + Emitters"
  // fragment, verbatim from the legacy inline panel, not just the
  // SpaceHeatSystemEmitterDropdown. handleSpaceHeatSystemHeatSourceChange
  // (the heat-source dropdown's onChange) stays here too as a result — it
  // shares that one flex row with the orchestrator-only Edit button and
  // can't be split from it without fragmenting a single JSX row across the
  // module boundary, even though the brief's per-family inventory listed it
  // under System's "source-switch machinery" to move. This is a pure
  // JSX-boundary move with zero behaviour change: the legacy gate
  // `systemSubcategory === 'SpaceHeatSystem' && selectedSpaceHeatSystemUsesHeatSourceWet`
  // is preserved by AND-splitting it — elementForms/system.tsx's renderPanel
  // checks `systemSubcategory === 'SpaceHeatSystem'` (module-owned state) at
  // its call site before invoking this callback, and this callback keeps
  // the `selectedSpaceHeatSystemUsesHeatSourceWet` half, which itself
  // re-derives the STORE's subcategory via selectedSystemElementFull,
  // independent of the module's local draft state. heatSourceWetReference
  // Options/selectedSpaceHeatSystemHeatSourceName/...HeatSourceElement/
  // ...IsWetDistribution/...LinkedEmitterElements/...AvailableEmitterElements
  // consequently all stay orchestrator-owned too — this callback is their
  // only remaining consumer. See elementForms/system.tsx's header for the
  // full per-memo partition table this widening produces.
  //
  // Both callbacks below are now invoked exclusively through
  // formRenderCtx.renderSpaceHeatSystemPicker() / .renderSpaceHeatSystemEmitterManager()
  // from wetEmitter.tsx/system.tsx's own renderPanel — the eslint-plugin-
  // react-hooks "refs" false positive noted in earlier slices (see
  // eslint.config.js's header comment on the 7.1.1 pin) does not fire across
  // that module boundary, confirmed by the eslint gate on both new/changed
  // files staying clean.
  const renderSpaceHeatSystemPicker = (): React.ReactNode => (
    <>
      {renderFieldLabel(fieldId('space_heat_system'), 'Space heating:', elementType, 'space_heat_system',
        spaceHeatSystem && spaceHeatSystem === onlyHeatingCircuit(allElements) ? <SourceNote>the only space heating</SourceNote> : undefined)}
      <div
        className="element-input"
        style={EDITOR_FIELD_ACTION_ROW_STYLE}
        ref={registerBaseFieldRefs('space_heat_system')}
      >
        <div style={EDITOR_FIELD_ACTION_FIELD_STYLE}>
          <StandardDropdown
            id={fieldId('space_heat_system')}
            value={spaceHeatSystem}
            onChange={handleSpaceHeatSystemDropdownChange}
            options={spaceHeatSystemOptions}
            variant="ghost"
            size="md"
          />
        </div>
        {selectedSpaceHeatSystemForEmitter ? (
          <LitButton
            className="btn editor-action-btn editor-action-btn--secondary element-editor-input-action"
            lightIds={[selectedSpaceHeatSystemForEmitter.id]}
            onClick={handleEditSelectedWetEmitterSpaceHeatSystem}
          >
            Edit
          </LitButton>
        ) : null}
      </div>
    </>
  );

  const renderSpaceHeatSystemEmitterManager = (): React.ReactNode => (
    selectedSpaceHeatSystemUsesHeatSourceWet ? (
      <>
        {renderFieldLabel(fieldId('heat_source_wet'), 'Heat source:', elementType, undefined,
          // A link to the model's only heat source says so (UI conventions §2): a fill and a choice look the same.
          singleHeatSourceWetReferenceName && selectedSpaceHeatSystemHeatSourceName === singleHeatSourceWetReferenceName
            ? <SourceNote>{ONLY_HEAT_SOURCE_NOTE}</SourceNote> : undefined)}
        <div className="element-input" style={EDITOR_FIELD_ACTION_ROW_STYLE} ref={registerBaseFieldRefs('HeatSource')}>
          <div style={EDITOR_FIELD_ACTION_FIELD_STYLE}>
            <StandardDropdown
              id={fieldId('heat_source_wet')}
              value={selectedSpaceHeatSystemHeatSourceName}
              onChange={(value) => heatSourceLink.choose(value, handleSpaceHeatSystemHeatSourceChange)}
              options={heatSourceLink.options(selectedSpaceHeatSystemHeatSourceName)}
              variant="ghost"
              size="md"
            />
          </div>
          {heatSourceLink.edit(selectedSpaceHeatSystemHeatSourceName)}
        </div>
        {selectedSpaceHeatSystemIsWetDistribution ? (
          <>
            {renderFieldLabel({ group: fieldId('emitters') }, 'Emitters:', elementType)}
            <div className="element-input" role="group" aria-labelledby={fieldId('emitters')}>
              <SpaceHeatSystemEmitterDropdown
                linkedEmitters={selectedSpaceHeatSystemLinkedEmitterElements}
                availableEmitters={selectedSpaceHeatSystemAvailableEmitterElements}
                onToggleEmitter={handleSpaceHeatSystemEmitterToggle}
                onCreateEmitter={handleCreateEmitterForSelectedSpaceHeatSystem}
              />
            </div>
          </>
        ) : null}
      </>
    ) : null
  );

  // renderDormerBundleEditor moved to components/DormerBundleEditor.tsx
  // (slice-6 brief STAGE 5); destructured from dormerBundleEditor above and
  // wired onto ElementFormRenderCtx.renderDormerBundleEditor below, unchanged
  // from BuildingElementOpaque's module's perspective.

  // Host fields for the selected element (EPC: age band and construction); under a thermal
  // method they show only what that method uses.
  const renderHostElementFields = (method?: ThermalMethod, section?: 'more', ageBandNote?: React.ReactNode) => (
    // System and fan rows are 'global' selections.
    (selection?.type === 'element' || selection?.type === 'global') &&
    selectedElement &&
    ElementFieldsRenderer &&
    inspectorContributions.elementFields?.elementTypes.includes(selectedElement.type) ? (
      <div className="element-editor-stack element-editor-section-spacer">
        <ElementFieldsRenderer
          element={selectedElement as unknown as Readonly<Record<string, unknown>>}
          thermalMethod={method}
          section={section}
          ageBandNote={ageBandNote}
          lines={selectedElement.type === 'BuildingElementTransparent'}
          onPatchExtraJson={(update) => {
            const currentElement = getElementById(selection.id);
            const currentExtra = readExtraJsonRecord(currentElement?.extra_json);
            commitExistingElementDraft({ extra_json: update({ ...currentExtra }) });
          }}
        />
      </div>
    ) : null
  );
  const sharedRoofNote = thermalElement && sharedRoof.length ? (
    <div className="field-source-note element-editor-section-spacer" data-shared-roof>
      Same roof as {sharedRoof.map((plane, i) => (
        <React.Fragment key={plane.id}>
          {i > 0 ? ', ' : null}
          <Tooltip tier="hint" text="HEM:EPC takes one roof: the values must match.">
            <LitButton className="field-source-note__link" lightIds={[plane.id]} onClick={() => setSelection({ type: 'element', id: plane.id })}>{plane.name}</LitButton>
          </Tooltip>
        </React.Fragment>
      ))} ·{' '}
      <LitButton className="field-source-note__link" lightIds={[thermalElement.id, ...sharedRoof.map((plane) => plane.id)]}
        onClick={() => setSelectedElementIds([thermalElement.id, ...sharedRoof.map((plane) => plane.id)])}>
        {sharedRoof.length === 1 ? 'Select both' : `Select all ${sharedRoof.length + 1}`}
      </LitButton>
    </div>
  ) : null;
  const selectPartLink = thermalParts.length ? (
    <div className="field-source-note" data-select-part>
      {thermalParts.map((part, index) => (
        <React.Fragment key={part.name}>
          {index > 0 ? ' · ' : null}
          <LitButton className="field-source-note__link" style={{ color: 'var(--accent-text)' }} lightIds={part.ids}
            onClick={() => setSelectedElementIds(part.ids)}>{thermalParts.length === 1 ? 'Select this part' : `Select part ${part.name}`}</LitButton>
        </React.Fragment>
      ))}
      {/* Who shares it, in one line; what that means is the hover text. */}
      {thermalParts.length > 1
        ? <span data-shared-part-note title={`An age band set on it applies to ${thermalParts.length === 2 ? 'both' : 'each'}. Split it to band them apart.`}>
          {' '}· {thermalParts.length === 2 ? 'in both parts' : `in all ${thermalParts.length} parts`}</span>
        : thermalParts[0]!.shared.length
          ? <span data-shared-part-note title={`An age band set on them applies to ${thermalParts[0]!.sharedWith.length === 1 ? 'both parts' : 'each part'}. Split them to band them apart.`}>
            {' '}· {thermalParts[0]!.shared.length === 1 ? '1 element' : `${thermalParts[0]!.shared.length} elements`} shared with {partNames(thermalParts[0]!.sharedWith)}</span>
          : null}
    </div>
  ) : null;
  const hostElementFieldsForMethod = thermalMethod ? renderHostElementFields(thermalMethod, undefined, selectPartLink) : null;
  const hostElementFieldsPlain = thermalMethod ? null : renderHostElementFields(undefined, undefined, selectPartLink);
  // Under More: the details and outside surface, open when the element states one. Under a
  // U-value or calculation the details do not apply (`bandOnlyFields`); a roof shows the beams
  // its insulation location reads. Nothing to show, no More.
  const thermalExtra = readExtraJsonRecord(thermalElement?.extra_json);
  // A wall's fields that still count under its method but are secondary join More (`hemieWallFieldPlacement`).
  const wallPlacement = hemieWallFieldPlacement(thermalConstructionType, thermalMethod, thermalExtra);
  const hostMoreLabels = thermalMethod && thermalConstructionType ? [...hemieWallMoreLabels(wallPlacement), ...hemieMoreLabels(thermalConstructionType, thermalMethod === 'band',
    thermalExtra.insulation_location ?? (thermalElement && fabricRow(thermalElement, allElements, { settings: modelSettings.hemieSettings, buildType, csvVersion })?.takes.insulation_location))] : [];
  const hostMoreFields = thermalMethod && thermalConstructionType && hostMoreLabels.length ? {
    fields: renderHostElementFields(thermalMethod, 'more'),
    labels: hostMoreLabels,
    // Open while the element states one of them: a stated value is never folded away.
    stated: [...hemieMoreKeys(thermalConstructionType), ...wallPlacement.more].some((key) => thermalExtra[key] !== undefined && thermalExtra[key] !== null && thermalExtra[key] !== ''),
  } : undefined;
  // Where the selected element's layers show (on Layers, or an adjacent-conditioned polygon), their
  // corrections and detail profile join its More.
  const selectedLayersMore = selection?.type === 'element' && !selectedIsDormerAnchor && selectedElement
    && (thermalMethod === 'calculation' || (elementType === 'BuildingElementAdjacentConditionedSpace' && selectedShape === 'polygon'))
    ? assemblyMore('element', selectedElement, selectedElement.extra_json, inferOpaqueSubtype(selectedElement)) : undefined;
  // With the target's files not loaded, the methods have no inputs to show: the panel says so instead.
  // Each other entry's hint names the values the switch to it clears (`switchClears`); a build-up waits aside.
  const thermalEntryChoices = thermalElement ? thermalEntryOptions.map((option) => {
    const patch = option.value === thermalEntry ? null : thermalSwitchPatch(option.value);
    const clears = patch ? switchClears(thermalElement, patch) : [];
    return clears.length ? { ...option, title: `Clears ${clears.map((key) => plainLabel(fieldLabel(key))).join(', ')}.` } : option;
  }) : [];
  const roofWallSource = selection?.type === 'element' && selectedElement && overStoreyWall(selectedElement) ? <RoofWallSource element={selectedElement} elements={allElements} onSelect={(id) => setSelection({ type: 'element', id })} /> : null;
  const thermalMethodControl = thermalElement && thermalEntry && thermalEntryOptions.length > 1 && !schemaPort.loadFailed?.(schemaMode) ? (
    <ThermalMethodControl elementType={thermalElement.type} methods={thermalEntryChoices} value={thermalEntry} source={roofWallSource} onChange={switchThermalMethod} />
  ) : roofWallSource;
  // A window's thermal values sit after its size and position: the method, then its U- and
  // g-value (entered) or its glazing description (age band).
  // The glazing type gives the g-value, so it is a line; under "U and g" the assessor enters it, so it is a box beside the U-value.
  const gSource = thermalElement?.type === 'BuildingElementTransparent' ? windowSourceValue(derivedDefaults, thermalElement, 'g_value') : undefined;
  const gChip = gSource && backWords([{ value: String(gSource.value), from: gSource.from }], 1, 'window');
  // A new build's U- and g-value are lines while its preset holds them; with none the assessor enters them.
  const windowPreset = buildingElementTransparentFormState.presetSource;
  const windowPresetLines = presetGlazingLines(windowPreset);
  const windowLineFields = thermalElement?.type === 'BuildingElementTransparent' && constructionBands && thermalMethod === 'band' ? {
    g_value: gChip ? <ResetFieldButton align="note" label={gChip} hint={gChip} ariaLabel={`g-value: ${lowerFirst(gChip)}`}
      onClick={() => {
        const extra = { ...readExtraJsonRecord(thermalElement.extra_json) };
        delete extra.g_value;
        commitExistingElementDraft({ extra_json: extra });
      }} /> : null,
  } : thermalElement?.type === 'BuildingElementTransparent' && !constructionBands ? Object.fromEntries(windowPresetLines.map((key) => [key, (
    <PresetSourceTag key={key} preset={windowPreset!} value={windowPreset!.values[key] as number} own={readFiniteNumber(readExtraJsonRecord(thermalElement.extra_json)[key])}
      unit={fieldUnit(key)} fieldLabel={sentenceCaseLabel(resolveFieldLabelContent(key, undefined, 'BuildingElementTransparent'))}
      onUse={() => commitExistingElementDraft(clearOwnPatch(thermalElement, 'window', [key]))} />
  )])) : undefined;
  const windowThermalValues = thermalElement?.type === 'BuildingElementTransparent' && thermalMethod ? (
    <div className="element-editor-stack">
      {thermalMethodControl}
      {/* The glazing description gives the g-value, so it comes before it; a U- and g-value come before what they leave. */}
      {thermalMethod === 'band' && hostElementFieldsForMethod}
      <React.Suspense fallback={<LazyInlineFallback label="Opening thermal values..." />}>
        <AdvancedFieldsEditor
          elementType={elementType}
          subtype={getElementSubtype()}
          currentData={getCurrentElementData()}
          onChange={handleElementFieldsChange}
          collapsible={false}
          flat
          useFHSSchema={useFHSSchema}
          inspectorContributions={inspectorContributions}
          workspaceResourcePort={workspaceResourcePort}
          thermalMethod={thermalMethod}
          onlyFields={windowEnteredFields(thermalMethod)}
          lineFields={windowLineFields}
          linesNamedAbove={!constructionBands && windowPresetLines.length === 2}
          renderEvidence={evidenceBridge.renderFieldIndicator}
        />
      </React.Suspense>
      {thermalMethod !== 'band' && hostElementFieldsForMethod}
    </div>
  ) : null;

  const junctionTypeField = elementType === 'ThermalBridgeLinear' && selection?.type === 'element' ? (
    <React.Suspense fallback={<LazyInlineFallback label="Opening junction type..." />}>
      <AdvancedFieldsEditor
        elementType={elementType}
        subtype={getElementSubtype()}
        currentData={getCurrentElementData()}
        onChange={handleElementFieldsChange}
        collapsible={false}
        flat
        useFHSSchema={useFHSSchema}
        inspectorContributions={inspectorContributions}
        workspaceResourcePort={workspaceResourcePort}
        onlyFields={JUNCTION_TYPE_FIELDS}
        targetBlocked={targetBlocked}
        fieldIndicators={comparisonFieldIndicators}
        focusFieldKey={goToHere?.fieldKey}
        focusFieldVersion={goToHere?.seq}
        renderEvidence={evidenceBridge.renderFieldIndicator}
      />
    </React.Suspense>
  ) : null;

  const windowParent = selectedElement?.type === 'BuildingElementTransparent' && wallShared.parentElement
    ? getParentByName(elementsById, elementIds, wallShared.parentElement, elementZoneId)
    : undefined;
  const windowWallLink = (
    selection?.type === 'element' && selectedElement?.type === 'BuildingElementTransparent' ? (
      <WindowWallLink
        parentName={wallShared.parentElement}
        {...hostFacing(selectedElement, elementsById, geometryStore.getState().globalOrientationOffset)}
        tooWide={openingTooWide(selectedElement, windowParent)}
        zoneId={elementZoneId}
        selfId={selection.id}
        // A wall the target takes no window in, or a part wall the conversion refuses one in (`partOpeningRefusal`), is not offered.
        accepts={(wall) => openingHostTypes('window', constructionBands).has(wall.type) && !partOpeningRefusal(wall, 'window', allElements, constructionBands)}
        onChange={(value) => applyHostedParentElement(value, '')}
        hostId={windowParent?.id}
        onSelectHost={(id) => setSelection({ type: 'element', id })}
      />
    ) : null
  );
  // After an edit to a window that matched others ("like this one": same width, outline and
  // carried values before the edit), one line offers to apply the changed values to them. The
  // baseline is the window as selected; Apply moves it to now. Undoing the edit, selecting
  // something else or applying clears the line; a deleted match drops out of the count.
  const applySource = selection?.type === 'element' && selectedElement && openingKind(selectedElement) ? selectedElement : undefined;
  const [applyBase, setApplyBase] = useKeyedState<Element | undefined>(applySource?.id ?? '', applySource);
  const applyKeys = applyBase && selectedElement && applyBase.id === selectedElement.id ? carryChanges(applyBase, selectedElement) : [];
  const applyTargets = applyKeys.length ? matchingOpenings(applyBase, allElements) : [];
  const applyLineOf = (text: string, apply: () => void) => (
    <div className="apply-line" data-window-apply>
      <span>{text}</span>
      <button type="button" className="btn btn-ghost btn-sm" onClick={apply}>Apply</button>
    </div>
  );
  const applyLine = applyTargets.length && selectedElement ? (() => {
    const noun = openingKind(selectedElement) === 'rooflight' ? 'rooflight' : 'window';
    const count = applyTargets.length;
    const label = carryChangeLabel(applyKeys, selectedElement);
    const others = label.includes(' and ')
      ? `Apply to ${count} other ${noun}${count === 1 ? '' : 's'}`
      : count === 1 ? `Apply to the other ${noun} like this one` : `Apply to the ${count} other ${noun}s like this one`;
    const apply = () => {
      const store = geometryStore.getState();
      // The edit is its own undo step; the copies are one more.
      store.saveToHistory('window edit');
      for (const target of applyTargets) store.updateElement(target.id, carryPatch(target, selectedElement, applyKeys), true);
      store.saveToHistory('apply to windows like this one');
      setApplyBase(selectedElement);
    };
    return applyLineOf(`${label} · ${others}`, apply);
  })() : null;

  // An element with layers offers them to the others of its surface that have none.
  const layersLine = likeLayers ? applyLineOf(layersToLikeText(likeLayers), () => changeWithUndo(geometryStore,
    `${likeLayers.count} ${likeLayers.noun} now ${likeLayers.count === 1 ? 'has' : 'have'} these layers.`,
    () => geometryStore.getState().updateElementsBulk(likeLayers.patches))) : null;

  // "Edit all 5 windows": every window of this one's kind (rooflights apart, never doors) on
  // any storey, in the multi-select bulk edit, so shared details are filled once.
  const editAllKind = selection?.type === 'element' ? openingKind(selectedElement ?? undefined) : null;
  const editAllIds = editAllKind ? allElements.flatMap((el) => (openingKind(el) === editAllKind ? [el.id] : [])) : [];
  const windowEditAll = editAllIds.length > 1 && selectedElement ? (
    <div className="window-edit-all">
      <LitButton
        className="field-source-note__link"
        lightIds={editAllIds}
        onClick={() => {
          geometryStore.getState().setSelectedElementIds([selectedElement.id, ...editAllIds.filter((id) => id !== selectedElement.id)]);
          // The canvas's own selection (a host may keep it outside the store).
          setSelection({ type: 'element', id: selectedElement.id, editAll: true });
        }}
      >
        Edit all {editAllIds.length} {editAllKind === 'rooflight' ? 'rooflights' : 'windows'}
      </LitButton>
    </div>
  ) : null;

  const buildFormRenderCtx = (): ElementFormRenderCtx => ({
      elementType,
      fieldUnit,
      fieldId,
      renderFieldLabel,
      renderRowSource,
      renderFieldLabelWithComparisonIndicator,
      registerBaseFieldRefs,
      registerBaseFieldRef,
      getFieldValidationIssue,
      getFieldValidationState,
      comparisonFieldIndicators,
      globalComparisonFieldIndicators,
      commitExistingElementDraft,
      selection,
      getElementById,
      updateElement,
      setSelection,
      getGlobalOrientationOffset: () => geometryStore.getState().globalOrientationOffset,
      getFloors: () => geometryStore.getState().floors,
      elementElevationInput,
      onSiteHostDerivation,
      selectedPvDimensionNotes,
      elementZoneId,
      elementIds,
      elementsById,
      thermalBridgeJunction: {
        DetailedJunctionControl,
        onHostReadinessAction: handleDetailedJunctionHostReadinessAction,
      },
      renderMvhrDuctAndTerminalManager,
      productCatalogue,
      openingFields: OpeningFieldsRenderer && selection?.type === 'element' && selectedElement?.type === 'BuildingElementTransparent' ? (
        <OpeningFieldsRenderer
          element={selectedElement as unknown as Readonly<Record<string, unknown>>}
          onPatchExtraJson={(update) => {
            const currentElement = getElementById(selection.id);
            commitExistingElementDraft({ extra_json: update({ ...readExtraJsonRecord(currentElement?.extra_json) }) });
          }}
        />
      ) : null,
      thermalValues: windowThermalValues ?? (elementType === 'BuildingElementPartyWall' ? thermalMethodControl : null),
      thermalMethod,
      windowHost: windowWallLink,
      junctionType: junctionTypeField,
      windowEditAll,
      renderOpeningPartFields: OpeningPartFieldsRenderer && selection?.type === 'element' && selectedElement?.type === 'BuildingElementTransparent'
        ? (partIndex: number) => (
          <OpeningPartFieldsRenderer
            element={selectedElement as unknown as Readonly<Record<string, unknown>>}
            partIndex={partIndex}
            onPatchPart={(update) => {
              const extra = readExtraJsonRecord(getElementById(selection.id)?.extra_json);
              const parts = Array.isArray(extra.window_part_list) ? extra.window_part_list : [];
              commitExistingElementDraft({ extra_json: { ...extra, window_part_list: parts.map((part: unknown, index: number) =>
                index === partIndex ? update({ ...readExtraJsonRecord(part) }) : part) } });
            }}
          />
        ) : null,
      openingPartKeys: inspectorContributions.openingPartFields?.openingKeys ?? [],
      hemDatabaseProducts,
      existingBuilding,
      hidden: (field: string) => (targetRulesNow.hiddenFields[elementType] ?? []).includes(field),
      derivedDefaults,
      hemieSettings: modelSettings.hemieSettings,
      pvShading: (id) => pvShadingNow(targetValidationNow, elementsById, id),
      pvShadingStale,
      targetBlocked,
      systemHasProductSlot: !!selectedElement?.name && !!productSlots?.some((slot) => slot.row === selectedElement.name),
      // System rows are 'global' selections.
      productSlots: (selection?.type === 'element' || selection?.type === 'global') && selectedElement ? (
        <ProductSlotChips
          element={selectedElement as unknown as Readonly<Record<string, unknown>> & { name?: string }}
          productCatalogue={inspectorContributions.productCatalogue}
          onPatchExtraJson={(update) => {
            const currentElement = getElementById(selection.id);
            commitExistingElementDraft({ extra_json: update({ ...readExtraJsonRecord(currentElement?.extra_json) }) });
          }}
        />
      ) : null,
      renderSpaceHeatSystemPicker,
      renderSpaceHeatSystemEmitterManager,
      // Wall-family generic derived render values — Adjacent-like's first
      // consumer (elementForms/adjacentLikeElement.tsx, slice-6 brief
      // STAGE 2); Transparent (elementForms/buildingElementTransparent.tsx,
      // STAGE 3) and Opaque (elementForms/buildingElementOpaque.tsx,
      // STAGE 4) are the next two.
      selectedElement,
      selectedShape,
      derivedBaseHeight,
      derivedPolygonArea,
      liveWidthValue,
      liveHeightValue,
      liveRectArea,
      horizontalPolygonControlPitch,
      renderLinearDimensionsFields,
      // Joined the group above in STAGE 3 — see types.ts for why these two
      // aren't Transparent-exclusive despite this being their first
      // extracted-module consumer.
      selectedSlopedDimensions,
      applyHostedParentElement,
      // Opaque's module (slice-6 brief STAGE 4) — see types.ts for why each
      // is a genuinely-new field.
      renderDormerBundleEditor,
      flipElementOrientation,
      unheatedPitchedRoofCeilingElevationSuggestion,
  });
  // Fields the selected element's form puts under the advanced editor's "More".
  const renderFormMore = () => elementFormInstances[elementType]?.renderMore(buildFormRenderCtx()) ?? undefined;
  const renderAttributePanel = () => {
    const formRenderCtx = buildFormRenderCtx();
    // A type the target excludes (Lighting on an existing building) keeps only its note: its inputs do nothing.
    if (excludedTypes[elementType]) return null;
    const form = elementFormInstances[elementType];
    return form ? form.renderPanel(formRenderCtx) : <div>Select an element type to see attributes</div>;
  };

  const selectedElementFloorState = (() => {
    if (selection.type !== 'element' && selection.type !== 'global') return { value: '', parentControlled: false };
    const el = getElementById(selection.id);
    const parentControlled = isElementFloorControlledByParent(el, elementsById);
    const parentFloorZ = getParentControlledFloorZ(el, elementsById, floors);
    if (parentControlled && parentFloorZ !== undefined) {
      return { value: String(Math.floor(parentFloorZ)), parentControlled };
    }
    if (el && (el.type === 'ThermalBridgePoint' || isServiceLineElementType(el.type))) {
      const floorId = typeof el.floorId === 'string' ? el.floorId.trim() : '';
      if (!floorId) return { value: '', parentControlled };
      const mapped = floors.find((f) => f.id === floorId);
      if (mapped) return { value: String(mapped.zIndex), parentControlled };
      const asNum = Number(floorId);
      return { value: Number.isFinite(asNum) ? String(Math.floor(asNum)) : '', parentControlled };
    }
    const z = el?.coordinates?.[0]?.z;
    return { value: typeof z === 'number' ? String(Math.floor(z)) : '', parentControlled };
  })();
  const selectedElementFloorValue = selectedElementFloorState.value;

  const floorDropdownOptions = (() => {
    const zValues = new Set<number>();
    for (const floor of floors) {
      if (Number.isFinite(floor.zIndex)) zValues.add(Math.floor(floor.zIndex));
    }
    const selectedZ = selectedElementFloorValue === '' ? NaN : Number(selectedElementFloorValue);
    if (Number.isFinite(selectedZ)) zValues.add(Math.floor(selectedZ));
    if (zValues.size === 0) zValues.add(0);
    return [...zValues].sort((a, b) => a - b).map((z) => {
      return { value: String(z), label: floorLabel(z) };
    });
  })();

  const handleElementFloorChange = (value: string) => {
    const parsed = parseInt(value || '0', 10);
    if (!Number.isFinite(parsed)) return;
    const zInt = Math.floor(parsed);
    if (selection.type !== 'element' && selection.type !== 'global') return;
    const el = getElementById(selection.id);
    if (!el) return;
    if (isElementFloorControlledByParent(el, elementsById)) return;
    if (el.type === 'ThermalBridgePoint' || isServiceLineElementType(el.type)) {
      // Physical-Z assignment is floorId-only; preserve coordinate z metres.
      const patch: Partial<Element> = {
        floorId: String(zInt),
      };
      if (isServiceLineElementType(el.type)) {
        patch.extra_json = mergeServiceLineExtraJsonFloorId(el, zInt);
      }
      updateElement(el.id, patch);
    } else if (Array.isArray(el.coordinates) && el.coordinates.length > 0) {
      const heightPatch = calculateBaseHeightPatchForFloorMove(el, coordinateZForFloor(el, zInt), withEffectiveStoreyHeights(floors, allElements));
      // The store's floor move, as the multi-select floor: a part goes whole (`moveSet`), or not at
      // all when it cannot stand there (the store says why).
      updateElementsFloor([el.id], zInt);
      const moved = geometryStore.getState().elementsById[el.id];
      if (!moved || getElementCanvasFloorZValue(moved, floors) !== zInt) return;
      syncFloorMoveHeightInputs(heightPatch);
    } else {
      updateElement(el.id, { floorId: String(zInt) });
    }
    setElementFloorId(String(zInt));
    // Keep plan canvas / floor strip aligned with the element’s storey so it stays
    // fully visible and interactive (otherwise it looks “deselected” — other-floor opacity).
    setCurrentFloorZ(zInt);
  };

  const [elevationEditedFor, setElevationEditedFor] = useState<string | null>(null);
  const elementElevationPlaceholder = (() => {
    if (selection.type !== 'element' && selection.type !== 'global') return undefined;
    const el = getElementById(selection.id);
    if (!el) return undefined;
    if (!elementSupportsGenericElevationControl(elementType, el, buildingElementGroundFormState.floorType)) return undefined;
    const effectiveElevation = elementBaseElevationMForTb(
      el,
      withEffectiveStoreyHeights(floors, allElements),
    );
    return Number.isFinite(effectiveElevation)
      ? String(roundToTwoDecimals(effectiveElevation))
      : undefined;
  })();
  // The elevation is a viewer position no target reads: at ground level (no stated elevation, on
  // the ground storey) there is nothing to say, so the field shows only above ground.
  // Once the field has focus it stays for this selection, so clearing it to type a new value keeps it.
  const elementAboveGround = (el: Element) => (el as { _base_height?: unknown })._base_height !== undefined
    || Math.abs(Number(elementElevationPlaceholder)) > 0 || elevationEditedFor === el.id;

  const renderElementElevationField = () => {
    if (selection.type !== 'element' && selection.type !== 'global') return null;
    const el = getElementById(selection.id);
    if (!el) return null;
    // A type the target excludes (Lighting on an existing building) has no position to state.
    if (excludedTypes[elementType]) return null;
    if (!elementSupportsGenericElevationControl(elementType, el, buildingElementGroundFormState.floorType)) return null;
    if (!elementAboveGround(el)) return null;
    return (
      <>
        {renderFieldLabel(fieldId('elevation'), 'Elevation above model ground (m):', elementType, '_base_height')}
        <div className="element-input" ref={registerBaseFieldRefs(['_base_height', 'base_height', 'elevation'])}>
          <StandardInput
            id={fieldId('elevation')}
            {...numericInputProps(elementElevationInput)}
            onFocus={() => setElevationEditedFor(el.id)}
            unit={fieldUnit('_base_height')}
            variant="ghost"
            size="md"
            className="flex-1"
            placeholder={elementElevationPlaceholder}
          />
          <FieldValidationIndicator
            hasIssue={!!getFieldValidationIssue('_base_height', elementElevationInput.value)}
            issue={getFieldValidationIssue('_base_height', elementElevationInput.value) || undefined}
          />
        </div>
      </>
    );
  };

  // PV's preset files show once listed, in the same chooser as the dwelling's presets of the other kinds.
  const pvPresetList = PRESET_ELEMENT_TYPES.includes(elementType) && (elementPresetOptions.length > 0 || elementPresetProblems.length > 0);
  const pvPresetChooser: React.ComponentProps<typeof PresetChooser> | null = pvPresetList ? {
    entries: [
      { id: null, name: 'None (manual)' },
      ...elementPresetOptions.map((option) => ({
        id: option.value,
        name: option.label,
        keyValue: option.source === 'system' ? 'Library' : undefined,
        deletable: option.source === 'user',
      })),
    ],
    currentId: elementPreset || null,
    kindWord: 'solar panel',
    onChoose: (id) => {
      setElementPreset(id ?? '');
      if (id) applyElementPreset(id);
    },
    onSaveAs: handleSaveAsPreset,
    // The chosen preset is the user's own: Update writes the panel's values into its file.
    onUpdate: elementPresetOptions.find((option) => option.value === elementPreset)?.source === 'user' ? () => void handleUpdatePreset() : undefined,
    onDelete: handleDeletePreset,
    problems: elementPresetProblems,
    saving: isSavingPreset ? {
      value: presetLabelInput,
      onChange: setPresetLabelInput,
      onConfirm: () => void confirmSavePreset(),
      onCancel: () => setIsSavingPreset(false),
    } : undefined,
  } : null;
  const headerPresetChooser = presetChooser ?? pvPresetChooser;
  // The floor code ("F1") on the closed control; its list names each floor in full ("F1: Ground").
  const selectedFloorCode = selectedElementFloorValue === '' ? '' : fhsFloorCodeForCanvasFloor(Number(selectedElementFloorValue));
  // Its full name ("F1: Ground", "F0: Basement 1") on hover and for a screen reader.
  const selectedFloorLabel = selectedElementFloorValue === '' ? '' : floorLabel(Number(selectedElementFloorValue));
  const body = (
      <div ref={setEditorRoot} className={`element-creator${selection && selection.isPlaceholder ? ' placeholder' : ''}`}>
        {/* Row 1, on the panel's drag-handle line: EDIT, the name and the floor. A dormer's anchor edits the whole dormer: it says so. */}
        {(selection.type === 'element' || selection.type === 'global') && (
          <div className="element-editor-header element-editor-header--rows">
            {selectedIsDormerAnchor
              ? <h2 className="controls-label element-editor-header__title part-editor__kind"><PanelTitleHelp id="dormer" title="Dormer" /></h2>
              : <h2 className="controls-label element-editor-header__title"><PanelTitleHelp id="element-editor" title="Edit" /></h2>}
            {/* One element a bulk editor's "Select only" picked: back to the whole selection. */}
            <BackToAll selectedIds={[selection.id]} />
            {remoteSelections ? <ColleagueDiscs colleagues={remoteSelections.filter((remote) => remote.elementIds.includes(selection.id))} /> : null}
            <div className="element-editor-header__name" ref={registerBaseFieldRefs('name')}>
              <div className={`element-editor-name-field${showResetNameButton && !selectedIsCopy ? ' element-editor-name-field--reset' : ''}`}>
                <StandardInput
                  id={ELEMENT_NAME_INPUT_ID}
                  // The row shows no label: the field is the element's name.
                  aria-label="Name"
                  type="text"
                  value={elementName}
                  readOnly={selectedIsCopy}
                  onChange={(e) => {
                    elementNameEditingRef.current = true;
                    setElementName(e.target.value);
                  }}
                  onFocus={() => {
                    elementNameEditingRef.current = true;
                  }}
                  onBlur={(e) => {
                    const nextName = e.currentTarget.value;
                    elementNameEditingRef.current = false;
                    if (selectedIsCopy) return;
                    setElementName(nextName);
                    if (selectedIsDormerAnchor) {
                      commitDormerAnchorChanges({ bundleName: nextName.trim() });
                    } else {
                      commitExistingElementDraft({ name: nextName.trim() });
                    }
                  }}
                  placeholder="Name"
                  required
                  variant="ghost"
                  size="md"
                  className="element-editor-name-input"
                />
                {showResetNameButton && !selectedIsCopy ? (
                  <Tooltip tier="hint" text="Replace this manual name with the automatic name">
                  <button
                    type="button"
                    className="element-editor-reset-name-button"
                    aria-label="Reset name to automatic"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={handleResetName}
                  >
                    {/* An icon inside the name box's end, as the field reset buttons draw it. */}
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                      <polyline points="23,4 23,10 17,10" stroke="currentColor" strokeWidth="2" />
                      <polyline points="1,20 1,14 7,14" stroke="currentColor" strokeWidth="2" />
                      <path d="M20.49 9A9 9 0 0 0 5.64 5.64L1 10m22 4l-4.64 4.36A9 9 0 0 1 3.51 15" stroke="currentColor" strokeWidth="2" />
                    </svg>
                  </button>
                  </Tooltip>
                ) : null}
              </div>
              <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('name', elementName)} issue={getFieldValidationIssue('name', elementName) || undefined} />
            </div>
            {/* A dormer is a part: its storey is the dormer's, not a choice (as a bay's or conservatory's). */}
            {selectedIsDormerAnchor ? null : (
              <div className="element-editor-meta-control element-editor-meta-control--floor" ref={registerBaseFieldRefs(['floorId', 'floor_id'])}>
                {/* A host or part sets the floor: it reads as text (UI conventions §1). */}
                {selectedElementFloorState.parentControlled ? (
                  <span className="element-editor-floor-readout" title={selectedFloorLabel}><Readout value={selectedFloorCode} label={`Floor ${selectedFloorLabel}`} /></span>
                ) : (
                  <StandardDropdown
                    value={selectedElementFloorValue}
                    onChange={handleElementFloorChange}
                    options={floorDropdownOptions}
                    valueLabel={selectedFloorCode || undefined}
                    hint={selectedFloorLabel || undefined}
                    placeholder="Floor"
                    variant="ghost"
                    size="md"
                    quiet
                    aria-label="Floor"
                  />
                )}
              </div>
            )}
            <span ref={setIssueBadgeSlot} className="element-editor-header__issue-slot" />
          </div>
        )}
        {selection.type === 'zone' && (
          <div className="element-editor-header element-editor-header--rows">
            <h2 className="controls-label element-editor-header__title"><PanelTitleHelp id="zone-editor" title="Edit" /></h2>
            <div className="element-editor-header__name">
              <Readout value={zoneName} label="Zone name" />
            </div>
            <span ref={setIssueBadgeSlot} className="element-editor-header__issue-slot" />
          </div>
        )}
        {/* Row 2: the preset, the type and the shape, as quiet controls. */}
        {(selection.type === 'element' || selection.type === 'global') && (
          <div className="element-editor-standard-fields">
            {/* A dormer is a part: its type and shape are the dormer's, not choices (as a bay's or conservatory's). */}
            {selectedIsDormerAnchor ? null : (
            <div className="element-editor-meta-row">
              {headerPresetChooser ? (
                <div className="element-editor-meta-control element-editor-meta-control--preset">
                  <PresetChooser {...headerPresetChooser} />
                </div>
              ) : null}
              <div className="element-editor-meta-control element-editor-meta-control--type" ref={registerBaseFieldRefs('type')}>
                {selectedElement && !canChangeType(selectedElement) ? <Readout value={getElementTypeMenuOption(elementType).label} label="Element type" /> : (
                <ElementTypePicker
                  value={elementType}
                  onChange={(value) => {
                    const nextType = value;
                    const el = getElementById(selection.id);
                    if (!el) { setElementType(nextType); return; }
                    const nextSelectionType = isGlobalObject({ type: nextType }) ? 'global' : 'element';
                    setElementType(nextType);
                    updateElement(el.id, typeChangePatch(el, nextType));
                    // The new type's fields show the element: selection-keyed hydration does not run for the same id.
                    showElementInForm(el.id);
                    setSelection({ ...selection, type: nextSelectionType });
                  }}
                  // An existing element keeps its type when the target does not take it; it is not offered for others.
                  options={typesKeepingPartShape(selectedElement ? [selectedElement] : [], elementTypeOptions)}
                  waiting={placementWait}
                  onOpen={retryTargetChoices}
                  // An unconditioned zone is a Systems row but not a plant: it reads as what it is.
                  valueLabel={elementType === 'System' && systemFormState.systemSubcategory === 'ZoneUnconditioned' ? 'Unconditioned zone' : undefined}
                  placeholder="Choose"
                  ariaLabel="Element type"
                  className="element-editor-type-picker"
                />
                )}
              </div>
              {/* A shading object stored as directions only (no drawing) has no shape to change. */}
              {(selection.type === 'element' || selection.type === 'global')
                && !(elementType === 'ContextShading' && (getElementById(selection.id)?.coordinates?.length ?? 0) < 2) && (
                <div className="element-editor-meta-control element-editor-meta-control--shape" ref={registerBaseFieldRefs('shape')}>
                  <StandardDropdown
                    value={(() => {
                      if (isServiceLineElementType(elementType)) {
                        return serviceLineShapeValueForMode(serviceLine.mode);
                      }
                      return selectedShape || 'line';
                    })()}
                    onChange={(shape) => {
                      const el = getElementById(selection.id);
                      if (!el) return;
                      if (isServiceLineElementType(elementType)) {
                        convertServiceLineMode(el.id, serviceLineModeFromShapeValue(shape));
                        return;
                      }

                      const convert = () => {
                      // The shapes this list offers outside a service line (the options below).
                      const next = convertShapeCoordinates(el, shape as CanvasShape);
                      const updates: Partial<Pick<BuildingElementOpaque, 'coordinates' | 'extra_json' | 'pitch' | 'is_unheated_pitched_roof' | 'is_external_door'>> = { coordinates: next };
                      if (el.type === 'BuildingElementAdjacentConditionedSpace' && shape !== 'polygon') {
                        const extra = readExtraJsonRecord(el.extra_json);
                        if (VULCAN_UI_PARTY_ELEMENT_KEY in extra) {
                          const nextExtra = { ...extra };
                          delete nextExtra[VULCAN_UI_PARTY_ELEMENT_KEY];
                          updates.extra_json = nextExtra;
                        }
                      }
                      if (shape === 'sloped-polygon') {
                        updates.pitch = ('pitch' in el ? el.pitch : undefined) || 30;
                      }
                      if (shape === 'line' && BUILDING_FABRIC_LINE_PITCH_TYPES.has(el.type as ElementType)) {
                        updates.pitch = 90;
                        wallShared.setPitch(90);
                      }
                      if (el.type === 'BuildingElementOpaque') {
                        if (shape !== 'sloped-polygon') {
                          updates.is_unheated_pitched_roof = false;
                          buildingElementOpaqueFormState.setIsUnheatedPitchedRoof(false);
                        }
                        if (shape !== 'line') {
                          updates.is_external_door = false;
                          buildingElementOpaqueFormState.setIsExternalDoor(false);
                        }
                      }
                      updateElement(el.id, updates);
                      };
                      // A polygon made a line keeps only its longest edge: done, with Undo, not asked first.
                      if (shape === 'line' && getElementShape(el) === 'polygon') {
                        changeWithUndo(geometryStore, 'Changed to a line: it keeps the longest edge.', convert);
                      } else {
                        convert();
                      }
                    }}
                    options={(() => {
                      if (isServiceLineElementType(elementType)) {
                        return [
                          { value: 'tb-plan-line', label: 'Plan' },
                          { value: 'tb-vertical-line', label: 'Vertical' },
                          { value: 'tb-slope-line', label: 'Slope' },
                        ];
                      }
                      const shapes: Array<'point' | 'line' | 'polygon' | 'sloped-polygon'> = ['point', 'line', 'polygon', 'sloped-polygon'];
                      return shapes
                        .filter(shape => isTypeShapeCompatible(elementType, shape))
                        .map(shape => ({
                          value: shape,
                          label: shape === 'point' ? 'Point' : shape === 'line' ? 'Line' : shape === 'polygon' ? 'Polygon' : 'Slope'
                        }));
                    })()}
                    size="md"
                    variant="ghost"
                    quiet
                    aria-label="Shape"
                  />
                </div>
              )}
            </div>
            )}
            {elementTypeExclusion && !selectedIsDormerAnchor ? (
              <div className="field-source-note">{elementTypeExclusion}</div>
            ) : null}

            {/* Delete preset confirmation modal */}
            <DeleteConfirmModal
              isOpen={!!presetToDelete}
              onClose={() => setPresetToDelete(null)}
              onConfirm={confirmDeletePreset}
              title="Delete preset"
              message="Are you sure you want to delete this preset?"
              itemName={elementPresetOptions.find(o => o.value === presetToDelete)?.label || presetToDelete || ''}
              itemType="file"
              itemTypeLabel="Preset"
              actionButtonText="Delete"
            />

            {/* Private-host source assignment, when one is registered. */}
            {(selection.type === 'element' || selection.type === 'global') && sourceAssignment && (
              <div className="element-editor-status-row">
                <div className="element-editor-status-chip">
                  <span className="element-editor-status-chip__label">{sourceAssignment.label}:</span>
                  <span>{sourceAssignment.sourceName}</span>
                  <Tooltip tier="hint">
                    <button
                      type="button"
                      onClick={handleSourceUnassign}
                      aria-label="Remove source assignment"
                      className="element-editor-status-chip__dismiss"
                    >
                      ×
                    </button>
                  </Tooltip>
                </div>
              </div>
            )}
            {/* Private-host comparison basis, when one is registered. */}
            {(selection.type === 'element' || selection.type === 'global') && !sourceAssignment && comparisonDerivedBadge && (
              <div className="element-editor-status-row">
                <div className="element-editor-status-chip">
                  <span className="element-editor-status-chip__label">{sourceComparisonPort.label}:</span>
                  <span>{comparisonDerivedBadge.label}</span>
                </div>
              </div>
            )}

          </div>
        )}

        <div className="element-form">
          {(selection.type === 'element' || selection.type === 'global') && (
            <SelectedElementValidationRows
              activeFilename={activeFilename}
              fieldRoot={editorRoot}
              badgeSlot={issueBadgeSlot}
              onFocusField={goToField}
              sourceComparisonPort={sourceComparisonPort}
              selectionId={selection.id}
              nameIssue={getFieldValidationIssue('name', elementName)}
            />
          )}
          {selection.type === 'zone' ? (
            // Zone creation/edit form
            <div className="form-section">
              <h3 className="form-section-title">Zone details</h3>
              {(() => {
                const zoneValidation = selectedZoneValidation;
                // The simplified thermal bridging note points at a field this panel does not show (existing
                // buildings, or a target with no total): it stays in Build Error, not here with nothing to act on.
                const zoneShowsSimplifiedTb = !constructionBands && (targetAcceptsThermalBridgingTotal || simplifiedThermalBridging);
                const zoneWarnings = (zoneValidation?.warnings ?? []).filter((warning) => zoneShowsSimplifiedTb || warning.fieldKey !== 'simplifiedThermalBridging');
                const hasAnyPills = (zoneValidation?.hasIssues || zoneWarnings.length > 0 || zoneComparisonInfoPillItems.length > 0);
                if (!hasAnyPills) return null;
                const zoneIssues = zoneValidation?.hasIssues ? zoneValidation.issues : [];
                const focus = (fieldKey?: string) => (fieldKey ? () => goToField(fieldKey) : undefined);
                return (
                  <>
                    <FieldIssueMessages
                      key={selection.id}
                      root={editorRoot}
                      badgeSlot={issueBadgeSlot}
                      onFocusField={goToField}
                      issues={[
                        ...zoneIssues.map((issue): FieldIssue => ({ message: issue.message, fieldKey: issue.fieldKey, variant: 'error' })),
                        ...zoneWarnings.map((warning): FieldIssue => ({ message: warning.message, fieldKey: warning.fieldKey, variant: 'warning' })),
                      ]}
                    />
                    {zoneComparisonInfoPillItems.length > 0 && (
                      <div className="element-editor-pill-row element-editor-pill-row--zone">
                        {zoneComparisonInfoPillItems.map((info) => (
                          <ValidationPill key={`comparison-zone-${info.fieldKey}-${info.message}`} message={info.message} variant="info" onClick={focus(info.fieldKey)} />
                        ))}
                      </div>
                    )}
                  </>
                );
              })()}
              <div className="element-form-grid">
                {showFhsAreaSplit ? (
                  (() => {
                    const zone = selection?.type === 'zone' ? getZoneById(selection.id) : undefined;
                    const caption = { fontSize: 10, color: 'var(--text-secondary)', marginBottom: 2 } as const;
                    const area = (value: number | undefined) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? formatSourceValue(value) : null);
                    return (
                  <>
                <div className="element-label"><FieldHelpWords presentation={resolveElementFieldPresentation('Treated floor split', 'Zone', '_vulcan_ui_treated_floor_split')} words="Treated floor split" /></div>
                <div className="element-input element-editor-full-row">
                  <div className="element-editor-stack">
                    <div data-message-row style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10, alignItems: 'end' }}>
                      {/* A zone row on the floor area lands here (`useGoToLanding`). */}
                      <div ref={registerBaseFieldRefs(['floorArea', 'floor_area'])}>
                        <div style={caption}>
                          <FieldLabelRow label="Treated floor" labelExtra={zone?._floorAreaUserOverride && zone._areaSource !== LABEL_AREA_SOURCE ? (
                            <DerivedSource
                              derived={zone._derivedFloorArea}
                              current={zone.floorArea}
                              info={undefined}
                              useLabel={ZONE_SOURCES.floorArea.useLabel}
                              unit={ZONE_SOURCES.floorArea.unit}
                              fieldLabel="Treated floor"
                              onUse={(value) => updateZone(zone.id, ZONE_SOURCES.floorArea.patch(value))}
                            />
                          ) : undefined} />
                        </div>
                        <Readout label="Treated floor" value={zone?.floorArea ? area(zone.floorArea) : null} unit="m²" />
                      </div>
                      <div ref={registerBaseFieldRefs(['livingroom_area', 'restofdwelling_area'])}>
                        <div style={caption}>
                          <FieldLabelRow label="Living room" labelExtra={livingRoomAreaFromLabels ? <SourceNote>from the space labels</SourceNote> : undefined} />
                        </div>
                        {livingRoomAreaFromLabels || !zone
                          ? <Readout label="Living room area" value={area(zone?.livingroom_area)} unit="m²" />
                          : <ZoneLivingRoomAreaInput zoneId={zone.id} />}
                      </div>
                      <div>
                        <div style={caption}>Rest of dwelling</div>
                        <Readout label="Rest of dwelling area" value={area(zone?.restofdwelling_area)} unit="m²" />
                      </div>
                    </div>
                    {onOpenSpaceLabeller && isExistingZoneSelection() ? (
                      <div className="element-editor-inline-actions">
                        <button
                          type="button"
                          className="btn editor-action-btn editor-action-btn--secondary"
                          onClick={() => onOpenSpaceLabeller(selection.id)}
                        >
                          Open Space Labeller
                        </button>
                        {zoneUnlabeledSpaceFootprintCount > 0 ? (
                          <ValidationPill
                            variant="error"
                            message={
                              zoneUnlabeledSpaceFootprintCount === 1
                                ? '1 space is not yet labelled'
                                : `${zoneUnlabeledSpaceFootprintCount} spaces are not yet labelled`
                            }
                            onClick={() => onOpenSpaceLabeller(selection.id)}
                          />
                        ) : null}
                      </div>
                    ) : null}
                    {treatedAreaMismatchRow}
                    {(() => {
                      const splitIssueMsgs = (selectedZoneValidation?.issues || [])
                        // The living room area's messages show under its own row (FieldIssueMessages).
                        .filter((issue) => issue.fieldKey === 'floorArea')
                        .map((issue) => issue.message)
                        .filter((m): m is string => !!m);
                      if (splitIssueMsgs.length === 0) return null;
                      return (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {splitIssueMsgs.map((msg) => (
                            <div key={msg} style={{ fontSize: 11, color: 'var(--error-text, var(--error-text))' }}>{msg}</div>
                          ))}
                        </div>
                      );
                    })()}
                  </div>
                </div>
                  </>
                    );
                  })()
                ) : (
                  <>
                {(() => {
                    // Calculate the geometry-derived floor area for reset-to-default support
                    const allElements = Object.values(elementsById) as import('../geometry/types').Element[];
                    const derived = selection?.type === 'zone'
                      ? calculateDerivedFloorArea(selection.id, allElements)
                      : { floorArea: 0, areaSource: undefined, contributingElements: [] };
                    const zone = selection?.type === 'zone' ? getZoneById(selection.id) : undefined;
                    // The first zone's space labels give its area in place of its floors.
                    const labelled = zone?._areaSource === LABEL_AREA_SOURCE;
                    const derivedValue = labelled ? zone?._derivedFloorArea ?? 0 : derived.floorArea;
                    const currentValue = Number(zoneFloorArea) || 0;
                    // Yours when authored (the zone's marker), even if it equals the derived value, or when it differs.
                    const authoredFloorArea = zone?._floorAreaUserOverride === true;
                    const isCustom = derivedValue > 0 && (authoredFloorArea || Math.abs(currentValue - derivedValue) > 0.005);
                    const useDrawnFloorArea = () => {
                      zoneFloorAreaInput.setValue(derivedValue);
                      setZoneFieldsTouched((prev) => (
                        prev.floorArea ? { ...prev, floorArea: false } : prev
                      ));
                      if (selection?.type === 'zone') {
                        updateZone(selection.id, ZONE_SOURCES.floorArea.patch(derivedValue));
                      }
                    };

                    return (
                      <>
                <div className="element-label">
                  {renderFieldLabelWithComparisonIndicator(
                    fieldId('floor_area'),
                    'Floor area (m²):',
                    'Zone',
                    zoneComparisonFieldIndicators.floorArea,
                    'floorArea',
                    <DerivedSource
                      derived={derivedValue > 0 ? derivedValue : null}
                      current={currentValue}
                      overridden={isCustom}
                      info={<SourceNote>{labelled ? 'from the space labels' : 'from the floors drawn'}</SourceNote>}
                      useLabel={labelled ? USE_SPACE_LABELS : ZONE_SOURCES.floorArea.useLabel}
                      unit={ZONE_SOURCES.floorArea.unit}
                      fieldLabel="Floor area"
                      onUse={useDrawnFloorArea}
                    />,
                  )}
                </div>
                <div className="element-input" ref={registerBaseFieldRefs(['floorArea', 'floor_area'])}>
                        <div
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 8,
                            width: '100%',
                            minWidth: 0,
                          }}
                        >
                          <div style={{ display: 'flex', gap: '4px', alignItems: 'flex-end', width: '100%', minWidth: 0 }}>
                            <div className={isCustom || derivedValue <= 0 ? '' : 'field-value--source'} style={{ flex: 1, minWidth: 0 }}>
                              <StandardInput
                                id={fieldId('floor_area')}
                                {...numericInputProps(zoneFloorAreaInput)}
                                unit={fieldUnit('floorArea', 'Zone')}
                                onChange={(e) => {
                                  zoneFloorAreaInput.handleInputChange(e);
                                  setZoneFieldsTouched((prev) => (
                                    prev.floorArea ? prev : { ...prev, floorArea: true }
                                  ));
                                }}
                                onBlur={(e) => {
                                  const parsed = readNumberText(e.currentTarget.value);
                                  zoneFloorAreaInput.handleBlur(e);
                                  const nextFloorArea = readPositiveZoneNumber(parsed ?? '');
                                  if (nextFloorArea != null) {
                                    // A touched field is authored: the explicit flag pins the value even
                                    // when it equals the derived one. Untouched blurs (focus passing
                                    // through the prefilled value) stay flag-less and leave the store's
                                    // inference to no-op.
                                    commitExistingZoneDraft(
                                      zoneFieldsTouched.floorArea
                                        ? { floorArea: nextFloorArea, _floorAreaUserOverride: true }
                                        : { floorArea: nextFloorArea },
                                    );
                                  }
                                }}
                                variant="ghost"
                                size="md"
                                placeholder={derivedValue > 0 ? String(derivedValue) : '—'}
                              />
                            </div>
                          </div>
                        {derived.contributingElements.length > 0 ? (
                          <div
                            className="field-source-note"
                            style={{
                              lineHeight: 1.45,
                              width: '100%',
                              minWidth: 0,
                              display: 'flex',
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 8,
                            }}
                          >
                            <ul
                              style={{
                                listStyle: 'none',
                                margin: 0,
                                padding: '0 0 2px',
                                display: 'flex',
                                flexWrap: 'nowrap',
                                gap: 8,
                                flex: 1,
                                minWidth: 0,
                                overflowX: 'auto',
                                WebkitOverflowScrolling: 'touch',
                              }}
                            >
                              {derived.contributingElements.map((c) => (
                                <li key={c.elementId} style={{ flex: '0 0 auto', display: 'flex' }}>
                                <Tooltip tier="hint" text="Open this element in the editor">
                                <LitButton
                                  className="btn btn-ghost btn-sm"
                                  lightIds={[c.elementId]}
                                  onClick={() => setSelection({ type: 'element', id: c.elementId })}
                                  style={{
                                    flex: '0 0 auto',
                                    padding: '6px 10px',
                                    minHeight: 0,
                                    borderRadius: 999,
                                    fontSize: 12,
                                    lineHeight: 1.35,
                                    border: '1px solid color-mix(in srgb, var(--color-text-muted, var(--text-muted)) 35%, transparent)',
                                    background: 'color-mix(in srgb, var(--color-surface-elevated, var(--semantic-on-color)) 88%, transparent)',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  <span style={{ fontWeight: 600 }}>{c.elementName}</span>
                                  <span style={{ opacity: 0.85, marginLeft: 6 }}>{c.areaM2} m²</span>
                                </LitButton>
                                </Tooltip>
                                </li>
                              ))}
                            </ul>
                          </div>
                        ) : derivedValue <= 0 ? (
                          <div className="field-source-note" style={{ width: '100%' }}>
                            Draw a floor to give the treated floor area.
                          </div>
                        ) : null}
                        {treatedAreaMismatchRow}
                        </div>
                        <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('floorArea', zoneFloorArea)} issue={getFieldValidationIssue('floorArea', zoneFloorArea) || undefined} />
                </div>
                      </>
                    );
                  })()}
                  </>
                )}
                {showFhsPrimaryZoneNote ? (
                  <>
                    <div className="element-label">
                      <FieldHelpWords presentation={resolveElementFieldPresentation('Treated floor split', 'Zone', '_vulcan_ui_treated_floor_split')} words="Treated floor split" />
                    </div>
                    <div className="element-input">
                      {/* The others count wholly as rest of dwelling (no living area) when the zones are joined for the run. */}
                      <div className="field-source-note">
                        Set on the first zone only.
                      </div>
                    </div>
                  </>
                ) : null}
                {/* An existing building's converter builds its own storeys and reads only the zone's
                    areas (`hemie.rs`), so a saved zone shows no height or volume there. */}
                {!(constructionBands && isExistingZoneSelection()) && <>
                {(() => {
                    const zoneH = selection?.type === 'zone' ? getZoneById(selection.id) : undefined;
                    const derivedH = (zoneH && ZONE_SOURCES.height.derive(zoneH)) || 0;
                    const currentH = Number(zoneHeight) || 0;
                    const authoredHeight = zoneH?._heightUserOverride === true;
                    const isCustomH = derivedH > 0 && (authoredHeight || Math.abs(currentH - derivedH) > 0.005);
                    const useDrawnHeight = () => {
                      zoneHeightInput.setValue(derivedH);
                      setZoneFieldsTouched((prev) => (
                        prev.height ? { ...prev, height: false } : prev
                      ));
                      if (selection?.type === 'zone') {
                        updateZone(selection.id, ZONE_SOURCES.height.patch(derivedH));
                      }
                    };

                    return (
                      <>
                <div className="element-label">
                  {renderFieldLabel(
                    fieldId('zone_height'),
                    'Mean height (m):',
                    'Zone',
                    'height',
                    <DerivedSource
                      derived={derivedH > 0 ? derivedH : null}
                      current={currentH}
                      overridden={isCustomH}
                      info={<SourceNote>from the drawing</SourceNote>}
                      useLabel={ZONE_SOURCES.height.useLabel}
                      unit={ZONE_SOURCES.height.unit}
                      fieldLabel="Mean height"
                      onUse={useDrawnHeight}
                    />,
                  )}
                </div>
                <div className="element-input" ref={registerBaseFieldRefs('height')}>
                        <div style={{ display: 'flex', gap: '4px', alignItems: 'flex-end', width: '100%' }}>
                          <div className={isCustomH || derivedH <= 0 ? '' : 'field-value--source'} style={{ flex: 1, minWidth: 0 }}>
                            <StandardInput
                              id={fieldId('zone_height')}
                              {...numericInputProps(zoneHeightInput)}
                              unit={fieldUnit('height', 'Zone')}
                              onChange={(e) => {
                                zoneHeightInput.handleInputChange(e);
                                setZoneFieldsTouched((prev) => (
                                  prev.height ? prev : { ...prev, height: true }
                                ));
                              }}
                              onBlur={(e) => {
                                const parsed = readNumberText(e.currentTarget.value);
                                zoneHeightInput.handleBlur(e);
                                const nextHeight = readPositiveZoneNumber(parsed ?? '');
                                if (nextHeight != null) {
                                  // Touched = authored (see the floorArea twin above).
                                  commitExistingZoneDraft(
                                    zoneFieldsTouched.height
                                      ? { height: nextHeight, _heightUserOverride: true }
                                      : { height: nextHeight },
                                  );
                                }
                              }}
                              required
                              variant="ghost"
                              size="md"
                              placeholder={derivedH > 0 ? String(derivedH) : '—'}
                            />
                          </div>
                        </div>
                        <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('height', zoneHeight)} issue={getFieldValidationIssue('height', zoneHeight) || undefined} />
                </div>
                      </>
                    );
                  })()}
                <div className="element-label">
                  {renderFieldLabelWithComparisonIndicator(fieldId('volume'), 'Volume (m³):', 'Zone', zoneComparisonFieldIndicators.volume, 'volume', <SourceNote>from floor area × mean height</SourceNote>)}
                </div>
                <div className="element-input" ref={registerBaseFieldRef('volume')}>
                  {/* Set by floor area and height: to reach a volume, change the height. */}
                  <Readout value={zoneVolume && zoneVolume > 0 ? formatToTwoDecimals(zoneVolume) : ''} unit={fieldUnit('volume', 'Zone')} id={fieldId('volume')} />
                </div>
                </>}
                {!constructionBands && (targetAcceptsThermalBridgingTotal || simplifiedThermalBridging) && <>
                <div className="element-label">
                  <FieldHelpWords presentation={resolveElementFieldPresentation('Simplified thermal bridging', 'Zone', 'simplified_thermal_bridging')} words="Simplified thermal bridging" />
                </div>
                <div className="element-input" ref={registerBaseFieldRef('simplifiedThermalBridging')}>
                  <YesNoControl
                    ariaLabel="Simplified thermal bridging"
                    value={simplifiedThermalBridging}
                    onChange={(checked) => {
                      setSimplifiedThermalBridging(checked);
                      if (isExistingZoneSelection()) {
                        updateZone(selection.id, { simplifiedThermalBridging: checked });
                      }
                    }}
                  />
                  <FieldValidationIndicator
                    hasIssue={!!selectedZoneValidation?.issues.find((issue) => issue.fieldKey === 'simplifiedThermalBridging')}
                    issue={selectedZoneValidation?.issues.find((issue) => issue.fieldKey === 'simplifiedThermalBridging')?.message}
                  />
                  <FieldValidationIndicator
                    hasIssue={!!selectedZoneValidation?.warnings.find((warning) => warning.fieldKey === 'simplifiedThermalBridging')}
                    issue={selectedZoneValidation?.warnings.find((warning) => warning.fieldKey === 'simplifiedThermalBridging')?.message}
                    variant="warning"
                  />
                </div>
                </>}
                {isExistingZoneSelection() && onOpenSpaceLabeller && !showFhsAreaSplit ? (
                  <div
                    className="element-editor-full-row element-editor-inline-actions"
                  >
                    <button
                      type="button"
                      className="btn editor-action-btn editor-action-btn--secondary"
                      onClick={() => onOpenSpaceLabeller(selection.id)}
                    >
                      Open Space Labeller
                    </button>
                    {zoneUnlabeledSpaceFootprintCount > 0 ? (
                      <ValidationPill
                        variant="error"
                        message={
                          zoneUnlabeledSpaceFootprintCount === 1
                            ? '1 space is not yet labelled'
                            : `${zoneUnlabeledSpaceFootprintCount} spaces are not yet labelled`
                        }
                        onClick={() => onOpenSpaceLabeller(selection.id)}
                      />
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          ) : selection.type === 'element' || selection.type === 'global' ? (
            <>
              <div className="form-section">
                <h3 className="form-section-title">Element details</h3>

                <div className="element-form-grid">
                  {/* Only a space heat system picks its zone; with one zone there is nothing to pick. */}
                  {elementType === 'System' && systemFormState.systemSubcategory === 'SpaceHeatSystem' && (
                    zones.length === 1 && elementZoneId === zones[0]!.id ? (
                    <>
                      <div className="element-label"><FieldLabelRow label="Zone" labelExtra={<SourceNote>the only zone</SourceNote>} /></div>
                      <div className="element-input" ref={registerBaseFieldRefs(['zoneId', 'zone_id'])}>
                        <Readout value={zones[0]!.name} label="Zone" />
                      </div>
                    </>
                    ) : (
                    <>
                      <div className="element-label">Zone</div>
                      <div className="element-input" ref={registerBaseFieldRefs(['zoneId', 'zone_id'])}>
                        <StandardDropdown
                          value={elementZoneId}
                          onChange={(value) => {
                            setElementZoneId(value);
                            if (isExistingElementSelection()) {
                              commitExistingElementDraft({ zoneId: value || undefined });
                            }
                          }}
                          options={zones.map(zone => ({ value: zone.id, label: zone.name }))}
                          placeholder="Choose"
                          variant="ghost"
                        />
                      </div>
                    </>
                    )
                  )}
                  {/* Render dynamic attribute fields based on element type */}
                  {renderAttributePanel()}
                  {renderElementElevationField()}
                </div>

                {hostElementFieldsPlain}

                {/* Advanced Fields Section - Outside grid for full width */}
                {selection.type === 'element' || selection.type === 'global' ? (
                  <div className="advanced-fields-full-width">
                    {selection.type === 'element' &&
                      !selectedIsDormerAnchor &&
                      elementType === 'BuildingElementAdjacentConditionedSpace' &&
                      selectedShape === 'polygon' && (
                      <div className="element-editor-stack element-editor-section-spacer">
                        {/* Whether it is a party floor first: its layers follow. */}
                        <div style={{ display: 'grid', gap: 4 }}>
                          <span className="element-label">
                            <FieldHelpWords presentation={resolveElementFieldPresentation('Party floor', elementType, VULCAN_UI_PARTY_ELEMENT_KEY)}
                              words={selectedElement ? getAdjacentPartyWallUiToggleLabel(selectedElement, elementsById) : 'Party floor'} />
                          </span>
                          <YesNoControl
                            ariaLabel={selectedElement
                              ? getAdjacentPartyWallUiToggleLabel(selectedElement, elementsById)
                              : 'Party floor'}
                            value={isVulcanUiPartyFloorElement(selectedElement)}
                            onChange={(nextChecked) => {
                              const prev = readExtraJsonRecord(selectedElement?.extra_json);
                              const next: Record<string, unknown> = { ...prev };
                              if (nextChecked) {
                                next[VULCAN_UI_PARTY_ELEMENT_KEY] = true;
                              } else {
                                delete next[VULCAN_UI_PARTY_ELEMENT_KEY];
                              }
                              // Fabric U/R/areal are halved by element type, not by this flag;
                              // the flag drives area (x2 internal surfaces) and junction codes.
                              // Recomputing here only restamped `appliedAt`.
                              // A party element's surface comes from pitch, so keep the one it showed.
                              const allElements = (Object.values(elementsById) as import('../geometry/types').Element[])
                                .filter((element) => element.zoneId === selectedElement?.zoneId);
                              commitExistingElementDraft(nextChecked && selectedElement
                                ? { extra_json: next, pitch: partyElementPitchKeepingSurface(selectedElement, allElements) }
                                : { extra_json: next });
                            }}
                          />
                        </div>
                        <div>
                          {selectedElementLayers()}
                        </div>
                      </div>
                    )}
                    {sharedRoofNote}
                    {elementType !== 'BuildingElementTransparent' && elementType !== 'BuildingElementPartyWall' && thermalMethodControl}
                    {selection.type === 'element' &&
                      !selectedIsDormerAnchor &&
                      thermalMethod === 'calculation' && (
                      <div className="element-editor-section-spacer">
                        {selectedElementLayers()}
                      </div>
                    )}
                    {selectedIsDormerAnchor ? (
                      // Its parts, as a bay's or conservatory's: each opens its fabric here, as the
                      // dormer keeps it when it is drawn again (`thermal_overrides`).
                      <div className="dormer-editor-thermal-stack">
                        <Labelled label="Parts" tip="parts" kind="Dormer">
                          <div className="part-editor__chips">
                            {DORMER_PARTS.flatMap((part) => (!dormerThermalRepresentatives[part.of] ? [] : [(
                              <button
                                key={part.key}
                                type="button"
                                className={`part-editor__chip${dormerPart === part.key ? ' is-marked' : ''}`}
                                aria-pressed={dormerPart === part.key}
                                onClick={() => setDormerPart((open) => (open === part.key ? null : part.key))}
                              >
                                {part.label}
                              </button>
                            )]))}
                          </div>
                        </Labelled>
                        {DORMER_PARTS.flatMap((part) => (part.key !== dormerPart ? [] : [renderDormerThermalAccordionSection(
                          part.description,
                          part.key,
                          dormerThermalRepresentatives[part.of],
                        )]))}
                      </div>
                    ) : hasAppliedPcdbSystemData || (elementType === 'System' && systemFormState.systemSubcategory === 'ZoneUnconditioned')
                      // A type the target excludes keeps only its one-line note: its inputs do nothing.
                      || excludedTypes[elementType] ? (
                      // An unconditioned zone's fields are its panel's own (UnconditionedZoneFields).
                      null
                    ) : (
                      <fieldset className="element-editor-fieldset" disabled={selectedIsCopy}>
                      <React.Suspense fallback={<LazyInlineFallback label="Opening advanced fields..." />}>
                        <AdvancedFieldsEditor
                          elementType={elementType}
                          subtype={getElementSubtype()}
                          constructionType={thermalConstructionType}
                          currentData={getCurrentElementData()}
                          onChange={handleElementFieldsChange}
                          arealHeatCapacityBands={arealHeatCapacityBands}
                          fabricDefaults={elementFabricDefaults}
                          targetBlocked={targetBlocked}
                          collapsible={false}
                          fieldIndicators={comparisonFieldIndicators}
                          renderEvidence={evidenceBridge.renderFieldIndicator}
                          focusFieldKey={goToHere?.fieldKey}
                          focusFieldVersion={goToHere?.seq}
                          flat={advancedFlat}
                          useFHSSchema={useFHSSchema}
                          inspectorContributions={inspectorContributions}
                          workspaceResourcePort={workspaceResourcePort}
                          className="advanced-fields-section"
                          thermalMethod={thermalMethod}
                          resistanceEntry={thermalEntry === 'r_value'}
                          hostFields={elementType !== 'BuildingElementTransparent' ? hostElementFieldsForMethod : undefined}
                          hostMoreFields={elementType !== 'BuildingElementTransparent' ? joinMore(joinMore(hostMoreFields, renderFormMore()), selectedLayersMore) : renderFormMore()}
                          omitFields={elementType === 'ThermalBridgeLinear' ? JUNCTION_TYPE_FIELDS
                            : elementType === 'OnSiteGeneration' && existingBuilding && hemDatabaseProducts ? PV_FORM_FIELDS
                            : thermalMethod && elementType === 'BuildingElementTransparent' ? WINDOW_THERMAL_FIELDS
                            : hemieWallLayers ? (outsideSurfaceHosted ? HEMIE_LAYERS_HOSTED_FIELDS : HEMIE_LAYERS_U_FIELDS)
                            : outsideSurfaceHosted ? HOSTED_OUTSIDE_SURFACE_FIELDS
                            : elementType === 'BuildingElementGround' && existingBuilding ? HEMIE_GROUND_FIELDS : undefined}
                        />
                      </React.Suspense>
                      </fieldset>
                    )}
                    {/* The values this target does not use, after the fields and outside More, with Clear. */}
                    <ElementKeptValues elements={keptElements} unusedKeys={inspectorContributions.unusedKeys} />
                    {/* The result last, after every input of a heat source, cylinder, space heating or emitter. */}
                    <HeatingSizingBlock element={selectedElement} elements={Object.values(elementsById)} />
                  </div>
                ) : null}
              </div>
            </>
          ) : null}
        </div>

        {/* Sticky Form Actions */}
        {(selection.type === 'zone' || selection.type === 'element' || selection.type === 'global') && (
          <div className="element-creator-sticky-footer">
            {selection.type === 'element' ? applyLine ?? layersLine : null}
            <div
              className={`form-actions ${
                selection.type !== 'zone'
                  ? 'element-editor-actions-row element-editor-actions-row--three'
                  : 'element-editor-actions-row element-editor-actions-row--two'
              }`}
            >
              {selection.type === 'zone' ? (
                <>
                  <div className="element-editor-footer-group">
                    <button type="button" onClick={selection.isPlaceholder ? handleAddZone : () => setSelection(null)} className="btn btn-standard btn-yellow editor-action-btn editor-action-btn--primary">
                      {selection.isPlaceholder ? 'Add zone' : 'Done'}
                    </button>
                  </div>
                  <div className="element-editor-footer-group element-editor-footer-group--danger">
                    {selection.isPlaceholder ? (
                      <button type="button"
                        className="btn btn-standard btn-danger editor-action-btn editor-action-btn--danger"
                        onClick={() => { removePlaceholder(selection.id); }}
                      >
                        Discard
                      </button>
                    ) : (
                      <button type="button"
                        className="btn btn-standard btn-danger editor-action-btn editor-action-btn--danger"
                        onClick={handleZoneDelete}
                      >
                        Delete zone
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="element-editor-footer-group">
                    <button type="button" onClick={() => setSelection(null)} className="btn btn-standard btn-yellow editor-action-btn editor-action-btn--primary">
                      Done
                    </button>
                    <Tooltip tier="hint" text={duplicateRefusal}>
                    <button type="button"
                      className="btn editor-action-btn editor-action-btn--secondary"
                      onClick={() => {
                        if (duplicateRefusal !== null) return;
                        if (selectionRepresentsDormer) {
                          try {
                            handleDuplicateDormerBundle(selection.id);
                          } catch (error) {
                            console.error(error);
                            showNotice(shownErrorText(error, 'The dormer was not duplicated. Try again.'), { error: true });
                          }
                          return;
                        }
                        duplicateElement(selection.id);
                      }}
                      aria-disabled={duplicateRefusal !== null || undefined}
                    >
                      Duplicate
                    </button>
                    </Tooltip>
                  </div>
                  <div className="element-editor-footer-group element-editor-footer-group--danger">
                    {onElementLeaveOut ? (
                      <Tooltip tier="hint" text="Leave this plot out of the model's shading">
                        <button
                          type="button"
                          className="btn btn-standard btn-ghost editor-action-btn editor-action-btn--secondary"
                          onClick={onElementLeaveOut}
                        >
                          Leave out
                        </button>
                      </Tooltip>
                    ) : (
                      <LitButton
                        className="btn btn-standard btn-danger editor-action-btn editor-action-btn--danger"
                        lightIds={deleteLightIds}
                        onClick={handleElementDelete}
                      >
                        Delete
                      </LitButton>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      {/* pendingSystemAction lives in elementForms/system.tsx's module state now
          (slice-5 brief item 8) — this modal stays orchestrator-tail-rendered
          rather than moving into System's renderPanel, because renderPanel
          only mounts while elementType === 'System'; moving the modal inside
          would make it vanish (unmount mid-confirm) the instant selection
          changes away, which this tail placement (mounted unconditionally in
          `body`) does not do. System's reset() now clears pendingSystemAction
          on every selection change (INTENTIONAL BEHAVIOUR FIX, decision (g)
          — legacy resetFormFields never did), so isOpen below already goes
          false on selection change; that fix is orthogonal to this modal's
          placement. See system.tsx's module header for the full writeup. */}
      <DeleteConfirmModal
        isOpen={!!systemFormState.pendingSystemAction}
        onClose={() => systemFormState.setPendingSystemAction(null)}
        onConfirm={systemFormState.confirmSystemSourceSwitch}
        title={
          systemFormState.pendingSystemAction?.kind === 'source'
            ? (systemFormState.pendingSystemAction.target === 'pcdb' ? 'Switch to PCDB?' : 'Switch to sample?')
            : systemFormState.pendingSystemAction?.kind === 'type'
              ? systemFormState.pendingSystemAction.question
            : systemFormState.pendingSystemAction?.kind === 'subcategory'
              ? 'Change system category?'
              : systemFormState.pendingSystemAction?.value?.trim()
                ? 'Apply system preset?'
                : 'Clear system preset?'
        }
        message={
          systemFormState.pendingSystemAction?.kind === 'source'
            ? (
              systemFormState.pendingSystemAction.target === 'pcdb'
                ? 'This removes the preset and the settings added to it. Continue?'
                : 'This removes the chosen product and the settings added to it. Vulcan then loads the first preset. Continue?'
            )
            : systemFormState.pendingSystemAction?.kind === 'type'
              ? 'This clears its other inputs. Continue?'
            : systemFormState.pendingSystemAction?.kind === 'subcategory'
              // A HEM Database products target has no presets: only the inputs go.
              ? hemDatabaseProducts ? 'This clears its inputs. Continue?' : 'This clears the preset and the settings added to it. Continue?'
              : systemFormState.pendingSystemAction?.value?.trim()
                ? `This replaces the current settings with the ${systemPresetLabel(systemFormState.systemPresetOptions, systemFormState.pendingSystemAction.value)} preset. Continue?`
                : 'This clears the preset and the settings added to it. Continue?'
        }
        itemType="element"
        itemTypeLabel="System"
        itemName={persistedElementName || undefined}
        actionButtonText="Continue"
        confirmVariant="primary"
        hideIrreversibleWarning
      />
      </div>
  );

  return useCard ? (
    <StandardCard title="Element creator">{body}</StandardCard>
  ) : body;
};
