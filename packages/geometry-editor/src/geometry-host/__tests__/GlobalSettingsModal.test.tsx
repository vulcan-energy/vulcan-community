// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { GeometryWorkspaceResourcePort } from "../../../../geometry-editor-host/src/index";
import type { TargetRules } from "../../../../geometry-editor-host/src/schemaPort";
import { GlobalSettingsModal, type GlobalSettingsIndicator } from "../../components/GlobalSettingsModal";
import { PageDialogs } from "../../components/PageDialogs";
import { EPC_FORM_ROWS, FHS_FORM_ROWS } from "../../lib/globalSettingsFormRows";
import { GlobalSettingsFilenameAction } from "../../components/GlobalSettingsFilenameAction";
import { useRunBlockerListItems } from "../../hooks/useRunBlockerListItems";
import type { GeometryDocumentHostPort } from "../../../../geometry-document/src";
import type { BuildErrorItem } from "../../types/buildErrors";
import { GeometryEditorServicePortsProvider } from "../../../../geometry-editor-host/src/index";
import { canonicalGeometrySchemaPort } from "../../lib/geometrySchemaPort";
import { __setFHSSchemaObjectForTests, __setSchemaObjectForTests, targetFieldAvailability } from "../../lib/schemaCache";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { blockingFocusKey, EPC_FORM_LABELS, GLOBAL_SETTINGS_FIELD_ORDER, globalSettingsFieldSection, METADATA_INPUT_LABELS, metadataRowValues, REQUIRED_SETTINGS_LABELS } from "../../lib/globalSettingsValidation";
import { HEMIE_AGE_BAND, HEMIE_AIR_TEST_LABELS, HEMIE_NATION } from "../../lib/hemieFabric";
import {
  createGeometryStore,
  GeometryStoreProvider,
} from "../../stores/geometryStore";

import { registerFakeFabricPresets } from "../../lib/__tests__/fakeFabricPresets";
import { resolveFieldPresentation } from "../../lib/fieldPresentation";
import epcSchema from "../../../../../data/schemas/hem_epc_orchestrator_input.schema.json";

registerFakeFabricPresets();

const FHS_FILE = '{"Zone":{},"name":"Community defaults"}';

function createResources(
  overrides: Partial<GeometryWorkspaceResourcePort> = {}
): GeometryWorkspaceResourcePort {
  return {
    availability: "available",
    readText: vi.fn(async () => FHS_FILE),
    readFile: vi.fn(),
    writeText: vi.fn(),
    writeBytes: vi.fn(),
    removeFile: vi.fn(),
    ensureDirectory: vi.fn(),
    exists: vi.fn(async () => true),
    list: vi.fn(async (path: string) =>
      path === "input/defaults"
        ? [{ name: "defaults_template.json", kind: "file" as const }]
        : []
    ),
    ...overrides,
  };
}

const generalFlat = (extra: Record<string, unknown>) => ({
  type: "object",
  properties: { build_type: { enum: ["flat", "house"] } },
  if: { properties: { build_type: { const: "flat" } } },
  then: { required: Object.keys(extra), properties: extra },
});

/** The pinned FHS schema loaded, as after a target downloads: rows the template fills are judged only against one. */
async function withFhsSchema(run: () => Promise<void>) {
  const schema = JSON.parse(readFileSync(join(import.meta.dirname, "../../../../../hem_fhs_upstream/schema/input_fhs.schema.json"), "utf8"));
  __setFHSSchemaObjectForTests(schema);
  __setSchemaObjectForTests(schema);
  try {
    await run();
  } finally {
    __setFHSSchemaObjectForTests(null as never);
    __setSchemaObjectForTests(null as never);
  }
}

describe("GlobalSettingsModal target rules", () => {
  const a7Root = { properties: { NumberOfSanitaryAccommodations: { type: "integer" }, General: generalFlat({ storey_of_dwelling: { type: "integer" } }) } };
  const a9Root = { properties: { General: generalFlat({ storeys_in_building: { type: "integer" } }) } };

  it("classifies fields as available, absent or unknown", () => {
    expect(targetFieldAvailability(a7Root, ["General", "storey_of_dwelling"])).toBe("available");
    expect(targetFieldAvailability(a9Root, ["General", "storey_of_dwelling"])).toBe("absent");
    expect(targetFieldAvailability(null, ["General", "storey_of_dwelling"])).toBe("unknown");
    expect(targetFieldAvailability({ properties: {} }, ["General", "storey_of_dwelling"])).toBe("unknown");
    expect(targetFieldAvailability({ properties: { General: {}, x: false } }, ["x"])).toBe("absent");
  });

  it.each([
    ["a7", a7Root, true],
    ["a9", a9Root, false],
    ["no schema", null, true],
  ])("shows target-only global fields on %s", async (_name, root, visible) => {
    const store = createGeometryStore();
    store.setState({ complianceSettings: { ...store.getState().complianceSettings, build_type: "flat" } });
    render(
      <GeometryEditorServicePortsProvider
        schemaPort={{ ...canonicalGeometrySchemaPort, getRootSchema: () => root }}
        workspaceResourcePort={createResources()}
      >
        <GeometryStoreProvider store={store}>
          <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={createResources()} focusFieldKey="Postcode" />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>
    );
    await screen.findByLabelText("Property postcode");
    expect(screen.queryAllByText(/Storey of dwelling/i).length > 0).toBe(visible);
    expect(screen.queryAllByText(/Number of sanitary accommodations/i).length > 0).toBe(visible);
  });
});

// The site and air test choices an assessor can answer wrongly, on every target's form.
describe("GlobalSettingsModal help", () => {
  it.each(["AirPermeability_test_pressure", "AirPermeability_test_result", "AirPermeability_env_area", "Ventilation_shield_class",
    "Ventilation_terrain_class", "Ventilation_cross_vent_possible", "Ventilation_noise_nuisance"])("%s has a help text", (propertyKey) => {
    for (const mode of ["fhs", "core"] as const) {
      expect(resolveFieldPresentation({ mode, propertyKey, elementType: "Global" }, canonicalGeometrySchemaPort).description).toBeTruthy();
    }
  });

  it("opens the noise nuisance help from its label", async () => {
    render(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={createResources()}>
        <GeometryStoreProvider store={createGeometryStore()}>
          <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={createResources()} focusFieldKey="Ventilation_noise_nuisance" />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>
    );
    fireEvent.click(await screen.findByRole("button", { name: "Help: Noise nuisance" }));
    expect(screen.getByRole("dialog", { name: "Help" })).toHaveTextContent("while people sleep");
  });
});

describe("GlobalSettingsModal Fallback psi source", () => {
  const renderFocused = (focusFieldKey: string) => render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={createResources()}>
      <GeometryStoreProvider store={createGeometryStore()}>
        <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={createResources()} focusFieldKey={focusFieldKey} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>
  );

  it("opens when the junction psi file is asked for, and stays closed otherwise", async () => {
    const { unmount } = renderFocused("JunctionPsiDefaultsPath");
    expect((await screen.findByText("Fallback ψ source")).closest("details")).toHaveAttribute("open");
    unmount();
    renderFocused("Postcode");
    await screen.findByLabelText("Property postcode");
    fireEvent.click(screen.getByText("Thermal bridging"));
    expect((await screen.findByText("Fallback ψ source")).closest("details")).not.toHaveAttribute("open");
  });
});

describe("GlobalSettingsModal Escape", () => {
  it("closes on Escape from an open section header, and not from an open list", async () => {
    const onClose = vi.fn();
    render(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={createResources()}>
        <GeometryStoreProvider store={createGeometryStore()}>
          <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={onClose} workspaceResourcePort={createResources()} focusFieldKey="Postcode" />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>
    );
    await screen.findByLabelText("Property postcode");
    const header = screen.getByRole("button", { name: /Thermal bridging/ });
    fireEvent.click(header);
    expect(header).toHaveAttribute("aria-expanded", "true");
    const list = document.createElement("button");
    list.setAttribute("aria-haspopup", "listbox");
    list.setAttribute("aria-expanded", "true");
    header.parentElement!.appendChild(list);
    fireEvent.keyDown(list, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(header, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("GlobalSettingsModal ψ file choice", () => {
  const DIR = "input/junction_psi_defaults";
  const SHIPPED = `${DIR}/table_3_7_default_psi.csv`;
  const shippedText = readFileSync(join(import.meta.dirname, "../../../../../data/junction_psi_defaults/table_3_7_default_psi.csv"), "utf8");
  const OWN = "junction_type,linear_thermal_transmittance\nE5,0.16\n";
  const ACTIONS = ["Add a ψ file", "New ψ file from Table 3.7"];

  /** A null file is listed but cannot be read. */
  function setup(files: Record<string, string | null>, path?: string) {
    const written: Record<string, string> = {};
    const resources = createResources({
      readText: vi.fn(async (p: string) => {
        if (p in written) return written[p];
        if (p in files) {
          const text = files[p];
          if (text === null) throw new Error("NotReadableError");
          return text;
        }
        if (p.startsWith(DIR)) throw new Error("NotFoundError: A requested file or directory could not be found");
        return FHS_FILE;
      }),
      writeText: vi.fn(async (p: string, text: string) => { written[p] = text; }),
      exists: vi.fn(async (p: string) => p in files || p in written || !p.startsWith(DIR)),
      list: vi.fn(async (p: string) => p === DIR
        ? Object.keys({ ...files, ...written }).map((f) => ({ name: f.split("/").pop()!, kind: "file" as const }))
        : p === "input/defaults" ? [{ name: "defaults_template.json", kind: "file" as const }] : []),
    });
    const store = createGeometryStore({ workspaceResourcePort: resources });
    if (path) store.getState().setJunctionPsiDefaultsPath(path);
    const { unmount } = render(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={resources}>
        <GeometryStoreProvider store={store}>
          <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={resources} focusFieldKey="JunctionPsiDefaultsPath" />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>
    );
    return { store, resources, written, unmount };
  }
  const choice = () => screen.findByRole("combobox", { name: "Fallback ψ source" }) as Promise<HTMLSelectElement>;
  // jsdom's File has no text(); the browser's has.
  const csvFile = (text: string, name: string) => Object.assign(new File([text], name, { type: "text/csv" }), { text: async () => text });
  const optionLabels = (select: HTMLSelectElement) => Array.from(select.options).map((o) => o.textContent);

  it("lists Table 3.7 as the default and the user's own files by name, hiding the shipped copy while it holds Table 3.7", async () => {
    setup({ [SHIPPED]: shippedText, [`${DIR}/loft_study.csv`]: OWN });
    const select = await choice();
    await waitFor(() => expect(optionLabels(select)).toEqual(["Table 3.7", "loft study", ...ACTIONS]));
    expect(select.value).toBe("");
    const group = select.closest("details")!;
    expect(within(group).getAllByText("Table 3.7").length).toBeGreaterThan(0);
    expect(within(group).queryByText(/does not list/)).toBeNull();
    expect(group.querySelector("code")).toBeNull();
    expect(within(group).queryByRole("button", { name: "View" })).toBeNull();
    expect(within(group).queryAllByRole("button").map((b) => b.textContent)).not.toContain("Add a ψ file");
    const pick = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => undefined);
    try {
      fireEvent.change(select, { target: { value: ":add" } });
      expect(pick).toHaveBeenCalledTimes(1);
      expect(select.value).toBe("");
    } finally {
      pick.mockRestore();
    }
  });

  it("lists the shipped copy as the user's own once its values differ from Table 3.7", async () => {
    setup({ [SHIPPED]: shippedText.replace("E5,0.32", "E5,0.2") });
    const select = await choice();
    await waitFor(() => expect(optionLabels(select)).toEqual(["Table 3.7", "Table 3.7 copy", ...ACTIONS]));
  });

  it("shows a saved model that uses the shipped copy as Table 3.7, and keeps the saved setting", async () => {
    const { store } = setup({ [SHIPPED]: shippedText }, SHIPPED);
    const select = await choice();
    await waitFor(() => expect(store.getState().junctionPsiDefaultsLoading).toBe(false));
    expect(select.value).toBe("");
    expect(store.getState().junctionPsiDefaultsPath).toBe(SHIPPED);
    expect(within(select.closest("details")!).queryByRole("button", { name: "View" })).toBeNull();
  });

  it("names a chosen file in the header and offers View for it", async () => {
    const { store } = setup({ [`${DIR}/loft_study.csv`]: OWN });
    const select = await choice();
    await waitFor(() => expect(optionLabels(select)).toContain("loft study"));
    fireEvent.change(select, { target: { value: `${DIR}/loft_study.csv` } });
    expect(store.getState().junctionPsiDefaultsPath).toBe(`${DIR}/loft_study.csv`);
    const group = select.closest("details")!;
    expect(await within(group).findByRole("button", { name: "View" })).toBeInTheDocument();
    expect(within(group).getAllByText("loft study").length).toBeGreaterThan(0);
    fireEvent.change(select, { target: { value: "" } });
    expect(store.getState().junctionPsiDefaultsPath).toBeUndefined();
  });

  it("adds a picked file that passes the check to the folder and chooses it", async () => {
    const { store, written } = setup({});
    await choice();
    const input = document.querySelector('input[type="file"][accept=".csv"]') as HTMLInputElement;
    const file = csvFile(OWN, "Loft Study.csv");
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(store.getState().junctionPsiDefaultsPath).toBe(`${DIR}/loft_study.csv`));
    expect(written[`${DIR}/loft_study.csv`]).toBe(OWN);
  });

  it("refuses a picked file with bad lines, and says why for each line", async () => {
    const { store, written } = setup({});
    await choice();
    const input = document.querySelector('input[type="file"][accept=".csv"]') as HTMLInputElement;
    const file = csvFile("junction_type,linear_thermal_transmittance\nE99,0.1\nE5,abc\n", "bad.csv");
    fireEvent.change(input, { target: { files: [file] } });
    expect(await screen.findByText('Vulcan did not add "bad". Correct the file and add it again:')).toBeInTheDocument();
    expect(screen.getByText("Line 3: the ψ value for E5 is not a number.")).toBeInTheDocument();
    expect(written).toEqual({});
    expect(store.getState().junctionPsiDefaultsPath).toBeUndefined();
  });

  it("starts an editable copy of Table 3.7 under the name the user gives, and chooses it", async () => {
    const { store, written } = setup({});
    fireEvent.change(await choice(), { target: { value: ":start" } });
    const name = await screen.findByRole("textbox", { name: "Name of the new ψ file" });
    fireEvent.change(name, { target: { value: "Loft study" } });
    fireEvent.keyDown(name, { key: "Enter" });
    await waitFor(() => expect(store.getState().junctionPsiDefaultsPath).toBe(`${DIR}/loft_study.csv`));
    expect(written[`${DIR}/loft_study.csv`]).toContain("E5,0.32");
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Name of the new ψ file" })).toBeNull());
  });

  it("names the bad lines of a chosen file, and says when the file is gone or Vulcan cannot read it", async () => {
    const { unmount } = setup({ [`${DIR}/loft_study.csv`]: "junction_type,linear_thermal_transmittance\nE5,0.16\nE5,0.2\n" }, `${DIR}/loft_study.csv`);
    expect(await screen.findByText('Vulcan uses "loft study", but some lines have problems:')).toBeInTheDocument();
    expect(screen.getByText("Line 3: E5 is in the file more than once. For E5, Vulcan uses the ψ value 0.2 W/m·K on line 3.")).toBeInTheDocument();
    expect(screen.getByText("For a junction that the file does not list, Vulcan uses the Table 3.7 value.")).toBeInTheDocument();
    unmount();
    const gone = setup({}, `${DIR}/gone.csv`);
    expect(await screen.findByText('The ψ file "gone" is not in your workspace folder. Vulcan uses Table 3.7 values. Bridges in the model keep their ψ values.')).toBeInTheDocument();
    gone.unmount();
    setup({ [`${DIR}/locked.csv`]: null }, `${DIR}/locked.csv`);
    expect(await screen.findByText('Vulcan cannot read the ψ file "locked". Vulcan uses Table 3.7 values. Bridges in the model keep their ψ values.')).toBeInTheDocument();
  });

  it("adds a file with lines Vulcan does not use, and says which once the file is in use", async () => {
    const { store } = setup({});
    await choice();
    const input = document.querySelector('input[type="file"][accept=".csv"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [csvFile("junction_type,linear_thermal_transmittance\nE5,0.2\nB1,0.1\n", "k1.csv")] } });
    expect(await screen.findByText("Vulcan does not use the lines for B1, because they are not junction types in Table 3.7.")).toBeInTheDocument();
    expect(store.getState().junctionPsiDefaultsPath).toBe(`${DIR}/k1.csv`);
  });

  it("refuses a picked file whose name is the one Vulcan keeps for its copy of Table 3.7", async () => {
    const { written } = setup({});
    await choice();
    const input = document.querySelector('input[type="file"][accept=".csv"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [csvFile(OWN, "table_3_7_default_psi.csv")] } });
    expect(await screen.findByText("Vulcan keeps this name for its copy of Table 3.7. Rename the file and add it again.")).toBeInTheDocument();
    expect(written).toEqual({});
  });

  it("loads the chosen file again when the group opens, so an edit in the folder counts", async () => {
    const files = { [`${DIR}/loft_study.csv`]: OWN };
    const { store } = setup(files, `${DIR}/loft_study.csv`);
    await waitFor(() => expect(store.getState().junctionPsiDefaultsMap).toEqual({ E5: 0.16 }));
    files[`${DIR}/loft_study.csv`] = "junction_type,linear_thermal_transmittance\nE5,0.4\n";
    fireEvent.click(screen.getByText("Thermal bridging"));
    fireEvent.click(screen.getByText("Thermal bridging"));
    await waitFor(() => expect(store.getState().junctionPsiDefaultsMap).toEqual({ E5: 0.4 }));
  });

  it("keeps the other files listed when Vulcan cannot read the shipped copy", async () => {
    setup({ [SHIPPED]: null, [`${DIR}/loft_study.csv`]: OWN });
    const select = await choice();
    await waitFor(() => expect(optionLabels(select)).toEqual(["Table 3.7", "loft study", "Table 3.7 copy", ...ACTIONS]));
  });

  it("shows a saved model whose shipped copy is missing by the copy's name, with the reason", async () => {
    setup({}, SHIPPED);
    const select = await choice();
    expect(await screen.findByText('The ψ file "Table 3.7 copy" is not in your workspace folder. Vulcan uses Table 3.7 values. Bridges in the model keep their ψ values.')).toBeInTheDocument();
    expect(select.value).toBe(SHIPPED);
  });

  it("refuses the name Vulcan keeps for its copy of Table 3.7, and clears a notice on the next choice", async () => {
    const { written } = setup({});
    fireEvent.change(await choice(), { target: { value: ":start" } });
    const name = await screen.findByRole("textbox", { name: "Name of the new ψ file" });
    fireEvent.change(name, { target: { value: "Table 3.7 default psi" } });
    fireEvent.keyDown(name, { key: "Enter" });
    expect(await screen.findByText("Vulcan keeps this name for its copy of Table 3.7. Use another name.")).toBeInTheDocument();
    expect(written).toEqual({});
    fireEvent.change(await choice(), { target: { value: "" } });
    expect(screen.queryByText("Vulcan keeps this name for its copy of Table 3.7. Use another name.")).toBeNull();
  });

  it("asks before it replaces a file of the same name, and keeps the name box open when the user says no", async () => {
    const { written } = setup({ [`${DIR}/loft_study.csv`]: OWN });
    render(<PageDialogs />);
    fireEvent.change(await choice(), { target: { value: ":start" } });
    const name = await screen.findByRole("textbox", { name: "Name of the new ψ file" });
    fireEvent.change(name, { target: { value: "Loft study" } });
    fireEvent.click(screen.getByRole("button", { name: "Make the copy" }));
    const question = await screen.findByRole("dialog", { name: "Replace ψ file" });
    expect(question).toHaveTextContent('A ψ file named "loft study" is in the folder. Replace it?');
    fireEvent.click(within(question).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Replace ψ file" })).toBeNull());
    expect(written).toEqual({});
    expect(screen.getByRole("textbox", { name: "Name of the new ψ file" })).toHaveValue("Loft study");
  });
});

describe("GlobalSettingsModal heating control", () => {
  const renderWith = (noEarlyStartWithTempControl: boolean, HeatingControlType: string) => {
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ HeatingControlType: HeatingControlType as never });
    render(
      <GeometryEditorServicePortsProvider schemaPort={{ ...canonicalGeometrySchemaPort, targetRules: () => ({ noEarlyStartWithTempControl }) }} workspaceResourcePort={createResources()}>
        <GeometryStoreProvider store={store}>
          <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={createResources()} focusFieldKey="HeatingControlType" />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>
    );
  };
  const warning = /^With separate temperature control, this HEM version does not start the heating early/;

  it("warns at the control when the target gives temperature control alone no early start", async () => {
    renderWith(true, "SeparateTempControl");
    const control = await screen.findByRole("combobox", { name: /Heating control type/ });
    expect(control).toHaveAccessibleDescription(warning);
  });

  it.each([
    ["the target starts the heating early with either control", false, "SeparateTempControl"],
    ["the control is time and temperature", true, "SeparateTimeAndTempControl"],
  ])("says nothing when %s", async (_name, rule, control) => {
    renderWith(rule, control);
    await screen.findByRole("combobox", { name: /Heating control type/ });
    expect(screen.queryByText(warning)).not.toBeInTheDocument();
  });
});

describe("GlobalSettingsModal target-required rows", () => {
  const renderWith = (requiredMetadataRows?: readonly string[], rules?: Partial<TargetRules>) => {
    const store = createGeometryStore();
    render(
      <GeometryEditorServicePortsProvider
        schemaPort={{ ...canonicalGeometrySchemaPort, ...(requiredMetadataRows || rules ? { targetRules: () => ({ ...(requiredMetadataRows ? { requiredMetadataRows } : {}), ...rules }) } : {}) }}
        workspaceResourcePort={createResources()}
      >
        <GeometryStoreProvider store={store}>
          <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={createResources()} focusFieldKey="Ventilation_altitude" />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>
    );
    return store;
  };
  const epcOnly = ["Existing building", "Electricity smart meter", "Has a clothes dryer", "Has a dishwasher", "Has a separate fridge or freezer", "Cross ventilation possible"];

  it.each([
    ["a new model", undefined],
    ["an opened file that lacks both rows", ["PartO_active_cooling_required", "KitchenExtractorHoodExternal"]],
  ])("shows the No the run uses for Part O cooling and the kitchen hood on %s, tagged default", async (_name, settings?: string[]) => {
    const user = userEvent.setup();
    for (const [key, name] of [["PartO_active_cooling_required", "Part O active cooling required"],
      ["KitchenExtractorHoodExternal", "Kitchen cooker hood extracts to outside"]] as const) {
      const store = createGeometryStore();
      if (settings) {
        // As a load does: the file lacks the rows, then the defaults arrive and fill them (absentMetadataRowFill).
        store.getState().replaceComplianceSettings({ absentMetadataRows: settings });
        store.getState().setDefaultsJson({ Zone: {} });
        expect(store.getState().complianceSettings[key]).toBe(false);
      }
      const view = render(
        <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={createResources()}>
          <GeometryStoreProvider store={store}>
            <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={createResources()} focusFieldKey={key} />
          </GeometryStoreProvider>
        </GeometryEditorServicePortsProvider>
      );
      const field = () => screen.getByRole("group", { name }).closest<HTMLElement>("[data-field-key]")!;
      await screen.findByRole("group", { name });
      expect(pressed(name)).toEqual(["No"]);
      expect(within(field()).getByText("default")).toBeInTheDocument();
      await user.click(within(screen.getByRole("group", { name })).getByRole("button", { name: "Yes" }));
      expect(store.getState().complianceSettings[key]).toBe(true);
      expect(within(field()).queryByText("default")).toBeNull();
      await user.click(within(field()).getByRole("button", { name: /use default, No/ }));
      expect(store.getState().complianceSettings[key]).toBeUndefined();
      expect(pressed(name)).toEqual(["No"]);
      view.unmount();
    }
  });

  it("shows no target-only row when the target requires none", async () => {
    renderWith();
    await screen.findByLabelText("Shield class");
    for (const label of epcOnly) expect(screen.queryByText(label)).not.toBeInTheDocument();
    expect(screen.getByText(/^Noise nuisance$/)).toBeInTheDocument();
  });

  // HEM:FHS and HEM:EPC take no default terrain (owner, 17 Dec): the assessor chooses it. Only a Core model runs
  // with Suburban (vulcan-model-transform `default_terrain_class`), so only there the field shows it.
  it.each<[string, Partial<TargetRules> | undefined, string]>([
    ["a Core model", { modelProfile: "core" }, "Suburban"],
    ["an FHS model the host requires nothing of", undefined, "Choose"],
    ["a target that requires it", { requiredMetadataRows: ["Ventilation_terrain_class"] }, "Choose"],
  ])("shows an unset terrain class on %s as %s", async (_name, rules, placeholder) => {
    const store = renderWith(undefined, rules);
    const terrain = await screen.findByLabelText("Terrain class");
    const shown = placeholder === "Suburban";
    // The store keeps the blank: only the shown choice is the default.
    expect(terrain).toHaveValue(shown ? "Suburban" : "");
    expect(store.getState().complianceSettings.Ventilation_terrain_class).toBeUndefined();
    expect((terrain as HTMLSelectElement).selectedOptions[0]).toHaveTextContent(new RegExp(`^${placeholder}$`));
    expect(terrain.textContent).not.toContain("(default)");
    // Each class is listed once: the default is the placeholder, not a second option of the same name.
    const names = [...(terrain as HTMLSelectElement).options].map((option) => option.textContent);
    expect(names.filter((name) => name === "Suburban")).toHaveLength(1);
    if (!rules?.requiredMetadataRows) {
      const shield = screen.getByLabelText("Shield class") as HTMLSelectElement;
      expect([...shield.options].map((option) => option.textContent).filter((name) => name === "Normal")).toHaveLength(1);
      expect(shield.selectedOptions[0]).toHaveTextContent(/^Normal$/);
    }
    // The default is named once, as the tag; a terrain with no default has none.
    const tag = within(terrain.closest(".standard-dropdown-container, .standard-control-shell, div")!.parentElement!).queryByText("default");
    expect(tag !== null).toBe(shown);
  });

  it("shows the Context Shading join row only while it is on or the converter asks for it", async () => {
    const store = renderWith();
    await screen.findByLabelText("Shield class");
    const row = () => screen.queryByRole("group", { name: "Join shading parts" });
    const answer = (name: "Yes" | "No") => within(row()!).getByRole("button", { name });
    expect(row()).not.toBeInTheDocument();
    act(() => store.getState().setComplianceSettings({ ContextShadingJoinParts: true }));
    expect(answer("Yes")).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(answer("No"));
    expect(store.getState().complianceSettings.ContextShadingJoinParts).toBe(false);
    await waitFor(() => expect(row()).not.toBeInTheDocument());
    act(() => store.setState({ targetValidation: { items: [{ code: "E027", message: "Or, in Global Settings, set Join shading parts to Yes." }] } as never }));
    expect(answer("No")).toHaveAttribute("aria-pressed", "true");
    // HEM:EPC's open flat-roof sky sends the assessor to the same row, and Yes there is the fix.
    act(() => store.getState().setComplianceSettings({ ContextShadingJoinParts: undefined }));
    act(() => store.setState({ targetValidation: { items: [{ code: "E_SKY_SUM", message: "HEM:EPC stops when the external shading around a flat roof, rooflight or solar panel cuts its sky into too many small parts. Set Join shading parts to Yes in Global Settings." }] } as never }));
    await userEvent.click(answer("Yes"));
    expect(store.getState().complianceSettings.ContextShadingJoinParts).toBe(true);
  });

});

const EPC_ROWS = ["IsExistingBuilding", "PartGcompliance", "HasElectricitySmartMeter", "HeatingControlType", "ColdWaterSource",
  "Ventilation_cross_vent_possible", "Ventilation_altitude", "Ventilation_terrain_class",
  "Appliances_has_dryer", "Appliances_has_dishwasher", "Appliances_has_separate_fridge_or_freezer"];
/** An HEM:EPC model: the existing-building pathway takes construction bands and no air test. */
let epcIssues: string[] = [];
/** The issues Global Settings reports for the model (its tab and the Global Settings button show them). */
const issues = (pattern: RegExp) => epcIssues.filter((issue) => pattern.test(issue));
function renderEpc(store: ReturnType<typeof createGeometryStore>, focusFieldKey?: string, extra: Record<string, unknown> = {}, postcodeNeeded?: boolean) {
  epcIssues = [];
  return render(epcTree(store, focusFieldKey, extra, postcodeNeeded));
}
function epcTree(store: ReturnType<typeof createGeometryStore>, focusFieldKey?: string, extra: Record<string, unknown> = {}, postcodeNeeded?: boolean) {
  return (
    <GeometryEditorServicePortsProvider
      schemaPort={{ ...canonicalGeometrySchemaPort, getRootSchema: () => epcSchema, targetRules: (settings: Readonly<Record<string, unknown>>) => {
        const existing = settings.IsExistingBuilding === true;
        return {
        requiredMetadataRows: existing ? EPC_ROWS : [...EPC_ROWS, "Ventilation_shield_class", "AirPermeability_test_pressure", "AirPermeability_test_result"],
        constructionBands: existing,
        derivedMetadataRows: ["General_build_type", ...(existing ? ["Ventilation_shield_class"] : [])],
        desnzDefaultRows: { Ventilation_noise_nuisance: "No" },
        ...extra,
      }; } }}
      workspaceResourcePort={createResources()}
    >
      <GeometryStoreProvider store={store}>
        <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={createResources()} focusFieldKey={focusFieldKey}
          calculationTargetSection={<div>HEM model version</div>} onIndicatorChange={(indicator) => { epcIssues = indicator?.issues ?? []; }}
          postcodeNeeded={postcodeNeeded} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>
  );
}
const pressed = (group: string) => within(screen.getByRole("group", { name: group })).queryAllByRole("button", { pressed: true }).map((b) => b.textContent);

describe("GlobalSettingsModal HEM:EPC Global values", () => {
  it.each([true, false])("offers the help of each field that has one on its label (existing building: %s)", async (existing) => {
    const store = createGeometryStore();
    store.setState({ complianceSettings: { ...store.getState().complianceSettings, IsExistingBuilding: existing } });
    const { container } = renderEpc(store, "IsExistingBuilding");
    await screen.findByRole("group", { name: "The dwelling is" });
    const labels = [...container.ownerDocument.querySelectorAll<HTMLElement>("span[data-field-key]")];
    const hasHelp = (propertyKey: string) => resolveFieldPresentation({ mode: "fhs", propertyKey, elementType: "Global" }, canonicalGeometrySchemaPort).tooltipInfo !== null;
    expect(labels.map((label) => label.dataset.fieldKey!).filter(hasHelp).length).toBeGreaterThanOrEqual(8);
    expect(labels.filter((label) => !label.querySelector(".help-trigger") && hasHelp(label.dataset.fieldKey!)).map((label) => label.dataset.fieldKey)).toEqual([]);
  });

  it("asks for an unset cold water source to be chosen from its list", () => {
    const store = createGeometryStore();
    store.setState({ complianceSettings: { ...store.getState().complianceSettings, ColdWaterSource: undefined } });
    renderEpc(store);
    expect(issues(/Cold water source/)).toEqual(["Global Settings: Cold water source is not set. Choose a value in Global Settings."]);
  });

  it("asks the pathway first, as a full-width switch under the target, then the survey groups in order", async () => {
    const user = userEvent.setup();
    const store = createGeometryStore();
    renderEpc(store, "IsExistingBuilding");
    const pathway = await screen.findByRole("group", { name: "The dwelling is" });
    const order = (a: Node, b: Node) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING;
    expect(order(screen.getByText("HEM model version"), pathway)).toBeTruthy();
    const groups = ["Property", "Rooms and services", "Air test", "Site"].map((name) => screen.getByRole("heading", { name }));
    groups.reduce((before, group) => (expect(order(before, group)).toBeTruthy(), group), pathway as Node);
    expect(pressed("The dwelling is")).toEqual([]);
    expect(issues(/Existing building is not set/)).toHaveLength(1);
    await waitFor(() => expect(within(pathway).getByRole("button", { name: "An existing building" })).toHaveFocus());
    // No FHS copy on an EPC model, and no accordions.
    expect(screen.queryByText("Dwelling details")).not.toBeInTheDocument();
    expect(screen.queryByText(/defaults template/)).not.toBeInTheDocument();
    await user.click(within(pathway).getByRole("button", { name: "A new build" }));
    expect(store.getState().complianceSettings.IsExistingBuilding).toBe(false);
    // A new build's EPC input takes no postcode: it is asked only when the host needs it (below).
    expect(screen.queryByLabelText("Postcode")).not.toBeInTheDocument();
    await user.click(within(pathway).getByRole("button", { name: "An existing building" }));
    expect(store.getState().complianceSettings.IsExistingBuilding).toBe(true);
    expect(await screen.findByLabelText("Postcode")).toBeInTheDocument();
  });

  it("shows a new build's postcode whenever one is stated, so New model's \"change these later\" holds", async () => {
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ IsExistingBuilding: false });
    store.getState().setPropertyPostcode("SW1A 1AA");
    renderEpc(store, "Postcode");
    expect(await screen.findByLabelText("Postcode")).toHaveValue("SW1A 1AA");
  });

  it("asks each required Yes/No as two segments, none chosen until picked; the noise nuisance input HEM:EPC is removing is not asked", async () => {
    const user = userEvent.setup();
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ IsExistingBuilding: true });
    renderEpc(store, "HasElectricitySmartMeter");
    await screen.findByRole("group", { name: "Smart electricity meter" });
    for (const group of ["Smart electricity meter", "Clothes dryer", "Dishwasher", "Separate fridge or freezer", "Cross ventilation"]) {
      expect(pressed(group)).toEqual([]);
    }
    expect(screen.queryByRole("group", { name: "Noise nuisance" })).not.toBeInTheDocument();
    await user.click(within(screen.getByRole("group", { name: "Cross ventilation" })).getByRole("button", { name: "Yes" }));
    expect(store.getState().complianceSettings).toMatchObject({ Ventilation_cross_vent_possible: true });
  });

  it("shows a stated noise nuisance (a model from HEM:FHS), which the run takes, so it can be seen and changed", async () => {
    const user = userEvent.setup();
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ IsExistingBuilding: true, Ventilation_noise_nuisance: true });
    renderEpc(store, "Ventilation_cross_vent_possible");
    const noise = await screen.findByRole("group", { name: "Noise nuisance" });
    expect(pressed("Noise nuisance")).toEqual(["Yes"]);
    // The same help as the new build's control.
    expect(screen.getByRole("button", { name: "Help: Noise nuisance" })).toBeTruthy();
    await user.click(within(noise).getByRole("button", { name: "No" }));
    expect(store.getState().complianceSettings.Ventilation_noise_nuisance).toBe(false);
  });

  it("asks cross ventilation in the Site group, not under More: it has no default", async () => {
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ IsExistingBuilding: true });
    renderEpc(store, "Ventilation_cross_vent_possible");
    const crossVent = await screen.findByRole("group", { name: "Cross ventilation" });
    expect(crossVent.closest("details")).toBeNull();
  });

  it("asks shelter in the Site group on a new build; on an existing building it waits under More with the class the terrain gives", async () => {
    const user = userEvent.setup();
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ IsExistingBuilding: false });
    const view = renderEpc(store, "Ventilation_terrain_class");
    expect((await screen.findByLabelText("Shelter")).closest("details")).toBeNull();
    act(() => store.getState().setComplianceSettings({ IsExistingBuilding: true }));
    view.rerender(epcTree(store, "Ventilation_terrain_class"));
    const shelter = screen.getByLabelText("Shelter") as HTMLSelectElement;
    const more = shelter.closest("details")!;
    expect(more).not.toBeNull();
    // The summary lists what is inside.
    expect(within(more.querySelector("summary")!).getByText("shelter, ventilation zone height, ventilation zone base height")).toBeInTheDocument();
    // No terrain yet: the class is not known.
    expect(shelter.selectedOptions[0]).toHaveTextContent("—");
    expect(screen.getByText("from the terrain")).toBeInTheDocument();
    act(() => store.getState().setComplianceSettings({ Ventilation_terrain_class: "Urban" }));
    expect((screen.getByLabelText("Shelter") as HTMLSelectElement).selectedOptions[0]).toHaveTextContent("Shielded");
    expect(screen.queryByText("From the terrain")).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Shelter"), "Open");
    expect(store.getState().complianceSettings.Ventilation_shield_class).toBe("Open");
    await user.click(screen.getByRole("button", { name: "Shelter: use the terrain, Shielded" }));
    expect(store.getState().complianceSettings.Ventilation_shield_class).toBeUndefined();
  });

  it("opens More again for a field in it after the user closed it", async () => {
    const user = userEvent.setup();
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ IsExistingBuilding: true });
    const view = renderEpc(store, "Ventilation_shield_class");
    const more = (await screen.findByLabelText("Shelter")).closest("details")!;
    expect(more).toHaveAttribute("open");
    await user.click(more.querySelector("summary")!);
    expect(more).not.toHaveAttribute("open");
    fireEvent(more, new Event("toggle")); // jsdom does not send the details toggle event itself
    view.rerender(epcTree(store, "AirPermeability_ventilation_zone_height"));
    expect(screen.getByLabelText("Shelter").closest("details")).toHaveAttribute("open");
  });

  it("says the default GUID applies once the dwelling has a smart meter, and checks a GUID's format", async () => {
    const user = userEvent.setup();
    const store = createGeometryStore();
    renderEpc(store, "HasElectricitySmartMeter");
    await screen.findByRole("group", { name: "Smart electricity meter" });
    expect(screen.queryByLabelText("Smart meter GUID")).not.toBeInTheDocument();
    await user.click(within(screen.getByRole("group", { name: "Smart electricity meter" })).getByRole("button", { name: "Yes" }));
    // HEM:EPC takes its default GUID: a warning, not a blocking issue (the indicator lists the form's
    // other required rows; geometryStore.converterRules asserts the warning itself).
    expect(issues(/Smart meter GUID/)).toHaveLength(0);
    await user.type(screen.getByLabelText("Smart meter GUID"), "01-23-45");
    expect(screen.getAllByText(/must be 16 hexadecimal characters/).length).toBeGreaterThan(0);
    await user.type(screen.getByLabelText("Smart meter GUID"), "-67-89-ab-cd-ef");
    expect(screen.queryByText(/must be 16 hexadecimal characters/)).not.toBeInTheDocument();
    expect(store.getState().complianceSettings.ElectricitySmartMeterGUID).toBe("01-23-45-67-89-ab-cd-ef");
  });

  it("offers Not tested on an existing building only; picking it clears the test in one step", async () => {
    const user = userEvent.setup();
    const store = createGeometryStore();
    // A double-glazed window: the converter then asks when the double glazing went in.
    store.getState().setComplianceSettings({ IsExistingBuilding: true, hemieSettings: { HEMIE_construction_window: '{"glazing_type":"double"}' } });
    store.getState().addElement({ name: "W", type: "BuildingElementTransparent", zoneId: "z", coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }] } as never);
    renderEpc(store, "AirPermeability_test_result");
    expect(await screen.findByText(/estimates the air leakage/)).toBeInTheDocument();
    expect(pressed("Air test")).toEqual(["Not tested"]);
    await user.type(screen.getByLabelText("Open fireplaces"), "2");
    await user.selectOptions(screen.getByLabelText("Double glazing installed"), "double_glazing_unknown_install_date");
    expect(store.getState().complianceSettings.hemieSettings).toMatchObject({
      HEMIE_number_of_open_fireplaces: "2",
      HEMIE_double_glazing_installation_period: "double_glazing_unknown_install_date",
    });
    // With no double-glazed window the date is not asked.
    act(() => store.getState().setComplianceSettings({ hemieSettings: { HEMIE_construction_window: '{"glazing_type":"single"}' } }));
    expect(screen.queryByLabelText("Double glazing installed")).not.toBeInTheDocument();
    // A flat also states its heat loss corridor; a house does not.
    expect(screen.queryByLabelText("Heat loss corridor")).not.toBeInTheDocument();
    act(() => store.getState().setComplianceSettings({ build_type: "flat", hemieSettings: { HEMIE_construction_window: '{"glazing_type":"double"}' } }));
    for (const [label, words] of [["Double glazing installed", "spacer bar"], ["Heat loss corridor", "enclosed corridor"]]) {
      await user.click(screen.getByRole("button", { name: `Help: ${label}` }));
      expect(screen.getByRole("dialog", { name: "Help" })).toHaveTextContent(words!);
      await user.keyboard("{Escape}");
    }
    act(() => store.getState().setComplianceSettings({ build_type: "house", hemieSettings: { HEMIE_construction_window: '{"glazing_type":"single"}' } }));
    await user.click(within(screen.getByRole("group", { name: "Air test" })).getByRole("button", { name: "Blower door (50 Pa)" }));
    await user.type(screen.getByLabelText("Test result"), "5");
    // A measured result needs no estimate.
    expect(screen.queryByLabelText("Open fireplaces")).not.toBeInTheDocument();
    expect(store.getState().complianceSettings).toMatchObject({ AirPermeability_test_pressure: "Standard", AirPermeability_test_result: 5 });
    await user.click(within(screen.getByRole("group", { name: "Air test" })).getByRole("button", { name: "Not tested" }));
    expect(store.getState().complianceSettings.AirPermeability_test_pressure).toBeUndefined();
    expect(store.getState().complianceSettings.AirPermeability_test_result).toBeUndefined();
    // Picking a test again starts blank.
    await user.click(within(screen.getByRole("group", { name: "Air test" })).getByRole("button", { name: "Pulse (4 Pa)" }));
    expect(screen.getByLabelText("Test result")).toHaveValue("");
    // A new build must state its test.
    act(() => store.getState().setComplianceSettings({ IsExistingBuilding: false, AirPermeability_test_pressure: undefined }));
    expect(within(screen.getByRole("group", { name: "Air test" })).queryByRole("button", { name: "Not tested" })).not.toBeInTheDocument();
    expect(pressed("Air test")).toEqual([]);
  });

  it("asks an existing flat's heat loss corridor under Property, required only with no air test, and a signpost lands on it", async () => {
    const user = userEvent.setup();
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ IsExistingBuilding: true, build_type: "flat" });
    renderEpc(store, "HEMIE_heat_loss_corridor");
    const corridor = () => screen.getByLabelText("Heat loss corridor");
    await waitFor(() => expect(corridor()).toHaveFocus());
    expect(within(screen.getByRole("heading", { name: "Property" }).closest("section")!).getByLabelText("Heat loss corridor")).toBe(corridor());
    // HEM:EPC's estimate needs it: no blank choice.
    expect(corridor()).toHaveDisplayValue("Choose");
    expect(screen.queryByRole("option", { name: "Not stated" })).not.toBeInTheDocument();
    // With an air test it is optional, and what is stated still shows and can be cleared: it says whether the model needs a front door.
    act(() => store.getState().setComplianceSettings({ AirPermeability_test_pressure: "Standard", AirPermeability_test_result: 5 }));
    expect(corridor()).toHaveDisplayValue("Not stated");
    await user.selectOptions(corridor(), "Heated corridor");
    expect(store.getState().complianceSettings.hemieSettings).toMatchObject({ HEMIE_heat_loss_corridor: "heated_corridor" });
    await user.selectOptions(corridor(), "Not stated");
    expect(store.getState().complianceSettings.hemieSettings).not.toHaveProperty("HEMIE_heat_loss_corridor");
    act(() => store.getState().setComplianceSettings({ build_type: "maisonette" }));
    expect(corridor()).toBeInTheDocument();
    // A new build's run does not read it.
    act(() => store.getState().setComplianceSettings({ IsExistingBuilding: false }));
    expect(screen.queryByLabelText("Heat loss corridor")).not.toBeInTheDocument();
  });

  it("shows the double glazing period that the windows' ages give, and goes back to it", async () => {
    const user = userEvent.setup();
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ IsExistingBuilding: true, hemieSettings: { HEMIE_construction_window: '{"glazing_type":"double","age_band":"J"}' } });
    store.getState().addElement({ name: "W", type: "BuildingElementTransparent", zoneId: "z", coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }] } as never);
    renderEpc(store, "AirPermeability_test_result");
    const period = await screen.findByLabelText("Double glazing installed");
    // Until the converter gives one, the field asks.
    expect(period).toHaveDisplayValue("Choose");
    act(() => store.setState({ targetValidation: { ...store.getState().targetValidation, systemDefaults: { derived: [
      { path: "/InfiltrationVentilation/Leaks", field: "double_glazing_installation_period", value: "double_glazing_post_2002" }] } } as never }));
    expect(screen.getByLabelText("Double glazing installed")).toHaveValue("");
    expect(screen.getByLabelText("Double glazing installed")).toHaveDisplayValue("2002 or later");
    expect(screen.getByText("from the windows")).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Double glazing installed"), "double_glazing_pre_2002");
    expect(screen.queryByText("from the windows")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Double glazing installed: use the windows, 2002 or later" }));
    expect(store.getState().complianceSettings.hemieSettings).not.toHaveProperty("HEMIE_double_glazing_installation_period");
  });

  it("shows the area that Vulcan works out for an existing home's test only once the test has a result", async () => {
    const store = createGeometryStore();
    const derived = (value: number) => act(() => store.setState({ targetValidation: { ...store.getState().targetValidation, systemDefaults: { derived: [
      { path: "/InfiltrationVentilation/Leaks", field: "env_area", value }] } } as never }));
    // Envelope area is shown on a HEM Database target.
    store.getState().setComplianceSettings({ IsExistingBuilding: true, AirPermeability_test_pressure: "Standard" });
    renderEpc(store, "AirPermeability_test_pressure", { hemDatabaseProducts: true });
    // The converter's area for HEM:EPC's own estimate, with no party walls.
    derived(105.4);
    expect(await screen.findByRole("textbox", { name: /^Envelope area/ })).toHaveValue("");
    act(() => store.getState().setComplianceSettings({ AirPermeability_test_result: 5 }));
    derived(169.5);
    expect(screen.getByRole("textbox", { name: /^Envelope area/ })).toHaveValue("169.5");
    act(() => store.getState().setComplianceSettings({ AirPermeability_test_result: undefined }));
    derived(105.4);
    expect(screen.getByRole("textbox", { name: /^Envelope area/ })).toHaveValue("");
    // A stated area stays in every state.
    act(() => store.getState().setComplianceSettings({ AirPermeability_env_area: 150 }));
    expect(screen.getByRole("textbox", { name: /^Envelope area/ })).toHaveValue("150");
  });

  it("shows a new build the area the run takes, not a sum of its own, and leaves the field blank until there is one", async () => {
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ IsExistingBuilding: false, AirPermeability_test_pressure: "Standard", AirPermeability_test_result: 5 });
    // A wall between two rooms of the home, drawn as an outside wall: the converter leaves its 10.6 m² out.
    store.setState({ elementsById: { wall: { id: "wall", name: "Between", type: "BuildingElementOpaque", zoneId: "z", pitch: 90, height: 2.65, width: 4, area: 10.6,
      coordinates: [{ x: 0, y: 6, z: 0 }, { x: 4, y: 6, z: 0 }] } }, elementIds: ["wall"] } as never);
    renderEpc(store, "AirPermeability_test_pressure", { hemDatabaseProducts: true });
    expect(await screen.findByRole("textbox", { name: /^Envelope area/ })).toHaveValue("");
    expect(screen.getByRole("textbox", { name: /^Envelope area/ })).toHaveAttribute("placeholder", "—");
    act(() => store.setState({ targetValidation: { ...store.getState().targetValidation, systemDefaults: { derived: [
      { path: "/InfiltrationVentilation/Leaks", field: "env_area", value: 210.123 }] } } as never }));
    expect(screen.getByRole("textbox", { name: /^Envelope area/ })).toHaveValue("210.1");
  });

  it("lands at the postcode once, and leaves the user where they click after that", async () => {
    const user = userEvent.setup();
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ IsExistingBuilding: true });
    renderEpc(store, "Postcode");
    await waitFor(() => expect(screen.getByLabelText("Postcode")).toHaveFocus());
    // A signpost lands on the field and highlights it (UI_Conventions §9).
    expect(screen.getByLabelText("Postcode").closest("[data-signposted]")).not.toBeNull();
    const newBuild = within(screen.getByRole("group", { name: "The dwelling is" })).getByRole("button", { name: "A new build" });
    await user.click(newBuild);
    // The postcode is gone on a new build: the request is done, nothing scrolls or takes focus.
    expect(newBuild).toHaveFocus();
  });

  it("outlines only the field of the latest signpost", async () => {
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ IsExistingBuilding: true });
    const view = renderEpc(store, "Postcode");
    await waitFor(() => expect(screen.getByLabelText("Postcode").closest("[data-signposted]")).not.toBeNull());
    view.rerender(epcTree(store, "Ventilation_altitude"));
    await waitFor(() => expect(screen.getByLabelText("Altitude").closest("[data-signposted]")).not.toBeNull());
    expect(screen.getByLabelText("Postcode").closest("[data-signposted]")).toBeNull();
  });

  it("asks the leakage estimate whenever an existing building states no test result, and shows a stated result", async () => {
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ IsExistingBuilding: true, AirPermeability_test_pressure: "Standard" });
    renderEpc(store, "AirPermeability_test_pressure");
    expect(await screen.findByLabelText("Open fireplaces")).toBeInTheDocument();
    expect(screen.getByLabelText("Test result")).toHaveValue("");
    act(() => store.getState().setComplianceSettings({ AirPermeability_test_pressure: undefined, AirPermeability_test_result: 4 }));
    expect(pressed("Air test")).toEqual([]);
    expect(screen.getByLabelText("Test result")).toHaveValue("4");
    expect(screen.queryByLabelText("Open fireplaces")).not.toBeInTheDocument();
  });

  it("takes each appliance from the drawing while unset, and asks when nothing is drawn", async () => {
    const user = userEvent.setup();
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ IsExistingBuilding: true });
    store.setState({
      elementsById: { a: { id: "a", name: "Dishwasher", type: "Appliance", appliancekey: "Dishwasher" },
        b: { id: "b", name: "Dishwasher 2", type: "Appliance", appliancekey: "Dishwasher" } } as never,
      elementIds: ["a", "b"],
    });
    renderEpc(store, "Appliances_has_dishwasher");
    const dishwasher = await screen.findByRole("group", { name: "Dishwasher" });
    expect(pressed("Dishwasher")).toEqual(["Yes"]);
    expect(within(dishwasher.parentElement!).getByText("from the drawing").closest(".field-label-row")).not.toBeNull();
    expect(issues(/dishwasher is not set/i)).toEqual([]);
    // Nothing drawn: no placeholder, and the row is required.
    expect(pressed("Clothes dryer")).toEqual([]);
    expect(issues(/clothes dryer is not set/i)).toHaveLength(1);
    // HEM:EPC refuses No while the plan has the appliance: No is disabled with the reason.
    const no = within(dishwasher).getByRole("button", { name: "No" });
    expect(no).toHaveAttribute("aria-disabled", "true");
    expect(no).toHaveAccessibleDescription("Remove this appliance from the plan to answer No.");
    // A saved No stays in view, and the drawing's answer is one click away.
    act(() => store.getState().setComplianceSettings({ Appliances_has_dishwasher: false }));
    expect(pressed("Dishwasher")).toEqual(["No"]);
    await user.click(screen.getByRole("button", { name: /Dishwasher: use the drawing, Yes/ }));
    expect(store.getState().complianceSettings.Appliances_has_dishwasher).toBeUndefined();
  });

  it("asks no storey count on an existing building, and shows the built form the party walls give", async () => {
    const store = createGeometryStore();
    // A stated count from an older file: the existing-building conversion never reads it.
    store.getState().setComplianceSettings({ IsExistingBuilding: true, storeys_in_dwelling: 3 });
    store.getState().setTargetValidation({ hemVersion: "x", items: [], builtForm: "semi_detached" });
    renderEpc(store, "General_build_type");
    await screen.findByLabelText("Built form");
    expect(screen.queryByText("Storeys in dwelling")).not.toBeInTheDocument();
    // The built form the party walls give is the placeholder; its source is the tag in the label row, once.
    expect((screen.getByLabelText("Built form") as HTMLSelectElement).selectedOptions[0]).toHaveTextContent("Semi detached");
    expect(screen.getByText("from the party walls").closest(".field-label-row")).not.toBeNull();
    expect(screen.queryByText(/From the party walls/)).not.toBeInTheDocument();
    // Before the model converts the built form is not known.
    act(() => store.getState().setTargetValidation({ hemVersion: "x", items: [] }));
    expect((screen.getByLabelText("Built form") as HTMLSelectElement).selectedOptions[0]).toHaveTextContent("—");
    expect(screen.getByText("from the party walls")).toBeInTheDocument();
  });

  // The fault as found: a flat on storey 3 drawn on F1 offered "Use the floors drawn: 1", and gave a "Ground floor area".
  it.each([
    // The storey typed, the storey drawn on, the floor under it; the chip offered, the area's label.
    { storey: 3, z: 0, type: "BuildingElementAdjacentConditionedSpace", offers: null, label: "Lowest floor area" },
    { storey: 2, z: 0, type: "BuildingElementOpaque", offers: null, label: "Lowest floor area" },
    // Drawn on a storey of its own: the drawing says which.
    { storey: 2, z: 2, type: "BuildingElementAdjacentConditionedSpace", offers: "3", label: "Lowest floor area" },
    // A floor on the ground is evidence of storey 1.
    { storey: 3, z: 0, type: "BuildingElementGround", offers: "1", label: "Ground floor area" },
    { storey: 1, z: 0, type: "BuildingElementAdjacentConditionedSpace", offers: null, label: "Ground floor area" },
  ])("a flat on storey $storey drawn on canvas floor $z over a $type", async ({ storey, z, type, offers, label }) => {
    const store = createGeometryStore();
    const plan = [[0, 0], [8, 0], [8, 6], [0, 6]].map(([x, y]) => ({ x, y, z }));
    store.setState({ elementIds: ["f"], elementsById: { f: { id: "f", name: "Floor", type, zoneId: "z", pitch: 180, coordinates: plan, extra_json: { _vulcan_ui_party_element: true } } } } as never);
    store.getState().setComplianceSettings({ IsExistingBuilding: true, build_type: "flat", storey_of_dwelling: storey });
    renderEpc(store, "General_build_type");
    expect(await screen.findByRole("textbox", { name: /^Storey of dwelling/ })).toHaveValue(String(storey));
    act(() => store.getState().setTargetValidation({ hemVersion: "x", items: [], drawnSize: { building_length: 8, building_width: 6, ground_floor_area: 48 } }));
    expect(screen.queryAllByRole("button", { name: /^Storey of dwelling: use the floors drawn/ }).map((chip) => chip.textContent)).toEqual(offers ? [expect.stringContaining(`Use the floors drawn: ${offers}`)] : []);
    expect(screen.getByLabelText(label)).toHaveTextContent("48m²");
    expect(screen.queryByLabelText(label === "Lowest floor area" ? "Ground floor area" : "Lowest floor area")).not.toBeInTheDocument();
  });

  it("shows the size the conversion measures on the drawing, with its source, once the model converts", async () => {
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ IsExistingBuilding: true });
    renderEpc(store, "General_build_type");
    await screen.findByLabelText("Built form");
    expect(screen.queryByText("Ground floor area")).not.toBeInTheDocument();
    act(() => store.getState().setTargetValidation({ hemVersion: "x", items: [], drawnSize: {
      building_length: 8.244, building_width: 6, ground_floor_area: 48.5, General: { storeys_in_dwelling: 2 } } }));
    for (const [label, value] of [["Length × width", "8.24 m × 6 m"], ["Ground floor area", "48.5m²"], ["Storeys", "2"]] as const) {
      expect(screen.getByLabelText(label)).toHaveTextContent(value);
      expect(within(screen.getByText(label).closest(".field-label-row") as HTMLElement).getByText("from the drawing")).toBeInTheDocument();
    }
    // A new build that states its storeys shows them in their own field only.
    act(() => store.getState().setTargetValidation({ hemVersion: "x", items: [], drawnSize: { building_length: 8, building_width: 6, ground_floor_area: 48 } }));
    expect(screen.queryByText("Storeys")).not.toBeInTheDocument();
  });

  it("shows room counts from the space labels as placeholders, with the source only when there are labels", async () => {
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ IsExistingBuilding: true });
    // The HEM:EPC target's schema mode is EPC, so the HEM:FHS input rules are off.
    renderEpc(store, "NumberOfBedrooms", { fhsInputRules: false });
    await screen.findByRole("heading", { name: "Rooms and services" });
    expect(screen.queryByText(/from the space labels/)).not.toBeInTheDocument();
    // Nothing to derive yet: each count reads "—".
    expect(screen.getByLabelText("Bedrooms")).toHaveAttribute("placeholder", "—");
  });
});

describe("GlobalSettingsModal build type source", () => {
  it("never offers a build type from the floors: the user states it", async () => {
    const store = createGeometryStore();
    store.setState({
      elementsById: { g: { id: "g", name: "Ground floor", type: "BuildingElementGround", zoneId: "z", area: 50,
        coordinates: [{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }, { x: 5, y: 10, z: 0 }, { x: 0, y: 10, z: 0 }] } } as never,
      elementIds: ["g"],
    });
    store.getState().setComplianceSettings({ unreadMetadataRows: { General_build_type: "semi_detached_end_terrace" } } as never);
    render(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={createResources()}>
        <GeometryStoreProvider store={store}>
          <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={createResources()} focusFieldKey="General_build_type" />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>
    );
    await screen.findByText("Build type");
    expect(screen.queryByRole("button", { name: /Build type: use the floors drawn/ })).not.toBeInTheDocument();
    act(() => store.getState().setComplianceSettings({ unreadMetadataRows: undefined, build_type: "flat" } as never));
    expect(screen.queryByRole("button", { name: /Build type: use the floors drawn/ })).not.toBeInTheDocument();
    expect(store.getState().complianceSettings.build_type).toBe("flat");
  });
});

describe("GlobalSettingsModal room counts", () => {
  it("shows the space-label counts as placeholders under one tag for the row, then one chip once they differ", async () => {
    const user = userEvent.setup();
    const store = createGeometryStore();
    store.getState().addZone({ name: "Main", floorArea: 16, height: 2.4, volume: 38.4, simplifiedThermalBridging: false } as never);
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addSpaceLabel({ zoneId, name: "Bedroom 1", room_type: "bedroom",
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 4, z: 0 }, { x: 0, y: 4, z: 0 }] } as never);
    render(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={createResources()}>
        <GeometryStoreProvider store={store}>
          <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={createResources()} focusFieldKey="NumberOfBedrooms" />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>
    );
    const bedrooms = await screen.findByLabelText(/^Number of bedrooms/i);
    expect(bedrooms).toHaveAttribute("placeholder", "1");
    expect(screen.getAllByText("from the space labels")).toHaveLength(1);
    await user.clear(bedrooms);
    await user.type(bedrooms, "3");
    expect(store.getState().complianceSettings.NumberOfBedrooms).toBe(3);
    await user.click(screen.getByRole("button", { name: "Room counts: use the space labels for every count" }));
    expect(store.getState().complianceSettings.NumberOfBedrooms).toBe(1);
  });
});

describe("GlobalSettingsModal existing building storeys", () => {
  it("keeps the count editable on a target that reads it, whatever the existing-building flag", async () => {
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ IsExistingBuilding: true, storeys_in_dwelling: 3 });
    render(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={createResources()}>
        <GeometryStoreProvider store={store}>
          <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={createResources()} focusFieldKey="General_storeys_in_dwelling" />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>
    );
    expect(await screen.findByDisplayValue("3")).toBeInTheDocument();
  });
});

describe("GlobalSettingsModal storeys in building", () => {
  const flat = { build_type: "flat", storeys_in_dwelling: 3, storey_of_dwelling: 2, storeys_in_building: 2 };
  const storeyRules = { storeyBuildTypes: ["flat", "maisonette"] };

  it.each([["an existing building", true], ["a new build", false]])("is not asked of HEM:EPC for %s, which keeps its storey of dwelling and raises no storeys-in-building issue", async (_name, existing) => {
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ IsExistingBuilding: existing, ...flat });
    renderEpc(store, "General_storey_of_dwelling", storeyRules);
    expect(await screen.findByLabelText(/^Storey of dwelling/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Storeys in building/)).not.toBeInTheDocument();
    expect(issues(/Storeys in building/)).toEqual([]);
    // The value stays in the model.
    expect(store.getState().complianceSettings.storeys_in_building).toBe(2);
  });

  it("is still asked, and checked against the storeys in the dwelling, where the target reads it", async () => {
    const store = createGeometryStore();
    store.getState().setComplianceSettings(flat);
    render(
      <GeometryEditorServicePortsProvider
        schemaPort={{ ...canonicalGeometrySchemaPort, getRootSchema: () => ({ properties: { General: generalFlat({ storeys_in_building: { type: "integer" } }) } }) }}
        workspaceResourcePort={createResources()}
      >
        <GeometryStoreProvider store={store}>
          <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={createResources()} focusFieldKey="General_storeys_in_building"
            onIndicatorChange={(indicator) => { epcIssues = indicator?.issues ?? []; }} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>
    );
    expect(await screen.findByLabelText(/^Storeys in building/)).toBeInTheDocument();
    await waitFor(() => expect(issues(/Storeys in building should be greater/)).toHaveLength(1));
  });
});

describe("GlobalSettingsModal ventilation zone height", () => {
  const renderWith = (derivedMetadataRows: readonly string[], ventilationZoneHeight?: number) => {
    const store = createGeometryStore();
    if (ventilationZoneHeight !== undefined) store.getState().setTargetValidation({ hemVersion: "x", items: [], ventilationZoneHeight });
    render(
      <GeometryEditorServicePortsProvider
        schemaPort={{ ...canonicalGeometrySchemaPort, targetRules: () => ({ derivedMetadataRows }) }}
        workspaceResourcePort={createResources()}
      >
        <GeometryStoreProvider store={store}>
          <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={createResources()} focusFieldKey="AirPermeability_ventilation_zone_height" />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>
    );
    return store;
  };

  it("shows the converter's height where the target derives it, and no sum of floor heights", async () => {
    renderWith(["AirPermeability_ventilation_zone_height"], 5.35);
    const field = await screen.findByLabelText(/^Ventilation zone height/);
    expect(field).toHaveDisplayValue("5.35");
    // The source is the tag in the label row, once: no helper sentence repeats it.
    expect(screen.getAllByText("from the drawing").some((tag) => tag.closest(".field-label-row"))).toBe(true);
    expect(screen.queryByText(/sum of floor heights|From the drawing/)).not.toBeInTheDocument();
  });

  it("names the source before the model converts, with — for the height", async () => {
    renderWith(["AirPermeability_ventilation_zone_height"]);
    const field = await screen.findByLabelText(/^Ventilation zone height/);
    expect(field).toHaveDisplayValue("");
    expect(field).toHaveAttribute("placeholder", "—");
    expect(screen.getAllByText("from the drawing").length).toBeGreaterThan(0);
    expect(screen.queryByText(/once the model converts/)).not.toBeInTheDocument();
  });

  it("offers the drawn height back as a chip once a typed height differs", async () => {
    const user = userEvent.setup();
    const store = renderWith(["AirPermeability_ventilation_zone_height"], 5.35);
    const field = await screen.findByLabelText(/^Ventilation zone height/);
    await user.clear(field);
    await user.type(field, "6");
    expect(store.getState().complianceSettings.AirPermeability_ventilation_zone_height).toBe(6);
    expect(screen.queryByText(/\(auto\)|\(set by you\)/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Ventilation zone height: use the drawing, 5.35 m" }));
    expect(store.getState().complianceSettings.AirPermeability_ventilation_zone_height).toBeUndefined();
  });

  it("shows the converter's height in an EPC model's Site group, and saves only a typed height", async () => {
    const user = userEvent.setup();
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ IsExistingBuilding: true });
    store.getState().setTargetValidation({ hemVersion: "x", items: [], ventilationZoneHeight: 5.35 });
    renderEpc(store, "AirPermeability_ventilation_zone_height", { derivedMetadataRows: ["General_build_type", "Ventilation_shield_class", "AirPermeability_ventilation_zone_height"] });
    const field = await screen.findByRole("textbox", { name: /^Ventilation zone height/ });
    expect(field).toHaveDisplayValue("5.35");
    expect(store.getState().complianceSettings.AirPermeability_ventilation_zone_height).toBeUndefined();
    await user.clear(field);
    await user.type(field, "6");
    expect(store.getState().complianceSettings.AirPermeability_ventilation_zone_height).toBe(6);
    // The next check reports no converter height for a stated row: the typed value stands alone.
    act(() => store.getState().setTargetValidation({ hemVersion: "x", items: [] }));
    expect(field).toHaveDisplayValue("6");
    expect(screen.queryByText("From the drawing, once the model converts")).not.toBeInTheDocument();
  });

  it("shows the base height that an existing building over a basement is sent, not its basement floor's", async () => {
    const user = userEvent.setup();
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ IsExistingBuilding: true, build_type: "house" });
    store.getState().addElement({
      name: "Basement floor", type: "BuildingElementGround", zoneId: "zone", area: 60, floor_type: "Heated_basement", depth_basement_floor: 1.2,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 10, y: 6, z: 0 }, { x: 0, y: 6, z: 0 }],
    } as never);
    renderEpc(store, "Ventilation_ventilation_zone_base_height");
    const field = await screen.findByRole("textbox", { name: /^Ventilation zone base height/ });
    act(() => store.getState().setTargetValidation({ hemVersion: "x", items: [], systemDefaults: { weatherCurves: [],
      derived: [{ path: "/InfiltrationVentilation", field: "ventilation_zone_base_height", value: 0 }] } }));
    expect(field).toHaveAttribute("placeholder", "0");
    await user.type(field, "0.5");
    expect(store.getState().complianceSettings.Ventilation_ventilation_zone_base_height).toBe(0.5);
    await user.click(screen.getByRole("button", { name: "Ventilation zone base height: use the drawing" }));
    expect(store.getState().complianceSettings.Ventilation_ventilation_zone_base_height).toBeUndefined();
    // A height typed below the ground is not sent, so it is not kept.
    await user.type(field, "-1");
    await user.tab();
    expect(field).toHaveDisplayValue("");
    expect(store.getState().complianceSettings.Ventilation_ventilation_zone_base_height).toBeUndefined();
    // One that a file holds is not sent either: the field shows the one that is.
    act(() => store.getState().setComplianceSettings({ Ventilation_ventilation_zone_base_height: -1 }));
    expect(field).toHaveDisplayValue("");
    expect(field).toHaveAttribute("placeholder", "0");
    expect(screen.queryByRole("button", { name: "Ventilation zone base height: use the drawing" })).not.toBeInTheDocument();
  });

  it("names the source of an EPC model's zone height before the model converts, with — for the value", async () => {
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ IsExistingBuilding: true });
    renderEpc(store, "AirPermeability_ventilation_zone_height", { derivedMetadataRows: ["General_build_type", "Ventilation_shield_class", "AirPermeability_ventilation_zone_height"] });
    const field = await screen.findByRole("textbox", { name: /^Ventilation zone height/ });
    expect(field).toHaveDisplayValue("");
    expect(field).toHaveAttribute("placeholder", "—");
    expect(screen.getAllByText("from the drawing").length).toBeGreaterThan(0);
    expect(screen.queryByText(/once the model converts/)).not.toBeInTheDocument();
  });
});

describe("GlobalSettingsModal border postcode", () => {
  it.each([
    ["CH4 1AA", true],
    ["MK40 1AA", false],
  ])("asks the nation for %s on an existing building: %s", async (postcode, asked) => {
    const store = createGeometryStore();
    store.getState().setPropertyPostcode(postcode);
    store.getState().setComplianceSettings({ IsExistingBuilding: true });
    renderEpc(store, "Postcode");
    await screen.findByLabelText("Postcode");
    expect(screen.queryByLabelText("Nation") !== null).toBe(asked);
    if (!asked) {
      expect(screen.getByText("England")).toBeInTheDocument();
      return;
    }
    expect(screen.getByLabelText("Nation")).toHaveValue("");
    await userEvent.selectOptions(screen.getByLabelText("Nation"), "Wales");
    expect(store.getState().complianceSettings.hemieSettings).toEqual({ HEMIE_nation: "Wales" });
  });

  it("asks the postcode, and the nation of a border area, on a HEM:EPC new build when the host needs them", async () => {
    const store = createGeometryStore();
    store.getState().setPropertyPostcode("CH4 1AA");
    store.getState().setComplianceSettings({ IsExistingBuilding: false });
    renderEpc(store, "HEMIE_nation", {}, true);
    expect(await screen.findByLabelText("Postcode")).toHaveValue("CH4 1AA");
    await waitFor(() => expect(screen.getByLabelText("Nation")).toHaveFocus());
  });

  it("asks the nation under the postcode on an FHS model too, and a link to it lands there", async () => {
    // Part O reads the nation on any target.
    const store = createGeometryStore();
    store.getState().setPropertyPostcode("CH4 1AA");
    render(
      <GeometryStoreProvider store={store}>
        <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={createResources()} focusFieldKey="HEMIE_nation" />
      </GeometryStoreProvider>
    );
    await screen.findByLabelText("Property postcode");
    await waitFor(() => expect(screen.getByLabelText("Nation")).toHaveFocus());
  });
});

describe("GlobalSettingsModal", () => {
  it("uses one public modal for fabric and every core global-values section", async () => {
    const user = userEvent.setup();
    const store = createGeometryStore();
    const resources = createResources();

    render(
      <GeometryStoreProvider store={store}>
        <GlobalSettingsModal runBlockerItems={[]}
          isOpen
          onClose={vi.fn()}
          workspaceResourcePort={resources}
        />
      </GeometryStoreProvider>
    );

    expect(screen.getByText("Global Settings")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Fabric" })).toHaveAttribute("aria-selected", "true");
    await screen.findAllByText("Standard template");
    expect(screen.queryByTitle("Edit")).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /Global values/i }));
    expect(screen.getByText("Dwelling details")).toBeInTheDocument();
    expect(screen.getByText("Air tightness")).toBeInTheDocument();
    expect(screen.getByText("Ventilation environment")).toBeInTheDocument();
    expect(screen.getByText("Thermal bridging")).toBeInTheDocument();

    const dwellingDetails = screen.getByText("Dwelling details");
    await user.click(dwellingDetails);
    expect(screen.getByLabelText("Property postcode")).toBeInTheDocument();
    await user.click(dwellingDetails);
    expect(screen.queryByLabelText("Property postcode")).not.toBeInTheDocument();

    const airTightness = screen.getByText("Air tightness");
    await user.click(airTightness);
    expect(screen.getByLabelText("Test pressure")).toBeInTheDocument();
    await user.click(airTightness);
    expect(screen.queryByLabelText("Test pressure")).not.toBeInTheDocument();

    const ventilation = screen.getByText("Ventilation environment");
    await user.click(ventilation);
    expect(screen.getByLabelText("Shield class")).toBeInTheDocument();
    await user.click(ventilation);
    expect(screen.queryByLabelText("Shield class")).not.toBeInTheDocument();

    await user.click(dwellingDetails);
    const postcode = screen.getByLabelText("Property postcode");
    await user.type(postcode, "mk40 1aa");
    expect(store.getState().propertyPostcode).toBe("MK40 1AA");
  });

  it("offers no fallback thermal-bridging heat loss, which no target applies", async () => {
    const user = userEvent.setup();
    render(
      <GeometryStoreProvider store={createGeometryStore()}>
        <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={createResources()} focusFieldKey="HeatingControlType" />
      </GeometryStoreProvider>
    );

    await user.click(screen.getByRole("tab", { name: /Global values/i }));
    await user.click(screen.getByText("Thermal bridging"));
    expect(screen.queryByText(/Fallback heat loss/)).not.toBeInTheDocument();
  });

  it("saves the table as a fabric preset through the injected workspace, fabric only", async () => {
    const user = userEvent.setup();
    const store = createGeometryStore();
    const writeText = vi.fn(async () => undefined);
    const resources = createResources({ exists: vi.fn(async () => false), writeText });

    render(
      <GeometryStoreProvider store={store}>
        <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={resources} />
        <PageDialogs />
      </GeometryStoreProvider>
    );

    await screen.findAllByText("Standard template");
    await user.click(screen.getByRole("button", { name: "Save fabric preset…" }));
    const field = within(await screen.findByRole("dialog", { name: "Save fabric preset" })).getByRole("textbox", { name: "Name" });
    await user.clear(field);
    await user.type(field, "Our spec{Enter}");
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const [path, text] = writeText.mock.calls[0] as unknown as [string, string];
    expect(path).toBe("input/fabric_presets/our_spec.json");
    expect(JSON.parse(text)).toMatchObject({ name: "Our spec", family: "fhs" });
    // The model's defaults file stays as it was.
    expect(store.getState().defaultsPath).toBe("input/defaults/defaults_template.json");
    expect(store.getState().fabricPreset?.name).toBe("Our spec");
  });

  it("opens at a focused field: its tab and section open and its control takes focus", async () => {
    const store = createGeometryStore();
    const { rerender } = render(
      <GeometryStoreProvider store={store}>
        <GlobalSettingsModal isOpen runBlockerItems={[]} focusFieldKey="Ventilation_shield_class" onClose={vi.fn()} workspaceResourcePort={createResources()} />
      </GeometryStoreProvider>
    );
    await waitFor(() => expect(screen.getByLabelText("Shield class")).toHaveFocus());
    expect(screen.queryByLabelText("Property postcode")).not.toBeInTheDocument();

    rerender(
      <GeometryStoreProvider store={store}>
        <GlobalSettingsModal isOpen runBlockerItems={[]} focusFieldKey="Postcode" onClose={vi.fn()} workspaceResourcePort={createResources()} />
      </GeometryStoreProvider>
    );
    await waitFor(() => expect(screen.getByLabelText("Property postcode")).toHaveFocus());
  });

  it("focuses the field again when its tab and section are already open", async () => {
    const store = createGeometryStore();
    const resources = createResources();
    const modal = (focusFieldKey?: string) => (
      <GeometryStoreProvider store={store}>
        <GlobalSettingsModal isOpen runBlockerItems={[]} focusFieldKey={focusFieldKey} onClose={vi.fn()} workspaceResourcePort={resources} />
      </GeometryStoreProvider>
    );
    const { rerender } = render(modal("Ventilation_shield_class"));
    await waitFor(() => expect(screen.getByLabelText("Shield class")).toHaveFocus());
    screen.getByLabelText("Shield class").blur();
    rerender(modal());
    rerender(modal("Ventilation_shield_class"));
    await waitFor(() => expect(screen.getByLabelText("Shield class")).toHaveFocus());
  });

  it("is a labelled modal dialog that Escape closes", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <GeometryStoreProvider store={createGeometryStore()}>
        <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={onClose} workspaceResourcePort={createResources()} />
      </GeometryStoreProvider>
    );

    const dialog = screen.getByRole("dialog", { name: "Global Settings" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("names a content-hash defaults file as this model's defaults, in the defaults list of a host that pins no target", async () => {
    const hash = "0123456789abcdef".repeat(4);
    const hashPath = `input/defaults/${hash}.json`;
    const writeText = vi.fn(async () => undefined);
    const resources = createResources({
      exists: vi.fn(async (path) => !path.endsWith("/copy.json")),
      writeText,
      list: vi.fn(async (path) =>
        path === "input/defaults"
          ? [
              { name: `${hash}.json`, kind: "file" as const },
              { name: "defaults_template.json", kind: "file" as const },
            ]
          : []
      ),
    });
    const store = createGeometryStore();
    store.getState().setDefaultsPath(hashPath);

    render(
      <GeometryStoreProvider store={store}>
        <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={resources} />
      </GeometryStoreProvider>
    );

    const labels = await screen.findAllByText(/This model's defaults/);
    for (const label of labels) expect(label).toHaveTextContent(/^This model's defaults$/);
    // Not on show: the file's path is only its name button's hint.
    expect(screen.queryByText(new RegExp(hash.slice(0, 8)), { ignore: "script, style, .tooltip-sr-only" })).not.toBeInTheDocument();
    expect(await screen.findByText("Standard template")).toBeInTheDocument();

    expect(screen.getByText("Defaults file")).toBeInTheDocument();
  });

  it("keeps global values usable when the Community host has no implicit defaults file", async () => {
    const user = userEvent.setup();
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const onIndicatorChange = vi.fn();
    const resources = createResources({
      exists: vi.fn(async () => false),
      list: vi.fn(async () => []),
    });

    render(
      <GeometryStoreProvider store={store}>
        <GlobalSettingsModal runBlockerItems={[]}
          isOpen
          onClose={vi.fn()}
          workspaceResourcePort={resources}
          onIndicatorChange={onIndicatorChange}
        />
      </GeometryStoreProvider>
    );

    await waitFor(() => {
      const indicator =
        onIndicatorChange.mock.calls[onIndicatorChange.mock.calls.length - 1]?.[0];
      expect(indicator?.variant).toBe("error");
      expect(indicator?.issues[0]).toBe("No defaults file is selected.");
    });
    expect(
      screen.getByText("No JSON files found under input/defaults/")
    ).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /Global values/i }));
    expect(screen.getByText("Dwelling details")).toBeInTheDocument();
  });

  it("combines defaults errors with required global-value issues in the filename indicator", () => withFhsSchema(async () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const onIndicatorChange = vi.fn();
    const resources = createResources({
      exists: vi.fn(async () => false),
      list: vi.fn(async () => []),
    });

    render(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={resources}>
        <GeometryStoreProvider store={store}>
          <GlobalSettingsModal runBlockerItems={[]}
            isOpen
            onClose={vi.fn()}
            workspaceResourcePort={resources}
            onIndicatorChange={onIndicatorChange}
          />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>
    );

    await waitFor(() => {
      const indicator =
        onIndicatorChange.mock.calls[onIndicatorChange.mock.calls.length - 1]?.[0];
      expect(indicator?.variant).toBe("error");
      expect(indicator?.issues[0]).toBe("No defaults file is selected.");
      expect(indicator?.issues).toContain(
        "Global Settings: Number of hot-tapped rooms is not set. Enter a value in Global Settings."
      );
      // A list is chosen, not entered.
      expect(indicator?.issues).toEqual(expect.arrayContaining(["Build type", "Test pressure", "Heating control type"]
        .map((label) => `Global Settings: ${label} is not set. Choose a value in Global Settings.`)));
    });
  }));

  it("keeps disconnected workspace resources idle and gives host-neutral guidance", async () => {
    const user = userEvent.setup();
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const list = vi.fn(async () => []);
    const exists = vi.fn(async () => false);
    const resources = createResources({
      availability: "unavailable",
      list,
      exists,
    });

    render(
      <GeometryStoreProvider store={store}>
        <GlobalSettingsModal runBlockerItems={[]}
          isOpen
          onClose={vi.fn()}
          workspaceResourcePort={resources}
        />
      </GeometryStoreProvider>
    );

    expect(
      screen.getByText(/Use Files to choose or reconnect a workspace folder/i)
    ).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
    expect(exists).not.toHaveBeenCalled();

    await user.click(screen.getByRole("tab", { name: /Global values/i }));
    expect(screen.getByText("Dwelling details")).toBeInTheDocument();
  });
});

describe("GlobalSettingsModal Fabric tab", () => {
  const EPC_FILE = '{"Zone":{},"IsExistingBuilding":false}';
  const PART_L = '{"Zone":{"zone 1":{}}}';
  const files: Record<string, string> = {
    "input/defaults/defaults_template.json": FHS_FILE,
    "input/defaults/defaults_template_epc.json": EPC_FILE,
    "input/defaults/defaults_partyL2021.json": PART_L,
    "input/defaults/overheating_engineered_empty.json": "{}",
    "input/defaults/our_spec.json": FHS_FILE,
  };
  const resources = () => createResources({
    readText: vi.fn(async (path: string) => files[path] ?? FHS_FILE),
    list: vi.fn(async (path) => (path === "input/defaults"
      ? Object.keys(files).map((file) => ({ name: file.split("/").pop()!, kind: "file" as const }))
      : [])),
  });
  // A host that pins each target to its own defaults, as the Vulcan app does.
  const pinnedStore = () => {
    const store = createGeometryStore({
      defaultsPathForTarget: (id) => (id === "epc" ? "input/defaults/defaults_template_epc.json" : "input/defaults/defaults_template.json"),
    });
    store.getState().setTargetBundleId("fhs");
    return store;
  };
  const view = (store: ReturnType<typeof createGeometryStore>, rules: Record<string, unknown>, props: Record<string, unknown> = {}) => {
    const port = { ...canonicalGeometrySchemaPort, targetRules: () => rules };
    const ui = (nextRules = rules) => (
      <GeometryEditorServicePortsProvider schemaPort={{ ...port, targetRules: () => nextRules }} workspaceResourcePort={createResources()}>
        <GeometryStoreProvider store={store}>
          <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={resources()} fabricSection={<div>Bands table</div>} {...props} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>
    );
    const result = render(ui());
    return { ...result, rerenderWith: (nextRules: Record<string, unknown>) => result.rerender(ui(nextRules)) };
  };

  it("offers fabric presets on a pinned target, never a defaults file of its own", async () => {
    const user = userEvent.setup();
    const store = pinnedStore();
    view(store, {});
    await user.click(await screen.findByRole("button", { name: "Add from library…" }));
    const sources = screen.getByRole("menu", { name: "Add from library…" });
    expect(within(sources).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["AD L 2026 limiting values", "HEM case study", "Standard template"]);
    expect(screen.queryByText("Defaults file")).not.toBeInTheDocument();
    expect(screen.queryByText(/does not run/)).not.toBeInTheDocument();
    await user.click(within(sources).getByRole("menuitem", { name: "AD L 2026 limiting values" }));
    expect(store.getState().fabricPreset?.name).toBe("AD L 2026 limiting values");
    expect(store.getState().defaultsPath).toBe("input/defaults/defaults_template.json");
  });

  it("lists the presets of the family the converter gives the target's model profile", async () => {
    const user = userEvent.setup();
    const store = pinnedStore();
    view(store, { modelProfile: "epc" });
    await user.click(await screen.findByRole("button", { name: "Add from library…" }));
    expect(screen.getByRole("menuitem", { name: /FHS notional/ })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /AD L 2026 limiting values/ })).not.toBeInTheDocument();
  });

  it("names a model's file for another target plainly, with the way back to the target's own", async () => {
    const user = userEvent.setup();
    const store = pinnedStore();
    store.getState().setDefaultsPath("input/defaults/defaults_template_epc.json");
    view(store, {});
    expect(await screen.findByRole("alert")).toHaveTextContent('The defaults file "EPC template" is for another target, so the model does not run.');
    await user.click(screen.getByRole("button", { name: "Use the Standard template" }));
    expect(store.getState().defaultsPath).toBe("input/defaults/defaults_template.json");
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("shows an existing building's bands in Fabric, not Global values, with no file list", async () => {
    const user = userEvent.setup();
    const store = pinnedStore();
    store.getState().setTargetBundleId("epc");
    view(store, { constructionBands: true, requiredMetadataRows: ["IsExistingBuilding"] });
    expect(screen.getByText("Bands table")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add from library…" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: /Global values/i }));
    expect(screen.queryByText("Bands table")).not.toBeInTheDocument();
  });

  it.each([
    ["a file for another target", "input/defaults/defaults_template.json", 'The defaults file "Standard template" is for another target'],
    ["a missing file", "input/defaults/gone.json", 'The defaults file "Gone" is missing.'],
  ])("offers the EPC template to an existing building with %s", async (_name, path, message) => {
    const user = userEvent.setup();
    const store = pinnedStore();
    store.getState().setTargetBundleId("epc");
    store.getState().setDefaultsPath(path);
    files["input/defaults/gone.json"] = undefined as never;
    const r = resources();
    r.exists = vi.fn(async (p: string) => p !== "input/defaults/gone.json");
    view(store, { constructionBands: true, requiredMetadataRows: ["IsExistingBuilding"] }, { workspaceResourcePort: r });
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    await user.click(screen.getByRole("button", { name: "Use the EPC template" }));
    expect(store.getState().defaultsPath).toBe("input/defaults/defaults_template_epc.json");
  });

  it("follows a target switch with the modal open: EPC new build lists EPC files, existing shows its bands", async () => {
    const user = userEvent.setup();
    const store = pinnedStore();
    const { rerenderWith } = view(store, {});
    expect((await screen.findAllByRole("button", { name: "Standard template" })).length).toBeGreaterThan(0);
    act(() => store.getState().setTargetBundleId("epc"));
    rerenderWith({ modelProfile: "epc", requiredMetadataRows: ["IsExistingBuilding"] });
    // Standard defaults follow the target; HEM:EPC new build has no built-in preset.
    expect((await screen.findAllByRole("button", { name: "EPC template" })).length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "Add from library…" }));
    expect(screen.queryByRole("menuitem", { name: /AD L 2026 limiting values/ })).not.toBeInTheDocument();
    rerenderWith({ modelProfile: "epc", constructionBands: true, requiredMetadataRows: ["IsExistingBuilding"] });
    expect(screen.getByText("Bands table")).toBeInTheDocument();
    rerenderWith({ modelProfile: "epc", requiredMetadataRows: ["IsExistingBuilding"] });
    expect(screen.queryByText("Bands table")).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "EPC template" }).length).toBeGreaterThan(0);
  });

  it.each(["HEMIE_age_band", "HEMIE_construction_external_wall", "DefaultAssemblyWall"])("opens the Fabric tab for %s", async (key) => {
    const store = pinnedStore();
    const modal = (focusFieldKey: string) => (
      <GeometryStoreProvider store={store}>
        <GlobalSettingsModal isOpen runBlockerItems={[]} focusFieldKey={focusFieldKey} onClose={vi.fn()} workspaceResourcePort={resources()} />
      </GeometryStoreProvider>
    );
    const { rerender } = render(modal("Ventilation_shield_class"));
    expect(screen.getByRole("tab", { name: /Global values/i })).toHaveAttribute("aria-selected", "true");
    rerender(modal(key));
    expect(screen.getByRole("tab", { name: "Fabric" })).toHaveAttribute("aria-selected", "true");
    expect(globalSettingsFieldSection(key)).toBe("fabric");
  });

});

describe("GlobalSettingsModal blocking settings", () => {
  const renderFhs = (settings: Record<string, unknown>, focusFieldKey?: string, preparationError?: string) => {
    let indicator: Parameters<NonNullable<React.ComponentProps<typeof GlobalSettingsModal>["onIndicatorChange"]>>[0] = null;
    const store = createGeometryStore();
    store.setState({ complianceSettings: { ...store.getState().complianceSettings, ...settings } });
    const tree = (focus?: string) => (
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={createResources()}>
        <GeometryStoreProvider store={store}>
          <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={createResources()} focusFieldKey={focus}
            preparationError={preparationError} onIndicatorChange={(next) => { indicator = next; }} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>
    );
    const view = render(tree(focusFieldKey));
    return { view, tree, indicator: () => indicator };
  };

  it.each([
    ["bedrooms below one", { NumberOfBedrooms: 0 }, "NumberOfBedrooms", /HEM:FHS sets the occupancy from one bedroom up/],
    ["storeys in dwelling below one", { storeys_in_dwelling: 0 }, "General_storeys_in_dwelling", /Storeys in dwelling must be at least 1/],
    ["storeys in building below those in the dwelling", { build_type: "flat", storeys_in_dwelling: 3, storeys_in_building: 2 }, "General_storeys_in_building", /Storeys in building should be greater/],
  ])("marks %s on the dot, the tab, the section and the field, and the dot opens at the field", async (_name, settings, key, message) => {
    const user = userEvent.setup();
    const { view, tree, indicator } = renderFhs(settings, "General_storeys_in_dwelling");
    await screen.findByLabelText("Property postcode");
    // The dot: red, at the first blocking field.
    expect(indicator()?.variant).toBe("error");
    expect(indicator()?.issues.some((issue) => message.test(issue))).toBe(true);
    expect(indicator()?.focusKey).toBeDefined();
    // The tab, and one message at the field (not repeated in a strip).
    expect(screen.getByRole("tab", { name: /Global values/ }).querySelector(".validation-indicator")).not.toBeNull();
    expect(screen.getAllByText(message)).toHaveLength(1);
    expect(screen.getByText(message).closest(".standard-input-container")?.querySelector(`[data-field-key="${key}"]`)).not.toBeNull();
    // The section's count shows once it is collapsed.
    await user.click(screen.getByText("Dwelling details"));
    expect(screen.getAllByTitle(/blocking issue\(s\)/).length).toBeGreaterThan(0);
    // The dot opens Global Settings at that field, its control focused.
    const focusKey = indicator()!.focusKey!;
    view.unmount();
    render(tree(focusKey));
    await waitFor(() => expect(document.activeElement?.closest(".standard-input-container")?.querySelector(`[data-field-key="${focusKey}"]`)).not.toBeNull());
  });

  it("takes no bedroom on HEM:EPC, which sends it as one with its notice", async () => {
    const store = createGeometryStore();
    store.setState({ complianceSettings: { ...store.getState().complianceSettings, NumberOfBedrooms: 0 } });
    // The HEM:EPC target's schema mode is EPC, so the HEM:FHS input rules are off.
    renderEpc(store, "NumberOfBedrooms", { fhsInputRules: false });
    await waitFor(() => expect(document.querySelector('[data-field-key="NumberOfBedrooms"]')).not.toBeNull());
    expect(issues(/Altitude/).length).toBeGreaterThan(0);
    expect(issues(/bedroom/)).toEqual([]);
  });

  it("marks a required HEM:EPC setting at its field, on its group and on the dot", async () => {
    const store = createGeometryStore();
    renderEpc(store, "Ventilation_altitude");
    // At the field its label is beside it: "Required", not the label again.
    await waitFor(() => expect(document.querySelector('[data-field-key="Ventilation_altitude"]')?.closest(".standard-input-container")?.textContent).toContain("Required"));
    expect(screen.queryAllByText(/Altitude \(m\) is not set/)).toHaveLength(0);
    // The Dwelling group counts its blocking settings, the Site group its own.
    expect(screen.getAllByTitle(/blocking issue\(s\)/).length).toBeGreaterThanOrEqual(2);
    expect(issues(/Altitude \(m\) is not set/)).toHaveLength(1);
  });

  it("shows a failed preparation once, above the tabs, and on the dot", async () => {
    const { indicator } = renderFhs({}, undefined, "Vulcan cannot read the defaults file. Try again.");
    expect(await screen.findAllByText(/Vulcan cannot read the defaults file/)).toHaveLength(1);
    expect(indicator()?.variant).toBe("error");
    expect(indicator()?.issues[0]).toMatch(/Vulcan cannot read the defaults file/);
  });

  it.each([
    ["an HEM:EPC form", true],
    ["a core form", false],
  ])("shows each blocking setting's message exactly once, at its field or in its section strip, on %s", (_name, epc) => withFhsSchema(async () => {
    const checked: string[] = [];
    for (const key of Object.keys(METADATA_INPUT_LABELS)) {
      let view: ReturnType<typeof render>;
      let reported: string[] = [];
      if (epc) {
        view = renderEpc(createGeometryStore(), key);
        reported = epcIssues;
      } else {
        const fhs = renderFhs({ NumberOfBedrooms: 0 }, key);
        view = fhs.view;
        reported = fhs.indicator()?.variant === "error" ? fhs.indicator()!.issues : [];
      }
      await waitFor(() => expect(document.querySelector("dialog")).not.toBeNull());
      const text = document.querySelector("dialog")!.textContent ?? "";
      for (const issue of reported.filter((issue) => issue.includes(METADATA_INPUT_LABELS[key]!))) {
        const words = issue.replace(/^Global Settings: /, "").replace(/ (Enter|Choose) (it|a value) in Global Settings\./, " $1 $2 below.");
        // A field that shows its own message reads "Required" beside its label.
        let field = document.querySelector(`dialog [data-field-key="${key}"]`)?.parentElement;
        for (let up = 0; field && up < 4 && !field.textContent?.includes("Required"); up += 1) field = field.parentElement;
        if (!text.includes(words) && / is not set\./.test(words) && field?.textContent?.includes("Required")) {
          checked.push(key);
          continue;
        }
        // The focused field's section is open, so its message is on screen once.
        if (text.includes(words)) {
          expect(text.split(words).length - 1, `${key}: ${words}`).toBe(1);
          checked.push(key);
        }
      }
      view.unmount();
    }
    // Most keys are reachable: a message that never shows would be a silent loss.
    expect(checked.length).toBeGreaterThan(10);
  }));

  it("opens Global Settings at the first blocking field when the File bar's dot is clicked", async () => {
    const user = userEvent.setup();
    const store = createGeometryStore();
    store.setState({ complianceSettings: { ...store.getState().complianceSettings, NumberOfBedrooms: 0 } });
    let first: string | undefined;
    function Host() {
      const [indicator, setIndicator] = React.useState<GlobalSettingsIndicator | null>(null);
      const [open, setOpen] = React.useState(false);
      const [focus, setFocus] = React.useState<string | undefined>();
      return (
        <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={createResources()}>
          <GeometryStoreProvider store={store}>
            <GlobalSettingsFilenameAction context={{ onOpenDefaults: () => { first = blockingFocusKey(indicator); setFocus(first); setOpen(true); }, globalSettingsIndicator: indicator } as never} />
            <GlobalSettingsModal runBlockerItems={[]} isOpen={open} onClose={() => setOpen(false)} workspaceResourcePort={createResources()} focusFieldKey={focus} onIndicatorChange={setIndicator} />
          </GeometryStoreProvider>
        </GeometryEditorServicePortsProvider>
      );
    }
    render(<Host />);
    await waitFor(() => expect(document.querySelector(".validation-indicator")).not.toBeNull());
    await user.click(screen.getByRole("button", { name: /Global Settings/ }));
    await waitFor(() => expect(document.activeElement?.closest(".standard-input-container")?.querySelector(`[data-field-key="${first}"]`)).not.toBeNull());
    expect(first).toBeDefined();
  });
});

describe("GlobalSettingsModal kept rows of the other form", () => {
  /** The keys of the model rows on screen: a Metadata input, a HEMIE row, the postcode or the envelope area. */
  const shownRows = () => new Set([...document.querySelectorAll("[data-field-key]")].map((node) => node.getAttribute("data-field-key")!)
    .filter((key) => key in REQUIRED_SETTINGS_LABELS || key.startsWith("HEMIE_") || key === "Postcode" || key === "AirPermeability_env_area"));
  const keptLine = () => document.querySelector<HTMLElement>("[data-kept-values]");
  const fhsTree = (store: ReturnType<typeof createGeometryStore>, focusFieldKey: string, root?: Readonly<Record<string, unknown>>) => (
    <GeometryEditorServicePortsProvider
      schemaPort={{ ...canonicalGeometrySchemaPort, ...(root ? { getRootSchema: () => root } : {}), targetRules: () => ({ targetLabel: "HEM:FHS 1.0.0a9" }) }}
      workspaceResourcePort={createResources()}>
      <GeometryStoreProvider store={store}>
        <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={createResources()} focusFieldKey={focusFieldKey} calculationTargetSection={<div>HEM model version</div>} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>
  );

  it("lists in each form's rows every model row the form shows", async () => {
    const epcShown = new Set<string>();
    for (const [existing, settings] of [[true, {}], [false, { HasElectricitySmartMeter: true, AirPermeability_test_pressure: "Standard", AirPermeability_test_result: 5 }]] as const) {
      const store = createGeometryStore();
      store.getState().setPropertyPostcode("CH4 1AA");
      store.getState().setComplianceSettings({ IsExistingBuilding: existing, build_type: "flat" as never, ...settings });
      const view = renderEpc(store, "IsExistingBuilding", { hemDatabaseProducts: true }, true);
      await screen.findByRole("group", { name: "The dwelling is" });
      fireEvent.click(screen.getByText("More"));
      for (const key of shownRows()) epcShown.add(key);
      view.unmount();
    }
    expect([...epcShown].filter((key) => !EPC_FORM_ROWS.includes(key))).toEqual([]);
    const fhsShown = new Set<string>();
    for (const focus of ["Postcode", "AirPermeability_test_result", "Ventilation_altitude"]) {
      const store = createGeometryStore();
      store.getState().setComplianceSettings({ build_type: "flat" as never });
      const view = render(fhsTree(store, focus, { properties: { NumberOfSanitaryAccommodations: { type: "integer" }, General: generalFlat({ storey_of_dwelling: { type: "integer" }, storeys_in_building: { type: "integer" } }) } }));
      await screen.findByText("HEM model version");
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      for (const key of shownRows()) fhsShown.add(key);
      view.unmount();
    }
    expect([...fhsShown].filter((key) => !FHS_FORM_ROWS.includes(key))).toEqual([]);
    // Each form shows its own rows: the lists differ where the forms do.
    for (const key of ["General_built_form", "Ventilation_noise_nuisance", "AirPermeability_test_result"]) expect(fhsShown.has(key)).toBe(true);
    for (const key of ["IsExistingBuilding", "HasElectricitySmartMeter", "Ventilation_cross_vent_possible"]) expect(epcShown.has(key)).toBe(true);
  });

  it("lists on HEM:EPC the FHS rows that hold the user's value it does not read, under the target, and clears them in one step", async () => {
    const store = createGeometryStore();
    // An 8.9 m by 4 m ground floor: the drawing gives the length and width, so the stored ones are not the user's.
    store.setState({ elementsById: { g: { id: "g", name: "Floor", type: "BuildingElementGround", zoneId: "z", floor_type: "Slab_no_edge_insulation",
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 8.9, y: 0, z: 0 }, { x: 8.9, y: 4, z: 0 }, { x: 0, y: 4, z: 0 }] } as never }, elementIds: ["g"] } as never);
    store.getState().setComplianceSettings({ IsExistingBuilding: true, built_form: 2, BuildingLength: 8.9, BuildingWidth: 4, GroundFloorArea: 40,
      PartO_active_cooling_required: false, KitchenExtractorHoodExternal: false, Ventilation_noise_nuisance: true, NumberOfBedrooms: 3 });
    renderEpc(store, "IsExistingBuilding", { targetLabel: "HEM:EPC 0.13.2", modelProfile: "epc" });
    await screen.findByRole("group", { name: "The dwelling is" });
    const line = keptLine()!;
    // HEM:EPC reads a stated noise nuisance (its default when unset), and shows the bedrooms itself. The typed ground
    // floor area is not the drawing's 35.6 m².
    expect(line).toHaveTextContent("Not used by HEM:EPC 0.13.2 (existing building): SAP built form Semi-detached, Part O active cooling required No, ground floor area 40 m², kitchen cooker hood extracts to outside No. The model keeps them for other HEM versions. Clear them");
    const order = (a: Node, b: Node) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING;
    expect(order(screen.getByRole("group", { name: "The dwelling is" }), line)).toBeTruthy();
    expect(order(line, screen.getByRole("heading", { name: "Property" }))).toBeTruthy();
    await userEvent.click(within(line).getByRole("button", { name: "Clear them" }));
    const settings = store.getState().complianceSettings;
    expect([settings.built_form, settings.GroundFloorArea, settings.PartO_active_cooling_required, settings.KitchenExtractorHoodExternal]).toEqual([undefined, undefined, undefined, undefined]);
    expect(settings).toMatchObject({ Ventilation_noise_nuisance: true, NumberOfBedrooms: 3, BuildingLength: 8.9, BuildingWidth: 4 });
    expect(keptLine()).toBeNull();
  });

  it("lists on an FHS target the HEM:EPC rows that hold a value, the existing-building air test rows too", async () => {
    const store = createGeometryStore();
    // A drawn dishwasher gives its row: that Yes is the drawing's.
    store.setState({ elementsById: { d: { id: "d", name: "Dishwasher", type: "Appliance", appliancekey: "Dishwasher" } as never }, elementIds: ["d"] } as never);
    store.getState().setComplianceSettings({ IsExistingBuilding: true, HasElectricitySmartMeter: true, ElectricitySmartMeterGUID: "0A1B2C3D4E5F6071",
      Appliances_has_dryer: false, Appliances_has_dishwasher: true, hemieSettings: { HEMIE_number_of_open_fireplaces: "1", HEMIE_age_band: "D" } });
    render(fhsTree(store, "Postcode"));
    // The age band is the Fabric tab's line.
    await screen.findByText("HEM model version");
    const line = keptLine()!;
    expect(line).toHaveTextContent("Not used by HEM:FHS 1.0.0a9: existing building Yes, smart electricity meter Yes, smart meter GUID 0A1B2C3D4E5F6071, clothes dryer No, open fireplaces 1. The model keeps them for other HEM versions. Clear them");
    await userEvent.click(within(line).getByRole("button", { name: "Clear them" }));
    expect(store.getState().complianceSettings).not.toHaveProperty("HasElectricitySmartMeter");
    expect(store.getState().complianceSettings.hemieSettings).toEqual({ HEMIE_age_band: "D" });
  });

  it("lists on an FHS target a row of its own form that the target's schema leaves out", async () => {
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ BuildingLength: 8.9, NumberOfBathrooms: 2 });
    // A schema with no building length and no bathroom count: the form does not show them.
    render(fhsTree(store, "Postcode", { properties: { General: generalFlat({}) } }));
    await screen.findByText("HEM model version");
    expect(keptLine()).toHaveTextContent("Not used by HEM:FHS 1.0.0a9: number of bathrooms 2, building length 8.9 m. The model keeps them for other HEM versions. Clear them");
  });
});

// F12 (b): the Fabric tab gave no sign that its first presets were why the walls blocked the run. The dot reads the
// Run blockers list's own items (`useRunBlockerListItems`), so it is red only when the run control is, File bar shown or not.
describe("GlobalSettingsModal Fabric tab dot", () => {
  const line = [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }];
  const walls = [1, 2].map((n) => ({ id: `w${n}`, name: `Wall ${n}`, type: "BuildingElementOpaque", zoneId: "z1", pitch: 90, width: 4, height: 2, area: 8, coordinates: line }));
  const noU = (name: string): BuildErrorItem => ({ source: "build", code: "E_REQUIRED_INPUT", path: `/Zone/Zone 1/BuildingElement/${name}/u_value`,
    message: "Supply the U-value or the thermal resistance.", alternatives: ["u_value", "thermal_resistance_construction"] });
  const documentHost = (started: boolean): GeometryDocumentHostPort => {
    const completed = async () => Object.freeze({ status: "completed" as const });
    const snapshot = Object.freeze({
      document: Object.freeze({ fileName: "Model.csv", text: "", derivedResources: Object.freeze([]), sourceFiles: Object.freeze([]),
        revision: 0, persistedRevision: started ? 0 : null, isDirty: false }),
      activeDocument: null, operation: null,
    });
    return Object.freeze({
      getSnapshot: () => snapshot, subscribe: () => () => undefined, updateFileName: vi.fn(), isDirty: () => false,
      save: vi.fn(completed), newDocument: vi.fn(completed), open: vi.fn(completed), delete: vi.fn(completed), duplicate: vi.fn(completed), dispose: vi.fn(),
    }) as unknown as GeometryDocumentHostPort;
  };
  // As the host renders it: the File bar is not mounted (zen mode, the File panel hidden).
  function Host({ host, reported }: { host: GeometryDocumentHostPort; reported: readonly BuildErrorItem[] }) {
    return <GlobalSettingsModal isOpen onClose={vi.fn()} workspaceResourcePort={createResources()} runBlockerItems={useRunBlockerListItems(host, reported)} />;
  }
  const open = ({ live = [], reported = [], started = true }: { live?: BuildErrorItem[]; reported?: BuildErrorItem[]; started?: boolean }) => {
    const store = createGeometryStore();
    store.setState({ zones: [{ id: "z1", name: "Zone 1" }], elementsById: Object.fromEntries(walls.map((wall) => [wall.id, wall])), elementIds: walls.map((wall) => wall.id),
      targetValidation: { hemVersion: "1.0.0a9", items: live } } as never);
    render(
      <GeometryStoreProvider store={store}>
        <Host host={documentHost(started)} reported={reported} />
      </GeometryStoreProvider>
    );
    return { store, dot: () => screen.getByRole("tab", { name: "Fabric" }).querySelector(".validation-indicator") };
  };

  it("marks the tab red when a value the walls lack comes from one of its presets, and clears when they are fixed", () => {
    const { store, dot } = open({ live: walls.map((wall) => noU(wall.name)) });
    expect(dot()).not.toBeNull();
    expect(dot()!.getAttribute("title") ?? dot()!.textContent).toMatch(/External walls: Give the preset 'Standard template' its U-value\. 2 external walls use it\./);
    act(() => store.setState({ targetValidation: { hemVersion: "1.0.0a9", items: [] } } as never));
    expect(dot()).toBeNull();
  });

  it("leaves the tab unmarked on a model not started, as the run control does", () => {
    expect(open({ live: walls.map((wall) => noU(wall.name)), started: false }).dot()).toBeNull();
  });

  it("marks the tab for a blocker the last save reported", () => {
    expect(open({ reported: [noU("Wall 1")], started: false }).dot()).not.toBeNull();
  });

  it("leaves the tab unmarked with no such blocker", () => {
    expect(open({}).dot()).toBeNull();
  });
});

// F15: the tabs shared one scroll, and a menu choice left focus on nothing, so Escape did not close the dialog.
describe("GlobalSettingsModal scroll and Escape", () => {
  it("opens each tab at its top", async () => {
    const user = userEvent.setup();
    render(
      <GeometryStoreProvider store={createGeometryStore()}>
        <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={createResources()} />
      </GeometryStoreProvider>
    );
    const body = document.querySelector(".modal-body") as HTMLElement;
    body.scrollTop = 400;
    await user.click(screen.getByRole("tab", { name: /Global values/i }));
    expect(body.scrollTop).toBe(0);
    body.scrollTop = 300;
    await user.click(screen.getByRole("tab", { name: "Fabric" }));
    expect(body.scrollTop).toBe(0);
  });

  it("leaves Escape on the page to a dialog open over it", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <GeometryStoreProvider store={createGeometryStore()}>
        <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={onClose} workspaceResourcePort={createResources()} />
      </GeometryStoreProvider>
    );
    // The Defaults editor opens over Global Settings, portalled after it.
    const over = document.createElement("div");
    over.setAttribute("aria-modal", "true");
    document.body.appendChild(over);
    try {
      (document.activeElement as HTMLElement | null)?.blur();
      await user.keyboard("{Escape}");
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      over.remove();
    }
  });

  // A control that goes while it has focus (a menu item, a row's Remove) leaves focus on the page, not in the dialog.
  it.each([
    ["a choice in a Fabric tab menu", async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(await screen.findByRole("button", { name: "Add from library…" }));
      await user.click(screen.getByRole("menuitem", { name: "AD L 2026 limiting values" }));
    }],
    ["removing a preset row", async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(await screen.findByRole("button", { name: "Timber wall" }));
      await user.click(screen.getByRole("button", { name: "Remove" }));
    }],
  ] as const)("closes on Escape after %s", async (_name, act) => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const store = createGeometryStore();
    store.setState({ fabricPreset: { version: 3, name: "Standard template", family: "fhs", values: {}, presets: [{ id: "p1", row: "wall", name: "Timber wall", values: { u_value: 0.2 } }] } } as never);
    render(
      <GeometryStoreProvider store={store}>
        <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={onClose} workspaceResourcePort={createResources()} />
      </GeometryStoreProvider>
    );
    await act(user);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(document.activeElement === document.body || document.activeElement === null).toBe(true);
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
  });
});

describe("GlobalSettingsModal electricity supply", () => {
  const PV = { id: "pv", name: "PV", type: "OnSiteGeneration", generation_type: "PhotovoltaicSystem", extra_json: { EnergySupply: "mains elec" } };
  const BATTERY = { id: "b", name: "Battery", type: "ElectricBattery", extra_json: { EnergySupply: "mains elec" } };
  const CYLINDER = { id: "c", name: "Cylinder", type: "System", subcategory: "HotWaterSource", extra_json: { HotWaterSource: { "hw cylinder": { type: "StorageTank",
    HeatSource: { immersion: { type: "ImmersionHeater", EnergySupply: "mains elec", pv_diverter: true } } } } } };
  const renderSupply = (elements: Array<Record<string, unknown>>, settings: Record<string, unknown> = {}, items: unknown[] = []) => {
    const store = createGeometryStore();
    store.setState({ elementsById: Object.fromEntries(elements.map((element) => [element.id, element])), elementIds: elements.map((element) => element.id as string),
      complianceSettings: { ...store.getState().complianceSettings, ...settings }, targetValidation: { hemVersion: "1.0.0a7", items } } as never);
    render(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={createResources()}>
        <GeometryStoreProvider store={store}>
          <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={createResources()} focusFieldKey="KitchenExtractorHoodExternal" />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    return store;
  };
  const exportRow = () => screen.queryByRole("group", { name: "Export to the grid" });
  const firstRow = () => screen.queryByRole("group", { name: "Surplus electricity goes first to" });

  it("shows nothing for a dwelling with no PV and no battery", async () => {
    renderSupply([]);
    await screen.findByLabelText("Property postcode");
    expect(exportRow()).not.toBeInTheDocument();
  });

  it("shows export to the grid as Yes by default with PV, and keeps a blank following the default", async () => {
    const store = renderSupply([PV]);
    await screen.findByLabelText("Property postcode");
    expect(screen.getByRole("heading", { name: "Electricity supply" })).toBeInTheDocument();
    expect(within(exportRow()!).getByRole("button", { name: "Yes" })).toHaveAttribute("aria-pressed", "true");
    expect(within(exportRow()!.parentElement!).getByText("default")).toBeInTheDocument();
    await userEvent.click(within(exportRow()!).getByRole("button", { name: "Yes" }));
    expect(store.getState().complianceSettings.ElectricitySupply_is_export_capable).toBeUndefined();
    await userEvent.click(within(exportRow()!).getByRole("button", { name: "No" }));
    expect(store.getState().complianceSettings.ElectricitySupply_is_export_capable).toBe(false);
    // The test schema (HEM:FHS 1.0.0a7) takes no export limit, and there is no battery and diverter: neither row shows.
    expect(screen.queryByRole("textbox", { name: "Export limit" })).not.toBeInTheDocument();
    expect(firstRow()).not.toBeInTheDocument();
  });

  it("shows the defaults file's export setting as the default", async () => {
    const store = createGeometryStore();
    store.setState({ elementsById: { pv: PV }, elementIds: ["pv"], defaultsJson: { EnergySupply: { "mains elec": { is_export_capable: false } } },
      defaultsLoading: false, targetValidation: { hemVersion: "1.0.0a7", items: [] } } as never);
    render(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={createResources()}>
        <GeometryStoreProvider store={store}>
          <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={createResources()} focusFieldKey="KitchenExtractorHoodExternal" />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    await screen.findByLabelText("Property postcode");
    expect(within(exportRow()!).getByRole("button", { name: "No" })).toHaveAttribute("aria-pressed", "true");
  });

  it("asks what takes surplus electricity first only with a battery and a PV diverter on mains electricity", async () => {
    const store = renderSupply([PV, BATTERY, CYLINDER]);
    await screen.findByLabelText("Property postcode");
    expect(within(firstRow()!).getByRole("button", { name: "Battery" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(within(firstRow()!).getByRole("button", { name: "PV diverter" }));
    expect(store.getState().complianceSettings.ElectricitySupply_priority).toBe("diverter");
  });

  it("shows a stated export limit the target refuses, with the run's message at the field", async () => {
    const message = "This HEM version takes no export limit. Clear Export limit, or set HEM model version to HEM:FHS 1.0.0a9.";
    renderSupply([PV], { ElectricitySupply_power_limit_export: 3.68 },
      [{ code: "E_ELECTRICITY_SUPPLY", path: "/Metadata/ElectricitySupply_power_limit_export", message, severity: "error" }]);
    await screen.findByLabelText("Property postcode");
    expect(screen.getByRole("textbox", { name: "Export limit" })).toHaveValue("3.68");
    expect(screen.getByText(message)).toBeInTheDocument();
  });
});

describe("GlobalSettingsModal field order", () => {
  // The Elements panel's Global Settings row opens at the first unset value in GLOBAL_SETTINGS_FIELD_ORDER: each form shows them in that order.
  const shown = () => [...new Set([...document.querySelectorAll("[data-field-key]")].map((node) => node.getAttribute("data-field-key")!))]
    .filter((key) => GLOBAL_SETTINGS_FIELD_ORDER.includes(key));
  const inOrder = (keys: string[]) => expect(keys).toEqual([...keys].sort((a, b) => GLOBAL_SETTINGS_FIELD_ORDER.indexOf(a) - GLOBAL_SETTINGS_FIELD_ORDER.indexOf(b)));

  it.each([true, false])("lists the HEM:EPC values in the form's order (existing building: %s), heating controls before the services", (existing) => {
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ IsExistingBuilding: existing });
    renderEpc(store, "HeatingControlType");
    expect(shown().length).toBeGreaterThan(10);
    inOrder(shown());
  });

  it("holds every value a Global Settings row can name", () => {
    const named = [...Object.keys(REQUIRED_SETTINGS_LABELS), ...Object.keys(EPC_FORM_LABELS), HEMIE_AGE_BAND, HEMIE_NATION, ...Object.keys(HEMIE_AIR_TEST_LABELS)];
    expect(named.filter((key) => !GLOBAL_SETTINGS_FIELD_ORDER.includes(key))).toEqual([]);
  });

  it("lists the FHS values in the form's order", () => {
    const store = createGeometryStore();
    render(<GeometryStoreProvider store={store}><GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={createResources()}
      focusFieldKey="HeatingControlType" calculationTargetSection={<div />} /></GeometryStoreProvider>);
    expect(shown().length).toBeGreaterThan(10);
    inOrder(shown());
  });
});

describe("GlobalSettingsModal: a row the file gave as text Vulcan cannot read", () => {
  /** A 10 m by 5 m ground floor, and the file's own text for `row`. */
  const fileSays = (row: string, text: string) => {
    const store = createGeometryStore();
    store.setState({ elementsById: { g: { id: "g", name: "Floor", type: "BuildingElementGround", zoneId: "z", floor_type: "Slab_no_edge_insulation",
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 10, y: 5, z: 0 }, { x: 0, y: 5, z: 0 }] } as never }, elementIds: ["g"] } as never);
    store.setState({ complianceSettings: { ...store.getState().complianceSettings, unreadMetadataRows: { [row]: text } } } as never);
    render(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={createResources()}>
        <GeometryStoreProvider store={store}>
          <GlobalSettingsModal isOpen runBlockerItems={[]} onClose={vi.fn()} workspaceResourcePort={createResources()} focusFieldKey={row} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>
    );
    return store;
  };
  /** The value the save writes for the row, and whether a message still says the file's text. */
  const saved = (store: ReturnType<typeof createGeometryStore>, row: string) =>
    metadataRowValues({ ...store.getState(), elements: Object.values(store.getState().elementsById) } as never, null, { storeyBuildTypes: [] } as never).find(([key]) => key === row)?.[1];
  const textStands = (store: ReturnType<typeof createGeometryStore>, text: string) => store.getState().unsetSettingsRows().some((issue) => issue.message.includes(`is '${text}'`));

  it("Use the floors drawn after a typed count: the row takes the floors drawn, not the file's text", async () => {
    const user = userEvent.setup();
    const store = fileSays("General_storeys_in_dwelling", "two");
    expect(textStands(store, "two")).toBe(true);
    const field = await screen.findByLabelText(/^Storeys in dwelling/);
    await user.clear(field);
    await user.type(field, "3");
    await user.click(screen.getByRole("button", { name: /Storeys in dwelling: use the floors drawn, 1/ }));
    expect(store.getState().complianceSettings.storeys_in_dwelling).toBeUndefined();
    expect(textStands(store, "two")).toBe(false);
    expect(saved(store, "General_storeys_in_dwelling")).toBe("1");
  });

  it("typing the drawn ground floor area: the row takes it, not the file's text", async () => {
    const user = userEvent.setup();
    const store = fileSays("GroundFloorArea", "abc");
    expect(textStands(store, "abc")).toBe(true);
    const field = await screen.findByLabelText(/^Ground floor area/);
    await user.clear(field);
    await user.type(field, "50");
    expect(textStands(store, "abc")).toBe(false);
    expect(saved(store, "GroundFloorArea")).toBe("50");
  });
});
