// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { StateCreator } from 'zustand';
import type { Element, Floor } from '../../../geometry/types';
import { deletionSet } from '../../../lib/deletionSet';
import { getElementCanvasFloorZValue } from '../../../lib/elementCanvasFloor';
import { keepFacingWhereHostLost } from '../../../lib/parentOrientation';
import {
  cascadeFloorStackChange,
  deriveZoneProperties,
  storeyCeilingHeight,
  storeyFloorZone,
  storeyUnderFloorAbove,
  storeyWallHeightPatches,
  heightlessStoreyWallPatches,
  withEffectiveStoreyHeights,
} from '../../../lib/zoneDerivation';
import {
  resolveGuideOverlayForFloor,
  resolveGuideOverlaySourceForFloor,
} from '../../../geometry/guideOverlayByFloor';
import type { GeometryState } from '../../geometryStore';
import { floorZoneUnavailable } from '../../../lib/converterFloorZone';
import { showNotice } from '../../../lib/undoToast';
import { applyWallStackCascade } from '../wallStackCascade';

const generateId = () => Math.random().toString(36).substr(2, 9);

export interface FloorSlice {
  floors: Floor[];
  floorIds: string[];
  currentFloorId: string | null;
  currentFloorZ: number;
  addFloor: (name: string, height: number, isRoofSpace?: boolean, zIndex?: number) => string;
  updateFloor: (id: string, updates: Partial<Floor>) => void;
  removeFloor: (id: string) => void;
  setCurrentFloor: (id: string) => void;
  setCurrentFloorZ: (z: number) => void;
  getCurrentFloor: () => Floor | null;
  ensureFloorForZ: (z: number) => string;
}

export type GeometryStoreSlice = StateCreator<GeometryState, [], [], FloorSlice>;

export const createFloorSlice: GeometryStoreSlice = (set, get) => ({
  floors: [],
  floorIds: [],
  currentFloorId: null,
  currentFloorZ: 0, // Internal ground floor; displayed as F1.
  addFloor: (name: string, height: number, isRoofSpace: boolean = false, zIndex?: number) => {
    const id = generateId();
    const actualZIndex = zIndex !== undefined ? zIndex : get().floors.length;

    set((state) => {
      const newFloor = { id, name, zIndex: actualZIndex, height, isRoofSpace };
      const allFloors = [...state.floors, newFloor];

      const maxZIndex = Math.max(...allFloors.map(f => f.zIndex));
      const updatedFloors = allFloors.map(floor => ({
        ...floor,
        isRoofSpace: floor.zIndex === maxZIndex && floor.zIndex > 0
      }));

      return {
        floors: updatedFloors,
        floorIds: [...state.floorIds, id],
        currentFloorId: state.currentFloorId || id
      };
    });

    return id;
  },
  updateFloor: (id: string, updates: Partial<Floor>) => {
    let anyFieldChanged = false;
    set((state) => {
      const prevFloor = state.floors.find((floor) => floor.id === id);
      if (!prevFloor) return state;

      const nextFloor = { ...prevFloor, ...updates };
      anyFieldChanged = (Object.keys(updates) as Array<keyof Floor>).some(
        (key) => nextFloor[key] !== prevFloor[key],
      );
      if (!anyFieldChanged) return state;

      const oldElements = Object.values(state.elementsById);
      const prevZones = get().floorsForZones(state.floors);
      const underFloor = storeyUnderFloorAbove(prevFloor.zIndex, oldElements);
      const nextFloors = state.floors.map((floor) =>
        floor.id === id ? nextFloor : floor,
      );

      // The cascade fires when the *effective* storey heights change, which happens for either:
      //   - a Floor.height edit (user override flow), or
      //   - a heightUserOverride flip (snap to walls vs decouple from walls).
      // Renames and isRoofSpace toggles do not affect effective heights, so they skip the cascade.
      const nextElementsById = { ...state.elementsById };
      const applyPatch = (elementId: string, patch: object) => {
        const el = nextElementsById[elementId];
        if (el) nextElementsById[elementId] = { ...el, ...patch, _v: (el._v ?? 0) + 1 } as typeof el;
      };
      // Zone heights use each zone's own walls, so a storey height edit can change a zone even
      // when the storey's effective height (over every zone) does not.
      const storeyHeightEdited = 'height' in updates || 'heightUserOverride' in updates || 'floorZone' in updates;
      // The walls standing at the storey's height follow its ceiling height and floor zone.
      const nextZones = get().floorsForZones(nextFloors);
      const ceilingAndZone = (floors: Floor[]) => {
        const ceiling = storeyCeilingHeight(prevFloor.zIndex, floors, oldElements);
        const zone = underFloor ? storeyFloorZone(prevFloor.zIndex, floors) : 0;
        return ceiling === undefined || zone === undefined ? undefined : { ceiling, zone };
      };
      const from = storeyHeightEdited ? ceilingAndZone(prevZones) : undefined;
      const to = storeyHeightEdited ? ceilingAndZone(nextZones) : undefined;
      // Under a floor the walls need the floor zone: before the host has the rules, refuse.
      if (storeyHeightEdited && (!from || !to)) {
        showNotice(floorZoneUnavailable(), { error: true });
        return {};
      }
      const wallPatches = from && to ? storeyWallHeightPatches(prevFloor.zIndex, from, to, oldElements) : [];
      // A ceiling height typed for the storey fills its walls that have none, once (with the floor
      // zone on those under a storey or a room in the roof).
      const fillPatches = 'height' in updates && nextFloor.heightUserOverride === true && to
        ? heightlessStoreyWallPatches(prevFloor.zIndex, nextFloor.height, oldElements, to.zone)
        : [];
      for (const { elementId, patch } of [...wallPatches, ...fillPatches]) applyPatch(elementId, patch);
      const elements = Object.values(nextElementsById);
      const oldEff = withEffectiveStoreyHeights(state.floors, oldElements);
      const newEff = withEffectiveStoreyHeights(nextFloors, elements);
      const effectiveChanged = oldEff.some((f, i) => f.height !== newEff[i]?.height);
      // A typed base, or one cleared back to the floor stack, moves the storey and those above it.
      const baseChanged = 'baseHeight' in updates || 'baseHeightUserOverride' in updates;
      const deriveZones = (els: typeof elements) => (storeyHeightEdited
        ? state.zones.map((zone) => ({ ...zone, ...deriveZoneProperties(zone, els, nextFloors) }))
        : state.zones);
      if (!effectiveChanged && !baseChanged) {
        return wallPatches.length + fillPatches.length > 0
          ? { floors: nextFloors, elementsById: nextElementsById, zones: deriveZones(elements) }
          : { floors: nextFloors, zones: deriveZones(elements) };
      }

      const patches = cascadeFloorStackChange(oldEff, newEff, elements);
      for (const { elementId, patch } of patches) {
        applyPatch(elementId, patch);
      }
      return { floors: nextFloors, elementsById: nextElementsById, zones: deriveZones(Object.values(nextElementsById)) };
    });
    // History captures both `floors` and `elementsById` in one snapshot, so a single
    // saveToHistory call gives atomic undo for the Floor.height edit + element cascade.
    // Deferred to the next tick so Zustand has applied the `set` above before we snapshot.
    if (anyFieldChanged) {
      setTimeout(() => {
        get().saveToHistory('updateFloor');
      }, 0);
    }
  },
  removeFloor: (id: string) => {
    // The floor's space labels go with it (a label on no floor names no room), and the room counts they gave.
    const removedZ = get().floors.find((floor) => floor.id === id)?.zIndex;
    set((state) => {
      const floorToRemove = state.floors.find((floor) => floor.id === id);
      if (!floorToRemove) return state;

      const remainingFloors = state.floors.filter((floor) => floor.id !== id);
      const maxRemainingZ = remainingFloors.length > 0 ? Math.max(...remainingFloors.map((floor) => floor.zIndex)) : undefined;
      const updatedFloors = remainingFloors.map((floor) => ({
        ...floor,
        isRoofSpace: maxRemainingZ !== undefined && floor.zIndex === maxRemainingZ && floor.zIndex > 0,
      }));
      // A user delete: a bay, conservatory or dormer goes whole, with what it hosts, on any floor.
      const { ids: deletedIds, updates } = deletionSet(state.elementsById, state.elementIds.filter((elementId) => {
        const element = state.elementsById[elementId];
        if (!element) return false;
        const elementFloorZ = getElementCanvasFloorZValue(element, state.floors);
        return elementFloorZ === floorToRemove.zIndex || element.floorId === floorToRemove.id;
      }));
      const removedElementIds = new Set(deletedIds);
      const removedElementNames = new Set(
        Array.from(removedElementIds)
          .map((elementId) => state.elementsById[elementId]?.name)
          .filter((name): name is string => typeof name === 'string' && name.trim().length > 0),
      );
      const remainingElementsById: Record<string, Element> = {};
      for (const [elementId, element] of Object.entries(state.elementsById)) {
        if (!removedElementIds.has(elementId)) remainingElementsById[elementId] = updates[elementId] ? { ...element, ...updates[elementId] } as Element : element;
      }
      const newElementIds = state.elementIds.filter((elementId) => !removedElementIds.has(elementId));

      for (const elementId of newElementIds) {
        const element = remainingElementsById[elementId];
        if (element && element.parent_element && removedElementNames.has(element.parent_element)) {
          remainingElementsById[elementId] = { ...element, parent_element: null };
        }
      }
      // What a removed element hosted keeps the facing it had, as its own.
      keepFacingWhereHostLost(state.elementsById, remainingElementsById, state.globalOrientationOffset, state);
      // The storey below keeps its ceiling height: its walls that were under the removed floor
      // lose the floor zone.
      if (!applyWallStackCascade(state.floors, state.elementsById, remainingElementsById, get().floorsForZones(state.floors), updatedFloors)) return state;

      const remainingSelectedElementIds = state.selectedElementIds.filter((elementId) => !removedElementIds.has(elementId));
      const selectionRemoved =
        (state.selection?.type === 'element' &&
          typeof state.selection.id === 'string' &&
          removedElementIds.has(state.selection.id)) ||
        (state.selection?.type !== 'zone' && remainingSelectedElementIds.length !== state.selectedElementIds.length);
      const affectedZoneIds = new Set(
        Array.from(removedElementIds)
          .map((elementId) => state.elementsById[elementId]?.zoneId)
          .filter((zoneId): zoneId is string => typeof zoneId === 'string' && zoneId.length > 0),
      );
      const remainingElements = Object.values(remainingElementsById);
      const updatedZones =
        affectedZoneIds.size > 0
          ? state.zones.map((zone) =>
              affectedZoneIds.has(zone.id) ? { ...zone, ...deriveZoneProperties(zone, remainingElements, updatedFloors) } : zone,
            )
          : state.zones;

      const activeFloorWasRemoved = state.currentFloorZ === floorToRemove.zIndex || state.currentFloorId === floorToRemove.id;
      const fallbackFloor =
        updatedFloors
          .filter((floor) => floor.zIndex < floorToRemove.zIndex)
          .sort((a, b) => b.zIndex - a.zIndex)[0] ??
        [...updatedFloors].sort((a, b) => a.zIndex - b.zIndex)[0] ??
        null;
      const nextCurrentFloorZ = activeFloorWasRemoved ? fallbackFloor?.zIndex ?? 0 : state.currentFloorZ;
      const nextCurrentFloorId =
        updatedFloors.find((floor) => floor.zIndex === nextCurrentFloorZ)?.id ??
        (activeFloorWasRemoved ? fallbackFloor?.id ?? null : state.currentFloorId === floorToRemove.id ? null : state.currentFloorId);

      return {
        floors: updatedFloors,
        floorIds: state.floorIds.filter((floorId) => floorId !== id),
        currentFloorId: nextCurrentFloorId,
        currentFloorZ: nextCurrentFloorZ,
        elementsById: remainingElementsById,
        elementIds: newElementIds,
        zones: updatedZones,
        selectedElementIds: remainingSelectedElementIds,
        selection: selectionRemoved ? null : state.selection,
        guideOverlay: resolveGuideOverlayForFloor(state.guideOverlayByFloor, nextCurrentFloorZ).value,
        guideOverlaySource: resolveGuideOverlaySourceForFloor(state.guideOverlaySourceByFloor, nextCurrentFloorZ).value,
      };
    });
    // A removal the floor zone refused (applyWallStackCascade says why) keeps the floor and its labels.
    if (get().floors.some((floor) => floor.id === id)) return;
    for (const labelId of get().spaceLabelIds) {
      if (removedZ !== undefined && get().spaceLabelsById[labelId]?.storey === removedZ) get().removeSpaceLabel(labelId);
    }
    setTimeout(() => {
      get().saveToHistory('removeFloor');
    }, 0);
  },
  setCurrentFloor: (id: string) => {
    const state = get();
    const floor = state.floors.find(f => f.id === id);
    const nextZ = floor?.zIndex ?? 0;
    set({
      currentFloorId: id,
      currentFloorZ: nextZ,
      guideOverlay: resolveGuideOverlayForFloor(state.guideOverlayByFloor, nextZ).value,
      guideOverlaySource: resolveGuideOverlaySourceForFloor(state.guideOverlaySourceByFloor, nextZ).value,
    });
  },
  setCurrentFloorZ: (z: number) => {
    const state = get();
    // The floor id follows the height (the picker, issue jumps and marquee move
    // by height); otherwise readers keyed on the id stay on the previous floor.
    const zIndex = Math.floor(z);
    const floor = state.floors.find((candidate) => candidate.zIndex === zIndex);
    set({
      ...(floor ? { currentFloorId: floor.id } : {}),
      currentFloorZ: z,
      guideOverlay: resolveGuideOverlayForFloor(state.guideOverlayByFloor, z).value,
      guideOverlaySource: resolveGuideOverlaySourceForFloor(state.guideOverlaySourceByFloor, z).value,
    });
  },
  getCurrentFloor: () => {
    const state = get();
    return state.floors.find(f => f.id === state.currentFloorId) || null;
  },
  ensureFloorForZ: (z: number) => {
    const state = get();
    const zIndex = Math.floor(z);

    const existingFloor = state.floors.find(f => f.zIndex === zIndex);
    if (existingFloor) {
      return existingFloor.id;
    }

    const floorName = String(zIndex);
    // Stored `height` starts at 0; the effective storey height is derived live from walls
    // (or inherited from the closest floor below with walls). The dropdown sets a real value
    // here only when the user explicitly types one in (via the override path).
    return get().addFloor(floorName, 0, false, zIndex);
  },
});
