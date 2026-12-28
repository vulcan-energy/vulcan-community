// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GeometryWorkspaceResourcePort } from "../../../../geometry-editor-host/src/index";
import { FabricTable } from "../FabricTable";
import { PageDialogs } from "../PageDialogs";
import { currentUndoToast } from "../../lib/undoToast";
import { FabricTabCloseContext } from "../fabricTabCloseContext";
import { builtInFabricPresets, failFabricPresetRules, presetValueFor, setFabricPresetRules } from "../../lib/fabricPreset";
import type { BundledAssemblyLibrary } from "../../lib/assemblyLibrary";
import { computePatchFromSavedAssembly } from "../../lib/multiSelectAssemblyApply";
import { registerFakeAssemblyFabric } from "../../lib/__tests__/fakeAssemblyFabric";
import { fakeFabricPresetRules, registerFakeFabricPresets, statedFabricPreset } from "../../lib/__tests__/fakeFabricPresets";
import { createGeometryStore, GeometryStoreProvider } from "../../stores/geometryStore";
import { asOlderWriter } from '../../lib/__tests__/olderWriter';

registerFakeAssemblyFabric();
registerFakeFabricPresets();

const FABRIC_FILE = {
  Zone: { "zone 1": { BuildingElement: {
    "wall 0": { type: "BuildingElementOpaque", pitch: 90, u_value: 0.18 },
    "roof 0": { type: "BuildingElementOpaque", pitch: 45, u_value: 0.11 },
    "external door": { type: "BuildingElementOpaque", pitch: 90, is_external_door: true, u_value: 1 },
    "window 0": { type: "BuildingElementTransparent", u_value: 1.2, g_value: 0.75 },
    ground: { type: "BuildingElementGround", u_value: 0.13, thermal_resistance_floor_construction: 6.12 },
    "wall 4": { type: "BuildingElementAdjacentConditionedSpace", u_value: 0.15 },
    "wall 5": { type: "BuildingElementAdjacentUnconditionedSpace_Simple", u_value: 0.18 },
  } } },
};

const line = [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }];
/** The toast of a table edit: it changes the model only. */
const CHANGED_HERE = "Changed in this model only. Click Save fabric preset… to use the change in other models.";
const wall = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id, name, type: "BuildingElementOpaque", zoneId: "zone", pitch: 90, width: 4, height: 2, area: 8, coordinates: line, extra_json: extra,
});

function resources(files: Record<string, string> = {}, overrides: Partial<GeometryWorkspaceResourcePort> = {}): GeometryWorkspaceResourcePort {
  return {
    availability: "available",
    readText: vi.fn(async (path: string) => files[path] ?? "{}"),
    readFile: vi.fn(),
    writeText: vi.fn(async () => undefined),
    writeBytes: vi.fn(),
    removeFile: vi.fn(),
    ensureDirectory: vi.fn(async () => undefined),
    exists: vi.fn(async () => false),
    list: vi.fn(async (path: string) => Object.keys(files).filter((file) => file.startsWith(`${path}/`))
      .map((file) => ({ name: file.split("/").pop()!, kind: "file" as const }))),
    ...overrides,
  };
}

function setup(elements: Record<string, unknown>, options: { defaultsJson?: unknown; family?: "fhs" | "epc"; port?: GeometryWorkspaceResourcePort; close?: () => void; fileLabel?: string; store?: ReturnType<typeof createGeometryStore>; dialogs?: boolean } = {}) {
  const store = options.store ?? createGeometryStore({ defaultDefaultsPath: null });
  if (!options.store) {
    store.setState({
      elementsById: elements as never, elementIds: Object.keys(elements), defaultsJson: (options.defaultsJson ?? FABRIC_FILE) as never,
      // History entries are the saved CSV, so the fixture must be exportable.
      zones: [{ id: "zone", name: "Zone", floorArea: 1, height: 2 }],
    });
  }
  const { container } = render(
    <GeometryStoreProvider store={store}>
      <FabricTabCloseContext value={options.close ?? null}>
        <FabricTable workspaceResourcePort={options.port ?? resources()} family={options.family ?? "fhs"} fileLabel={options.fileLabel ?? "Standard template"} />
      </FabricTabCloseContext>
      {/* The page's questions (`dialogs`): Save fabric preset… asks for the name. */}
      {options.dialogs ? <PageDialogs /> : null}
    </GeometryStoreProvider>,
  );
  const row = (key: string) => container.querySelector(`[data-fabric-row="${key}"]`) as HTMLElement;
  const extra = (id: string) => store.getState().elementsById[id]!.extra_json as Record<string, unknown>;
  const cell = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
  return { store, row, extra, cell };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type User = ReturnType<typeof userEvent.setup>;
/** Answers Save fabric preset…'s question with `name`. */
async function nameIt(user: User, name: string) {
  const dialog = await screen.findByRole("dialog", { name: "Save fabric preset" });
  const field = within(dialog).getByRole("textbox", { name: "Name" });
  await user.clear(field);
  await user.type(field, `${name}{Enter}`);
}
/** Chooses `button` in the open question `title`. */
async function answer(user: User, title: string, button: string) {
  await user.click(within(await screen.findByRole("dialog", { name: title })).getByRole("button", { name: button }));
}
/** The Fabric tab's failure notice. */
const refusal = () => currentUndoToast()?.error ? currentUndoToast()!.message : null;
/** Add from library…, then one of its items. */
async function pick(user: User, name: string | RegExp) {
  await user.click(screen.getByRole("button", { name: "Add from library…" }));
  await user.click(await screen.findByRole("menuitem", { name }));
}
/** The items of Add from library…, as text, with the menu open. */
async function libraryMenu(user: User) {
  await user.click(screen.getByRole("button", { name: "Add from library…" }));
  return screen.getByRole("menu", { name: "Add from library…" });
}

describe("FabricTable", () => {
  it("says so in a host that cannot read the converter's presets, and shows them when the rules arrive", () => {
    setFabricPresetRules(null);
    try {
      setup({ a: wall("a", "Wall A") });
      expect(screen.getByText("Fabric presets are not available. Reload the page. A preset in the model is still used when you run it.")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Add from library…" })).not.toBeInTheDocument();
      expect(() => builtInFabricPresets()).toThrow("This host cannot read fabric presets.");
      act(() => setFabricPresetRules(fakeFabricPresetRules));
      expect(screen.getByRole("button", { name: "Add from library…" })).toBeInTheDocument();
    } finally {
      setFabricPresetRules(fakeFabricPresetRules);
    }
  });

  it("says why when the host could not load the converter's presets", () => {
    failFabricPresetRules("The converter did not start: no network.");
    try {
      setup({ a: wall("a", "Wall A") });
      expect(screen.getByRole("alert")).toHaveTextContent("Fabric presets could not load. The converter did not start: no network.");
      expect(screen.queryByText(/Reload the page/)).not.toBeInTheDocument();
    } finally {
      setFabricPresetRules(fakeFabricPresetRules);
    }
  });

  it.each([
    ['{"name":"X","family":"fhs"}', 'Fabric preset "X": it has no values.', "it has no values"],
    ['{"name":"X","family":"fhs","values":null}', 'Fabric preset "X": it has no values.', "it has no values"],
    ['{"name":"X","family":"fhs","values":{"wall":{"u_value":99}}}', 'Fabric preset "X": the external wall U-value 99 is outside 0 to 10 W/m²·K.', "the external wall U-value 99 is outside 0 to 10 W/m²·K"],
    ['{"family":"fhs","values":{}}', "Not a fabric preset: it has no name.", "it has no name"],
    // A name with a quote: the reason still comes alone.
    ['{"name":"Say \\"hi\\": now","family":"fhs","values":{"wall":{"g_value":0.5}}}', 'Fabric preset "Say "hi": now": the external wall values do not take the g-value.', "the external wall values do not take the g-value"],
  ])("opens a saved model whose preset is not valid, says why, uses none and saves the row as written: %s", (text, problem, reason) => {
    const { store: first } = setup({ a: wall("a", "Wall A") });
    const csv = first.getState().generateCSV({ allowUnresolvedMigration: true })
      .replace(/^(Metadata[^\n]*\n)/, `$1FabricPreset,"${text.replace(/"/g, '""')}",,,,,,,,,,,,,\n`);
    cleanup();
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(csv);
    store.setState({ defaultsJson: FABRIC_FILE as never });
    expect(store.getState().fabricPreset).toBeNull();
    expect(store.getState().fabricPresetUnusable).toEqual({ text, problem: { message: problem, reason } });
    const { cell } = setup({}, { store });
    expect(screen.getByText(`The model's fabric preset is not valid, so the model cannot run: ${reason}. Choose a fabric preset in Add from library….`)).toBeInTheDocument();
    // The defaults file gives no U-value (a design fact): the cell is blank.
    expect(cell("External walls U-value").value).toBe("");
    const saved = store.getState().generateCSV({ allowUnresolvedMigration: true });
    expect(saved.split("\n").filter((row) => row.startsWith("FabricPreset,"))).toEqual([`FabricPreset,"${text.replace(/"/g, '""')}",,,,,,,,,,,,,`]);
  });

  it("names the assembly library, not its folder, when it cannot load", () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.setState({ defaultsJson: FABRIC_FILE as never, bundledAssemblyLibraryError: "no workspace folder" } as never);
    setup({}, { store });
    expect(screen.getByText("Could not load the assembly library: no workspace folder")).toBeInTheDocument();
  });

  it("shows every construction type with no drawing yet, so build-ups can be chosen first", () => {
    const { store, row, cell } = setup({});
    // Each type's first preset takes the defaults file's name, under its type's heading.
    expect(screen.getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Preset", "Used by", "U-value W/m²·K", "Build-up", "External walls", "Party walls", "Walls to unheated space", "Internal walls",
      "Roofs", "Ground floors", "Windows", "Doors",
    ]);
    expect(row("wall")).toHaveTextContent(/^Standard templateThis preset gives no fabric values\. Enter them in this row, or click Add from library…0/);
    // The defaults file gives no fabric values (design facts): the cell is blank, to be stated.
    expect(cell("External walls U-value").value).toBe("");
    // A preset that states them shows them.
    act(() => store.getState().setFabricPreset(statedFabricPreset()));
    expect(cell("External walls U-value").value).toBe("0.18");
    expect(cell("Roofs U-value").value).toBe("0.11");
    // The ground's U-value comes from the floor calculation: the table states its resistance.
    expect(row("ground_floor")).toHaveTextContent(/^Standard template0R/);
    expect(cell("Ground floors construction resistance").value).toBe("6.12");
    expect(cell("Windows U-value").value).toBe("1.2");
    expect(cell("Windows g-value").value).toBe("0.75");
    expect(row("door")).toHaveTextContent("Standard template0—");
    expect(cell("Doors U-value").value).toBe("1");
    // Walls to unheated space and internal walls are two types.
    expect(cell("Walls to unheated space U-value").value).toBe("0.18");
    expect(cell("Internal walls U-value").value).toBe("0.15");
    expect(within(row("wall")).getByLabelText("Build-up, External walls")).toBeInTheDocument();
  });

  it("picks a build-up from the library picker, grouped like the element's, with each option's U", async () => {
    const user = userEvent.setup();
    const board = { id: "board", name: "Board", shortName: "board", lambda_W_mK: 0.04, density_kg_m3: 500, specific_heat_J_kg_K: 1500 };
    const sample = { id: "example.wall", name: "Sample wall", elementType: "wall", layers: [{ kind: "solid", materialId: "board", thickness_m: 0.2 }] };
    const ours = { id: "user:asm:wall", name: "Our wall", elementType: "wall", sourceType: "user", layers: [{ kind: "solid", materialId: "board", thickness_m: 0.1 }] };
    const roof = { id: "example.roof", name: "Sample roof", elementType: "roof", layers: [{ kind: "solid", materialId: "board", thickness_m: 0.3 }] };
    const library = {
      materialsById: new Map([["board", board]]), cavityResistanceByType: new Map(), cavityRows: [],
      examples: [sample, ours, roof], materialCategories: [],
    } as unknown as BundledAssemblyLibrary;
    const { store, row } = setup({});
    act(() => store.setState({ bundledAssemblyLibrary: library }));
    await user.click(within(row("wall")).getByRole("button", { name: "Build-up, External walls" }));
    const listbox = screen.getByRole("listbox");
    await waitFor(() => expect(listbox.parentElement).toHaveStyle({ pointerEvents: "auto" }));
    expect(within(listbox).getAllByRole("group").map((group) => group.getAttribute("aria-label"))).toEqual(["Yours", "Library · Walls"]);
    expect(within(listbox).queryByText("Sample roof")).not.toBeInTheDocument();
    const u = computePatchFromSavedAssembly(sample as never, library, "BuildingElementOpaque", 90).preview.u;
    const option = within(listbox).getByRole("option", { name: /Sample wall/ });
    expect(within(option).getByText(u.toFixed(2))).toBeInTheDocument();
    await user.click(option);
    expect(store.getState().creationDefaultAssemblyIds.wall).toBe("example.wall");
    expect(within(row("wall")).getByRole("button", { name: "Build-up, External walls" })).toHaveTextContent("Sample wall");
    await user.click(within(row("wall")).getByRole("button", { name: "Build-up, External walls" }));
    await waitFor(() => expect(screen.getByRole("listbox").parentElement).toHaveStyle({ pointerEvents: "auto" }));
    await user.click(screen.getByRole("option", { name: "None" }));
    expect(store.getState().creationDefaultAssemblyIds.wall).toBeUndefined();
  });

  it("gives a type's build-up to its walls with no fabric of their own too, in one undo step", async () => {
    const user = userEvent.setup();
    const board = { id: "board", name: "Board", shortName: "board", lambda_W_mK: 0.04, density_kg_m3: 500, specific_heat_J_kg_K: 1500 };
    const sample = { id: "example.wall", name: "Sample wall", elementType: "wall", layers: [{ kind: "solid", materialId: "board", thickness_m: 0.2 }] };
    const library = { materialsById: new Map([["board", board]]), cavityResistanceByType: new Map(), cavityRows: [], examples: [sample], materialCategories: [] } as unknown as BundledAssemblyLibrary;
    // A new build's walls before any fabric (the EPC template gives none), and one with its own U-value.
    const { store, row, extra } = setup({ a: wall("a", "Wall A"), b: wall("b", "Wall B"), c: wall("c", "Wall C", { u_value: 0.3 }) });
    act(() => store.setState({ bundledAssemblyLibrary: library }));
    await user.click(within(row("wall")).getByRole("button", { name: "Build-up, External walls" }));
    await waitFor(() => expect(screen.getByRole("listbox").parentElement).toHaveStyle({ pointerEvents: "auto" }));
    await user.click(screen.getByRole("option", { name: /Sample wall/ }));
    expect(store.getState().creationDefaultAssemblyIds.wall).toBe("example.wall");
    expect(extra("a").vulcan_assembly_v1).toBeTruthy();
    expect(extra("b").vulcan_assembly_v1).toBeTruthy();
    // A wall with fabric of its own keeps it.
    expect(extra("c")).toEqual({ u_value: 0.3 });
    expect(currentUndoToast()?.message).toBe("2 external walls with no fabric of their own take the build-up Sample wall.");
    // The row says what holds the values now: the build-up, written into the walls.
    expect(row("wall")).toHaveTextContent("This preset gives no fabric values. Its elements take their values from the build-up. Enter the other values in this row.");
    expect(row("wall")).toHaveTextContent("3 · 2 with a build-up · 1 with own values");
    // A saved wall that holds its build-up and a U-value of its own over it: it counts in both.
    const a = store.getState().elementsById.a!;
    act(() => store.setState({ elementsById: { ...store.getState().elementsById, a: { ...a, extra_json: { ...extra("a"), u_value: 0.15 } } } }));
    expect(row("wall")).toHaveTextContent("3 · 2 with a build-up · 2 with own values");
    act(() => store.setState({ elementsById: { ...store.getState().elementsById, a } }));
    act(() => store.getState().undo());
    expect(extra("a").vulcan_assembly_v1).toBeUndefined();
    expect(store.getState().creationDefaultAssemblyIds.wall).toBeUndefined();
  });

  it("gives a second preset of a kind its own build-up, which an element drawn with it takes", async () => {
    const user = userEvent.setup();
    const board = { id: "board", name: "Board", shortName: "board", lambda_W_mK: 0.04, density_kg_m3: 500, specific_heat_J_kg_K: 1500 };
    const sample = { id: "example.wall", name: "Sample wall", elementType: "wall", layers: [{ kind: "solid", materialId: "board", thickness_m: 0.2 }] };
    const library = { materialsById: new Map([["board", board]]), cavityResistanceByType: new Map(), cavityRows: [], examples: [sample], materialCategories: [] } as unknown as BundledAssemblyLibrary;
    const { store } = setup({});
    act(() => {
      store.setState({ bundledAssemblyLibrary: library });
      store.getState().setFabricPreset({ name: "Plot 7", family: "fhs", version: 3, values: {}, presets: [{ id: "tc", row: "wall", name: "Timber-clad wall", values: { u_value: 0.22 } }] });
    });
    const row = document.querySelector('[data-fabric-preset="tc"]') as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "Build-up, Timber-clad wall" }));
    await waitFor(() => expect(screen.getByRole("listbox").parentElement).toHaveStyle({ pointerEvents: "auto" }));
    await user.click(screen.getByRole("option", { name: /Sample wall/ }));
    expect(store.getState().fabricPreset?.presets?.[0]?.buildUp).toBe("example.wall");
    // The type's own build-up stays as it was.
    expect(store.getState().creationDefaultAssemblyIds.wall).toBeUndefined();
    // Open, the row says when an element takes it.
    await user.click(within(row).getByRole("button", { name: "Timber-clad wall" }));
    expect(screen.getByText("Copied when an external wall is drawn with this preset")).toBeInTheDocument();
    act(() => store.getState().undo());
    expect(store.getState().fabricPreset?.presets?.[0]?.buildUp).toBeUndefined();
  });

  it("gives another preset's build-up to its walls with no fabric, but not to walls whose preset gives a value it writes", async () => {
    const user = userEvent.setup();
    const board = { id: "board", name: "Board", shortName: "board", lambda_W_mK: 0.04, density_kg_m3: 500, specific_heat_J_kg_K: 1500 };
    const sample = { id: "example.wall", name: "Sample wall", elementType: "wall", layers: [{ kind: "solid", materialId: "board", thickness_m: 0.2 }] };
    const library = { materialsById: new Map([["board", board]]), cavityResistanceByType: new Map(), cavityRows: [], examples: [sample], materialCategories: [] } as unknown as BundledAssemblyLibrary;
    const follows = (id: string) => ({ preset_id: id });
    const { store, extra } = setup({ a: wall("a", "Wall A", follows("bare")), b: wall("b", "Wall B", follows("tc")), c: wall("c", "Wall C", follows("adl")) });
    act(() => {
      store.setState({ bundledAssemblyLibrary: library });
      store.getState().setFabricPreset({ name: "Plot 7", family: "fhs", version: 3, values: {}, presets: [
        { id: "bare", row: "wall", name: "Bare wall", values: {} },
        { id: "tc", row: "wall", name: "Timber-clad wall", values: { areal_heat_capacity: 75000 } },
        { id: "adl", row: "wall", name: "Limiting wall", values: { u_value: 0.26 } },
      ] });
    });
    const pick = async (id: string, name: string) => {
      const row = document.querySelector(`[data-fabric-preset="${id}"]`) as HTMLElement;
      await user.click(within(row).getByRole("button", { name: `Build-up, ${name}` }));
      await waitFor(() => expect(screen.getByRole("listbox").parentElement).toHaveStyle({ pointerEvents: "auto" }));
      await user.click(screen.getByRole("option", { name: /Sample wall/ }));
    };
    await pick("bare", "Bare wall");
    expect(extra("a").vulcan_assembly_v1).toBeTruthy();
    expect(currentUndoToast()?.message).toMatch(/\. 1 external wall with no fabric of its own takes the build-up Sample wall\.$/);
    act(() => store.getState().undo());
    expect(extra("a").vulcan_assembly_v1).toBeUndefined();
    expect(store.getState().fabricPreset?.presets?.[0]?.buildUp).toBeUndefined();
    // The preset's own heat capacity stays in force: the wall takes nothing.
    await pick("tc", "Timber-clad wall");
    expect(extra("b").vulcan_assembly_v1).toBeUndefined();
    expect(store.getState().fabricPreset?.presets?.[1]?.buildUp).toBe("example.wall");
    // A limiting U-value (AD L 2026) stays in force too.
    await pick("adl", "Limiting wall");
    expect(extra("c").vulcan_assembly_v1).toBeUndefined();
  });

  it("opens a model saved with the old Part L 2021 built-in as AD L 2026 limiting values, and says so", () => {
    const old = '{"name":"Part L 2021","family":"fhs","values":{"wall":{"u_value":0.26},"adjacent_wall":{"u_value":0.26},"roof":{"u_value":0.16},"door":{"u_value":1.6},"ground_floor":{"thermal_resistance_floor_construction":4.5},"window":{"u_value":1.6,"g_value":0.63}}}';
    const { store: first } = setup({ a: wall("a", "Wall A") });
    const csv = asOlderWriter(first.getState().generateCSV({ allowUnresolvedMigration: true }))
      .replace(/^(Metadata[^\n]*\n)/, `$1FabricPreset,"${old.replace(/"/g, '""')}",,,,,,,,,,,,,\n`);
    cleanup();
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = store.getState().loadFromCSV(csv);
    expect(store.getState().fabricPreset).toEqual(builtInFabricPresets().find((preset) => preset.name === "AD L 2026 limiting values"));
    expect(notices.join("\n")).toContain("Fabric preset changed from Part L 2021 to AD L 2026 limiting values");
    // Unsaved: Save writes the new preset.
    expect(store.getState().generateCSV()).not.toBe(store.getState().lastSavedCsv);
    // Opened before the converter's rules arrive: renamed when they do, with the notice.
    setFabricPresetRules(null);
    let late: ReturnType<typeof createGeometryStore>;
    try {
      late = createGeometryStore({ defaultDefaultsPath: null });
      late.getState().loadFromCSV(csv);
      expect(late.getState().fabricPreset?.name).toBe("Part L 2021");
    } finally {
      setFabricPresetRules(fakeFabricPresetRules);
    }
    expect(late.getState().fabricPreset?.name).toBe("AD L 2026 limiting values");
    expect(late.getState().lateLoadNotice).toContain("Fabric preset changed from Part L 2021 to AD L 2026 limiting values");
    // Rules that fail to load are not rules that arrived: the open waits, and nothing throws.
    setFabricPresetRules(null);
    try {
      const failed = createGeometryStore({ defaultDefaultsPath: null });
      failed.getState().loadFromCSV(csv);
      expect(() => failFabricPresetRules("The converter did not start.")).not.toThrow();
      expect(failed.getState().fabricPreset?.name).toBe("Part L 2021");
    } finally {
      setFabricPresetRules(fakeFabricPresetRules);
    }
    // A preset of the user's with the old name and other values stays as it is.
    const own = createGeometryStore({ defaultDefaultsPath: null });
    own.getState().loadFromCSV(csv.replace('""u_value"":0.26},""adjacent', '""u_value"":0.3},""adjacent'));
    expect(own.getState().fabricPreset?.name).toBe("Part L 2021");
  });

  it("gives party walls the AD L 2026 limit, and says what the built-in states", async () => {
    const user = userEvent.setup();
    const party = { id: "p", name: "Party", type: "BuildingElementPartyWall", zoneId: "zone", pitch: 90, width: 4, height: 2, area: 8, coordinates: line, extra_json: {} };
    const { store, row, cell } = setup({ p: party });
    await libraryMenu(user);
    const choice = screen.getByRole("menuitem", { name: "AD L 2026 limiting values" });
    expect(choice).toHaveAccessibleDescription("U-values at the limits in Approved Document L 2026 Volume 1, Table 3.1. The floor limit is U 0.18. Vulcan works out a floor's U-value from its layers and shape, so this preset gives the floor R 4.5 m²·K/W. Table 3.1 sets no g-value; Vulcan uses 0.63. For a rooflight at 2.2, choose the preset Rooflight on the rooflight.");
    await user.click(choice);
    expect(cell("Party walls whole-wall U-value").value).toBe("0.2");
    expect(row("party_wall")).toHaveTextContent("AD L 2026 limiting values1");
    expect(store.getState().fabricPreset?.values.party_wall).toEqual({ u_value_whole_wall: 0.2 });
  });

  it("edits a party wall preset's heat capacity, mass distribution, construction resistance and cavity type, as an external wall's", async () => {
    const user = userEvent.setup();
    const party = { id: "p", name: "Party", type: "BuildingElementPartyWall", zoneId: "zone", pitch: 90, width: 4, height: 2, area: 8, coordinates: line, extra_json: {} };
    const { store } = setup({ p: party });
    await user.click(screen.getAllByRole("button", { name: "Standard template" })[1]!);
    const open = screen.getByRole("region", { name: "Standard template, open" });
    // The template fills none of them: each says Not stated until the user chooses it.
    for (const label of ["Heat capacity per area", "Mass distribution", "Party wall cavity type"]) {
      expect(within(open).getByLabelText(`Standard template ${label}`)).toHaveValue("");
    }
    expect(within(open).getByLabelText("Standard template Construction resistance")).toHaveAttribute("placeholder", "Not stated");
    // A defined resistance needs the cavity's own resistance, which a preset does not hold.
    expect(within(within(open).getByLabelText("Standard template Party wall cavity type")).queryByRole("option", { name: "Defined resistance" })).toBeNull();
    await user.selectOptions(within(open).getByLabelText("Standard template Heat capacity per area"), "Medium");
    await user.selectOptions(within(open).getByLabelText("Standard template Mass distribution"), "D: Mass equally distributed");
    await user.selectOptions(within(open).getByLabelText("Standard template Party wall cavity type"), "filled_sealed");
    await user.type(within(open).getByLabelText("Standard template Construction resistance"), "0.5{Enter}");
    const values = { areal_heat_capacity: "Medium", mass_distribution_class: "D: Mass equally distributed", party_wall_cavity_type: "filled_sealed", thermal_resistance_construction: 0.5 };
    expect(store.getState().fabricPreset?.values.party_wall).toEqual(values);
    // The party wall follows them, and stores none.
    expect(presetValueFor(store.getState().elementsById.p!, store.getState().fabricPreset)).toEqual(values);
    expect(store.getState().elementsById.p!.extra_json).toEqual({});
    // Save and open: the row comes back as written.
    const csv = store.getState().generateCSV({ allowUnresolvedMigration: true });
    const reloaded = createGeometryStore({ defaultDefaultsPath: null });
    reloaded.getState().loadFromCSV(csv);
    expect(reloaded.getState().fabricPreset?.values.party_wall).toEqual(values);
    // A filled and sealed cavity takes no lining: the row offers none. An unfilled one does, in the form's words.
    expect(within(open).queryByLabelText("Standard template Party wall lining type")).toBeNull();
    await user.selectOptions(within(open).getByLabelText("Standard template Party wall cavity type"), "unfilled_unsealed");
    const lining = within(open).getByLabelText("Standard template Party wall lining type");
    expect(within(lining).getAllByRole("option").map((option) => option.textContent)).toEqual(["Not stated", "Wet plaster", "Dry lined"]);
    await user.selectOptions(lining, "dry_lined");
    expect(store.getState().fabricPreset?.values.party_wall).toMatchObject({ party_wall_cavity_type: "unfilled_unsealed", party_wall_lining_type: "dry_lined" });
    // A cavity that takes no lining drops it.
    await user.selectOptions(within(open).getByLabelText("Standard template Party wall cavity type"), "solid");
    expect(store.getState().fabricPreset?.values.party_wall).not.toHaveProperty("party_wall_lining_type");
  });

  it.each([
    ["party_wall", "BuildingElementPartyWall", 1],
    ["adjacent_wall", "BuildingElementAdjacentUnconditionedSpace_Simple", 2],
    ["internal_wall", "BuildingElementAdjacentConditionedSpace", 3],
    ["ground_floor", "BuildingElementGround", 5],
  ] as const)("offers a %s preset the heat capacity and mass distribution the external walls take", async (row, type, index) => {
    const user = userEvent.setup();
    const element = { id: "e", name: "E", type, zoneId: "zone", pitch: 90, width: 4, height: 2, area: 8, coordinates: line, extra_json: {} };
    const { store } = setup({ e: element });
    await user.click(screen.getAllByRole("button", { name: "Standard template" })[index]!);
    const open = screen.getByRole("region", { name: "Standard template, open" });
    await user.selectOptions(within(open).getByLabelText("Standard template Heat capacity per area"), "Heavy");
    await user.selectOptions(within(open).getByLabelText("Standard template Mass distribution"), "I: Mass concentrated at internal side");
    expect(store.getState().fabricPreset?.values[row]).toMatchObject({ areal_heat_capacity: "Heavy", mass_distribution_class: "I: Mass concentrated at internal side" });
    // Only an internal wall's preset values are the whole construction's, where its own are for half of it.
    const whole = within(open).queryByText("The U-value and the heat capacity number are for the whole wall, not for half of it.");
    if (row === "internal_wall") expect(whole).toBeInTheDocument();
    else expect(whole).toBeNull();
  });

  // Not repeated elsewhere: the other open tests cover a version 1-2 upgrade and an invalid row, not a valid version 3 row of the old form.
  it("opens a model saved with a party wall, ground floor, internal wall and wall to unheated space row of the old form unchanged", () => {
    const old = '{"version":3,"name":"Site","family":"fhs","values":{"party_wall":{"u_value_whole_wall":0.2},"ground_floor":{"thermal_resistance_floor_construction":4.5},"internal_wall":{"u_value":0.26},"adjacent_wall":{"u_value":0.26}}}';
    const party = { id: "p", name: "Party", type: "BuildingElementPartyWall", zoneId: "zone", pitch: 90, width: 4, height: 2, area: 8, coordinates: line, extra_json: { areal_heat_capacity: "Heavy" } };
    const { store: first } = setup({ p: party });
    const csv = first.getState().generateCSV({ allowUnresolvedMigration: true })
      .replace(/^(Metadata[^\n]*\n)/, `$1FabricPreset,"${old.replace(/"/g, '""')}",,,,,,,,,,,,,\n`);
    cleanup();
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(csv);
    expect(store.getState().fabricPreset).toEqual(JSON.parse(old));
    const p = Object.values(store.getState().elementsById).find((element) => element.name === "Party")!;
    // The party wall takes the whole-wall U-value only; its own heat capacity stays its own.
    expect(presetValueFor(p, store.getState().fabricPreset)).toEqual({ u_value_whole_wall: 0.2 });
    expect(store.getState().generateCSV({ allowUnresolvedMigration: true }).split("\n").filter((line) => line.startsWith("FabricPreset,")))
      .toEqual(csv.split("\n").filter((line) => line.startsWith("FabricPreset,")));
  });

  it("lists each type's other presets under it, with the elements that use each one", async () => {
    const user = userEvent.setup();
    const window = (id: string, extra: Record<string, unknown> = {}) => ({
      id, name: `Window ${id}`, type: "BuildingElementTransparent", zoneId: "zone", width: 1, height: 1, coordinates: line, extra_json: extra,
    });
    const { store } = setup({ a: window("a"), b: window("b", { preset_id: "r1" }), c: window("c", { preset_id: "r1", u_value: 1.9 }) });
    const adl = builtInFabricPresets().find((item) => item.name === "AD L 2026 limiting values")!;
    const rooflight = { id: "r1", row: "window" as const, name: "Rooflight", values: { u_value: 2.2, g_value: 0.63 } };
    act(() => store.getState().setFabricPreset({ ...adl, version: 2, presets: [rooflight] }));
    expect(screen.getByRole("columnheader", { name: "Preset" })).toBeInTheDocument();
    const row = document.querySelector('[data-fabric-preset="r1"]') as HTMLElement;
    expect(row).toHaveTextContent("Rooflight2 · 1 with own values");
    expect(document.querySelector('[data-fabric-row="window"]')).toHaveTextContent("AD L 2026 limiting values1");
    expect((screen.getByLabelText("Rooflight U-value") as HTMLInputElement).value).toBe("2.2");
    // An edit of its value changes the model's preset only, in one undo step.
    const u = screen.getByLabelText("Rooflight U-value");
    await user.clear(u);
    await user.type(u, "2{Enter}");
    expect(store.getState().fabricPreset?.presets?.[0]?.values).toEqual({ u_value: 2, g_value: 0.63 });
    expect(screen.getByText(CHANGED_HERE)).toBeInTheDocument();
    act(() => store.getState().undo());
    expect(store.getState().fabricPreset?.presets?.[0]?.values).toEqual({ u_value: 2.2, g_value: 0.63 });
    // Another choice keeps the presets elements use, so they still run.
    await pick(user, "HEM case study");
    expect(store.getState().fabricPreset).toMatchObject({ name: "HEM case study", version: 3 });
    // The AD L first presets it replaced stay too, as more presets of their kinds.
    expect(store.getState().fabricPreset?.presets?.map((entry) => entry.id === "r1" ? "r1" : entry.name)).toEqual(["r1", ...new Array(store.getState().fabricPreset!.presets!.length - 1).fill("AD L 2026 limiting values")]);
    expect(document.querySelector('[data-fabric-preset="r1"]')).toHaveTextContent("Rooflight2");
    // A preset no element uses yet stays too; a choice with a preset of the same type and name changes nothing.
    act(() => store.getState().setFabricPreset({ ...adl, version: 2, presets: [{ ...rooflight, id: "unused" }] }));
    await pick(user, "HEM case study");
    expect(store.getState().fabricPreset).toMatchObject({ name: "HEM case study" });
    expect(store.getState().fabricPreset?.presets?.[0]?.id).toBe("unused");

  });

  it("keeps the first presets a fabric preset from the library replaces as more presets of their kind, with their build-up", async () => {
    const user = userEvent.setup();
    const { store } = setup({ a: wall("a", "Wall A") });
    act(() => {
      store.getState().setFabricPreset({ name: "Plot 7 spec", family: "fhs", version: 3, values: { wall: { u_value: 0.2, colour: "Dark" }, window: { u_value: 1.2 } } });
      store.getState().setCreationDefaultAssemblyIds({ wall: "example.wall" });
    });
    await pick(user, "HEM case study");
    const next = store.getState().fabricPreset!;
    expect(next.name).toBe("HEM case study");
    expect(next.presets?.map(({ row, name, values, buildUp }) => ({ row, name, values, buildUp }))).toEqual([
      { row: "wall", name: "Plot 7 spec", values: { u_value: 0.2, colour: "Dark" }, buildUp: "example.wall" },
      { row: "window", name: "Plot 7 spec", values: { u_value: 1.2 }, buildUp: undefined },
    ]);
    // The wall follows the new first preset; the earlier one is a row it can choose.
    expect(store.getState().elementsById.a!.extra_json).not.toHaveProperty("preset_id");
    expect(screen.getByRole("status")).toHaveTextContent("Each kind's first preset is now HEM case study. Plot 7 spec stays in the list as a preset of each kind it has values for.");
    act(() => store.getState().undo());
    expect(store.getState().fabricPreset?.name).toBe("Plot 7 spec");
    expect(store.getState().fabricPreset?.presets).toBeUndefined();
  });

  it("adds no row twice when you switch between two fabric presets and back", async () => {
    const user = userEvent.setup();
    const { store } = setup({});
    await pick(user, "AD L 2026 limiting values");
    await pick(user, "HEM case study");
    const once = store.getState().fabricPreset!.presets!.length;
    await pick(user, "AD L 2026 limiting values");
    await pick(user, "HEM case study");
    expect(store.getState().fabricPreset!.presets!.length).toBe(once);
    const names = store.getState().fabricPreset!.presets!.map((entry) => `${entry.row} ${entry.name}`);
    expect(new Set(names).size).toBe(names.length);
  });

  it("changes nothing when the chosen set has a preset of the same type and name as one of the model's", async () => {
    const user = userEvent.setup();
    const rooflight = { id: "r1", row: "window" as const, name: "Rooflight", values: { u_value: 2.2 } };
    const site = { name: "Site", family: "fhs", values: {}, version: 2, presets: [{ ...rooflight, id: "r2" }] };
    const port = resources({ "input/fabric_presets/site.json": JSON.stringify(site) });
    const { store } = setup({ a: wall("a", "Wall A") }, { port });
    const model = { name: "Plot 7", family: "fhs" as const, values: {}, version: 3 as const, presets: [rooflight] };
    act(() => store.getState().setFabricPreset(model));
    await waitFor(() => expect(port.list).toHaveBeenCalled());
    await pick(user, "Site");
    expect(refusal()).toBe("Not changed: this model and Site each have a preset named Rooflight for windows. Change the name in the preset file, then choose it again.");
    expect(store.getState().fabricPreset).toEqual(model);
  });

  it("names the elements that follow a preset the model does not have, and gives them the first preset", async () => {
    const user = userEvent.setup();
    const { store, extra } = setup({ a: wall("a", "Wall A", { preset_id: "gone", u_value: 0.3 }), b: wall("b", "Wall B") });
    expect(screen.getByText(/uses a preset that this model does not have for its type, so the model cannot run/)).toHaveTextContent("1 element uses a preset");
    await pick(user, "AD L 2026 limiting values");
    expect(screen.getByText(/does not have for its type, so the model cannot run/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Use the first preset" }));
    expect(extra("a")).toEqual({ u_value: 0.3 });
    expect(screen.queryByText(/does not have for its type, so the model cannot run/)).not.toBeInTheDocument();
    expect(screen.getByText("The elements now use the first preset of their kind.")).toBeInTheDocument();
    act(() => store.getState().undo());
    expect(extra("a")).toEqual({ preset_id: "gone", u_value: 0.3 });
  });

  it("saves the model's other presets with the fabric preset", async () => {
    const user = userEvent.setup();
    const port = resources();
    const { store } = setup({ a: wall("a", "Wall A") }, { port, dialogs: true });
    const rooflight = { id: "r1", row: "window" as const, name: "Rooflight", values: { u_value: 2.2 } };
    act(() => store.getState().setFabricPreset({ name: "Plot 7", family: "fhs", values: { wall: { u_value: 0.2 } }, version: 2, presets: [rooflight] }));
    await user.click(screen.getByRole("button", { name: "Save fabric preset…" }));
    await nameIt(user, "Site spec");
    await waitFor(() => expect(port.writeText).toHaveBeenCalled());
    const saved = JSON.parse((vi.mocked(port.writeText).mock.calls[0] as unknown as [string, string])[1]);
    expect(saved).toMatchObject({ name: "Site spec", version: 3, presets: [rooflight] });
  });

  it("names a stored build-up the library does not hold as missing, not None", () => {
    const board = { id: "board", name: "Board", shortName: "board", lambda_W_mK: 0.04, density_kg_m3: 500, specific_heat_J_kg_K: 1500 };
    const library = { materialsById: new Map([["board", board]]), cavityResistanceByType: new Map(), cavityRows: [], examples: [], materialCategories: [] } as unknown as BundledAssemblyLibrary;
    const { store, row } = setup({});
    act(() => store.setState({ bundledAssemblyLibrary: library, creationDefaultAssemblyIds: { wall: "gone.wall" } }));
    expect(within(row("wall")).getByRole("button", { name: "Build-up, External walls" })).toHaveTextContent("gone.wall (missing from library)");
    fireEvent.click(within(row("wall")).getByRole("button", { name: "Build-up, External walls" }));
    fireEvent.click(screen.getByRole("option", { name: "gone.wall (missing from library)" }));
    expect(store.getState().creationDefaultAssemblyIds.wall).toBe("gone.wall");
    // The cell is red and says what it means: new walls take no build-up.
    const cell = row("wall").querySelector("[data-field-key='DefaultAssemblyWall']")!;
    expect(cell).toHaveClass("fabric-table__dropdown--missing");
    expect(cell).toHaveAttribute("title", "Missing from your assembly library: new elements take no build-up. Choose one from your library.");
  });

  it("says in Add from library… when it cannot list the saved presets", async () => {
    const user = userEvent.setup();
    const port = resources({}, { list: vi.fn(async () => { throw new DOMException("FSA listFiles failed: The request is not allowed by the user agent.", "NotAllowedError"); }) });
    setup({ a: wall("a", "Wall A") }, { port });
    await waitFor(() => expect(port.list).toHaveBeenCalled());
    const menu = await libraryMenu(user);
    expect(await within(menu).findByText("Vulcan could not list your saved fabric presets: Vulcan has no permission to use your workspace folder. Open the folder again.")).toBeInTheDocument();
  });

  it("says when the model's preset is for the other family and is not used", () => {
    const { store } = setup({ a: wall("a", "Wall A") }, { family: "epc" });
    act(() => store.setState({ fabricPreset: { name: "Plot 7", family: "fhs", values: { wall: { u_value: 0.2 } } } }));
    expect(screen.getByText("The model's fabric preset Plot 7 is for HEM:FHS. HEM:EPC new build does not use it. Choose a fabric preset for HEM:EPC new build in Add from library….")).toBeInTheDocument();
    cleanup();
    const other = setup({ a: wall("a", "Wall A") }, { family: "fhs" });
    act(() => other.store.setState({ fabricPreset: { name: "Our EPC spec", family: "epc", values: { wall: { u_value: 0.2 } } } }));
    expect(screen.getByText("The model's fabric preset Our EPC spec is for HEM:EPC new build. HEM:FHS does not use it. Choose a fabric preset for HEM:FHS in Add from library….")).toBeInTheDocument();
  });

  it("stores a preset once and leaves the elements as they are, in one undo step", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { store, row, extra, cell } = setup({ a: wall("a", "Wall A"), b: wall("b", "Wall B", { u_value: 0.3 }) });
    act(() => store.getState().saveToHistory("fixture baseline"));

    await pick(user, "AD L 2026 limiting values");
    expect(store.getState().fabricPreset?.name).toBe("AD L 2026 limiting values");
    // The converter gives Wall A the preset's U-value; the element itself does not change.
    expect(extra("a")).toEqual({});
    expect(extra("b")).toEqual({ u_value: 0.3 });
    expect(presetValueFor(store.getState().elementsById.a!, store.getState().fabricPreset)).toEqual({ u_value: 0.26 });
    expect(presetValueFor(store.getState().elementsById.b!, store.getState().fabricPreset)).toEqual({});
    expect(row("wall")).toHaveTextContent("2 · 1 with own values");
    expect(cell("External walls U-value").value).toBe("0.26");
    expect(cell("Walls to unheated space U-value").value).toBe("0.26");
    expect(cell("Internal walls U-value").value).toBe("0.26");
    expect(cell("Windows U-value").value).toBe("1.6");
    // AD L 2026 has a second window preset, rooflights at its 2.2 limit.
    expect(cell("Rooflight U-value").value).toBe("2.2");
    expect(cell("Windows g-value").value).toBe("0.63");
    expect(store.getState().defaultsPath).toBeUndefined();

    act(() => vi.advanceTimersByTime(350));
    act(() => store.getState().undo());
    expect(store.getState().fabricPreset).toBeNull();
  });

  it("counts only fabric values as an element's own: a heat capacity leaves the preset's U-value", async () => {
    const user = userEvent.setup();
    const { store, row } = setup({ a: wall("a", "Wall A", { areal_heat_capacity: 110000 }) });
    await pick(user, "AD L 2026 limiting values");
    expect(row("wall")).not.toHaveTextContent("with own values");
    expect(presetValueFor(store.getState().elementsById.a!, store.getState().fabricPreset)).toEqual({ u_value: 0.26 });
  });

  it("Apply to all clears the elements' own fabric values after a preview, in one undo step", async () => {
    const user = userEvent.setup();
    const { row, extra } = setup({ a: wall("a", "Wall A"), b: wall("b", "Wall B", { u_value: 0.3, mass_distribution_class: "I" }) });
    await pick(user, "AD L 2026 limiting values");
    await user.click(screen.getByRole("button", { name: "Apply to all elements…" }));
    const preview = screen.getByRole("region", { name: "Apply to all elements" });
    expect(preview).toHaveTextContent("This replaces the own values of this element:Wall B: U 0.26 from AD L 2026 limiting values");
    await user.click(within(preview).getByRole("button", { name: "Apply" }));
    // The mass distribution class is not a fabric value the preset gives: it stays.
    expect(extra("b")).toEqual({ u_value: undefined, thermal_resistance_construction: undefined, vulcan_assembly_v1: undefined, mass_distribution_class: "I" });
    expect(row("wall")).toHaveTextContent(/^AD L 2026 limiting values2/);
    expect(row("wall")).not.toHaveTextContent("with own values");
    expect(screen.getByText("Applied to 1 element. Undo restores their values.")).toBeInTheDocument();
  });

  it("leaves elements alone where neither the file nor a preset states a value", async () => {
    const user = userEvent.setup();
    // The EPC template's elements have no U-value: elements must state their own.
    const epc = { Zone: { "zone 1": { BuildingElement: { "wall 0": { type: "BuildingElementOpaque", pitch: 90 } } } } };
    const { row, cell } = setup({ b: wall("b", "Wall B", { u_value: 0.3 }) }, { defaultsJson: epc, family: "epc" });
    expect(row("wall")).toHaveTextContent(/^Standard templateThis preset gives no fabric values\. Enter them in this row, or click Add from library…1 · 1 with own values/);
    expect(cell("External walls U-value").value).toBe("");
    await user.click(screen.getByRole("button", { name: "Apply to all elements…" }));
    expect(screen.getByText("Every element already follows this table.")).toBeInTheDocument();
  });

  // F12: a new model's first presets named for the EPC template looked like presets with values.
  it("says on a first preset with no key values that it gives none, and where to enter them", async () => {
    const user = userEvent.setup();
    const { row } = setup({}, { family: "epc", fileLabel: "EPC template" });
    const NONE = "This preset gives no fabric values. Enter them in this row, or click Add from library…";
    // The defaults file gives no fabric values (design facts): each kind's first preset gives none.
    expect(row("wall")).toHaveTextContent(NONE);
    expect(screen.getAllByText(NONE)).toHaveLength(8);
    await pick(user, "FHS notional (walls, roofs, doors, windows)");
    expect(row("wall")).not.toHaveTextContent(NONE);
  });

  it("offers HEM:EPC new build the FHS notional choice and the user's own presets, and saves the table as one", async () => {
    const user = userEvent.setup();
    const saved = { name: "Our EPC spec", family: "epc", values: { wall: { u_value: 0.2 } } };
    const port = resources({ "input/fabric_presets/our_epc_spec.json": JSON.stringify(saved), "input/fabric_presets/fhs.json": JSON.stringify({ ...saved, name: "FHS one", family: "fhs" }) });
    const { store } = setup({}, { family: "epc", port, dialogs: true });
    await waitFor(() => expect(port.readText).toHaveBeenCalledWith("input/fabric_presets/our_epc_spec.json"));
    const menu = await libraryMenu(user);
    await waitFor(() => expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "FHS notional (walls, roofs, doors, windows)", "Our EPC spec", "Standard template",
    ]));
    expect(menu).toHaveTextContent("Our EPC specYoursRename✕");

    await user.click(within(menu).getByRole("menuitem", { name: "Our EPC spec" }));
    await user.click(screen.getByRole("button", { name: "Save fabric preset…" }));
    await nameIt(user, "Copy");
    await waitFor(() => expect(port.writeText).toHaveBeenCalled());
    const [path, text] = vi.mocked(port.writeText).mock.calls[0] as unknown as [string, string];
    expect(path).toBe("input/fabric_presets/copy.json");
    // What the preset states: a partial preset stays partial, and each model's file gives the rest.
    expect(JSON.parse(text)).toEqual({ version: 3, name: "Copy", id: expect.any(String), family: "epc", values: { wall: { u_value: 0.2 } } });
    expect(store.getState().fabricPreset?.name).toBe("Copy");
  });
  it("takes no preset on a defaults file with no fabric, and offers the FHS notional choice only as a choice", async () => {
    const user = userEvent.setup();
    const epc = { Zone: { "zone 1": { BuildingElement: { "wall 0": { type: "BuildingElementOpaque", pitch: 90 } } } } };
    const { store, cell } = setup({ a: wall("a", "Wall A") }, { defaultsJson: epc, family: "epc", fileLabel: "EPC template" });
    // Never a default: the model takes no preset until the user picks one.
    expect(store.getState().fabricPreset).toBeNull();
    expect(cell("External walls U-value").value).toBe("");
    const menu = await libraryMenu(user);
    const notional = within(menu).getByRole("menuitem", { name: "FHS notional (walls, roofs, doors, windows)" });
    expect(notional).toHaveAccessibleDescription("Notional U-values for walls, roofs, doors and windows; window g-value from the template. Not notional: floors and ceilings next to unheated space and exposed floors take 0.18, rooflights 1.2.");
    await user.click(notional);
    expect(store.getState().fabricPreset).toMatchObject({ name: "FHS notional (walls, roofs, doors, windows)", family: "epc" });
    expect(cell("External walls U-value").value).toBe("0.18");
  });
  it("keeps a model saved before presets as it was, and saves the preset with the model", async () => {
    const user = userEvent.setup();
    const { store, extra } = setup({ a: wall("a", "Wall A"), b: wall("b", "Wall B", { u_value: 0.3 }) });
    expect(store.getState().fabricPreset).toBeNull();
    expect(extra("b")).toEqual({ u_value: 0.3 });
    expect(store.getState().generateCSV({ allowUnresolvedMigration: true })).not.toMatch(/^FabricPreset,/m);
    await pick(user, "AD L 2026 limiting values");
    const csv = store.getState().generateCSV({ allowUnresolvedMigration: true });
    expect(csv).toMatch(/^FabricPreset,/m);
    const reloaded = createGeometryStore({ defaultDefaultsPath: null });
    reloaded.getState().loadFromCSV(csv);
    expect(reloaded.getState().fabricPreset).toMatchObject({ name: "AD L 2026 limiting values", values: { wall: { u_value: 0.26 } } });
    const reloadedA = Object.values(reloaded.getState().elementsById).find((element) => element.name === "Wall A")!;
    expect(reloadedA.extra_json ?? {}).not.toHaveProperty("u_value");
  });

  it("gives internal walls and walls to unheated space a type each", async () => {
    const user = userEvent.setup();
    const adjacent = (id: string, type: string) => ({ ...wall(id, id), type });
    const { store, row, cell } = setup({
      c: adjacent("c", "BuildingElementAdjacentConditionedSpace"),
      u: adjacent("u", "BuildingElementAdjacentUnconditionedSpace_Simple"),
    });
    expect(row("adjacent_wall")).toHaveTextContent(/^Standard templateThis preset gives no fabric values\. Enter them in this row, or click Add from library…1/);
    expect(row("internal_wall")).toHaveTextContent(/^Standard templateThis preset gives no fabric values\. Enter them in this row, or click Add from library…1/);
    await pick(user, "AD L 2026 limiting values");
    const { elementsById, fabricPreset } = store.getState();
    expect(presetValueFor(elementsById.c!, fabricPreset)).toEqual({ u_value: 0.26 });
    expect(presetValueFor(elementsById.u!, fabricPreset)).toEqual({ u_value: 0.26 });
    await user.clear(cell("Walls to unheated space U-value"));
    await user.type(cell("Walls to unheated space U-value"), "0.3{Enter}");
    expect(presetValueFor(store.getState().elementsById.u!, store.getState().fabricPreset)).toEqual({ u_value: 0.3 });
    expect(presetValueFor(store.getState().elementsById.c!, store.getState().fabricPreset)).toEqual({ u_value: 0.26 });
    // + Add preset offers no second internal wall preset: they follow one.
    await user.click(screen.getByRole("button", { name: "+ Add preset" }));
    expect(within(screen.getByRole("menu", { name: "+ Add preset" })).getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "External walls", "Party walls", "Walls to unheated space", "Roofs", "Ground floors", "Windows", "Doors",
    ]);
  });

  it("opens a model saved before internal walls were a type with its internal walls as they were", () => {
    const old = '{"name":"Site","family":"fhs","values":{"adjacent_wall":{"u_value":0.3}}}';
    const { store: first } = setup({});
    const csv = first.getState().generateCSV({ allowUnresolvedMigration: true })
      .replace(/^(Metadata[^\n]*\n)/, `$1FabricPreset,"${old.replace(/"/g, '""')}",,,,,,,,,,,,,\n`);
    cleanup();
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(csv);
    expect(store.getState().fabricPreset).toEqual({ name: "Site", family: "fhs", version: 3, values: { adjacent_wall: { u_value: 0.3 }, internal_wall: { u_value: 0.3 } } });
  });
  it("keeps the user's build-ups for the types a preset gives none", async () => {
    const user = userEvent.setup();
    const port = resources({ "input/fabric_presets/ours.json": JSON.stringify({ name: "Ours", family: "fhs", values: {}, buildUps: { roof: "roof-b" } }) });
    const { store } = setup({}, { port });
    act(() => store.getState().setCreationDefaultAssemblyIds({ wall: "wall-a", roof: "roof-a" }));
    await pick(user, "AD L 2026 limiting values");
    expect(store.getState().creationDefaultAssemblyIds).toEqual({ wall: "wall-a", roof: "roof-a" });
    await waitFor(() => expect(port.readText).toHaveBeenCalledWith("input/fabric_presets/ours.json"));
    await pick(user, "Ours");
    expect(store.getState().creationDefaultAssemblyIds).toEqual({ wall: "wall-a", roof: "roof-b" });
    act(() => store.getState().setFabricPreset(null));
    expect(store.getState().creationDefaultAssemblyIds).toEqual({ wall: "wall-a", roof: "roof-b" });
  });

  it("edits a user's preset in this model only, in one undo step: its file stays as it is", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const ours = { name: "Ours", family: "fhs", values: { wall: { u_value: 0.2 } } };
    const port = resources({ "input/fabric_presets/ours_file.json": JSON.stringify(ours) });
    const { store, extra, cell } = setup({ a: wall("a", "Wall A"), b: wall("b", "Wall B", { u_value: 0.3 }) }, { port });
    await waitFor(() => expect(port.readText).toHaveBeenCalledWith("input/fabric_presets/ours_file.json"));
    await pick(user, "Ours");
    act(() => vi.advanceTimersByTime(350));

    await user.clear(cell("External walls U-value"));
    await user.type(cell("External walls U-value"), "0.15{Enter}");
    expect(store.getState().fabricPreset?.values.wall).toEqual({ u_value: 0.15 });
    expect(presetValueFor(store.getState().elementsById.a!, store.getState().fabricPreset)).toEqual({ u_value: 0.15 });
    expect(extra("a")).toEqual({});
    expect(extra("b").u_value).toBe(0.3);
    expect(port.writeText).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent(CHANGED_HERE);

    await user.click(within(screen.getByRole("status")).getByRole("button", { name: "Undo" }));
    expect(store.getState().fabricPreset?.values.wall).toEqual({ u_value: 0.2 });
  });

  it("edits a built-in preset in this model only: no copy, no file, and the built-in stays as it was", async () => {
    const user = userEvent.setup();
    const port = resources();
    const { store, cell } = setup({ a: wall("a", "Wall A") }, { port });
    await pick(user, "AD L 2026 limiting values");
    await user.clear(cell("External walls U-value"));
    await user.type(cell("External walls U-value"), "0.2{Enter}");
    expect(store.getState().fabricPreset?.name).toBe("AD L 2026 limiting values");
    expect(store.getState().fabricPreset?.values.wall).toEqual({ u_value: 0.2 });
    expect(store.getState().fabricPreset?.values.roof).toEqual({ u_value: 0.16 });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(port.writeText).not.toHaveBeenCalled();
    expect(builtInFabricPresets().find((item) => item.name === "AD L 2026 limiting values")?.values.wall).toEqual({ u_value: 0.26 });
    // Picking it again takes the built-in's values.
    await pick(user, "AD L 2026 limiting values");
    expect(store.getState().fabricPreset?.values.wall).toEqual({ u_value: 0.26 });
  });

  it("edits the file's own values in this model only, under the file's name", async () => {
    const user = userEvent.setup();
    const epc = { Zone: { "zone 1": { BuildingElement: { "wall 0": { type: "BuildingElementOpaque", pitch: 90 } } } } };
    const { store, cell } = setup({ a: wall("a", "Wall A") }, { defaultsJson: epc, family: "epc" });
    await user.type(cell("External walls U-value"), "0.22{Enter}");
    expect(store.getState().fabricPreset).toEqual({ name: "Standard template", family: "epc", version: 3, values: { wall: { u_value: 0.22 } } });
    // A blank cell takes the value out; with none left the model takes the file's own again.
    await user.clear(cell("External walls U-value"));
    await user.tab();
    expect(store.getState().fabricPreset).toBeNull();
  });

  it("saves the table as a fabric preset with its own id, and saving it again keeps the id", async () => {
    const user = userEvent.setup();
    const files: Record<string, string> = {};
    const port = resources(files, {
      writeText: vi.fn(async (path: string, text: string) => { files[path] = text; }),
      exists: vi.fn(async (path: string) => path in files),
    });
    const { store, cell } = setup({ a: wall("a", "Wall A") }, { port, dialogs: true });
    act(() => store.getState().setFabricPreset(statedFabricPreset()));
    await user.click(screen.getByRole("button", { name: "Save fabric preset…" }));
    expect(within(await screen.findByRole("dialog", { name: "Save fabric preset" })).getByRole("textbox", { name: "Name" })).toHaveValue("Standard template copy");
    await nameIt(user, "Plot 7");
    await waitFor(() => expect(files["input/fabric_presets/plot_7.json"]).toBeDefined());
    const saved = JSON.parse(files["input/fabric_presets/plot_7.json"]!);
    expect(saved.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(store.getState().fabricPreset).toMatchObject({ name: "Plot 7", id: saved.id });

    await user.clear(cell("External walls U-value"));
    await user.type(cell("External walls U-value"), "0.15{Enter}");
    expect(JSON.parse(files["input/fabric_presets/plot_7.json"]!).values.wall).toEqual({ u_value: 0.18 });
    // Saving under its own name replaces its file, with the same id.
    await user.click(screen.getByRole("button", { name: "Save fabric preset…" }));
    expect(within(await screen.findByRole("dialog", { name: "Save fabric preset" })).getByRole("textbox", { name: "Name" })).toHaveValue("Plot 7");
    await nameIt(user, "Plot 7");
    await answer(user, "Replace preset", "Replace");
    await waitFor(() => expect(JSON.parse(files["input/fabric_presets/plot_7.json"]!).values.wall).toEqual({ u_value: 0.15 }));
    expect(JSON.parse(files["input/fabric_presets/plot_7.json"]!).id).toBe(saved.id);
  });

  it("edits the values of a defaults file named as a built-in under the file's name", async () => {
    const user = userEvent.setup();
    const { store, cell, row } = setup({ a: wall("a", "Wall A") }, { fileLabel: "HEM case study" });
    await user.clear(cell("External walls U-value"));
    await user.type(cell("External walls U-value"), "0.2{Enter}");
    expect(store.getState().fabricPreset).toMatchObject({ name: "HEM case study", values: { wall: { u_value: 0.2 } } });
    expect(row("wall")).toHaveTextContent(/^HEM case study1/);
  });

  it("saves the preset's values in full after an edit of one of them", async () => {
    const user = userEvent.setup();
    const port = resources();
    const { store, cell } = setup({ a: wall("a", "Wall A") }, { port, dialogs: true });
    act(() => store.getState().setFabricPreset(statedFabricPreset()));
    await user.clear(cell("External walls U-value"));
    await user.type(cell("External walls U-value"), "0.15{Enter}");
    await user.click(screen.getByRole("button", { name: "Save fabric preset…" }));
    await nameIt(user, "My spec");
    await waitFor(() => expect(port.writeText).toHaveBeenCalled());
    const saved = JSON.parse((vi.mocked(port.writeText).mock.calls[0] as unknown as [string, string])[1]);
    expect(saved.values).toMatchObject({ wall: { u_value: 0.15 }, roof: { u_value: 0.11 }, door: { u_value: 1 }, window: { u_value: 1.2, g_value: 0.75 } });
  });

  it("leaves out a second file with an id already listed, and says which", async () => {
    const user = userEvent.setup();
    const ours = { name: "Ours", id: "11111111-1111-4111-8111-111111111111", family: "fhs", values: { wall: { u_value: 0.2 } } };
    const port = resources({ "input/fabric_presets/ours.json": JSON.stringify(ours), "input/fabric_presets/plot9.json": JSON.stringify({ ...ours, name: "Plot 9" }) });
    setup({}, { port });
    await waitFor(() => expect(port.readText).toHaveBeenCalledWith("input/fabric_presets/plot9.json"));
    const menu = await libraryMenu(user);
    expect(await within(menu).findByText("Left out, plot9.json is a copy of ours.json: it has the same id. Delete one of the files in the input/fabric_presets folder.")).toBeInTheDocument();
    expect(within(menu).queryByRole("menuitem", { name: "Plot 9" })).not.toBeInTheDocument();
  });

  it("says when a rename left both files", async () => {
    const user = userEvent.setup();
    const ours = { name: "Ours", family: "fhs", values: { wall: { u_value: 0.2 } } };
    const port = resources({ "input/fabric_presets/ours.json": JSON.stringify(ours) }, { removeFile: vi.fn(async () => { throw new Error("locked"); }) });
    setup({}, { port });
    await waitFor(() => expect(port.readText).toHaveBeenCalledWith("input/fabric_presets/ours.json"));
    const menu = await libraryMenu(user);
    await user.click(await within(menu).findByRole("button", { name: "Rename Ours" }));
    await user.clear(screen.getByRole("textbox", { name: "New name of Ours" }));
    await user.type(screen.getByRole("textbox", { name: "New name of Ours" }), "Plot{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("Renamed to Plot, but the file ours.json stays as well: both files exist.");
  });

  it("refuses a value out of range in a cell", async () => {
    const user = userEvent.setup();
    const port = resources({ "input/fabric_presets/ours.json": JSON.stringify({ name: "Ours", family: "fhs", values: { wall: { u_value: 0.2 } } }) });
    const { store, cell } = setup({}, { port });
    await waitFor(() => expect(port.readText).toHaveBeenCalledWith("input/fabric_presets/ours.json"));
    await pick(user, "Ours");
    await user.clear(cell("External walls U-value"));
    await user.type(cell("External walls U-value"), "12{Enter}");
    expect(refusal()).toBe("Not changed: the external wall U-value 12 is outside 0 to 10 W/m²·K.");
    expect(store.getState().fabricPreset?.values.wall).toEqual({ u_value: 0.2 });
    await waitFor(() => expect(cell("External walls U-value").value).toBe("0.2"));
  });

  it("refuses a value out of range in a cell of the file's own values, without calling them a preset", async () => {
    const user = userEvent.setup();
    const { cell } = setup({});
    await user.clear(cell("External walls U-value"));
    await user.type(cell("External walls U-value"), "12{Enter}");
    expect(refusal()).toBe("Not changed: the external wall U-value 12 is outside 0 to 10 W/m²·K.");
  });

  it("leaves a preset of the other family unused, and picking the defaults file removes it", async () => {
    const user = userEvent.setup();
    const { store, cell } = setup({ a: wall("a", "Wall A") }, { family: "epc" });
    act(() => store.setState({ fabricPreset: builtInFabricPresets()[0]! }));
    // The FHS preset is unused: the cell shows the file's own value, and it gives none.
    expect(cell("External walls U-value").value).toBe("");
    const menu = await libraryMenu(user);
    expect(menu).not.toHaveTextContent("AD L 2026 limiting values");
    await user.click(within(menu).getByRole("menuitem", { name: "Standard template" }));
    expect(store.getState().fabricPreset).toBeNull();
  });
  it("says plainly which saved preset files it left out", async () => {
    const user = userEvent.setup();
    const port = resources({ "input/fabric_presets/bad.json": JSON.stringify({ name: "Bad", family: "fhs", values: { wall: { u_value: 99 } } }) });
    setup({}, { port });
    await waitFor(() => expect(port.readText).toHaveBeenCalledWith("input/fabric_presets/bad.json"));
    await libraryMenu(user);
    expect(await screen.findByText(/Left out, bad\.json is not a valid preset\. Fabric preset "Bad": the external wall U-value 99 is outside 0 to 10 W\/m²·K\./)).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Bad/ })).not.toBeInTheDocument();
  });

  it("lists a preset file it could not read, and a second file with a preset name already listed, each with its reason", async () => {
    const user = userEvent.setup();
    const ours = { name: "Ours", family: "fhs", values: { wall: { u_value: 0.2 } } };
    const port = resources({
      "input/fabric_presets/ours.json": JSON.stringify(ours),
      "input/fabric_presets/ours (1).json": JSON.stringify(ours),
      "input/fabric_presets/cloud.json": "{}",
    });
    vi.mocked(port.readText).mockImplementation(async (path: string) => {
      if (path.endsWith("cloud.json")) throw new Error("The file is not available offline.");
      return path.endsWith("ours.json") || path.endsWith("ours (1).json") ? JSON.stringify(ours) : "{}";
    });
    setup({}, { port });
    await waitFor(() => expect(port.readText).toHaveBeenCalledWith("input/fabric_presets/cloud.json"));
    const menu = await libraryMenu(user);
    expect(await within(menu).findByText("Left out, could not read cloud.json. Make the file available on this computer, then open the list again.")).toBeInTheDocument();
    expect(within(menu).getByText("Left out, ours (1).json has the same preset name as ours.json. Rename or delete one of the files in the input/fabric_presets folder.")).toBeInTheDocument();
    expect(within(menu).getAllByRole("menuitem", { name: "Ours" })).toHaveLength(1);
  });

  it("refuses a new preset name whose file a preset with another name uses", async () => {
    const user = userEvent.setup();
    const other = { name: "Plot 7-8", family: "fhs", values: { wall: { u_value: 0.2 } } };
    const port = resources({ "input/fabric_presets/plot_7_8.json": JSON.stringify(other) }, { exists: vi.fn(async (path: string) => path === "input/fabric_presets/plot_7_8.json") });
    setup({}, { port, dialogs: true });
    await waitFor(() => expect(port.readText).toHaveBeenCalledWith("input/fabric_presets/plot_7_8.json"));
    await user.click(screen.getByRole("button", { name: "Save fabric preset…" }));
    await nameIt(user, "Plot 7/8");
    await waitFor(() => expect(refusal()).toBe('"Plot 7/8" is too close to the name of the preset "Plot 7-8". Choose another name.'));
    expect(port.writeText).not.toHaveBeenCalled();
  });

  it("refuses a new preset name that a library or saved preset has, whatever the letter case or file", async () => {
    const user = userEvent.setup();
    const ours = { name: "Ours", family: "fhs", values: { wall: { u_value: 0.2 } } };
    const port = resources({ "input/fabric_presets/ours copy.json": JSON.stringify(ours) });
    setup({}, { port, dialogs: true });
    await waitFor(() => expect(port.readText).toHaveBeenCalledWith("input/fabric_presets/ours copy.json"));
    await user.click(screen.getByRole("button", { name: "Save fabric preset…" }));
    await nameIt(user, "ad l 2026 limiting values");
    await waitFor(() => expect(refusal()).toBe('"ad l 2026 limiting values" is a library preset. Choose another name.'));
    await user.click(screen.getByRole("button", { name: "Save fabric preset…" }));
    await nameIt(user, "OURS");
    await waitFor(() => expect(refusal()).toBe('A preset named "OURS" already exists. Choose another name.'));
    expect(port.writeText).not.toHaveBeenCalled();
  });

  it("renames the model's preset without taking the file's values, and leaves out a file with a library preset's name", async () => {
    const user = userEvent.setup();
    const file = { name: "Ours", family: "fhs", values: { wall: { u_value: 0.2 } } };
    const files: Record<string, string> = {
      "input/fabric_presets/ours.json": JSON.stringify(file),
      "input/fabric_presets/part_l.json": JSON.stringify({ ...file, name: "AD L 2026 limiting values" }),
    };
    const port = resources(files, {
      readText: vi.fn(async (path: string) => files[path] ?? "{}"),
      writeText: vi.fn(async (path: string, text: string) => { files[path] = text; }),
      removeFile: vi.fn(async (path: string) => { delete files[path]; }),
    });
    const { store } = setup({}, { port });
    // The model's copy differs from the file: its row offers Update from saved preset.
    act(() => store.getState().setFabricPreset({ ...file, values: { wall: { u_value: 0.3 } } } as never));
    await waitFor(() => expect(port.readText).toHaveBeenCalledWith("input/fabric_presets/part_l.json"));
    const sources = await libraryMenu(user);
    expect(await within(sources).findByText("Left out, part_l.json has the name of a library preset. Rename or delete the file in the input/fabric_presets folder.")).toBeInTheDocument();
    expect(within(sources).getAllByRole("menuitem", { name: "AD L 2026 limiting values" })).toHaveLength(1);
    await user.click(await within(sources).findByRole("button", { name: "Rename Ours" }));
    const name = screen.getByRole("textbox", { name: "New name of Ours" });
    await user.clear(name);
    await user.type(name, "Plot spec{Enter}");
    await waitFor(() => expect(store.getState().fabricPreset?.name).toBe("Plot spec"));
    expect(store.getState().fabricPreset?.values).toEqual({ wall: { u_value: 0.3 } });
    expect(files["input/fabric_presets/ours.json"]).toBeUndefined();
    expect(JSON.parse(files["input/fabric_presets/plot_spec.json"]!).name).toBe("Plot spec");
  });

  it("renames and deletes the user's own presets, and says how many saved models use one before it is deleted", async () => {
    const user = userEvent.setup();
    const ours = { name: "Ours", family: "fhs", values: { wall: { u_value: 0.2 } } };
    const model = (preset: unknown) => `Metadata,,\nVulcanCsvVersion,4,\nFabricPreset,"${JSON.stringify(preset).replace(/"/g, '""')}",\nZones,,\nName,Area\n`;
    // A folder that changes as the table writes and removes files.
    const files: Record<string, string> = {
      "input/fabric_presets/ours.json": JSON.stringify(ours),
      "input/base_models/plot_1.csv": model(ours),
      "input/base_models/plot_2.csv": model(ours),
      "input/base_models/plot_3.csv": model({ ...ours, name: "Other" }),
      "input/base_models/plot_4.csv": "Metadata,,\nVulcanCsvVersion,4,\n",
      "input/base_models/draft_model.csv": model(ours),
    };
    const port = resources(files, {
      readText: vi.fn(async (path: string) => files[path] ?? "{}"),
      writeText: vi.fn(async (path: string, text: string) => { files[path] = text; }),
      removeFile: vi.fn(async (path: string) => { delete files[path]; }),
    });
    const { store } = setup({}, { port, dialogs: true });
    await waitFor(() => expect(port.readText).toHaveBeenCalledWith("input/fabric_presets/ours.json"));
    await pick(user, "Ours");
    const sources = await libraryMenu(user);
    // Rename and Delete sit on the user's own preset row only.
    expect(within(sources).getAllByRole("button", { name: /^Rename / })).toHaveLength(1);

    await user.click(within(sources).getByRole("button", { name: "Rename Ours" }));
    const name = screen.getByRole("textbox", { name: "New name of Ours" });
    await user.clear(name);
    await user.type(name, "Plot spec{Enter}");
    await waitFor(() => expect(Object.keys(files).filter((path) => path.startsWith("input/fabric_presets/"))).toEqual(["input/fabric_presets/plot_spec.json"]));
    // The open model that uses the preset takes the new name; the saved models keep their copies.
    expect(store.getState().fabricPreset?.name).toBe("Plot spec");

    files["input/base_models/plot_1.csv"] = model({ ...ours, name: "Plot spec" });
    files["input/base_models/plot_2.csv"] = model({ ...ours, name: "Plot spec" });
    await user.click(await within(sources).findByRole("button", { name: "Delete Plot spec" }));
    expect(await screen.findByRole("dialog", { name: "Delete fabric preset" })).toHaveTextContent('Delete the fabric preset "Plot spec"? 2 saved models use it. They keep their fabric values.');
    await answer(user, "Delete fabric preset", "Delete");
    await waitFor(() => expect(files["input/fabric_presets/plot_spec.json"]).toBeUndefined());
  });

  it("shows a built-in preset named as the defaults file once", async () => {
    const user = userEvent.setup();
    setup({}, { fileLabel: "HEM case study" });
    const menu = await libraryMenu(user);
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["AD L 2026 limiting values", "HEM case study"]);
  });
  it("adds a preset of the kind asked for, open for its name, with every field the kind can hold, and saves its file", async () => {
    const user = userEvent.setup();
    const files: Record<string, string> = {};
    const port = resources(files, {
      writeText: vi.fn(async (path: string, text: string) => { files[path] = text; }),
      removeFile: vi.fn(async (path: string) => { delete files[path]; }),
      exists: vi.fn(async (path: string) => path in files),
    });
    const { store } = setup({}, { port });
    await user.click(screen.getByRole("button", { name: "+ Add preset" }));
    expect(within(screen.getByRole("menu", { name: "+ Add preset" })).getByText("A new preset for")).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Windows" }));
    await waitFor(() => expect(store.getState().fabricPreset?.presets).toHaveLength(1));
    const entry = store.getState().fabricPreset!.presets![0]!;
    expect(entry).toMatchObject({ row: "window", name: "Window 2", values: {}, file: "window_2.json" });
    const open = await screen.findByRole("region", { name: "Window 2, open" });
    expect([...open.querySelectorAll(".fabric-preset-field__label")].map((label) => label.textContent)).toEqual([
      "Name", "U-value", "g-value", "Free area height", "Frame area fraction", "Blinds / curtains", "Opening type", "Part that opens",
      "How it opens", "Opens to", "Part width", "Parts that open", "Width", "Height", "Sill", "Attached shading",
    ]);
    expect(open).toHaveTextContent("Elements follow these");
    expect(open).toHaveTextContent("A value not stated is not in the preset: each element keeps its own value, or the default.");
    expect(open).toHaveTextContent("Copied when a window takes this preset");
    expect(within(open).getByLabelText("Window 2 U-value")).toHaveAttribute("placeholder", "Not stated");
    // Each field has the element form's help and unit; the part's width shows in %, as there.
    const fieldOf = (label: string) => [...open.querySelectorAll(".fabric-preset-field")].find((row) => row.querySelector(".fabric-preset-field__label")!.textContent === label)!;
    for (const label of ["U-value", "g-value", "Free area height", "Frame area fraction", "Opening type", "Opens to", "Part width", "Sill"]) {
      expect(fieldOf(label).querySelector(".help-trigger"), label).not.toBeNull();
    }
    expect(["U-value", "Free area height", "Opens to", "Part width"].map((label) => fieldOf(label).querySelector(".fabric-preset-field__unit")?.textContent)).toEqual(["W/m²·K", "m", "°", "%"]);
    await waitFor(() => expect(files["input/batch_parameters/element_presets/window_2.json"]).toBeDefined());
    expect(screen.getByRole("status")).toHaveTextContent("Added Window 2 to windows. Saved as window_2.json in your presets folder.");

    // Out of range: the message gives the limit in %, as the field takes it.
    await user.type(within(open).getByLabelText("Window 2 Part width"), "130{Enter}");
    expect(refusal()).toBe("Not changed: the window preset Window 2 part width 130 is outside 0 to 100%.");
    // The refused cell is drawn again, blank.
    const width = () => within(screen.getByRole("region", { name: "Window 2, open" })).getByLabelText("Window 2 Part width");
    await waitFor(() => expect(width()).toHaveValue(""));
    await user.type(width(), "40{Enter}");
    expect(store.getState().fabricPreset!.presets![0]!.values).toEqual({ _vulcan_width_fraction: 0.4 });
    const share = within(screen.getByRole("region", { name: "Window 2, open" })).getByLabelText("Window 2 Part width");
    expect(share).toHaveValue("40");
    await user.clear(share);
    await user.type(share, "{Enter}");
    expect(store.getState().fabricPreset!.presets![0]!.values).toEqual({});

    // Its name: the file takes it too.
    const name = within(screen.getByRole("region", { name: "Window 2, open" })).getByLabelText("Name of Window 2");
    await user.clear(name);
    await user.type(name, "Plot 7 window{Enter}");
    await waitFor(() => expect(files["input/batch_parameters/element_presets/plot_7_window.json"]).toBeDefined());
    expect(files["input/batch_parameters/element_presets/window_2.json"]).toBeUndefined();
    const reopened = screen.getByRole("region", { name: "Plot 7 window, open" });
    await user.type(within(reopened).getByLabelText("Plot 7 window U-value"), "1.4{Enter}");
    await user.type(within(screen.getByRole("region", { name: "Plot 7 window, open" })).getByLabelText("Plot 7 window Width"), "1.2{Enter}");
    expect(store.getState().fabricPreset!.presets![0]).toMatchObject({ name: "Plot 7 window", values: { u_value: 1.4 }, copied: { width: 1.2 }, file: "plot_7_window.json" });
    await waitFor(() => expect(JSON.parse(files["input/batch_parameters/element_presets/plot_7_window.json"]!)).toEqual({
      type: "BuildingElementTransparent", label: "Plot 7 window", source: "user", width: 1.2, extra_json: { u_value: 1.4 },
    }));
    // Closed, the row says what the preset holds beyond its key values.
    await user.click(screen.getByRole("button", { name: /Plot 7 window/ }));
    expect(document.querySelector('[data-fabric-preset]')).toHaveTextContent("Holds U-value, width");
  });

  it("names a new preset so that its file never replaces another file", async () => {
    const user = userEvent.setup();
    const port = resources({}, { exists: vi.fn(async (path: string) => path === "input/batch_parameters/element_presets/window_2.json") });
    const { store } = setup({}, { port });
    await user.click(screen.getByRole("button", { name: "+ Add preset" }));
    await user.click(screen.getByRole("menuitem", { name: "Windows" }));
    await waitFor(() => expect(store.getState().fabricPreset?.presets?.[0]).toMatchObject({ name: "Window 3", file: "window_3.json" }));
  });

  it("edits a first preset's other fields in its open row, and a choice says Not stated", async () => {
    const user = userEvent.setup();
    const { store } = setup({ a: wall("a", "Wall A") });
    await user.click(screen.getAllByRole("button", { name: "Standard template" })[0]!);
    const open = screen.getByRole("region", { name: "Standard template, open" });
    expect(open).toHaveTextContent("Copied when an external wall is drawn");
    // The defaults file gives no U-value (a design fact): the first preset states none.
    expect(within(open).getByLabelText("Standard template U-value")).toHaveAttribute("placeholder", "Not stated");
    act(() => store.getState().setFabricPreset(statedFabricPreset()));
    expect(within(open).getByLabelText("Standard template U-value")).toHaveValue("0.18");
    const colour = within(open).getByLabelText("Standard template Colour");
    expect(colour).toHaveValue("");
    await user.selectOptions(colour, "Dark");
    expect(store.getState().fabricPreset).toMatchObject({ name: "Standard template", values: { wall: { u_value: 0.18, colour: "Dark" } } });
    expect(presetValueFor(store.getState().elementsById.a!, store.getState().fabricPreset)).toEqual({ u_value: 0.18, colour: "Dark" });
  });

  it("saves the first preset's other values with the defaults file's key values", async () => {
    const user = userEvent.setup();
    const port = resources();
    const { store } = setup({ a: wall("a", "Wall A") }, { port, dialogs: true });
    act(() => store.getState().setFabricPreset(statedFabricPreset()));
    await user.click(screen.getAllByRole("button", { name: "Standard template" })[0]!);
    await user.selectOptions(within(screen.getByRole("region", { name: "Standard template, open" })).getByLabelText("Standard template Colour"), "Dark");
    await user.click(screen.getByRole("button", { name: "Save fabric preset…" }));
    await nameIt(user, "Dark walls");
    await waitFor(() => expect(port.writeText).toHaveBeenCalled());
    const saved = JSON.parse((vi.mocked(port.writeText).mock.calls[0] as unknown as [string, string])[1]);
    expect(saved.values.wall).toEqual({ u_value: 0.18, colour: "Dark" });
    expect(store.getState().fabricPreset?.values.wall).toEqual({ u_value: 0.18, colour: "Dark" });
  });

  it("takes a U-value in place of a preset's resistance", async () => {
    const user = userEvent.setup();
    const { store, cell } = setup({});
    act(() => store.getState().setFabricPreset({ name: "S", family: "fhs", version: 3, values: {}, presets: [{ id: "r", row: "wall", name: "Rendered", values: { thermal_resistance_construction: 4 } }] }));
    await user.type(cell("Rendered U-value"), "0.2{Enter}");
    expect(store.getState().fabricPreset?.presets?.[0]?.values).toEqual({ u_value: 0.2 });
  });

  it("takes a sill of 0 in a window preset", async () => {
    const user = userEvent.setup();
    const { store } = setup({});
    act(() => store.getState().setFabricPreset({ name: "S", family: "fhs", version: 3, values: {}, presets: [{ id: "p", row: "window", name: "Patio", values: {} }] }));
    await user.click(screen.getByRole("button", { name: "Patio" }));
    await user.type(within(screen.getByRole("region", { name: "Patio, open" })).getByLabelText("Patio Sill"), "0{Enter}");
    expect(store.getState().fabricPreset?.presets?.[0]?.copied).toEqual({ base_height: 0 });
  });

  it("removes a preset from the dwelling: its elements take the type's first, in one undo step, and its file stays", async () => {
    const user = userEvent.setup();
    const port = resources();
    const { store, extra } = setup({ a: wall("a", "Wall A", { preset_id: "w1", u_value: 0.3 }) }, { port });
    act(() => store.getState().setFabricPreset({ name: "Plot 7", family: "fhs", version: 3, values: {}, presets: [{ id: "w1", row: "wall", name: "Timber-clad wall", values: { u_value: 0.22 }, file: "timber_clad_wall.json" }] }));
    await user.click(screen.getByRole("button", { name: "Timber-clad wall" }));
    expect(screen.getByRole("region", { name: "Timber-clad wall, open" })).toHaveTextContent("Saved as timber_clad_wall.json in your presets folder");
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(store.getState().fabricPreset?.presets).toBeUndefined();
    expect(extra("a")).toEqual({ u_value: 0.3 });
    expect(screen.getByRole("status")).toHaveTextContent("Removed Timber-clad wall. 1 external wall now uses Plot 7.");
    expect(port.removeFile).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole("status")).getByRole("button", { name: "Undo" }));
    expect(extra("a")).toEqual({ preset_id: "w1", u_value: 0.3 });
    expect(store.getState().fabricPreset?.presets).toHaveLength(1);
  });

  it("adds one preset from a file, and offers its file's values again when the file changed", async () => {
    const user = userEvent.setup();
    const files: Record<string, string> = {
      "input/batch_parameters/element_presets/plot_7_window.json": JSON.stringify({ type: "BuildingElementTransparent", label: "Plot 7 window", source: "user", width: 1.2, frame_area_fraction: 0.2, extra_json: { u_value: 1.4 } }),
      "input/batch_parameters/element_presets/old_wall.json": "{not json",
    };
    const port = resources(files);
    const { store } = setup({}, { port });
    await waitFor(() => expect(port.readText).toHaveBeenCalledWith("input/batch_parameters/element_presets/old_wall.json"));
    const menu = await libraryMenu(user);
    expect(menu).toHaveTextContent("Single presetsPlot 7 windowYours✕");
    expect(menu).toHaveTextContent("old_wall.json cannot be opened, so it is not listed.");
    await user.click(within(menu).getByRole("menuitem", { name: "Plot 7 window" }));
    expect(store.getState().fabricPreset!.presets![0]).toMatchObject({
      row: "window", name: "Plot 7 window", values: { u_value: 1.4, frame_area_fraction: 0.2 }, copied: { width: 1.2 }, file: "plot_7_window.json",
    });
    expect(screen.queryByText("Its file has changed.", { exact: false })).not.toBeInTheDocument();
    // The model's copy differs from its file: the row offers the file's values.
    act(() => store.getState().setFabricPreset({ ...store.getState().fabricPreset!, presets: [{ ...store.getState().fabricPreset!.presets![0]!, values: { u_value: 1.6 } }] }));
    await user.click(await screen.findByRole("button", { name: "Update from file" }));
    expect(store.getState().fabricPreset!.presets![0]!.values).toEqual({ u_value: 1.4, frame_area_fraction: 0.2 });
  });

  it("deletes a preset file with Undo, which writes it back; this model's preset of it keeps its values, with no file", async () => {
    const user = userEvent.setup();
    const text = JSON.stringify({ type: "BuildingElementTransparent", label: "Plot 7 window", source: "user", extra_json: { u_value: 1.4 } });
    const files: Record<string, string> = { "input/batch_parameters/element_presets/plot_7_window.json": text };
    const port = resources(files, { removeFile: vi.fn(async (path: string) => { delete files[path]; }), writeText: vi.fn(async (path: string, body: string) => { files[path] = body; }) });
    const { store } = setup({}, { port });
    act(() => store.getState().setFabricPreset({ name: "Plot 7", family: "fhs", version: 3, values: {}, presets: [{ id: "p7", row: "window", name: "Plot 7 window", values: { u_value: 1.4 }, file: "plot_7_window.json" }] }));
    await waitFor(() => expect(port.readText).toHaveBeenCalledWith("input/batch_parameters/element_presets/plot_7_window.json"));
    const menu = await libraryMenu(user);
    await user.click(await within(menu).findByRole("button", { name: "Delete Plot 7 window" }));
    await waitFor(() => expect(files).not.toHaveProperty("input/batch_parameters/element_presets/plot_7_window.json"));
    // Undo, not a question first (with no question host, a question would fail the delete).
    expect(store.getState().fabricPreset?.presets?.[0]).toEqual({ id: "p7", row: "window", name: "Plot 7 window", values: { u_value: 1.4 } });
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Deleted plot_7_window.json. Plot 7 window stays in this model, with no file.");
    await user.click(within(status).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(files["input/batch_parameters/element_presets/plot_7_window.json"]).toBe(text));
    expect(store.getState().fabricPreset?.presets?.[0]?.file).toBe("plot_7_window.json");
  });

  it("says why a preset file was not deleted in plain words, not the browser's error text", async () => {
    const user = userEvent.setup();
    const files = { "input/batch_parameters/element_presets/plot_7_window.json": JSON.stringify({ type: "BuildingElementTransparent", label: "Plot 7 window", source: "user", extra_json: { u_value: 1.4 } }) };
    const port = resources(files, { removeFile: vi.fn(async () => { throw new DOMException("The request is not allowed by the user agent or the platform in the current context.", "NotAllowedError"); }) });
    setup({}, { port });
    await waitFor(() => expect(port.readText).toHaveBeenCalledWith("input/batch_parameters/element_presets/plot_7_window.json"));
    const menu = await libraryMenu(user);
    await user.click(await within(menu).findByRole("button", { name: "Delete Plot 7 window" }));
    await waitFor(() => expect(refusal()).toBe("Not deleted: Vulcan has no permission to use your workspace folder. Open the folder again."));
  });

  it("keeps the model's change when a preset file does not save, says which file and why in red, and tries again", async () => {
    const user = userEvent.setup();
    const port = resources({}, { writeText: vi.fn().mockRejectedValueOnce(new DOMException("read-only", "NoModificationAllowedError")).mockResolvedValue(undefined) });
    const { store } = setup({}, { port });
    await user.click(screen.getByRole("button", { name: "+ Add preset" }));
    await user.click(screen.getByRole("menuitem", { name: "Doors" }));
    await waitFor(() => expect(store.getState().fabricPreset?.presets?.[0]).toMatchObject({ name: "Door 2" }));
    const status = screen.getByRole("status");
    await waitFor(() => expect(status).toHaveTextContent("Added Door 2 to doors. door_2.json was not saved: another program or tab is using it."));
    expect(status.querySelector(".undo-toast-message--error")).not.toBeNull();
    await user.click(within(status).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(status).toHaveTextContent("Saved as door_2.json in your presets folder."));
    expect(port.writeText).toHaveBeenCalledTimes(2);
  });

  it("selects the elements of a count on the drawing and closes Global Settings", async () => {
    const user = userEvent.setup();
    const close = vi.fn();
    const { store, row } = setup({ a: wall("a", "Wall A"), b: wall("b", "Wall B", { u_value: 0.3 }) }, { close });
    // Nothing to show: a zero count is text.
    expect(within(row("roof")).queryByRole("button", { name: "0" })).not.toBeInTheDocument();
    await user.click(within(row("wall")).getByRole("button", { name: /^1 with own values\. / }));
    expect(store.getState().selectedElementIds).toEqual(["b"]);
    expect(store.getState().selection).toMatchObject({ type: "element", id: "b" });
    expect(close).toHaveBeenCalledTimes(1);
    await user.click(within(row("wall")).getByRole("button", { name: /^2\. / }));
    expect(store.getState().selectedElementIds).toEqual(["a", "b"]);
  });
});
