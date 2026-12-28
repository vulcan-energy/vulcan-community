// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Element } from "../../geometry/types";
import { createGeometryStore } from "../../stores/geometryStore";
import { builtInFabricPresets, fabricPresetForTarget, followedElement, followedElementsById, hasFabricPresetRules, openedFabricPreset, ownFabricClear, ownFabricKeys, parseFabricPreset, presetValueFor, setFabricPresetRules } from "../fabricPreset";
import { fakeFabricPresetRules, registerFakeFabricPresets, statedFabricPreset } from "./fakeFabricPresets";
import { syncGroundExposedPerimetersFromWalls } from "../groundSuspendedFabricSync";
import { setAssemblyFabricCalculator } from "../assemblyFabric";
import { fakeAssemblyFabric, registerFakeAssemblyFabric } from "./fakeAssemblyFabric";

registerFakeFabricPresets();
registerFakeAssemblyFabric();

const partL = () => builtInFabricPresets()[0];

const ground = {
  id: "g", name: "Ground floor", zoneId: "z", floorId: "0", type: "BuildingElementGround",
  width: 5, height: 0, area: 20, total_area: 20, perimeter: 18, thickness_walls: 0.3, floor_type: "Slab_no_edge_insulation", parent_element: null,
  extra_json: {},
  coordinates: [{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }, { x: 5, y: 4, z: 0 }, { x: 0, y: 4, z: 0 }],
};
const element = (type: string, extra: Record<string, unknown>, more: Record<string, unknown> = {}) =>
  ({ id: "e", name: "E", type, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }], extra_json: extra, ...more }) as unknown as Element;

describe("followedElement", () => {
  it("gives the element the values its preset gives it, where its own would be, as the converter's follow does", () => {
    const preset = {
      name: "Plot 7", family: "fhs" as const, version: 3 as const, values: {},
      presets: [{ id: "w", row: "window" as const, name: "Plot 7 window", values: { u_value: 1.4, free_area_height: 1, frame_area_fraction: 0.2, window_sections: [{ window_type: "top_hung" }] } }],
    };
    const window = element("BuildingElementTransparent", { preset_id: "w", g_value: 0.6 }, { width: 1.234, height: 1.5, frame_area_fraction: 0.25 });
    const followed = followedElement(window, preset) as unknown as Record<string, unknown>;
    // Its own frame stays; the free area height goes in its column. No open area: the converter reads a blank one
    // from Approved Document O once How it opens is chosen.
    expect(followed).toMatchObject({ frame_area_fraction: 0.25, free_area_height: 1 });
    expect(followed.max_window_open_area).toBeUndefined();
    expect(followed.extra_json).toEqual({ preset_id: "w", g_value: 0.6, u_value: 1.4, window_sections: [{ window_type: "top_hung" }] });
    // Its own open area stays its own.
    expect((followedElement({ ...window, max_window_open_area: 0.5 } as Element, preset) as unknown as Record<string, unknown>).max_window_open_area).toBe(0.5);
    // An element that takes nothing is the same object; with no preset, so is every element.
    const wall = element("BuildingElementOpaque", { u_value: 0.3 }, { pitch: 90 });
    expect(followedElement(wall, preset)).toBe(wall);
    const all = { e: window };
    expect(followedElementsById(all, null)).toBe(all);
    expect(followedElementsById(all, preset).e).toEqual(followed);
  });
});

describe("a window preset's opening", () => {
  const parts = [
    { free_area_height: 1.1, _vulcan_overheating_opening_style: "side_hung", _vulcan_overheating_opening_angle: 90 },
    { free_area_height: 1.1, _vulcan_overheating_opening_style: "side_hung", _vulcan_overheating_opening_angle: 90 },
  ];
  const preset = {
    name: "Plot 7", family: "fhs" as const, version: 3 as const, values: {},
    presets: [
      { id: "c", row: "window" as const, name: "Casement", values: { u_value: 1.2, _vulcan_ui_opening_part: "top", _vulcan_overheating_opening_style: "top_hung", _vulcan_overheating_opening_angle: 30, _vulcan_width_fraction: 0.5 } },
      { id: "p", row: "window" as const, name: "Two casements", values: { u_value: 1.2, window_part_list: parts } },
    ],
  };

  it("is followed, never stored: the window takes How it opens, Opens to, Width and Part that opens from it until it states its own", () => {
    const window = element("BuildingElementTransparent", { preset_id: "c" }, { width: 1.2, height: 1.3 });
    expect(readExtra(followedElement(window, preset))).toMatchObject({ _vulcan_ui_opening_part: "top", _vulcan_overheating_opening_style: "top_hung", _vulcan_overheating_opening_angle: 30, _vulcan_width_fraction: 0.5 });
    expect(window.extra_json).toEqual({ preset_id: "c" });
    const own = element("BuildingElementTransparent", { preset_id: "c", _vulcan_overheating_opening_style: "sash" }, { width: 1.2, height: 1.3 });
    expect(readExtra(followedElement(own, preset))._vulcan_overheating_opening_style).toBe("sash");
  });

  it("gives its parts list to a window with no parts of its own; the window's own parts keep it off", () => {
    const window = element("BuildingElementTransparent", { preset_id: "p" }, { width: 1.2, height: 1.3 });
    expect(readExtra(followedElement(window, preset)).window_part_list).toEqual(parts);
    const ownParts = [{ free_area_height: 0.5, max_window_open_area: 0.2 }, { free_area_height: 0.5, max_window_open_area: 0.2 }];
    const owning = element("BuildingElementTransparent", { preset_id: "p", window_part_list: ownParts }, { width: 1.2, height: 1.3 });
    expect(readExtra(followedElement(owning, preset)).window_part_list).toEqual(ownParts);
  });
});

const readExtra = (value: Element) => (value.extra_json ?? {}) as Record<string, unknown>;

describe("presetValueFor", () => {
  it("is the converter's answer; a host without its rules says it cannot read them", () => {
    expect(presetValueFor(element("BuildingElementOpaque", {}, { pitch: 90 }), partL()!)).toEqual({ u_value: 0.26 });
    expect(presetValueFor(element("BuildingElementOpaque", {}, { pitch: 90 }), null)).toEqual({});
    // A preset that is not valid gives nothing: the converter refuses the model (E068).
    expect(presetValueFor(element("BuildingElementOpaque", {}, { pitch: 90 }), { name: "Bad", family: "fhs", values: { wall: { u_value: 99 } } } as never)).toEqual({});
    const preset = partL()!;
    setFabricPresetRules(null);
    try {
      expect(hasFabricPresetRules()).toBe(false);
      expect(() => builtInFabricPresets()).toThrow("This host cannot read fabric presets.");
      expect(() => parseFabricPreset(JSON.stringify(preset))).toThrow("This host cannot check fabric presets.");
      // With no preset nothing is asked; with one, the values cannot be told.
      expect(presetValueFor(element("BuildingElementOpaque", {}, { pitch: 90 }), null)).toEqual({});
      expect(() => presetValueFor(element("BuildingElementOpaque", {}, { pitch: 90 }), preset)).toThrow("This host cannot read fabric presets.");
    } finally {
      setFabricPresetRules(fakeFabricPresetRules);
    }
    expect(hasFabricPresetRules()).toBe(true);
  });

  it("counts a calculated ground U-value as the editor's, and a stated one as the user's", () => {
    expect(ownFabricKeys(element("BuildingElementGround", { u_value: 0.17 }))).toEqual([]);
    expect(ownFabricKeys(element("BuildingElementGround", { u_value: 0.17, _ground_u_value_manual: true }))).toEqual(["u_value"]);
  });

  it("reads a CSV-column value as the element's own, as the converter does", () => {
    const columnU = element("BuildingElementOpaque", {}, { pitch: 90, u_value: 0.35 });
    expect(presetValueFor(columnU, partL()!)).toEqual({});
    expect(ownFabricKeys(columnU)).toEqual(["u_value"]);
    expect(ownFabricClear(columnU, {})).toEqual({ u_value: undefined, extra_json: {} });
  });

  it("clears an existing wall's edited layers with its own values", () => {
    const wall = element("BuildingElementOpaque", { u_value: 0.3, wall_layers: [{ material: "PIR", thickness_mm: 100 }] }, { pitch: 90 });
    expect(ownFabricClear(wall, {})).toEqual({ extra_json: {} });
  });

  it("clears layers a typed U-value set aside, so the preset applies rather than bringing them back", () => {
    const wall = element("BuildingElementOpaque", { u_value: 0.2, _vulcan_assembly_v1_overridden: { schemaVersion: 1 } }, { pitch: 90 });
    expect(ownFabricClear(wall, {})).toEqual({ extra_json: {} });
  });

  it("clears a build-up with the values it set, and keeps a value the user changed since", () => {
    const wall = element("BuildingElementOpaque", { vulcan_assembly_v1: {}, u_value: 0.2, areal_heat_capacity: "Medium", mass_distribution_class: "I: Mass concentrated on internal side", colour: "Light" }, { pitch: 90 });
    const buildUp = { u_value: 0.2, areal_heat_capacity: "Medium", mass_distribution_class: "E: Mass concentrated on external side" };
    expect(ownFabricClear(wall, buildUp)).toEqual({ extra_json: { mass_distribution_class: "I: Mass concentrated on internal side", colour: "Light" } });
  });

  it("is for the target's family only, and for no existing building", () => {
    const fhs = { modelProfile: "fhs", constructionBands: false } as const;
    const epcNew = { modelProfile: "epc", constructionBands: false } as const;
    const epcExisting = { modelProfile: "epc", constructionBands: true } as const;
    expect(fabricPresetForTarget(partL()!, fhs)).toBe(partL());
    expect(fabricPresetForTarget(partL()!, epcNew)).toBeNull();
    expect(fabricPresetForTarget({ ...partL()!, family: "epc" }, epcExisting)).toBeNull();
  });
});

describe("an element's field source", () => {
  it("is the preset's value where the element states none, else the defaults file's", () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const wall = element("BuildingElementOpaque", {}, { pitch: 90 });
    // A U-value is a design fact: the defaults file gives none.
    store.setState({ defaultsJson: { Zone: { z: { BuildingElement: { "wall 0": { type: "BuildingElementOpaque", pitch: 90, u_value: 0.18 } } } } } as never });
    expect(store.getState().fieldSourceOf()!(wall, "u_value")).toBeUndefined();
    act(() => store.getState().setFabricPreset(partL()!));
    expect(store.getState().fieldSourceOf()!(wall, "u_value")).toBe(0.26);
    expect(store.getState().fieldSourceOf()!(element("BuildingElementOpaque", { thermal_resistance_construction: 2 }, { pitch: 90 }), "u_value")).toBeUndefined();
    // A model's own first preset states values: its value is the source.
    act(() => store.getState().setFabricPreset(statedFabricPreset()));
    expect(store.getState().fieldSourceOf()!(wall, "u_value")).toBe(0.18);
  });

  it("cannot be told without a rule it needs: the preset rules for a model with a preset, the build-up calculator for a build-up", () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.setState({ defaultsJson: { Zone: { z: { BuildingElement: { "wall 0": { type: "BuildingElementOpaque", pitch: 90, u_value: 0.18 } } } } } as never });
    const preset = partL()!;
    setFabricPresetRules(null);
    try {
      expect(store.getState().fieldSourceOf()).not.toBeNull();
      act(() => store.getState().setFabricPreset(preset));
      expect(store.getState().fieldSourceOf()).toBeNull();
    } finally {
      setFabricPresetRules(fakeFabricPresetRules);
    }
    expect(store.getState().fieldSourceOf()).not.toBeNull();
    const buildUp = { ...element("BuildingElementOpaque", { vulcan_assembly_v1: { schemaVersion: 1, assemblyId: "a", appliedAt: "2026-01-01", layers: [] } }, { pitch: 90 }), id: "b" };
    store.setState({ elementsById: { b: buildUp } as never, elementIds: ["b"] });
    setAssemblyFabricCalculator(null);
    try {
      expect(store.getState().fieldSourceOf()).toBeNull();
    } finally {
      setAssemblyFabricCalculator(fakeAssemblyFabric);
    }
    expect(store.getState().fieldSourceOf()).not.toBeNull();
  });
});

describe("a fabric preset on a ground floor", () => {
  it("gives the floor its resistance and stores no U-value: the converter works it out", () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.setState({ elementsById: { g: ground } as never, elementIds: ["g"] });
    const extra = () => (store.getState().elementsById.g!.extra_json ?? {}) as Record<string, unknown>;
    const sync = () => act(() => syncGroundExposedPerimetersFromWalls(store.getState().elementsById, store.getState().updateElement));
    act(() => store.getState().setFabricPreset(partL()!));
    sync();
    expect(presetValueFor(store.getState().elementsById.g!, partL()!)).toEqual({ thermal_resistance_floor_construction: 4.5 });
    expect(extra().u_value).toBeUndefined();
    expect(extra().thermal_resistance_floor_construction).toBeUndefined();
  });

  it("keeps a U-value the user stated through a change of preset", () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.setState({ elementsById: { g: { ...ground, extra_json: { u_value: 0.3, _ground_u_value_manual: true } } } as never, elementIds: ["g"] });
    act(() => store.getState().setFabricPreset(partL()!));
    expect(store.getState().elementsById.g!.extra_json).toMatchObject({ u_value: 0.3 });
  });
});

describe("a preset's text", () => {
  it("in a saved preset file is checked by the converter; its build-ups by the editor", () => {
    const text = (more: Record<string, unknown>) => JSON.stringify({ name: "Spec", family: "fhs", values: { wall: { u_value: 0.2 } }, ...more });
    expect(parseFabricPreset(text({}))?.values.wall).toEqual({ u_value: 0.2 });
    expect(() => parseFabricPreset(text({ values: { wall: { u_value: 0 } } }))).toThrow('Fabric preset "Spec": the external wall U-value 0 is outside 0 to 10 W/m²·K.');
    expect(() => parseFabricPreset(text({ buildUps: { wall: 3 } }))).toThrow('Fabric preset "Spec": build-ups must be assembly ids.');
  });

  it("in a model is used when valid; one that is not is kept as written, with why, and not used; text that is not JSON fails", () => {
    expect(openedFabricPreset(undefined)).toEqual({ fabricPreset: null, fabricPresetUnusable: null });
    const good = JSON.stringify(partL());
    expect(openedFabricPreset(good)).toEqual({ fabricPreset: partL(), fabricPresetUnusable: null });
    const bad = '{"name":"Bad","values":{"wall":{"u_value":99}}}';
    expect(openedFabricPreset(bad)).toEqual({ fabricPreset: null, fabricPresetUnusable: { text: bad, problem: { message: 'Fabric preset "Bad": family must be "fhs" or "epc".', reason: 'family must be "fhs" or "epc"' } } });
    expect(() => openedFabricPreset("{")).toThrow("Not a fabric preset: the text is not JSON.");
    // A host without the rules cannot check it: the converter does (E068).
    setFabricPresetRules(null);
    try {
      // In the form the editor writes (version 3): the converter reads both alike.
      expect(openedFabricPreset(bad)).toEqual({ fabricPreset: { ...JSON.parse(bad), version: 3 }, fabricPresetUnusable: null });
    } finally {
      setFabricPresetRules(fakeFabricPresetRules);
    }
  });
});
