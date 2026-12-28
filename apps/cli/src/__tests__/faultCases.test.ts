// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Fault cases: each builds a model in a fault state through the editor's store, converts it with the
 * real model WASM, and finds the fault's code on the element its message names, from the path
 * alone (`resolveIssueTarget` without the message). Then it applies the fix the message names, by the
 * editor's own code: the converter's `IssueFix` through the button every surface shows (`issueAction`), a
 * code's button through `issueAction`, or a tool as the case draws it; converts again, and
 * finds the code gone.
 *
 * The meta-test below fails when a fix has no case: each `IssueFix`, each code with a fix button
 * (`issueAction`), and each message that names a Draw tool by its label.
 */

import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { checkGeometryCsv } from '../check';
import { convertOpenedCsv, epcSchemaText } from '../convert';
import { EPC_TARGET_BUNDLE_ID, savedCsvRulesForProfile } from '../profiles';
import { loadModelWasm, modelWasmAvailable } from '../wasm';
import { DRAW_TOOL_LABELS } from '../../../../packages/geometry-editor/src/components/canvas/DrawToolbar';
import { validateElementCore } from '../../../../packages/geometry-editor/src/geometry/validation/validateElement';
import { unavailableGeometrySchemaPort, type GeometrySchemaPort } from '../../../../packages/geometry-editor-host/src/schemaPort';
import type { BuildingElementOpaque, Element } from '../../../../packages/geometry-editor/src/geometry/types';
import { proposeAutoThermalBridges } from '../../../../packages/geometry-editor/src/geometry/thermalBridge/autoThermalBridgePipeline';
import { createThermalBridgeLinearFromAutoProposal, enrichAutoThermalBridgeCandidates } from '../../../../packages/geometry-editor/src/geometry/thermalBridge/autoThermalBridgeCandidates';
import {
  bayWindowsAtPlacement, drawHemieBundle, getHemieBundle, getHemieBundleMembers, partRoofMembers, splitWallAt,
  type HemieBundleKind,
} from '../../../../packages/geometry-editor/src/lib/hemieBundles';
import { BUTTON_FIX_CODES, elementIssueActions, issueAction } from '../../../../packages/geometry-editor/src/lib/elementIssueActions';
import { resolveIssueTarget } from '../../../../packages/geometry-editor/src/lib/issueTarget';
import { shortFix } from '../../../../packages/geometry-editor/src/components/canvas/elementsZonesPanelModel';
import { giveFirstPreset } from '../../../../packages/geometry-editor/src/lib/modelPresets';
import { registerModelRules } from '../../../../packages/geometry-editor/src/lib/modelRules';
import { effectiveFloorsOf, elementsOf } from '../../../../packages/geometry-editor/src/lib/roofCutouts';
import { drawRoofPart, partRoofParameters, roofParameters, roofRefitOffered, roofToolTarget } from '../../../../packages/geometry-editor/src/lib/roofPart';
import { LOWER_PLANS, planStore, savedWithOneRoof } from '../../../../packages/geometry-editor/src/lib/__tests__/lowerPlans';
import { recordsOnlyBridgingPort } from '../../../../packages/geometry-editor/src/lib/__tests__/recordsOnlyBridgingPort';
import { asOlderWriter } from '../../../../packages/geometry-editor/src/lib/__tests__/olderWriter';
import { wallBelowIssue } from '../../../../packages/geometry-editor/src/lib/wallBelow';
import { restRoofOnWalls } from '../../../../packages/geometry-editor/src/lib/zoneDerivation';
import { fitWallEdgeToRoofs, wallShapeCommit, wallShapePatch } from '../../../../packages/geometry-editor/src/lib/wallShapePatch';
import { createGeometryStore } from '../../../../packages/geometry-editor/src/stores/geometryStore';
import { csvUValueMeaningMessage } from '../../../../packages/geometry-editor/src/geometry/io/csvSemanticMigration';
import { ISSUE_FIXES, type IssueFix } from '../../../../packages/geometry-editor/src/types/buildErrors';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const BUNGALOW = readFileSync(here('./fixtures/epc_existing_building.csv'), 'utf8').replace(/^(Metadata.*\n)/, `$1TargetBundleId,${EPC_TARGET_BUNDLE_ID}\n`);
const NEW_BUILD = readFileSync(here('./fixtures/epc_new_build.csv'), 'utf8');
/** A new build with a heat pump, a cylinder, one space heating and its radiators. */
const HEAT_PUMP = readFileSync(here('./fixtures/two_storey_box_bay.csv'), 'utf8');
const EPC_DEFAULTS = readFileSync(here('../../../../data/defaults/defaults_template_epc.json'), 'utf8');

type Store = ReturnType<typeof createGeometryStore>;
type Item = Readonly<{ code: string; path: string; row_path?: string; message: string; fix?: IssueFix }>;

/** A case's fault: the code, the element its message names, and the fix it names. */
type Fault = Readonly<{
  store: Store;
  code: string;
  /** The fault's own message, where other faults share its code. */
  message?: RegExp;
  /** The element (or one of the elements) its message names; '' the zone, null the whole model. */
  on: string | readonly string[] | null;
  /** A button's action (`issueAction`'s callback), a tool's drawing, or an editor fix. */
  fix?: (store: Store, item: Item) => void;
  /**
   * The target an editor fault's check reads, where it is not the editor's without a schema. A check fault with one is
   * the store's own model check on it (`modelChecks`), for a target the CLI's check has no schema for.
   */
  checks?: GeometrySchemaPort;
}>;
type Case = Readonly<{
  name: string;
  /** What the case applies: an `IssueFix`, a code's fix button, or a Draw tool by its label. */
  applies: readonly (`fix:${IssueFix}` | `button:${string}` | `tool:${string}`)[];
  /**
   * A converter fault (`code` found in the conversion), an editor one (`validateElement`'s issue or warning with this fix), or a
   * line the open of an older version's model gives (`message`), for a fix the open leaves to the user, or a critical
   * issue of the model's check as the CLI runs it (`checkGeometryCsv`, the editor's `openedModelChecks`: `message`, on
   * the element `on` names).
   */
  kind: 'converter' | 'editor' | 'open' | 'check';
  fault: () => Fault;
}>;

let wasm: Awaited<ReturnType<typeof loadModelWasm>>;
const open = (csv: string): Store => {
  const store = createGeometryStore();
  store.getState().loadFromCSV(csv);
  return store;
};
const all = (store: Store) => Object.values(store.getState().elementsById) as Element[];
const named = (store: Store, name: string) => {
  const found = all(store).filter((e) => e.name === name);
  if (found.length !== 1) throw new Error(`${found.length} elements named '${name}'`);
  return found[0]!;
};
/** The live check's errors and warnings: the converter's run on the model as the editor holds it. */
const converted = (store: Store): Item[] => {
  const response = convertOpenedCsv(wasm, store.getState().generateCSV(), 'epc', epcSchemaText, EPC_DEFAULTS);
  // A conversion that stops gives its errors only.
  if (!response.ok && !response.validation) throw new Error(response.error);
  return [...response.validation!.errors, ...(response.ok ? response.notices : [])] as unknown as Item[];
};
/** The names of a part's members: a part's fault lands on one of them, and its editor lists them all. */
const members = (store: Store, anchorId: string) => getHemieBundleMembers(all(store), getHemieBundle(store.getState().elementsById[anchorId]!)!.bundle_id).map((m) => m.name);
/** The element of a part with `role`. */
const member = (store: Store, anchorId: string, role: string) => {
  const bundleId = getHemieBundle(store.getState().elementsById[anchorId]!)!.bundle_id;
  return getHemieBundleMembers(all(store), bundleId).find((m) => getHemieBundle(m)!.role === role)!;
};
/** A bay or conservatory on the bungalow's south wall, away from its window. */
const withPart = (kind: Exclude<HemieBundleKind, 'roof'>) => {
  const store = open(BUNGALOW);
  const wall = named(store, 'Wall (S)') as BuildingElementOpaque;
  const done = drawHemieBundle(store.getState(), kind, wall, kind === 'bay'
    ? { centre: 2, openingWidth: 2.4, depth: 0.6, frontWidth: 1.2, ...bayWindowsAtPlacement('canted') }
    : { centre: 9.5, width: 2.5, depth: 2.5, conservatoryType: 'non-separated', wallHeight: 2.4, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5 }, undefined, true);
  if ('problem' in done) throw new Error(done.problem);
  return { store, anchorId: done.anchorId };
};
/** The part editor's Add roof (`HemieBundleEditor`): a roof part over the part. */
const addRoof = (store: Store, anchorId: string) => {
  const drawn = drawRoofPart(store.getState(), partRoofParameters(all(store), getHemieBundle(store.getState().elementsById[anchorId]!)!.bundle_id)!);
  if ('problem' in drawn) throw new Error(drawn.problem);
};
const editorFindings = (store: Store, element: Element, schemaPort: GeometrySchemaPort = unavailableGeometrySchemaPort) => (({ issues, warnings }) => [...issues, ...warnings])(validateElementCore(element, {
  schemaPort,
  elementsById: store.getState().elementsById,
  zones: store.getState().zones,
  floors: store.getState().floors,
  complianceSettings: store.getState().complianceSettings,
}));

/** The model's critical issues as `vulcan check` gives them for the model the store holds, saved to a file. */
const checked = async (store: Store) => {
  const path = join(mkdtempSync(join(tmpdir(), 'vulcan-fault-case-')), 'model.csv');
  writeFileSync(path, store.getState().generateCSV());
  return (await checkGeometryCsv(path, 'fhs')).criticalIssues;
};

/**
 * A two-storey house, 8 × 6 m, with a 5 × 3 m space open to the storey below in its south-west corner under a roof
 * drawn on F3: the F2 floor stops at it, and F2 walls are drawn along it ('Void S', 'Void W').
 */
const openSpaceHouse = (): Store => {
  const store = createGeometryStore();
  store.getState().addZone({ name: 'Zone 1', floorArea: 90, height: 2.5, volume: 1 } as never);
  const zoneId = store.getState().zones[0]!.id;
  const line = (name: string, [ax, ay]: number[], [bx, by]: number[], z: number) => ({
    name, zoneId, type: 'BuildingElementOpaque', pitch: 90, height: 2.5, base_height: z * 2.5, width: Math.hypot(bx! - ax!, by! - ay!),
    area: 2.5 * Math.hypot(bx! - ax!, by! - ay!), coordinates: [{ x: ax!, y: ay!, z }, { x: bx!, y: by!, z }],
  });
  const plan = (ring: number[][], z: number) => ring.map(([x, y]) => ({ x: x!, y: y!, z }));
  store.getState().addElements([
    line('House S', [0, 0], [8, 0], 0), line('House E', [8, 0], [8, 6], 0), line('House N', [8, 6], [0, 6], 0), line('House W', [0, 6], [0, 0], 0),
    line('Void S', [0, 0], [5, 0], 1), line('Up S', [5, 0], [8, 0], 1), line('Up E', [8, 0], [8, 6], 1),
    line('Up N', [8, 6], [0, 6], 1), line('Up W', [0, 6], [0, 3], 1), line('Void W', [0, 3], [0, 0], 1),
    { name: 'Floor', zoneId, type: 'BuildingElementGround', floor_type: 'Slab_no_edge_insulation', pitch: 180, area: 48, perimeter: 28, coordinates: plan([[0, 0], [8, 0], [8, 6], [0, 6]], 0) },
    { name: 'Up floor', zoneId, type: 'BuildingElementAdjacentConditionedSpace', area: 33, coordinates: plan([[5, 0], [8, 0], [8, 6], [0, 6], [0, 3], [5, 3]], 1) },
    { name: 'Roof', zoneId, type: 'BuildingElementOpaque', pitch: 30, orientation360: 180, base_height: 5, area: 55, coordinates: plan([[0, 0], [8, 0], [8, 6], [0, 6]], 2) },
  ] as never);
  return store;
};

const CASES: Case[] = [
  {
    name: 'a flat with an air test and no door, that opens to a heated corridor: Heated corridor in Global Settings',
    applies: [],
    kind: 'converter',
    fault: () => {
      const store = open(BUNGALOW);
      const settings = () => store.getState().complianceSettings;
      store.getState().setComplianceSettings({ build_type: 'flat', storey_of_dwelling: 1, AirPermeability_test_pressure: 'Standard', AirPermeability_test_result: 5 });
      for (const door of all(store).filter((e) => (e as BuildingElementOpaque).is_external_door)) store.getState().removeElement(door.id);
      const others = new Set(converted(store).map((item) => item.message));
      return {
        store, code: 'E_EPC_HEMIE_NO_FRONT_DOOR', on: '',
        message: /^The model has no door\. Draw the front door, or set Heat loss corridor to Heated corridor in Global Settings > Property if the door opens to one\.$/,
        fix: () => {
          store.getState().setComplianceSettings({ hemieSettings: { ...settings().hemieSettings, HEMIE_heat_loss_corridor: 'heated_corridor' } });
          // No other error comes in its place.
          expect(converted(store).filter((item) => item.code.startsWith('E_') && !others.has(item.message)).map((item) => item.message)).toEqual([]);
        },
      };
    },
  },
  {
    // A fault that stops the conversion lands on its element too (`BuildError::at`).
    name: 'a heated basement floor with no depth under simplified thermal bridging: enter the depth',
    applies: [],
    kind: 'converter',
    fault: () => {
      const store = open(NEW_BUILD);
      const floor = named(store, 'Floor').id;
      store.getState().updateElement(floor, { floor_type: 'Heated_basement', depth_basement_floor: null } as never);
      return { store, code: 'E071', on: 'Floor', fix: (s) => s.getState().updateElement(floor, { depth_basement_floor: 2 } as never) };
    },
  },
  {
    name: 'a bay wall moved off its place: Place again',
    applies: ['fix:place_again'],
    kind: 'converter',
    fault: () => {
      const { store, anchorId } = withPart('bay');
      const left = member(store, anchorId, 'left-wall');
      store.getState().updateElement(left.id, { coordinates: [left.coordinates[0]!, { ...left.coordinates[1]!, x: left.coordinates[1]!.x + 0.3 }] } as never);
      return { store, code: 'E_EPC_HEMIE_BAY', on: members(store, anchorId) };
    },
  },
  {
    name: 'a bay that lost a wall: Place again',
    applies: ['fix:place_again'],
    kind: 'converter',
    fault: () => {
      const { store, anchorId } = withPart('bay');
      store.getState().removeElement(member(store, anchorId, 'right-wall').id);
      return { store, code: 'E_EPC_HEMIE_BAY', on: members(store, anchorId) };
    },
  },
  {
    name: 'a conservatory that lost a wall: Place again',
    applies: ['fix:place_again'],
    kind: 'converter',
    fault: () => {
      const { store, anchorId } = withPart('conservatory');
      addRoof(store, anchorId);
      store.getState().removeElement(member(store, anchorId, 'right-wall').id);
      return { store, code: 'E_EPC_HEMIE_CONSERVATORY', on: members(store, anchorId) };
    },
  },
  {
    name: 'a conservatory roof that lost its glazing: Place again',
    applies: ['fix:place_again'],
    kind: 'converter',
    fault: () => {
      // The error is on a roof plane: its button reaches the conservatory through its roof (`partOfRoof`).
      const { store, anchorId } = withPart('conservatory');
      addRoof(store, anchorId);
      const roof = partRoofMembers(all(store), getHemieBundle(store.getState().elementsById[anchorId]!)!.bundle_id);
      const glazing = all(store).filter((e) => e.type === 'BuildingElementTransparent' && roof.some((plane) => e.parent_element === plane.name));
      expect(glazing.length).toBeGreaterThan(0);
      store.getState().removeElements(glazing.map((e) => e.id));
      return { store, code: 'E_EPC_HEMIE_CONSERVATORY', message: /roof of conservatory .* has no glazing/,
        on: partRoofMembers(all(store), getHemieBundle(store.getState().elementsById[anchorId]!)!.bundle_id).map((plane) => plane.name) };
    },
  },
  {
    name: 'a conservatory with no roof: Add roof',
    applies: [],
    kind: 'converter',
    fault: () => {
      const { store, anchorId } = withPart('conservatory');
      return { store, code: 'E_EPC_HEMIE_CONSERVATORY', on: members(store, anchorId), fix: () => addRoof(store, anchorId) };
    },
  },
  {
    name: 'a window drawn on a conservatory wall: Delete',
    applies: ['fix:delete'],
    kind: 'converter',
    fault: () => {
      const { store, anchorId } = withPart('conservatory');
      addRoof(store, anchorId);
      const front = member(store, anchorId, 'front-wall');
      store.getState().addElements([{
        name: 'Hand', type: 'BuildingElementTransparent', zoneId: front.zoneId, parent_element: front.name,
        coordinates: front.coordinates, width: 0.4, height: 1, base_height: 0.5, pitch: 90,
      }] as never);
      return { store, code: 'E_EPC_HEMIE_CONSERVATORY', on: 'Hand' };
    },
  },
  {
    name: 'a conservatory of two storeys: Detach',
    applies: ['fix:detach'],
    kind: 'converter',
    fault: () => {
      const { store, anchorId } = withPart('conservatory');
      addRoof(store, anchorId);
      // Walls drawn on the storey above it, with no floor between.
      const walls = ['left-wall', 'front-wall', 'right-wall'].map((role) => member(store, anchorId, role));
      const [start, end] = [walls[0]!.coordinates[0]!, walls[2]!.coordinates[1]!];
      store.getState().addElements([...walls.map((w) => ({ ...w, coordinates: w.coordinates.map((p) => ({ ...p, z: 1 })) })), { ...walls[0]!, coordinates: [end, start] }]
        .map(({ id: _id, extra_json: _extra, parent_element: _host, ...w }, i) => ({ ...w, name: `Over ${i}`, base_height: 2.4, coordinates: w.coordinates.map((p) => ({ ...p, z: 1 })) })) as never);
      return { store, code: 'E_EPC_HEMIE_CONSERVATORY', message: /storeys/, on: member(store, anchorId, 'floor').name };
    },
  },
  {
    name: 'a roof above its walls: Rest on walls',
    applies: ['fix:rest_on_walls'],
    kind: 'editor',
    fault: () => {
      const store = open(BUNGALOW);
      store.getState().updateElement(named(store, 'Flat Roof').id, { base_height: 2.9 } as never);
      return {
        store, code: 'rest_on_walls', on: 'Flat Roof',
        fix: () => {
          const state = store.getState();
          state.updateElementsBulk(restRoofOnWalls(named(store, 'Flat Roof'), elementsOf(state.elementsById), effectiveFloorsOf(state.floors, elementsOf(state.elementsById))));
        },
      };
    },
  },
  {
    name: 'a fitted roof its walls have left: Refit',
    applies: ['fix:refit'],
    kind: 'editor',
    fault: () => {
      // The bungalow with a roof Vulcan fitted in place of its flat roof, then its east wall moved 1 m east.
      const store = open(BUNGALOW);
      store.getState().removeElement(named(store, 'Flat Roof').id);
      const drawn = drawRoofPart(store.getState(), { level: 0, at: { x: -0.8, y: -1.1 } } as never);
      if ('problem' in drawn) throw new Error(drawn.problem);
      const [south, east, north] = ['Wall (S)', 'Wall (E)', 'Wall (N)'].map((name) => named(store, name));
      store.getState().updateElementsBulk({
        [south!.id]: { coordinates: [south!.coordinates[0]!, { x: 5.74, y: -4.66, z: 0 }] },
        [east!.id]: { coordinates: [{ x: 5.74, y: -4.66, z: 0 }, { x: 5.74, y: 2.46, z: 0 }] },
        [north!.id]: { coordinates: [{ x: 5.74, y: 2.46, z: 0 }, north!.coordinates[1]!] },
      } as never);
      const anchor = all(store).find((e) => roofParameters(e))!;
      return {
        store, code: 'refit', on: anchor.name,
        // The row's Refit (`issueAction`); the roof editor's Refit button calls the same `refitRoof`.
        fix: () => issueAction(store, { elementId: anchor.id, fix: 'refit' }, { epc: true })!.run(),
      };
    },
  },
  {
    name: 'a room in the roof with no measurements, which the run would take as a loft: give them',
    applies: [],
    kind: 'check',
    fault: () => {
      const store = open(BUNGALOW);
      store.getState().removeElement(named(store, 'Flat Roof').id);
      const room = { level: 0, at: { x: -0.8, y: -1.1 }, use: 'room', edges: { 'Wall (E)': 'gable', 'Wall (W)': 'gable' } } as const;
      const drawn = drawRoofPart(store.getState(), room);
      if ('problem' in drawn) throw new Error(drawn.problem);
      const anchor = store.getState().elementsById[drawn.anchorId]!;
      return {
        store, code: '', on: anchor.name, message: /Give Roof 1 a knee wall height and a max ceiling height\.$/,
        fix: () => { drawRoofPart(store.getState(), { ...room, kneeWallHeight: 1, maxCeilingHeight: 2.1 }, store.getState().elementsById[drawn.anchorId]); },
      };
    },
  },
  {
    name: 'a wall above the eaves of its fitted roof: Use the eaves',
    applies: ['fix:eaves_height'],
    kind: 'editor',
    fault: () => {
      // The bungalow with a roof Vulcan fitted in place of its flat roof, then its east wall raised 0.5 m.
      const store = open(BUNGALOW);
      store.getState().removeElement(named(store, 'Flat Roof').id);
      const drawn = drawRoofPart(store.getState(), { level: 0, at: { x: -0.8, y: -1.1 } } as never);
      if ('problem' in drawn) throw new Error(drawn.problem);
      const east = named(store, 'Wall (E)') as BuildingElementOpaque;
      store.getState().updateElement(east.id, { height: east.height + 0.5 } as never);
      return {
        store, code: 'eaves_height', on: 'Wall (E)',
        // The element editor's Use (`elementIssueActions`).
        fix: () => {
          const wall = named(store, 'Wall (E)');
          const issues = editorFindings(store, wall).filter((w) => w.fix === 'eaves_height');
          [...elementIssueActions(store, wall, { issues, warnings: [] }, true).values()][0]!.run();
        },
      };
    },
  },
  {
    name: 'a part of the storey that no roof covers: Draw the roof',
    applies: ['fix:fit_roof'],
    kind: 'editor',
    fault: () => {
      // A house with a lower rear extension, a roof fitted over the house alone.
      const store = planStore(LOWER_PLANS.rearExt.els);
      store.getState().setComplianceSettings({ ...store.getState().complianceSettings, build_type: 'house' });
      const drawn = drawRoofPart(store.getState(), { level: 0, at: { x: 2, y: 2 } });
      if ('problem' in drawn) throw new Error(drawn.problem);
      return {
        store, code: 'fit_roof', on: 'e1',
        // The element editor's Draw the roof (`elementIssueActions`).
        fix: () => {
          const wall = named(store, 'e1');
          const issues = editorFindings(store, wall).filter((w) => w.fix === 'fit_roof');
          [...elementIssueActions(store, wall, { issues, warnings: [] }, false).values()][0]!.run();
        },
      };
    },
  },
  {
    name: 'a wall off the top of the wall below it: Use the top',
    applies: ['fix:wall_below'],
    kind: 'editor',
    fault: () => {
      const store = open(BUNGALOW);
      const below = named(store, 'Wall (S)');
      store.getState().addElements([{
        ...below, id: undefined, name: 'Upper (S)', coordinates: below.coordinates.map((p) => ({ ...p, z: 1 })), base_height: 2.6,
      }] as never);
      return {
        store, code: 'wall_below', on: 'Upper (S)',
        fix: () => {
          const wall = named(store, 'Upper (S)');
          store.getState().updateElement(wall.id, { base_height: wallBelowIssue(wall, all(store)) } as never);
        },
      };
    },
  },
  {
    name: 'space heating whose heat source the model does not have: Link the only heat source',
    applies: ['fix:link'],
    kind: 'converter',
    fault: () => {
      const store = open(HEAT_PUMP);
      const circuit = named(store, 'Zone 1 radiator');
      const extra = structuredClone(circuit.extra_json) as { SpaceHeatSystem: Record<string, { HeatSource: { name: string } }> };
      extra.SpaceHeatSystem['Zone 1 radiator']!.HeatSource.name = 'gone';
      store.getState().updateElement(circuit.id, { extra_json: extra } as never);
      return { store, code: 'E_SPACE_HEAT_HEAT_SOURCE', on: 'Zone 1 radiator' };
    },
  },
  {
    name: 'a zone with simplified thermal bridging on a target that asks for each bridge: Set simplified thermal bridging to No',
    applies: ['fix:simplified_bridging_no'],
    kind: 'check',
    fault: () => {
      // The default HEM:FHS target (Rust a9) pins this schema with its zones' ThermalBridging as records only, so it asks
      // for each thermal bridge. The CLI's check has no a9 schema, so the store's own model check reads it.
      const checks = recordsOnlyBridgingPort(here('../../../../data/schemas/input_fhs.schema.json'));
      const store = createGeometryStore({ schemaPort: checks });
      store.getState().loadFromCSV(NEW_BUILD);
      // The new build's zone has it on.
      const zoneId = store.getState().zones[0]!.id;
      return {
        store, checks, code: '', on: 'Zone 1', message: /does not use simplified thermal bridging/,
        fix: () => issueAction(store, { zoneId, fix: 'simplified_bridging_no' }, { epc: false })!.run(),
      };
    },
  },
  {
    name: 'window parts the target cannot use: Convert to a single opening',
    applies: ['fix:single_opening'],
    kind: 'editor',
    fault: () => {
      const store = open(BUNGALOW);
      const window = named(store, 'Window');
      store.getState().updateElement(window.id, { extra_json: { ...window.extra_json, window_part_list: [
        { free_area_height: 0.5, mid_height: 1.2, max_window_open_area: 0.3 }, { free_area_height: 0.4, mid_height: 1.8, max_window_open_area: 0.2 }] } } as never);
      // A target whose window parts are the older divisions (a7).
      const parts = { properties: { window_part_list: { type: 'array', items: { type: 'object', properties: { mid_height_air_flow_path: { type: 'number' } } } } } };
      const checks: GeometrySchemaPort = { ...unavailableGeometrySchemaPort, availability: 'available', getRootSchema: () => parts, getElementSubschema: () => parts,
        getSchemaSubtypeForElementData: () => undefined, getConditionalRequiredFields: () => [], validateProperty: () => ({ valid: true }), findParameter: () => null };
      return {
        store, code: 'single_opening', on: 'Window', checks,
        fix: () => issueAction(store, { elementId: named(store, 'Window').id, fix: 'single_opening' }, { epc: true })!.run(),
      };
    },
  },
  {
    name: 'a wall whose top does not meet the storey above: Use the base of the storey above',
    applies: ['fix:stack_height'],
    kind: 'editor',
    fault: () => {
      // A storey set back 1 m inside the bungalow's walls, whose base is 0.3 m above their top.
      const store = open(BUNGALOW);
      const south = named(store, 'Wall (S)') as BuildingElementOpaque;
      const top = (south.base_height ?? 0) + south.height;
      const xs = all(store).flatMap((e) => e.coordinates.map((p) => p.x));
      const ys = all(store).flatMap((e) => e.coordinates.map((p) => p.y));
      const [x0, x1, y0, y1] = [Math.min(...xs) + 1, Math.max(...xs) - 1, Math.min(...ys) + 1, Math.max(...ys) - 1];
      const floorId = store.getState().ensureFloorForZ(1);
      const wall = (name: string, a: number[], b: number[]) => ({ ...south, id: undefined, name, floorId, base_height: top + 0.3, height: 2.4,
        coordinates: [{ x: a[0]!, y: a[1]!, z: 1 }, { x: b[0]!, y: b[1]!, z: 1 }] });
      store.getState().addElements([wall('Up S', [x0, y0], [x1, y0]), wall('Up E', [x1, y0], [x1, y1]), wall('Up N', [x1, y1], [x0, y1]), wall('Up W', [x0, y1], [x0, y0])] as never);
      return {
        store, code: 'stack_height', on: 'Wall (S)',
        fix: () => issueAction(store, { elementId: named(store, 'Wall (S)').id, fix: 'stack_height' }, { epc: true })!.run(),
      };
    },
  },
  {
    name: 'a storey whose walls stand on its base, not on its basement floor: Use the basement floor as the storey base',
    applies: ['fix:storey_base'],
    kind: 'editor',
    fault: () => {
      const store = open(BUNGALOW);
      store.getState().updateElement(named(store, 'Floor').id, { floor_type: 'Heated_basement', depth_basement_floor: 1.9 } as never);
      return {
        store, code: 'storey_base', on: 'Floor',
        fix: () => issueAction(store, { elementId: named(store, 'Floor').id, fix: 'storey_base' }, { epc: true })!.run(),
      };
    },
  },
  {
    name: 'walls drawn at their height above the ground: Set the zone base to that height',
    applies: ['fix:zone_base'],
    kind: 'editor',
    fault: () => {
      const store = open(BUNGALOW);
      store.getState().setComplianceSettings({ Ventilation_ventilation_zone_base_height: 4.8 });
      const walls = all(store).filter((e) => e.type === 'BuildingElementOpaque' && e.coordinates.length === 2);
      store.getState().updateElementsBulk(Object.fromEntries(walls.map((wall) => [wall.id, { base_height: 5.6 }])) as never);
      return {
        store, code: 'zone_base', on: 'Wall (S)',
        fix: () => issueAction(store, { elementId: named(store, 'Wall (S)').id, fix: 'zone_base' }, { epc: true })!.run(),
      };
    },
  },
  {
    name: 'an element whose preset the model does not have: Use the first preset',
    applies: ['button:E073'],
    kind: 'converter',
    fault: () => {
      const store = open(NEW_BUILD);
      const wall = named(store, 'Wall (S)');
      store.getState().updateElement(wall.id, { extra_json: { ...wall.extra_json, preset_id: 'gone' } } as never);
      return { store, code: 'E073', on: 'Wall (S)', fix: () => giveFirstPreset(store, [named(store, 'Wall (S)').id], 'canvas') };
    },
  },
  {
    name: 'a zone with no thermal bridges: Add thermal bridges',
    applies: ['button:E_ZONE_THERMAL_BRIDGING'],
    kind: 'converter',
    fault: () => {
      const store = open(NEW_BUILD);
      store.getState().updateZone(store.getState().zones[0]!.id, { simplifiedThermalBridging: false });
      return {
        store, code: 'E_ZONE_THERMAL_BRIDGING', on: '',
        fix: () => {
          // The suggestions dialog's Add selected, every suggestion picked.
          const { elementsById, floors } = store.getState();
          const rows = enrichAutoThermalBridgeCandidates(proposeAutoThermalBridges(elementsOf(elementsById), floors), { elements: elementsOf(elementsById), floors });
          store.getState().addElements(rows.filter((row) => row.status === 'new' && !row.addabilityError).map((row) => createThermalBridgeLinearFromAutoProposal(row, elementsById, floors)));
        },
      };
    },
  },
  {
    name: 'Context Shading over the segment limit: Join parts',
    applies: ['button:E027'],
    kind: 'converter',
    fault: () => {
      // One object of 40 parts, each at another distance from its neighbours.
      const parts = Array.from({ length: 40 }, (_, k) => `${5 + 8 * k}:${13 + 8 * k}:${k % 2 ? 20 : 2}`).join(';');
      const store = open(NEW_BUILD.replace(/\n*$/, `\n\nContext Shading\nName,Type,shading_type,start_angle,end_angle,distance,parts,height\nTrees,ContextShading,obstacle,5,325,2,${parts},7\n`));
      return {
        store, code: 'E027', message: /segments/, on: null,
        fix: () => store.getState().setComplianceSettings({ ContextShadingJoinParts: true }),
      };
    },
  },
  {
    name: 'an extension drawn against a wall: Split wall at its walls\' ends',
    applies: ['tool:Split wall'],
    kind: 'converter',
    fault: () => {
      // Away from the window in 'Wall (S)'.
      const store = open(BUNGALOW);
      const south = named(store, 'Wall (S)');
      const at = (x: number, y: number) => ({ x, y, z: 0 });
      const ends = [[at(2, -4.66), at(2, -6.66)], [at(2, -6.66), at(4, -6.66)], [at(4, -6.66), at(4, -4.66)]];
      store.getState().addElements(ends.map((coordinates, i) => ({ ...south, id: undefined, name: `Ext ${'ABC'[i]}`, coordinates, width: 2 })) as never);
      return {
        store, code: 'E_EPC_HEMIE_STOREYS', message: /part-way along/, on: ['Ext A', 'Ext C'],
        fix: () => {
          // Split wall where each of the extension's walls ends on it, from the east: the west piece keeps the name.
          for (const x of [4, 2]) {
            const split = splitWallAt(store.getState(), named(store, 'Wall (S)') as BuildingElementOpaque, { x, y: -4.66 });
            if ('problem' in split) throw new Error(split.problem);
          }
        },
      };
    },
  },
  {
    name: 'a space open to the storey below with F2 walls along it: delete them, Split wall where the floor above starts, Top in Shape to Under roof',
    applies: ['tool:Split wall'],
    kind: 'check',
    fault: () => {
      const store = openSpaceHouse();
      return {
        store, code: '', on: 'Void S',
        message: /enclose 15\.0 m² that no floor covers\. Draw an Internal element polygon there\. For a space open to the storey below, delete these walls\. Then use Split wall on 'House S' 3\.00 m from its east end, and on 'House W' 3\.00 m from its north end\. Then set Top in Shape to Under roof for the parts under the space\./,
        fix: () => {
          for (const name of ['Void S', 'Void W']) store.getState().removeElement(named(store, name).id);
          for (const [name, at] of [['House S', { x: 5, y: 0 }], ['House W', { x: 0, y: 3 }]] as const) {
            const split = splitWallAt(store.getState(), named(store, name) as BuildingElementOpaque, at);
            if ('problem' in split) throw new Error(split.problem);
          }
          // The parts under the space: Top in Shape set to Under roof, as the Shape rows do it.
          const open = all(store).filter((e) => /^House [SW]/.test(e.name) && e.coordinates.every((c) => c.x <= 5 + 1e-6 && c.y <= 3 + 1e-6));
          expect(open).toHaveLength(2);
          const bottom = [{ t: 0, h: 0 }, { t: 1, h: 0 }];
          for (const part of open) {
            const st = store.getState();
            const fit = fitWallEdgeToRoofs(part, all(store), st.floors, st.globalOrientationOffset, 'top', bottom);
            if (!fit) throw new Error(`No roof over ${part.name}`);
            st.updateElement(part.id, wallShapePatch(part, wallShapeCommit({ top: fit.profile, bottom }, { top: 'roof', bottom: 'flat' }), st.globalOrientationOffset) as Partial<Element>);
          }
        },
      };
    },
  },
  {
    name: 'walls of two heights in one building part: draw each part\'s own floor, as the Room tool does, and split the walls',
    applies: ['tool:Room'],
    kind: 'converter',
    fault: () => {
      const store = open(BUNGALOW);
      store.getState().updateElement(named(store, 'Wall (E)').id, { height: 3 } as never);
      return {
        store, code: 'W_TARGET_INPUT', message: /one ceiling height per storey/, on: ['Wall (S)', 'Wall (E)', 'Wall (N)', 'Wall (W)'],
        fix: () => {
          // The east end, 2 m deep, is a part of its own: its walls 3 m high, on its own floor.
          const east = [named(store, 'Wall (E)').id];
          for (const name of ['Wall (S)', 'Wall (N)']) {
            const split = splitWallAt(store.getState(), named(store, name) as BuildingElementOpaque, { x: 2.74, y: name === 'Wall (S)' ? -4.66 : 2.46 });
            if ('problem' in split) throw new Error(split.problem);
            east.push(name === 'Wall (S)' ? split.id : named(store, name).id);
          }
          store.getState().updateElementsBulk(Object.fromEntries(east.map((id) => [id, { height: 3 }])) as never);
          const floor = named(store, 'Floor');
          const rect = (x0: number, x1: number) => [[x0, -4.66], [x1, -4.66], [x1, 2.46], [x0, 2.46]].map(([x, y]) => ({ x: x!, y: y!, z: 0 }));
          store.getState().updateElement(floor.id, { coordinates: rect(-6.34, 2.74) } as never);
          store.getState().addElements([{ ...floor, id: undefined, name: 'Floor east', coordinates: rect(2.74, 4.74) }] as never);
        },
      };
    },
  },
  {
    name: 'Open, one roof over a storey with walls at two heights that Vulcan cannot fit again: Refit, then the Roof tool',
    applies: ['tool:Roof'],
    kind: 'open',
    fault: () => {
      const { csv, points } = savedWithOneRoof('fullExt', 0, 3, { pitchChoice: 60 });
      return {
        store: open(csv),
        code: '',
        message: /Vulcan could not draw Roof 1 over each part of its storey, so the roof keeps its saved planes\. Refit Roof 1\. Then click the Roof tool on each part of the storey that has no roof\./,
        on: null,
        fix: (store) => {
          const draw = (...args: [Parameters<typeof drawRoofPart>[1], Element?]) => {
            const drawn = drawRoofPart(store.getState(), ...args);
            if ('problem' in drawn) throw new Error(drawn.problem);
          };
          const roof = all(store).find((e) => roofParameters(e))!;
          expect(roofRefitOffered(roof, all(store))).toBe(true);
          draw({ ...roofParameters(roof)!, outline: undefined }, roof);
          for (const at of points) {
            const target = roofToolTarget(all(store), 0, at);
            if (target && !('problem' in target) && !target.taken) draw({ level: target.level, at });
          }
        },
      };
    },
  },
];

/** What an older version's copy of this model says when it opens. */
const saidOnOpen = (store: Store) => {
  const { notices, warnings } = createGeometryStore().getState().loadFromCSV(asOlderWriter(store.getState().generateCSV({ allowUnresolvedMigration: true })));
  return [...notices, ...warnings];
};

/**
 * Applies a converter fault's fix by the editor's own code, after checking the converter offers it: the button every
 * surface shows for the fault (`issueAction`, with the element alone, as the Run blockers list and the Elements panel
 * call it), for the case's `IssueFix` or its code (the drawing's thermal bridges, the case's callback), or the case's tool.
 */
function applyFix(c: Case, store: Store, item: Item, model: Parameters<typeof resolveIssueTarget>[1], fault: Fault) {
  const issueFix = c.applies.find((a) => a.startsWith('fix:'))?.slice(4) as IssueFix | undefined;
  const button = c.applies.some((a) => a.startsWith('button:'));
  if (issueFix) expect(item.fix, item.message).toBe(issueFix);
  if (issueFix || button) {
    const run = () => fault.fix!(store, item);
    const elementId = resolveIssueTarget(item.row_path ?? item.path, model).elementId;
    const action = issueAction(store, { elementId, fix: item.fix, code: item.code, message: item.message }, { epc: true, suggestThermalBridges: run });
    expect(action, item.message).toBeDefined();
    action!.run();
    return;
  }
  fault.fix!(store, item);
}

/** Every case's fault message, as the converter or editor wrote it, for the meta-test. */
const seen: string[] = [];

describe.skipIf(!modelWasmAvailable())('each named fix clears its fault, and the fault lands on its element', () => {
  it.each(CASES.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    wasm ??= await loadModelWasm();
    registerModelRules(wasm as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh.');
    const fault = c.fault();
    const { store, code, message, on, fix } = fault;
    const own = (item: Item) => item.code === code && (!message || message.test(item.message));
    if (c.kind === 'open') {
      const said = () => saidOnOpen(store).filter((line) => message!.test(line));
      expect(said()).toHaveLength(1);
      seen.push(...said());
      fix!(store, { code, path: '', message: said()[0]! });
      expect(said()).toEqual([]);
      return;
    }
    if (c.kind === 'check') {
      const said = async () => (fault.checks ? store.getState().modelChecks().issues : await checked(store)).filter((row) => message!.test(row.message));
      const before = await said();
      expect(before.map((row) => row.name)).toEqual([on]);
      seen.push(before[0]!.message);
      fix!(store, { code, path: '', message: before[0]!.message });
      expect(await said()).toEqual([]);
      return;
    }
    if (c.kind === 'editor') {
      const faulty = () => editorFindings(store, named(store, on as string), fault.checks).filter((w) => w.fix === code);
      expect(faulty().map((w) => w.message)).toHaveLength(1);
      seen.push(faulty()[0]!.message);
      fix!(store, { code, path: '', message: faulty()[0]!.message });
      expect(faulty()).toEqual([]);
      return;
    }
    const items = converted(store).filter(own);
    expect(items, JSON.stringify(converted(store).map((i) => [i.code, i.message]))).not.toEqual([]);
    const model = { zones: store.getState().zones, elements: all(store) };
    for (const item of items) {
      seen.push(item.message);
      // One fault, one message: the editor's own check on the element names no fix the converter's message names.
      const element = all(store).find((e) => e.id === resolveIssueTarget(item.row_path ?? item.path, { zones: store.getState().zones, elements: all(store) }).elementId);
      if (element) {
        // The app's target rules for HEM:EPC (`savedCsvRulesForProfile` follows them): an existing building's
        // conservatory inputs are the converter's, for one.
        const schemaPort = { ...unavailableGeometrySchemaPort, targetRules: savedCsvRulesForProfile('epc') } as typeof unavailableGeometrySchemaPort;
        const editor = (({ issues, warnings }) => [...issues, ...warnings])(validateElementCore(element, { schemaPort, elementsById: store.getState().elementsById,
          zones: store.getState().zones, floors: store.getState().floors, complianceSettings: store.getState().complianceSettings }));
        expect(editor.map((issue) => issue.message).filter((m) => shortFix(m, element) === shortFix(item.message, element)), item.message).toEqual([]);
        // Nor any issue on the field the converter's path names, whatever its words.
        const field = resolveIssueTarget(item.row_path ?? item.path, { zones: store.getState().zones, elements: all(store) }).fieldKey;
        if (field) expect(editor.filter((issue) => issue.fieldKey === field).map((issue) => issue.message), item.message).toEqual([]);
      }
      // From the path alone: the element the message names (on a CSV row, that row: `row_path`).
      const target = resolveIssueTarget(item.row_path ?? item.path, model);
      const landed = target.elementId && store.getState().elementsById[target.elementId]?.name;
      if (on) expect([item.path, landed && (typeof on === 'string' ? on === landed : on.includes(landed))]).toEqual([item.path, true]);
      else if (on === '') expect(target.zoneId, item.path).toBeDefined();
      else expect(target.elementId, item.path).toBeUndefined();
    }
    applyFix(c, store, items[0]!, model, fault);
    expect(converted(store).filter(own).map((item) => item.message)).toEqual([]);
  });

  // The converter's copy of the editor's sentence (`csvUValueMeaningMessage`): one fault, one wording.
  it('a party wall U-value with no meaning stops the conversion in the editor\'s words, on the wall', async () => {
    wasm ??= await loadModelWasm();
    const csv = HEAT_PUMP.replace('VulcanCsvVersion,1,', 'VulcanCsvVersion,3,')
      .replace('""party_wall_cavity_type"":""filled_sealed""', '""u_value"":0.5,""party_wall_cavity_type"":""filled_sealed""');
    const response = convertOpenedCsv(wasm, csv, 'epc', epcSchemaText, EPC_DEFAULTS);
    expect(response.ok).toBe(false);
    const errors = (response.validation?.errors ?? []) as unknown as Item[];
    expect(errors.map((e) => [e.code, e.path, e.message])).toEqual([
      ['E_CSV_MIGRATION', '/Zone/Zone 1/BuildingElement/Party Wall (E)', csvUValueMeaningMessage(['Party Wall (E)'])],
    ]);
  });

  // After the cases: each message that names a Draw tool is one a case saw.
  it('each message that names a Draw tool by its label has a case', () => {
    const applied = new Set(CASES.flatMap((c) => c.applies));
    expect(toolMessages().filter(({ label, sentence }) => !applied.has(`tool:${label}`) || !seen.some((m) => sentence.test(m))).map((m) => m.at)).toEqual([]);
  });
});

describe('every fix has a fault case', () => {
  const applied = new Set(CASES.flatMap((c) => c.applies));
  it('each IssueFix', () => expect(ISSUE_FIXES.filter((fix) => !applied.has(`fix:${fix}`))).toEqual([]));
  it('each code with a fix button', () => expect(BUTTON_FIX_CODES.filter((code) => !applied.has(`button:${code}`))).toEqual([]));
});

/**
 * The messages, in the converter's and the editor's source, that name a Draw tool by its label: a label of two
 * words anywhere but a sentence's start ("use Split wall"), one word as "the Roof tool". Field names that are also
 * tool labels ("Set Door to Yes", "Room over") are not tools. Each gives the sentence as a pattern.
 */
function toolMessages(): { at: string; label: string; sentence: RegExp }[] {
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const labels = DRAW_TOOL_LABELS.map((label) => (label.includes(' ') ? escape(label) : `${escape(label)}(?= tool)`));
  const named = new RegExp(`(?<=[a-z,;] )(${labels.join('|')})(?![\\w'])`);
  const roots = [here('../../../../crates'), here('../../../../packages/geometry-editor/src')];
  const found: { at: string; label: string; sentence: RegExp }[] = [];
  for (const root of roots) {
    for (const file of readdirSync(root, { recursive: true }) as string[]) {
      if (!/\.(rs|tsx?)$/.test(file) || /__tests__|\/tests\/|\.test\.|generated|target\//.test(file)) continue;
      // Without comments, and with no character literal ('"') to open a string.
      let source = readFileSync(join(root, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, '')).replace(/(^|[^:\\])\/\/.*$/gm, '$1').replace(/'\\?"'/g, "''");
      if (file.endsWith('.rs')) source = source.slice(0, source.search(/#\[cfg\(test\)\]\s*mod /) >>> 0);
      const literals = file.endsWith('.rs') ? /"(?:[^"\\]|\\.)*"/g : /'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g;
      for (const literal of source.matchAll(literals)) {
        // A quoted name ('Wall (S)') is a name, not a tool.
        const text = literal[0].slice(1, -1).replace(/'[^']*'/g, "''");
        for (const sentence of text.split(/(?<=\.) /)) {
          const label = named.exec(sentence)?.[1];
          if (!label) continue;
          const pattern = sentence.split(/\$?\{[^}]*\}/).map(escape).join('.*?').replace(/''/g, "'.*?'");
          found.push({ at: `${file}:${source.slice(0, literal.index).split('\n').length}`, label, sentence: new RegExp(pattern) });
        }
      }
    }
  }
  return found;
}
