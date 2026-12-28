// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { PanelTitleHelp } from '../Tooltip';
import { useElementTypeOptions, usePlacementChoices, usePlacementWait, useTargetChoicesRetry } from '../../lib/useUnsupportedChoices';
import React, { memo, useCallback, useEffect, useMemo } from 'react';
import type { DrawMode } from '../../hooks/useDrawingMode';
import type { Element, ElementType, Floor } from '../../geometry/types';
import type { ValidationResult } from '../../geometry/validation/types';
import { ELEMENT_TYPE_ORDER } from '../../lib/elementTypeMetadata';
import { useGeometrySchemaPort } from '../../../../geometry-editor-host/src/editorServicePorts';
import { elementTypeAvailability } from '../../lib/schemaCache';
import { useGeometryStore } from '../../stores/geometryStore';
import { useTargetRules } from '../../hooks/useTargetRules';
import { useFloorLabel } from '../../hooks/useFloorLabel';
import { CANVAS_CONSTANTS } from '../../lib/canvasConstants';
import { StandardDropdown } from '../StandardDropdown';
import { Tooltip } from '../Tooltip';
import { ElementTypePicker, type ElementTypePickerExtra } from '../ElementTypePicker';
import { FloorPickerDropdown } from './FloorPickerDropdown';
import { PresetChooser, type ChooserEntry } from '../PresetChooser';
import { isServiceLineDrawMode, isServiceLineElementType } from '../../lib/serviceLineDrawModes';
import {
  MVHR_DUCT_ROLES,
  MVHR_TERMINAL_ROLES,
  type MvhrDuctRole,
  type MvhrTerminalRole,
} from '../../lib/mvhrRoles';

function drawingTypeIncludes(types: readonly ElementType[], type: ElementType): boolean {
  return types.includes(type);
}

function getDefaultDrawModeForElementType(type: ElementType): DrawMode {
  if (isServiceLineElementType(type)) return 'tb-plan-line';
  if (type === 'BuildingElementGround' || type === 'ContextShading' || type === 'OnSiteGeneration') {
    return 'polygon';
  }
  if (drawingTypeIncludes(CANVAS_CONSTANTS.DRAWING_ELEMENT_TYPES.POINT, type)) return 'point';
  if (drawingTypeIncludes(CANVAS_CONSTANTS.DRAWING_ELEMENT_TYPES.LINE, type)) return 'line';
  if (drawingTypeIncludes(CANVAS_CONSTANTS.DRAWING_ELEMENT_TYPES.POLYGON, type)) return 'polygon';
  if (drawingTypeIncludes(CANVAS_CONSTANTS.DRAWING_ELEMENT_TYPES.SLOPED_POLYGON, type)) return 'sloped-polygon';
  return 'none';
}

function getDrawModeOptionsForElementType(type: ElementType): { value: string; label: string }[] {
  const options: { value: string; label: string }[] = [];
  if (drawingTypeIncludes(CANVAS_CONSTANTS.DRAWING_ELEMENT_TYPES.ROOM, type)) {
    options.push({ value: 'room', label: 'Room [K]' });
    options.push({ value: 'orthogonal-room', label: '□ Orthogonal Room [Q]' });
  }
  if (drawingTypeIncludes(CANVAS_CONSTANTS.DRAWING_ELEMENT_TYPES.LINE, type)) {
    if (isServiceLineElementType(type)) {
      options.push({ value: 'tb-plan-line', label: '— Plan Line [L]' });
      options.push({ value: 'tb-vertical-line', label: '↕ Vertical Line [V]' });
      options.push({ value: 'tb-slope-line', label: '⟋ Slope Line [S]' });
    } else {
      options.push({ value: 'line', label: '— Line [L]' });
    }
  }
  if (drawingTypeIncludes(CANVAS_CONSTANTS.DRAWING_ELEMENT_TYPES.POLYGON, type)) {
    options.push({ value: 'polygon', label: '□ Polygon [P]' });
  }
  if (drawingTypeIncludes(CANVAS_CONSTANTS.DRAWING_ELEMENT_TYPES.SLOPED_POLYGON, type)) {
    options.push({ value: 'sloped-polygon', label: '▱ Slope [J]' });
  }
  if (type === 'BuildingElementOpaque') {
    options.push({ value: 'dormer', label: '⌂ Dormer' });
    // A roof part: one click inside a storey outline fits its roof.
    options.push({ value: 'roof', label: '⌂ Roof' });
    // A bay and a conservatory are ordinary walls, windows, floor and roof: every target takes them.
    options.push({ value: 'door', label: '▯ Door' });
    options.push({ value: 'bay', label: '⌓ Bay window' });
    options.push({ value: 'conservatory', label: '▤ Conservatory' });
  }
  if (drawingTypeIncludes(CANVAS_CONSTANTS.DRAWING_ELEMENT_TYPES.POINT, type)) {
    options.push({ value: 'point', label: '• Point [O]' });
  }
  return options;
}

/** The parts the type picker lists after External surface, each picking that type with its tool. */
const PART_TOOLS = [
  { key: 'roof', label: 'Roof', subtitle: 'Click inside a storey outline to fit it' },
  { key: 'door', label: 'Door', subtitle: 'Front or back door on an outside wall, a party wall or a wall to an unheated space' },
  { key: 'bay', label: 'Bay window', subtitle: 'Opening on a wall, then its projection' },
  { key: 'split-wall', label: 'Split wall', subtitle: 'Click a wall where it divides in two' },
  { key: 'conservatory', label: 'Conservatory', subtitle: 'Heated and open to the dwelling only' },
] as const satisfies readonly { key: DrawMode; label: string; subtitle: string }[];

/** Each Draw tool's label without its symbol and key: a message that names one has a fault case (`faultCases.test.ts`). */
export const DRAW_TOOL_LABELS: readonly string[] = [...new Set([
  ...ELEMENT_TYPE_ORDER.flatMap((type) => getDrawModeOptionsForElementType(type).map((option) => option.label.replace(/^[^A-Za-z]+/, '').replace(/ \[\w\]$/, ''))),
  ...PART_TOOLS.map((tool) => tool.label),
])];

export type CanvasViewMode = '2d' | '3d';

export interface DrawToolbarProps {
  drawMode: DrawMode;
  setDrawMode: (mode: DrawMode) => void;
  drawElementType: ElementType;
  setDrawElementType: (type: ElementType) => void;
  showOverlayPanel: boolean;
  setShowOverlayPanel: (show: boolean) => void;
  showShortcuts: boolean;
  setShowShortcuts: (show: boolean) => void;
  currentFloorZ: number;
  setCurrentFloorZ: (z: number) => void;
  floors: Floor[];
  elementsById: Record<string, Element>;
  ensureFloorForZ: (z: number) => string;
  removeFloor: (id: string) => void;
  copyStorey: (fromZ: number, toZ: number) => void;
  updateFloor: (id: string, updates: Partial<Floor>) => void;
  getElementValidation?: (element: Element) => ValidationResult;
  setDrawPoints: (points: Array<{ x: number; y: number }>) => void;
  setRoomWalls: (walls: Array<{ x: number; y: number }>) => void;
  setRoomWallElements: (ids: string[]) => void;
  setOrthogonalRoomStart: (point: { x: number; y: number } | null) => void;
  setOrthogonalRoomEnd: (point: { x: number; y: number } | null) => void;
  drawPreset: string;
  /** Why the picked preset could not be loaded. */
  drawPresetError?: string;
  setDrawPreset: (preset: string) => void;
  presetOptions: Array<{ value: string; label: string; source?: 'system' | 'user'; disabled?: boolean }>;
  /**
   * The dwelling's presets of the kind the tool draws, the one chosen (the first unless another is),
   * and Edit presets…: in place of the preset files (`presetOptions`), which only PV, plant and
   * ventilation still copy. Null where drawn elements take no preset.
   */
  dwellingPresets?: { entries: readonly ChooserEntry[]; currentId: string | null; onChoose: (id: string | null) => void; onEdit: () => void } | null;
  /** What the next window takes from the last one drawn ("Next window: …"), with Clear; null when nothing carries. */
  carry?: { label: string; summary: string; onClear: () => void } | null;
  drawMvhrDuctRole: MvhrDuctRole;
  setDrawMvhrDuctRole: (role: MvhrDuctRole) => void;
  drawMvhrTerminalRole: MvhrTerminalRole;
  setDrawMvhrTerminalRole: (role: MvhrTerminalRole) => void;
  viewMode: CanvasViewMode;
  setViewMode: (mode: CanvasViewMode) => void;
  onPrefetch3DView?: () => void;
  wrapperRef?: React.RefObject<HTMLDivElement | null>;
  style?: React.CSSProperties;
  dragHandle?: React.ReactNode;
  /** Shown above the draw toolbar (e.g. auto thermal bridge preview entry). */
  leadingAccessory?: React.ReactNode;
  renderLeadingAccessory?: () => React.ReactNode;
  /** When true, toolbar is not rendered (rare; floor picker stays available when Space Labeller is open). */
  hidden?: boolean;
}

export const DrawToolbar = memo<DrawToolbarProps>(function DrawToolbar({
  drawMode,
  setDrawMode,
  drawElementType,
  setDrawElementType,
  showOverlayPanel,
  setShowOverlayPanel,
  showShortcuts,
  setShowShortcuts,
  currentFloorZ,
  setCurrentFloorZ,
  floors,
  elementsById,
  ensureFloorForZ,
  removeFloor,
  copyStorey,
  updateFloor,
  getElementValidation,
  setDrawPoints,
  setRoomWalls,
  setRoomWallElements,
  setOrthogonalRoomStart,
  setOrthogonalRoomEnd,
  drawPreset,
  drawPresetError,
  setDrawPreset,
  presetOptions,
  dwellingPresets,
  carry,
  drawMvhrDuctRole,
  setDrawMvhrDuctRole,
  drawMvhrTerminalRole,
  setDrawMvhrTerminalRole,
  viewMode,
  setViewMode,
  onPrefetch3DView,
  wrapperRef,
  style,
  dragHandle,
  leadingAccessory,
  renderLeadingAccessory,
  hidden = false,
}) {
  const in3D = viewMode === '3d';
  const schemaPort = useGeometrySchemaPort();
  // Until the target's element type refusals are read, nothing is drawn and no other type is chosen (`placementWait`):
  // the current type may be one the target refuses. They need no product data, so they are read at once.
  const placementChoices = usePlacementChoices();
  const placementWait = usePlacementWait();
  const retryTargetChoices = useTargetChoicesRetry();
  const spaceLabelsById = useGeometryStore((s) => s.spaceLabelsById);
  // Until the target schema loads only the current type is listed; the host reports a failed load.
  const drawElementTypeOptions = useElementTypeOptions(drawElementType);
  const drawElementTypeExcluded = 'reason' in elementTypeAvailability(schemaPort, drawElementType, placementChoices);
  const { constructionBands: hemieBundles } = useTargetRules();
  const floorLabel = useFloorLabel();
  const drawModeOptions = useMemo(
    () => getDrawModeOptionsForElementType(drawElementType)
      .map((option) => (placementWait ? { ...option, disabled: true, title: placementWait.reason } : option)),
    [drawElementType, placementWait],
  );

  const resetDraftForMode = useCallback((mode: DrawMode) => {
    setShowShortcuts(false);
    setDrawPoints([]);
    if (mode === 'room') {
      setRoomWalls([]);
      setRoomWallElements([]);
    } else if (mode === 'orthogonal-room') {
      setOrthogonalRoomStart(null);
      setOrthogonalRoomEnd(null);
    } else {
      setRoomWalls([]);
      setRoomWallElements([]);
      setOrthogonalRoomStart(null);
      setOrthogonalRoomEnd(null);
    }
  }, [
    setDrawPoints,
    setOrthogonalRoomEnd,
    setOrthogonalRoomStart,
    setRoomWallElements,
    setRoomWalls,
    setShowShortcuts,
  ]);

  const handleDrawModeChange = useCallback((value: string) => {
    const nextMode = value === '' ? 'none' : (value as DrawMode);
    setDrawMode(nextMode);
    resetDraftForMode(nextMode);
  }, [resetDraftForMode, setDrawMode]);

  // A bay and a conservatory are parts, not element types: the type picker lists them after
  // External surface and picks that type with the part's tool.
  const partOptions = useMemo((): ElementTypePickerExtra[] => {
    const pick = (mode: DrawMode) => () => {
      setDrawElementType('BuildingElementOpaque');
      setDrawMode(in3D ? 'none' : mode);
      resetDraftForMode(in3D ? 'none' : mode);
    };
    return PART_TOOLS.map((tool) => ({ ...tool, after: 'BuildingElementOpaque', selected: drawMode === tool.key, onSelect: pick(tool.key) }));
  }, [drawMode, in3D, resetDraftForMode, setDrawElementType, setDrawMode]);
  const partLabel = partOptions.find((option) => option.selected)?.label;

  const handleDrawElementTypeChange = useCallback((value: string) => {
    const nextType = value as ElementType;
    const nextMode = getDefaultDrawModeForElementType(nextType);
    setDrawElementType(nextType);
    setDrawMode(in3D ? 'none' : nextMode);
    resetDraftForMode(in3D ? 'none' : nextMode);
  }, [in3D, resetDraftForMode, setDrawElementType, setDrawMode]);

  const waiting = !!placementWait;
  // A type the target refuses gives way to walls; while the element type refusals are unknown, nothing is drawn.
  useEffect(() => {
    const nextMode = waiting ? (drawMode === 'none' ? null : 'none')
      : drawElementTypeExcluded ? getDefaultDrawModeForElementType('BuildingElementOpaque') : null;
    if (nextMode === null) return;
    if (!waiting) setDrawElementType('BuildingElementOpaque');
    setDrawMode(nextMode);
    resetDraftForMode(nextMode);
  }, [waiting, drawMode, drawElementTypeExcluded, resetDraftForMode, setDrawElementType, setDrawMode]);

  useEffect(() => {
    if (!isServiceLineElementType(drawElementType)) {
      if (isServiceLineDrawMode(drawMode)) {
        if (drawingTypeIncludes(CANVAS_CONSTANTS.DRAWING_ELEMENT_TYPES.LINE, drawElementType)) {
          setDrawMode('line');
        } else if (drawingTypeIncludes(CANVAS_CONSTANTS.DRAWING_ELEMENT_TYPES.POINT, drawElementType)) {
          setDrawMode('point');
        } else if (drawingTypeIncludes(CANVAS_CONSTANTS.DRAWING_ELEMENT_TYPES.POLYGON, drawElementType)) {
          setDrawMode('polygon');
        } else {
          setDrawMode('none');
        }
      }
    }
  }, [drawElementType, drawMode, setDrawMode]);

  if (hidden) {
    return null;
  }
  const leadingAccessoryNode = renderLeadingAccessory?.() ?? leadingAccessory;

  return (
    <div
      ref={wrapperRef}
      className="overlay-drawtoolbar-wrap"
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 8,
        ...style,
      }}
    >
      {leadingAccessoryNode}
      <div className="glass-panel overlay-drawtoolbar">
        <div className="view-mode-segment" role="group" aria-label="Canvas view mode">
          <button
            type="button"
            className={viewMode === '2d' ? 'active' : ''}
            onClick={() => setViewMode('2d')}
          >
            2D
          </button>
          <button
            type="button"
            className={viewMode === '3d' ? 'active' : ''}
            onPointerEnter={onPrefetch3DView}
            onFocus={onPrefetch3DView}
            onMouseDown={onPrefetch3DView}
            onClick={() => {
              onPrefetch3DView?.();
              setViewMode('3d');
            }}
          >
            3D
          </button>
        </div>

        <h2 className="controls-label"><PanelTitleHelp id="draw" title="Draw" /></h2>

        {/* Element type selector for draw mode */}
        <ElementTypePicker
          value={drawElementType}
          onChange={handleDrawElementTypeChange}
          options={drawElementTypeOptions}
          waiting={placementWait}
          onOpen={retryTargetChoices}
          extraOptions={partOptions}
          valueLabel={partLabel}
          ariaLabel="Element type for new drawings"
          className="draw-element-type-picker"
        />

        {drawElementType === 'MechanicalVentilationDuctwork' && (
          <StandardDropdown
            value={drawMvhrDuctRole}
            onChange={(value) => setDrawMvhrDuctRole(value as MvhrDuctRole)}
            options={MVHR_DUCT_ROLES.map((role) => ({ value: role, label: role }))}
            size="sm"
            variant="ghost"
            className="mvhr-role-dropdown"
          />
        )}

        {drawElementType === 'MechanicalVentilationTerminal' && (
          <StandardDropdown
            value={drawMvhrTerminalRole}
            onChange={(value) => setDrawMvhrTerminalRole(value as MvhrTerminalRole)}
            options={MVHR_TERMINAL_ROLES.map((role) => ({ value: role, label: role }))}
            size="sm"
            variant="ghost"
            className="mvhr-role-dropdown"
          />
        )}

        {/* The dwelling's presets of the kind drawn (a door tool lists door presets); else the preset
            files a PV array, plant or ventilation unit copies, when there are any. */}
        {dwellingPresets ? (
          <span className="preset-dropdown draw-preset-chooser">
            <PresetChooser
              entries={dwellingPresets.entries}
              currentId={dwellingPresets.currentId}
              kindWord=""
              onChoose={dwellingPresets.onChoose}
              onEdit={dwellingPresets.onEdit}
              editLabel="Edit presets…"
              size="sm"
            />
          </span>
        ) : presetOptions.length > 0 && (
          <StandardDropdown
            value={drawPreset}
            onChange={(value: string) => setDrawPreset(value)}
            options={presetOptions}
            placeholder="Preset"
            error={drawPresetError}
            size="sm"
            variant="ghost"
            className="preset-dropdown"
          />
        )}

        <FloorPickerDropdown
          currentFloorZ={currentFloorZ}
          floors={floors}
          elementsById={elementsById}
          spaceLabelsById={spaceLabelsById}
          onSelectFloor={(z) => {
            ensureFloorForZ(z);
            setCurrentFloorZ(z);
          }}
          onAddFloor={(z) => {
            ensureFloorForZ(z);
            setCurrentFloorZ(z);
          }}
          onCopyFloor={copyStorey}
          onDeleteFloor={removeFloor}
          onUpdateFloor={(id, updates) => updateFloor(id, updates)}
          onEnsureFloorForZ={ensureFloorForZ}
          getElementValidation={getElementValidation}
          addDisabled={in3D}
          existingBuilding={hemieBundles}
          floorLabel={floorLabel}
        />
        <StandardDropdown
          // Only a mode this toolbar OFFERS may appear as its value. `drawMode` also
          // carries internal modes no element type's option list ever contains --
          // `space-label-polygon` (entered from the Space Labeller's "Draw a manual
          // room footprint", with this toolbar still mounted) and `none` -- and
          // StandardDropdown now renders an unmatched value as a literal
          // "<value> (not in list)" entry rather than silently showing the first
          // option. Honest for stored data; wrong here, where the unmatched value is
          // an internal token the user never chose. Showing the placeholder says the
          // true thing instead: no shape tool is active.
          value={drawModeOptions.some((option) => option.value === drawMode) ? drawMode : ''}
          onChange={handleDrawModeChange}
          options={drawModeOptions}
          placeholder="Shape"
          size="sm"
          variant="ghost"
          className="shape-dropdown"
        />
        <button type="button"
          className={`draw-button ${showOverlayPanel ? 'active' : ''}`}
          onClick={() => setShowOverlayPanel(!showOverlayPanel)}
          disabled={in3D}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M4 5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5z"
              fill="currentColor"
              opacity="0.9"
            />
            <path
              d="M8 9h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V9z"
              fill="currentColor"
              opacity="0.35"
            />
          </svg>
          <span>Overlay</span>
        </button>
        <Tooltip tier="hint" text="Show keyboard shortcuts guide">
          <button type="button"
            className={`draw-button guide-button ${showShortcuts ? 'active' : ''}`}
            onClick={() => {
              setDrawMode('none');
              setDrawPoints([]);
              setRoomWalls([]);
              setRoomWallElements([]);
              setOrthogonalRoomStart(null);
              setOrthogonalRoomEnd(null);
              setShowShortcuts(!showShortcuts);
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"
                fill="currentColor"
              />
            </svg>
            <span>Controls</span>
          </button>
        </Tooltip>
        {dragHandle}
      </div>
      {carry && (
        <div className="glass-panel overlay-drawtoolbar draw-carry-chip" data-draw-carry>
          <span className="draw-carry-chip__text">{carry.label}: {carry.summary}</span>
          <Tooltip tier="hint" text="The next one starts blank">
            <button type="button" className="draw-button" onClick={carry.onClear}>Clear</button>
          </Tooltip>
        </div>
      )}
    </div>
  );
});
