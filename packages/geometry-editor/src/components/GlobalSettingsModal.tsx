// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import './GlobalButtonSystem.css';
import { targetRules, targetSchemaMode } from '../../../geometry-editor-host/src/schemaPort';
import { CONTEXT_SHADING_JOIN_PARTS_LABEL, offersContextShadingJoinParts } from '../lib/contextShadingGeometry';
import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import ReactDOM from "react-dom";
import { ask } from "../lib/question";
import { isTopModal, onEscapeKey } from "../lib/topModal";
import { useShallow } from "zustand/react/shallow";
import type { GeometryWorkspaceResourcePort } from "../../../geometry-editor-host/src/workspaceResourcePort";
import {
  useGeometrySchemaPort,
  useGeometrySourceComparisonPort,
} from "../../../geometry-editor-host/src/editorServicePorts";
import type { GeometrySchemaPort } from "../../../geometry-editor-host/src/schemaPort";
import { targetFieldAvailability, targetFieldRange } from "../lib/schemaCache";
import { inRange, rangeMessage } from "../lib/rangeMessage";
import { batteryEnergySupply } from "./elementForms/electricBattery";
import { readExtraJsonRecord } from "./elementForms/formPrimitives";
import { HEMIE_AIR_TEST_LABELS, HEMIE_DOUBLE_GLAZING_PERIOD, HEMIE_HEAT_LOSS_CORRIDOR, HEMIE_NATION, HEMIE_OPEN_FIREPLACES, NATIONS, hasDoubleGlazedWindow, postcodeBorderArea, postcodeRegion, postcodeUnrecognised, withRoofStart } from "../lib/hemieFabric";
import { FieldLabelRow, Readout, SourceNote } from "./FieldSource";
import { calculateDwellingLengthWidthFromGroundElements } from "../lib/buildingFootprintDimensions";

import { resolveFieldPresentation, valueLabel } from "../lib/fieldPresentation";
import {
  unsetMetadataInputRows,
  EPC_PROPERTY_ROWS,
  type GlobalSettingsFieldIssue,
  collectGlobalSettingsWarnings,
  derivedApplianceValue,
  drawnApplianceValue,
  fhsBedroomCountIssue,
  oneBedroomCountWarning,
  globalSettingsFieldSection,
  targetBuildTypes,
  buildTypeHasStoreyRows,
  EPC_FORM_LABELS,
  REQUIRED_SETTINGS_LABELS,
  settingsVerb,
  EPC_GLOBAL_VALUES_TITLES,
  GLOBAL_SETTINGS_SECTION_TITLES,
  usesEpcGlobalValues,
  shownRowDefault,
  templateMetadataValue,
  metadataSettingKey,
  metadataSchemaPath,
  ELECTRICITY_SUPPLY_LABELS,
  SURPLUS_FIRST_CHOICES,
  type ListSettingRow,
} from "../lib/globalSettingsValidation";
import { isHouseType } from "../lib/dwellingStorey";
import { KeptValuesLine } from "./KeptValuesLine";
import { APPLIANCE_ROWS, choiceOptions, EPC_FORM_ROWS, FHS_FORM_ROWS } from "../lib/globalSettingsFormRows";
import { keptTargetName, type KeptItem } from "../lib/keptValues";
import {
  DEFAULT_JUNCTION_PSI_CSV_RELATIVE_PATH,
  JUNCTION_PSI_DEFAULTS_DIR,
  JUNCTION_PSI_DEFAULTS_FOLDER,
  checkJunctionPsiDefaultsCsv,
  junctionPsiFileLabel,
  junctionPsiFilePath,
  junctionPsiFileStem,
  junctionPsiSource,
  holdsOnlyTable37,
  table37StartingCsv,
} from "../lib/junctionPsiDefaultsCsv";
import type { DefaultsCompatibility } from "../lib/defaultsCompatibility";
import type { DwellingCountField } from "../lib/spaceLabelDerivation";
import {
  aggregateDwellingCounts,
  dwellingCountZoneIds,
  dwellingCountMismatchWarning,
  fullDwellingCountsCompliancePatch,
  getDwellingCountSpaceLabelMismatchState,
  USE_SPACE_LABELS_EVERY_COUNT,
} from "../lib/spaceLabelDerivation";
import { FieldHelpWords } from "./ResolvedFieldLabel";
import {
  calculateDwellingDetailsSuggestion,
  calculateGroundFloorArea,
  calculateSuggestedVentilationBaseHeight,
  calculateSuggestedVentilationHeight,
} from "../lib/zoneDerivation";
import type { Element, SapBuiltFormCode } from "../geometry/types";
import {
  useGeometryStore,
  useGeometryStoreApi,
} from "../stores/geometryStore";
import { DerivedNumberField } from "./DerivedNumberField";
import { FabricTable } from "./FabricTable";
import { fabricPresetFamily } from "../lib/fabricPreset";
import { rowDerivedDefaults } from "../lib/systemSchemaFlatten";
import { useFabricPresetRulesVersion } from "../hooks/useFabricPresetRulesVersion";
import { GroupAccordion } from "./jsonformsRenderers";
import { formatSourceValue, moreHint } from "../lib/fieldSource";
import { CompactSegmentedControl } from "./WindowDetailControls";
import { YES_NO_OPTIONS } from "../lib/yesNoOptions";
import { FabricTabCloseContext } from "./fabricTabCloseContext";
import { ModalHeader } from "./ModalHeader";
import { ResetFieldButton } from "./ResetFieldButton";
import { StandardDropdown, type StandardDropdownProps } from "./StandardDropdown";
import { StandardInput } from "./StandardInput";
import { Tooltip } from "./Tooltip";
import "./PresetDropdown.css";
import { ValidationIndicator, ValidationPill } from "./ValidationIndicator";
import { useKeyedState } from "../hooks/useKeyedState";
import { useTargetRules } from "../hooks/useTargetRules";
import { usePresetBlockers } from "../hooks/useModelPresetChooser";
import type { BuildErrorItem } from "../types/buildErrors";
import { globalSettingsFieldOf, presetBlockerText } from "../lib/buildErrorDisplay";
import { BUILT_IN_FABRIC_FILES, contentHashDefaultsShortHash, defaultsFileLabel } from "../lib/defaultsFiles";

/** Global Settings rows of HEMIE's leakage-estimate inputs (hemie.rs `leakage_estimate_inputs`). */

export type GlobalSettingsDefaultsCompatibility = DefaultsCompatibility;

export type GlobalSettingsIndicator = Readonly<{
  variant: "error" | "warning" | "info";
  issues: string[];
  /** The field of the first blocking issue: the File bar's dot opens Global Settings there. */
  focusKey?: string;
}>;


export type GlobalSettingsModalProps = Readonly<{
  isOpen: boolean;
  onClose(): void;
  workspaceResourcePort: GeometryWorkspaceResourcePort;
  /** The Run blockers list's items (`useRunBlockerListItems`): the Fabric tab is marked for those its presets fix. */
  runBlockerItems: readonly BuildErrorItem[];
  /** Hosts may retain an established template path; Community omits this. */
  fallbackDefaultsPath?: string;
  inspectDefaultsCompatibility?: (
    content: string
  ) => GlobalSettingsDefaultsCompatibility;
  onEditDefaults?: (
    path: string,
    compatibility: GlobalSettingsDefaultsCompatibility | undefined
  ) => void;
  calculationTargetSection?: ReactNode;
  /** An existing building's fabric (age band and constructions): the Fabric tab's body under construction bands. */
  fabricSection?: ReactNode;
  renderEvidencePill?: (fieldKey: string, label: string) => ReactNode;
  externalDetailProfileSection?: ReactNode;
  onIndicatorChange?: (indicator: GlobalSettingsIndicator | null) => void;
  /** A CSV Metadata key: on open, its tab and section open and its field scrolls into view and takes focus. */
  focusFieldKey?: string;
  /** HEM:EPC Site: the distant shading the model has, with the way to edit it on the plan. */
  distantShadingSection?: ReactNode;
  /** The host reads the postcode (and, in a border area, the nation) on a HEM:EPC new build, whose input takes none. */
  postcodeNeeded?: boolean;
  /** Preparing the model for its HEM target failed: shown above the tabs, and it marks the File bar's dot. */
  preparationError?: string;
}>;

const ROOM_COUNT_COMPLIANCE_ROWS: {
  field: DwellingCountField;
  label: string;
  evidenceShort: string;
  comparisonFieldKey?: "NumberOfBedrooms" | "NumberOfWetRooms";
}[] = [
  {
    field: "NumberOfBedrooms",
    label: "Number of bedrooms",
    evidenceShort: "Number of bedrooms",
    comparisonFieldKey: "NumberOfBedrooms",
  },
  {
    field: "NumberOfWetRooms",
    label: "Number of wet rooms",
    evidenceShort: "Number of wet rooms",
    comparisonFieldKey: "NumberOfWetRooms",
  },
  {
    field: "NumberOfHabitableRooms",
    label: "Number of habitable rooms",
    evidenceShort: "Habitable rooms",
  },
  {
    field: "NumberOfHotTappedRooms",
    label: "Number of hot-tapped rooms",
    evidenceShort: "Hot-tapped rooms",
  },
  {
    field: "NumberOfUtilityRooms",
    label: "Number of utility rooms",
    evidenceShort: "Utility rooms",
  },
  {
    field: "NumberOfBathrooms",
    label: "Number of bathrooms",
    evidenceShort: "Bathrooms",
  },
  {
    field: "NumberOfSanitaryAccommodations",
    label: "Number of sanitary accommodations",
    evidenceShort: "Sanitary accommodations",
  },
];

/** The ψ source list's two action entries: a file path starts with "input/", so none can take these values. */
const JUNCTION_PSI_ADD_FILE = ":add";
const JUNCTION_PSI_START_FROM_TABLE_37 = ":start";

// Shared models store their defaults by content hash; the raw path means nothing to a reader.



function defaultsFileTag(path: string): string {
  if (BUILT_IN_FABRIC_FILES[path]) return "library";
  return contentHashDefaultsShortHash(path) ? "shared model" : "your copy";
}

/** What a defaults file is for, from its content: an HEM:EPC file states IsExistingBuilding. */
type DefaultsFileFacts = Readonly<{ family?: "epc" | "fhs"; runsOnTarget?: boolean }>;
function defaultsFileFamily(text: string): DefaultsFileFacts["family"] {
  try {
    const json: unknown = JSON.parse(text);
    if (!json || typeof json !== "object" || Array.isArray(json)) return undefined;
    if ("IsExistingBuilding" in json) return "epc";
    return "Zone" in json ? "fhs" : undefined;
  } catch {
    return undefined;
  }
}


function DefaultsEditIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
    </svg>
  );
}

const APPLIANCE_LABELS: Readonly<Record<(typeof APPLIANCE_ROWS)[number], string>> = {
  Appliances_has_dryer: "Clothes dryer",
  Appliances_has_dishwasher: "Dishwasher",
  Appliances_has_separate_fridge_or_freezer: "Separate fridge or freezer",
};
const SAP_BUILT_FORMS = ["Detached", "Semi-detached", "End-terrace", "Mid-terrace", "Enclosed end-terrace", "Enclosed mid-terrace"] as const;
const DOUBLE_GLAZING_PERIODS: Readonly<Record<string, string>> = {
  double_glazing_post_2002: "2002 or later", double_glazing_pre_2002: "Before 2002", double_glazing_unknown_install_date: valueLabel("unknown"),
};
const CORRIDORS: Readonly<Record<string, string>> = { no_corridor: "No corridor", heated_corridor: "Heated corridor", unheated_corridor: "Unheated corridor" };
/**
 * A Global Settings list, keyed by its row: a row asked from a list (`ListSettingRow`, `settingsFieldKind`), so its blank
 * message reads "Choose the …" with the form's label. It shows its row's message.
 */
function SettingsDropdown({ row, issues, ...props }: { row: ListSettingRow; issues: Readonly<Record<string, string | undefined>> } & Omit<StandardDropdownProps, "error" | "variant">) {
  return <StandardDropdown {...props} variant="ghost" error={issues[row]} />;
}

/** Rows whose label names no unit; others take theirs from the label ("Building length (m)"). */
const ROW_UNITS: Readonly<Record<string, string>> = { AirPermeability_env_area: "m²", Ventilation_altitude: "m" };

/** A kept Global Settings row, as the form labels it, in running text with its value ("SAP built form Semi-detached"). */
function keptRowItem(row: string, value: unknown): KeptItem {
  const formLabel = (APPLIANCE_LABELS as Readonly<Record<string, string>>)[row] ?? HEMIE_AIR_TEST_LABELS[row] ?? EPC_FORM_LABELS[row]
    ?? REQUIRED_SETTINGS_LABELS[row] ?? (row === "AirPermeability_env_area" ? "Envelope area" : row === "HEMIE_distant_shading" ? "Distant shading" : valueLabel(row));
  const [, bare, labelUnit] = /^(.*?)(?: \(([^)]+)\))?$/.exec(formLabel)!;
  // Lower case in running text, but for a name such as "Part O" or "SAP".
  const label = /^(Part [A-Z]\b|[A-Z]{2})/.test(bare!) ? bare! : bare!.charAt(0).toLowerCase() + bare!.slice(1);
  const unit = labelUnit ?? ROW_UNITS[row];
  const text = row === "General_built_form" ? SAP_BUILT_FORMS[Number(value) - 1]
    : row === HEMIE_DOUBLE_GLAZING_PERIOD ? DOUBLE_GLAZING_PERIODS[String(value)]
    : row === HEMIE_HEAT_LOSS_CORRIDOR ? CORRIDORS[String(value)]
    : typeof value === "boolean" ? (value ? "Yes" : "No")
    : typeof value === "number" || (typeof value === "string" && /^\d+(\.\d+)?$/.test(value)) ? `${value}${unit ? ` ${unit}` : ""}`
    : typeof value === "string" && row !== "HEMIE_distant_shading" ? valueLabel(value, value) : undefined;
  return { key: row, label, ...(text ? { value: text } : {}) };
}

const ROOM_COUNT_SHORT_LABELS: Partial<Record<DwellingCountField, string>> = {
  NumberOfBedrooms: "Bedrooms",
  NumberOfWetRooms: "Wet rooms",
  NumberOfHabitableRooms: "Habitable rooms",
  NumberOfHotTappedRooms: "Hot-tapped rooms",
};

// HEM:EPC Global values layout.
const EPC_FIELD: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 4, minWidth: 0 };
const EPC_HELP: React.CSSProperties = { fontSize: 11, lineHeight: 1.45, color: "var(--text-secondary)" };
const EPC_GROUP: React.CSSProperties = {
  display: "flex", flexDirection: "column", gap: "var(--spacing-md)",
  borderTop: "1px solid var(--border-subtle)", paddingTop: "var(--spacing-md)", marginTop: "var(--spacing-sm)",
};
const EPC_GROUP_TITLE: React.CSSProperties = { margin: 0, fontSize: 14, fontWeight: 600, color: "var(--text-primary)" };
const EPC_COLUMNS: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "var(--spacing-md) var(--spacing-sm)", alignItems: "start" };
const EPC_ROOMS: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(96px, 1fr))", gap: "var(--spacing-sm)" };
const EPC_APPLIANCES: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "var(--spacing-sm)", alignItems: "end" };

const yesNoWords = (flag: boolean) => (flag ? "Yes" : "No");

/**
 * A Yes/No the target requires, as two segments; unset, neither is chosen. A value the model gives
 * while unset (`given`: the drawing's, or the default) shows chosen with its source, and once the
 * user picks the other one a note offers it back.
 */
function YesNoField({ label, shownLabel, fieldKey, value, given, source, useLabel, onChange, error, noRefused }: {
  error?: string;
  /** Why No cannot be chosen (the plan has the appliance): No is disabled with this as its tooltip. */
  noRefused?: string;
  label: string;
  /** The label as shown, where it carries a tooltip or an evidence pill; `label` still names the control. */
  shownLabel?: React.ReactNode;
  fieldKey: string;
  value: boolean | undefined;
  given?: boolean;
  source?: string;
  useLabel?: string;
  onChange: (value: boolean | undefined) => void;
}) {
  const shown = value ?? given;
  // The source sits at the right of the label row, as on every other field.
  const sourceTag = given === undefined ? null : value === undefined ? (
    <SourceNote>{source}</SourceNote>
  ) : value !== given ? (
    <ResetFieldButton align="note" label={`${useLabel}: ${yesNoWords(given)}`} hint={`${useLabel}: ${yesNoWords(given)}`}
      ariaLabel={`${label}: ${useLabel?.toLowerCase()}, ${yesNoWords(given)}`} onClick={() => onChange(undefined)} />
  ) : null;
  return (
    <div data-field-key={fieldKey} style={EPC_FIELD}>
      <FieldLabelRow label={<span className="standard-input-label">{shownLabel ?? label}</span>} labelExtra={sourceTag} />
      <CompactSegmentedControl
        ariaLabel={label}
        value={shown === undefined ? "" : shown ? "yes" : "no"}
        options={noRefused ? YES_NO_OPTIONS.map((option) => (option.value === "no" ? { ...option, disabled: true, title: noRefused } : option)) : YES_NO_OPTIONS}
        // Picking the value already given keeps it following its source.
        onChange={(next) => { if (value !== undefined || (next === "yes") !== given) onChange(next === "yes"); }}
      />
      {error ? <div className="standard-input-error-text">{error}</div> : null}
    </div>
  );
}

type SupplyRow = keyof typeof ELECTRICITY_SUPPLY_LABELS;
const SUPPLY_ROWS = Object.keys(ELECTRICITY_SUPPLY_LABELS) as SupplyRow[];

/** What mains electricity carries in the drawing: PV, a battery, a cylinder heater with the PV diverter. */
function mainsElectricityHolds(elements: readonly Element[]) {
  const onMains = (supply: unknown) => supply === "mains elec";
  const heaters = elements.flatMap((element) => element.type !== "System" ? [] : Object.values(readExtraJsonRecord(readExtraJsonRecord(element.extra_json).HotWaterSource))
    .flatMap((source) => Object.values(readExtraJsonRecord(readExtraJsonRecord(source).HeatSource)).map(readExtraJsonRecord)));
  return {
    pv: elements.some((element) => element.type === "OnSiteGeneration"),
    battery: elements.some((element) => element.type === "ElectricBattery" && onMains(batteryEnergySupply(readExtraJsonRecord(element.extra_json)))),
    diverter: heaters.some((heater) => heater.pv_diverter === true && onMains(heater.EnergySupply)),
  };
}

/**
 * Mains electricity on HEM:FHS (`electricity_supply.rs` owns the rules): export to the grid, its limit, and, with a
 * battery and a PV diverter, what takes surplus electricity first. Shown when the drawing has PV or a battery, or a
 * row holds a value; a blank shows the default the run takes. A run error on a row shows at its field.
 */
function ElectricitySupplyFields({ targetRoot, defaultsJson, label }: { targetRoot: unknown; defaultsJson: unknown; label: (text: string, key: string) => ReactNode }) {
  const { settings, elements, items } = useGeometryStore(useShallow((state) => ({
    settings: state.complianceSettings, elements: state.elementsById, items: state.targetValidation?.items,
  })));
  const setComplianceSettings = useGeometryStore((state) => state.setComplianceSettings);
  const holds = useMemo(() => mainsElectricityHolds(Object.values(elements)), [elements]);
  if (!holds.pv && !holds.battery && !SUPPLY_ROWS.some((key) => settings[key] !== undefined)) return null;
  // A blank row takes the defaults file's value; a file without one takes the engine's, which exports.
  const exportDefault = templateMetadataValue(defaultsJson, "ElectricitySupply_is_export_capable") ?? true;
  const takesLimit = targetFieldAvailability(targetRoot, metadataSchemaPath("ElectricitySupply_power_limit_export")) !== "absent";
  const exports = settings.ElectricitySupply_is_export_capable !== false;
  const limit = settings.ElectricitySupply_power_limit_export;
  const range = targetFieldRange(targetRoot, metadataSchemaPath("ElectricitySupply_power_limit_export"));
  // The run's message at its row; the schema's range for a typed limit before the run gives it.
  const runIssue = (key: SupplyRow) => items?.find((item) => item.severity !== "warning" && globalSettingsFieldOf(item.path, item) === key)?.message;
  const limitIssue = limit !== undefined && range && !inRange(limit, range)
    ? rangeMessage(ELECTRICITY_SUPPLY_LABELS.ElectricitySupply_power_limit_export, { ...range, unit: "kW" }) : runIssue("ElectricitySupply_power_limit_export");
  return (
    <div style={{ display: "grid", gap: "var(--spacing-sm)" }}>
      <h4 style={EPC_GROUP_TITLE}>Electricity supply</h4>
      <YesNoField label={ELECTRICITY_SUPPLY_LABELS.ElectricitySupply_is_export_capable} fieldKey="ElectricitySupply_is_export_capable"
        shownLabel={label(ELECTRICITY_SUPPLY_LABELS.ElectricitySupply_is_export_capable, "ElectricitySupply_is_export_capable")}
        value={settings.ElectricitySupply_is_export_capable} given={typeof exportDefault === "boolean" ? exportDefault : undefined} source="default" useLabel="Use default"
        error={runIssue("ElectricitySupply_is_export_capable")}
        onChange={(value) => setComplianceSettings({ ElectricitySupply_is_export_capable: value })} />
      {(takesLimit && exports) || limit !== undefined ? (
        <div data-field-key="ElectricitySupply_power_limit_export">
          <StandardInput type="number" unit="kW"
            label={label(ELECTRICITY_SUPPLY_LABELS.ElectricitySupply_power_limit_export, "ElectricitySupply_power_limit_export")}
            value={limit?.toString() ?? ""}
            onChange={(event) => {
              const value = event.target.value === "" ? undefined : parseFloat(event.target.value);
              setComplianceSettings({ ElectricitySupply_power_limit_export: value === undefined || isNaN(value) ? undefined : value });
            }}
            placeholder="No limit" variant="ghost" size="md" error={limitIssue} />
        </div>
      ) : null}
      {(holds.battery && holds.diverter) || settings.ElectricitySupply_priority !== undefined ? (
        <div data-field-key="ElectricitySupply_priority" style={EPC_FIELD}>
          <FieldLabelRow label={<span className="standard-input-label">{label(ELECTRICITY_SUPPLY_LABELS.ElectricitySupply_priority, "ElectricitySupply_priority")}</span>}
            labelExtra={settings.ElectricitySupply_priority === undefined ? <SourceNote>default</SourceNote> : null} />
          <CompactSegmentedControl ariaLabel={ELECTRICITY_SUPPLY_LABELS.ElectricitySupply_priority}
            value={settings.ElectricitySupply_priority ?? "ElectricBattery"}
            options={SURPLUS_FIRST_CHOICES.map((choice) => ({ ...choice }))}
            // Picking the default while blank keeps the row following it.
            onChange={(next) => { if (settings.ElectricitySupply_priority !== undefined || next !== "ElectricBattery") setComplianceSettings({ ElectricitySupply_priority: next as "ElectricBattery" | "diverter" }); }} />
          {runIssue("ElectricitySupply_priority") ? <div className="standard-input-error-text">{runIssue("ElectricitySupply_priority")}</div> : null}
        </div>
      ) : null}
    </div>
  );
}

/** A length the drawing gives, to the centimetre. */
const metres = (value: number) => formatSourceValue(Number(value.toFixed(2)));
/** A dwelling input HEM:EPC's conversion measures on the drawing: no field sets it. */
function DrawnReadout({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div style={EPC_FIELD}>
      <FieldLabelRow label={label} labelExtra={<SourceNote>from the drawing</SourceNote>} />
      <Readout value={value} unit={unit} label={label} />
    </div>
  );
}

/**
 * The source tag of a value the model works out (the UI conventions §1): the note
 * while the field follows it, "↺ Use …: X" once a typed value differs, nothing while nothing is known.
 */
function SourceTag({ shown, overridden, onUse, fieldLabel, note = "from the drawing", useLabel = "Use the drawing", unit }: {
  shown: string | number | undefined;
  overridden: boolean;
  onUse: () => void;
  fieldLabel: string;
  note?: string;
  useLabel?: string;
  unit?: string;
}) {
  if (shown === undefined || shown === "") return null;
  if (!overridden) return <SourceNote>{note}</SourceNote>;
  const value = `${shown}${unit ? ` ${unit}` : ""}`;
  return (
    <ResetFieldButton align="note" label={`${useLabel}: ${value}`} hint={`${useLabel}: ${value}`}
      ariaLabel={`${fieldLabel}: ${useLabel.toLowerCase()}, ${value}`} onClick={onUse} />
  );
}

/** The settings whose field shows its blocking message (`error` at the field). */
const FIELD_MESSAGE_KEYS: ReadonlySet<string> = new Set([
  "General_storey_of_dwelling", "General_storeys_in_dwelling", "General_storeys_in_building", "General_build_type", "General_built_form", "Postcode",
  "Ventilation_shield_class", "Ventilation_terrain_class", "Ventilation_altitude", "Ventilation_cross_vent_possible",
  "Ventilation_ventilation_zone_base_height", "AirPermeability_ventilation_zone_height", "AirPermeability_test_pressure",
  "AirPermeability_test_result", "AirPermeability_env_area", "HeatingControlType", "ColdWaterSource", "HasElectricitySmartMeter",
  "PartGcompliance", "ElectricitySmartMeterGUID", "GroundFloorArea", "BuildingLength", "BuildingWidth", "IsExistingBuilding",
]);

/** Two indicators as one: the worst variant, every issue, and the field of the first blocking one. */
function mergeIndicators(first: GlobalSettingsIndicator | null, second: GlobalSettingsIndicator | null): GlobalSettingsIndicator | null {
  if (!first || !second) return first ?? second;
  const parts = [first, second];
  const variant = parts.some((part) => part.variant === "error") ? "error" : parts.some((part) => part.variant === "warning") ? "warning" : "info";
  const focusKey = parts.find((part) => part.variant === "error" && part.focusKey)?.focusKey;
  return { variant, issues: [...first.issues, ...second.issues], ...(focusKey && { focusKey }) };
}

/** An issue as Global Settings itself shows it: no pointer back to Global Settings. */
const inGlobalSettingsWords = (issue: string) =>
  issue.replace(/^Global Settings: /, "").replace(/ (Enter|Choose) (it|a value) in Global Settings\./, " $1 $2 below.");

/** An issue at its own field: the label is beside it, so an unset value reads "Required". */
const atFieldWords = (issue: string) =>
  inGlobalSettingsWords(issue).replace(/^.+ is not set\. (?:Enter|Choose) a value below\.(.*)$/, (_, rest: string) => (rest ? `Required.${rest}` : "Required"));

function buildComplianceFieldLabel(
  label: string,
  paramId: string,
  schemaPort: GeometrySchemaPort,
  hardcodedExtra?: string,
  useFHSSchema = true
): ReactNode {
  const presentation = resolveFieldPresentation({
    mode: useFHSSchema ? "fhs" : "core",
    propertyKey: paramId,
    elementType: "Global",
    label,
  }, schemaPort);
  const extra = hardcodedExtra?.trim();
  const info = presentation.tooltipInfo && extra
    ? {
        ...presentation.tooltipInfo,
        description: `${presentation.tooltipInfo.description ?? ""}\n\n${extra}`.trim(),
      }
    : presentation.tooltipInfo;
  return (
    <span
      data-field-key={paramId}
      style={{
        fontSize: "12px",
        fontWeight: 500,
        color: "var(--text-primary)",
      }}
    >
      <FieldHelpWords presentation={{ ...presentation, tooltipInfo: info }} words={presentation.label} />
    </span>
  );
}

const collapsedIssueBadgeBaseStyle: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  minWidth: 22,
  height: 22,
  padding: "0 7px",
  borderRadius: 999,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  lineHeight: 1,
};

const collapsedIssueBadgeStyles: Record<
  "error" | "warning" | "info",
  React.CSSProperties
> = {
  error: {
    backgroundColor: "var(--validation-error-badge-bg)",
    color: "var(--validation-error-text)",
    border: "1px solid var(--validation-error-badge-border)",
  },
  warning: {
    backgroundColor: "var(--validation-warning-badge-bg)",
    color: "var(--validation-warning-text)",
    border: "1px solid var(--validation-warning-badge-border)",
  },
  info: {
    backgroundColor: "var(--validation-info-badge-bg)",
    color: "var(--validation-info-text)",
    border: "1px solid var(--validation-info-badge-border)",
  },
};

function GlobalSettingsCollapsedIssueBadges({
  expanded,
  errorCount,
  warningCount = 0,
  infoCount,
}: {
  expanded: boolean;
  errorCount: number;
  warningCount?: number;
  infoCount: number;
}) {
  if (expanded || (errorCount === 0 && warningCount === 0 && infoCount === 0)) {
    return null;
  }
  return (
    <span
      style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}
    >
      {errorCount > 0 && (
        <span
          title={`${errorCount} blocking issue(s)`}
          style={{
            ...collapsedIssueBadgeBaseStyle,
            ...collapsedIssueBadgeStyles.error,
          }}
        >
          {errorCount}
        </span>
      )}
      {warningCount > 0 && (
        <span
          title={`${warningCount} warning(s)`}
          style={{
            ...collapsedIssueBadgeBaseStyle,
            ...collapsedIssueBadgeStyles.warning,
          }}
        >
          {warningCount}
        </span>
      )}
      {infoCount > 0 && (
        <span
          title={`${infoCount} comparison note(s)`}
          style={{
            ...collapsedIssueBadgeBaseStyle,
            ...collapsedIssueBadgeStyles.info,
          }}
        >
          {infoCount}
        </span>
      )}
    </span>
  );
}

function GlobalSettingsAccordionHeader({
  title,
  expanded,
  onToggle,
  errorCount,
  warningCount,
  infoCount,
}: {
  title: string;
  expanded: boolean;
  onToggle: () => void;
  errorCount: number;
  warningCount?: number;
  infoCount: number;
}) {
  return (
    <button
      type="button"
      className="btn-bare"
      aria-expanded={expanded}
      onClick={onToggle}
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        cursor: "pointer",
        padding: "var(--spacing-sm)",
        borderRadius: "var(--radius-md)",
        background: expanded ? "var(--bg-secondary)" : "transparent",
        transition: "var(--transition-colors)",
      }}
    >
      <span
        style={{
          fontWeight: "var(--font-weight-semibold)",
          fontSize: "var(--font-size-md)",
          flex: "1 1 auto",
          minWidth: 0,
        }}
      >
        {title}
      </span>
      <span
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          flexShrink: 0,
        }}
      >
        <GlobalSettingsCollapsedIssueBadges
          expanded={expanded}
          errorCount={errorCount}
          warningCount={warningCount}
          infoCount={infoCount}
        />
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          style={{
            transform: expanded ? "rotate(180deg)" : "rotate(0deg)",
            transition: "transform var(--transition-normal) ease",
          }}
        >
          <path
            d="M6 9l6 6 6-6"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
    </button>
  );
}

function GlobalSettingsSectionValidationStrip({
  expanded,
  errorIssues,
  warningIssues = [],
  infoIssues,
}: {
  expanded: boolean;
  errorIssues: readonly string[];
  warningIssues?: readonly string[];
  infoIssues: readonly string[];
}) {
  if (!expanded) return null;
  if (
    errorIssues.length === 0 &&
    warningIssues.length === 0 &&
    infoIssues.length === 0
  ) {
    return null;
  }
  return (
    <div
      role="status"
      style={{
        overflowX: "auto",
        overflowY: "hidden",
        whiteSpace: "nowrap",
        padding: "4px 0 10px",
        marginTop: 2,
      }}
    >
      {errorIssues.map((text, index) => (
        <ValidationPill
          key={`gse-${text}-${index}`}
          message={text}
          variant="error"
        />
      ))}
      {warningIssues.map((text, index) => (
        <ValidationPill
          key={`gsw-${text}-${index}`}
          message={text}
          variant="warning"
        />
      ))}
      {infoIssues.map((text, index) => (
        <ValidationPill
          key={`gsi-${text}-${index}`}
          message={text}
          variant="info"
        />
      ))}
    </div>
  );
}

async function listJsonFilesRecursively(
  resources: GeometryWorkspaceResourcePort,
  directory: string
): Promise<string[]> {
  const entries = await resources.list(directory, { withKind: true });
  const files: string[] = [];
  for (const entry of entries) {
    const name = typeof entry === "string" ? entry : entry.name;
    const kind = typeof entry === "string" ? "file" : entry.kind;
    const path = `${directory}/${name}`;
    if (kind === "directory") {
      files.push(...(await listJsonFilesRecursively(resources, path)));
    } else if (name.toLowerCase().endsWith(".json")) {
      files.push(path);
    }
  }
  return files;
}

/** `semi_detached_end_terrace` as "Semi detached end terrace". */
const buildTypeLabel = (type: string) => {
  if (type === "semi_detached_end_terrace") return "Semi-detached or end-terrace";
  const words = type.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export function GlobalSettingsModal({
  isOpen,
  onClose,
  workspaceResourcePort,
  runBlockerItems,
  fallbackDefaultsPath,
  inspectDefaultsCompatibility,
  onEditDefaults,
  calculationTargetSection,
  fabricSection,
  renderEvidencePill = () => null,
  externalDetailProfileSection,
  onIndicatorChange,
  focusFieldKey,
  distantShadingSection,
  postcodeNeeded,
  preparationError,
}: GlobalSettingsModalProps) {
  const schemaPort = useGeometrySchemaPort();
  const targetRoot = schemaPort.availability === "available" ? schemaPort.getRootSchema(targetSchemaMode(schemaPort)) : null;
  // Dwelling fields show only where the target's root schema has them; no schema says nothing.
  const roomCountRows = useMemo(
    () => ROOM_COUNT_COMPLIANCE_ROWS.filter((row) => targetFieldAvailability(targetRoot, [row.field]) !== "absent"),
    [targetRoot],
  );
  const showGroundFloorArea = targetFieldAvailability(targetRoot, ["GroundFloorArea"]) !== "absent";
  const showPartOCooling = targetFieldAvailability(targetRoot, ["PartO_active_cooling_required"]) !== "absent";
  const showKitchenHood = targetFieldAvailability(targetRoot, ["KitchenExtractorHoodExternal"]) !== "absent";
  const showBuildingLength = targetFieldAvailability(targetRoot, ["BuildingLength"]) !== "absent";
  const showBuildingWidth = targetFieldAvailability(targetRoot, ["BuildingWidth"]) !== "absent";
  const globalRules = useTargetRules();
  const { requiredMetadataRows, storeyBuildTypes, desnzDefaultRows, derivedMetadataRows, fhsInputRules } = globalRules;
  const requiredRows = useMemo(() => new Set(requiredMetadataRows), [requiredMetadataRows]);
  const terrainDefault = shownRowDefault("Ventilation_terrain_class", globalRules);
  // HEM:EPC reads neither the SAP built form nor the thermal bridging settings of an existing building.
  const epcTarget = usesEpcGlobalValues(requiredMetadataRows);
  // Dwelling fields show only where the target's root schema has them (no schema says nothing).
  // HEM:EPC's schema states no storey row, but a flat or maisonette still takes one (`storeyBuildTypes`).
  const showStoreyOfDwelling = epcTarget || targetFieldAvailability(targetRoot, ["General", "storey_of_dwelling"]) !== "absent";
  // HEM:EPC's General states no storeys in building, so its conversion never reads it: the row and its checks wait for a target that does.
  const showStoreysInBuilding = targetFieldAvailability(targetRoot, ["General", "storeys_in_building"]) !== "absent";
  const derivedRows = useMemo(() => new Set(derivedMetadataRows), [derivedMetadataRows]);
  const sourceComparisonPort = useGeometrySourceComparisonPort();
  const sourceComparisonSnapshot = useSyncExternalStore(
    sourceComparisonPort.subscribe,
    sourceComparisonPort.getSnapshot,
    sourceComparisonPort.getSnapshot
  );
  const {
    zones,
    elementsById,
    elementIds,
    defaultsPath,
    propertyPostcode,
    complianceSettings,
    floors,
    globalOrientationOffset,
    junctionPsiDefaultsPath,
    junctionPsiDefaultsError,
    junctionPsiDefaultsLoading,
    junctionPsiDefaultsMap,
    junctionPsiDefaultsProblems,
    junctionPsiDefaultsUnused,
    spaceLabelIds,
    spaceLabelsById,
    defaultsJson,
  } = useGeometryStore(
    useShallow((state) => ({
      zones: state.zones,
      elementsById: state.elementsById,
      elementIds: state.elementIds,
      defaultsPath: state.defaultsPath,
      propertyPostcode: state.propertyPostcode,
      complianceSettings: state.complianceSettings,
      floors: state.floors,
      globalOrientationOffset: state.globalOrientationOffset,
      junctionPsiDefaultsPath: state.junctionPsiDefaultsPath,
      junctionPsiDefaultsError: state.junctionPsiDefaultsError,
      junctionPsiDefaultsLoading: state.junctionPsiDefaultsLoading,
      junctionPsiDefaultsMap: state.junctionPsiDefaultsMap,
      junctionPsiDefaultsProblems: state.junctionPsiDefaultsProblems,
      junctionPsiDefaultsUnused: state.junctionPsiDefaultsUnused,
      spaceLabelIds: state.spaceLabelIds,
      spaceLabelsById: state.spaceLabelsById,
      defaultsJson: state.defaultsLoading ? undefined : state.defaultsJson,
    }))
  );
  // Joining Context Shading parts is a conversion switch most models never need: shown while it is on
  // or while the converter's over-limit error asks for it.
  const joinPartsNeeded = useGeometryStore((state) => !!state.targetValidation?.items?.some(offersContextShadingJoinParts));
  const setDefaultsPath = useGeometryStore((state) => state.setDefaultsPath);
  const pinnedDefaultsPath = useGeometryStore((state) => state.pinnedDefaultsPath(state.targetBundleId));
  const setPropertyPostcode = useGeometryStore(
    (state) => state.setPropertyPostcode
  );
  const setJunctionPsiDefaultsPath = useGeometryStore(
    (state) => state.setJunctionPsiDefaultsPath
  );
  const setComplianceSettings = useGeometryStore(
    (state) => state.setComplianceSettings
  );
  // Under construction bands the host's fabric defaults replace the default assemblies.
  const modelTargetRules = targetRules(schemaPort, complianceSettings);
  const { constructionBands, hemDatabaseProducts } = modelTargetRules;
  // method-note: fhs-heating-no-early-start
  const heatingControlWarning = modelTargetRules.noEarlyStartWithTempControl && complianceSettings.HeatingControlType === "SeparateTempControl"
    ? "With separate temperature control, this HEM version does not start the heating early, so Results can show unmet heating when each heating period starts; check that the home has this control."
    : undefined;
  // The presets the Fabric tab lists: the converter's family for the target (none under bands).
  // The rules arrive with the WASM: read the family again then.
  useFabricPresetRulesVersion();
  const presetFamily = fabricPresetFamily(modelTargetRules);
  // The envelope area is the converter's, which the live target check reports, so the field shows the area the run
  // takes: a new build's drawn elements less the walls between its rooms (`builder.rs` `calculate_env_area`), and an
  // existing building's, with a test result, with the party walls, floors and ceilings (`hemie.rs` `infiltration`).
  const convertedDerived = useGeometryStore((state) => state.targetValidation?.systemDefaults?.derived);
  const convertedLeaks = rowDerivedDefaults(convertedDerived, "/InfiltrationVentilation/Leaks");
  const convertedEnvelopeArea = convertedLeaks?.env_area;
  // The period the double-glazed windows' ages give, when they agree (`stated_glazing_period` in `hemie.rs`).
  const windowsPeriod = convertedLeaks?.double_glazing_installation_period;
  const borderArea = postcodeBorderArea(propertyPostcode);
  const openSpaceLabeller = useGeometryStore(
    (state) => state.openSpaceLabeller
  );
  const complianceFieldPresentation = (
    paramId: string,
    label = paramId,
    useFHSSchema = true
  ) => resolveFieldPresentation({
    mode: useFHSSchema ? "fhs" : "core",
    propertyKey: paramId,
    elementType: "Global",
    label,
  }, schemaPort);
  /** A field's label in its own type style, with the field's help where it has one. Every label with a `data-field-key` is one. */
  const helpLabel = (text: string, key: string) => (
    <span data-field-key={key}><FieldHelpWords presentation={complianceFieldPresentation(key, text)} words={text} /></span>
  );
  const complianceFieldLabel = (
    label: string,
    paramId: string,
    hardcodedExtra?: string,
    useFHSSchema = true
  ) => buildComplianceFieldLabel(
    label,
    paramId,
    schemaPort,
    hardcodedExtra,
    useFHSSchema
  );
  // The converter asks for the double glazing date only when a placed window is double glazed.
  const doubleGlazed = useMemo(
    () => epcTarget && hasDoubleGlazedWindow(Object.values(elementsById), complianceSettings.hemieSettings),
    [epcTarget, elementsById, complianceSettings.hemieSettings],
  );
  const setHemieSetting = (key: string, value: string) => {
    const others = { ...complianceSettings.hemieSettings };
    delete others[key];
    setComplianceSettings({ hemieSettings: value === "" ? others : { ...others, [key]: value } });
  };
  const statedPeriod = complianceSettings.hemieSettings?.[HEMIE_DOUBLE_GLAZING_PERIOD];
  const windowsPeriodLabel = DOUBLE_GLAZING_PERIODS[String(windowsPeriod)];
  const windowsPeriodUsed = !statedPeriod && windowsPeriodLabel !== undefined;
  const windowsPeriodSource = windowsPeriodUsed ? <SourceNote>from the windows</SourceNote>
    : windowsPeriodLabel !== undefined && statedPeriod !== windowsPeriod ? (
      <ResetFieldButton align="note" label={`Use the windows: ${windowsPeriodLabel}`} hint={`Use the windows: ${windowsPeriodLabel}`}
        ariaLabel={`${HEMIE_AIR_TEST_LABELS[HEMIE_DOUBLE_GLAZING_PERIOD]}: use the windows, ${windowsPeriodLabel}`}
        onClick={() => setHemieSetting(HEMIE_DOUBLE_GLAZING_PERIOD, "")} />
    ) : null;
  // A Yes/No row the run fills when unset (templateMetadataValue): a new model shows that value as the default, and so
  // does an opened file the fill gave it to (initialValueRows), so both look the same and match the run.
  const defaultYesNo = (key: "PartO_active_cooling_required" | "KitchenExtractorHoodExternal") => {
    const value = complianceSettings[key];
    const filled = complianceSettings.initialValueRows?.includes(key) && value !== undefined;
    const given = filled ? value : templateMetadataValue(defaultsJson, key);
    return { value: filled ? undefined : value, given: typeof given === "boolean" ? given : undefined, source: "default", useLabel: "Use default" };
  };
  const complianceFieldUnit = (paramId: string, label = paramId) => {
    const presentation = complianceFieldPresentation(paramId, label);
    return presentation.unit.status === "resolved" ? presentation.unit.display : undefined;
  };

  const [activeTab, setActiveTab] = useState<"fabric" | "settings">(
    "fabric"
  );
  const [defaultsList, setDefaultsList] = useState<{
    available: string[];
    compatibility: Map<string, GlobalSettingsDefaultsCompatibility>;
    facts: Map<string, DefaultsFileFacts>;
  }>({ available: [], compatibility: new Map(), facts: new Map() });
  const { available: availableDefaults, compatibility: compatibilityMap, facts: defaultsFacts } = defaultsList;
  const [complianceSettingsExpanded, setComplianceSettingsExpanded] =
    useState(false);
  const [thermalBridgingExpanded, setThermalBridgingExpanded] = useState(false);
  const [airTightnessExpanded, setAirTightnessExpanded] = useState(false);
  const [ventilationEnvExpanded, setVentilationEnvExpanded] = useState(false);
  const [junctionPsiCsvOptions, setJunctionPsiCsvOptions] = useState<string[]>(
    []
  );
  // The name box for a new copy of Table 3.7: null while closed.
  const [junctionPsiNewName, setJunctionPsiNewName] = useState<string | null>(null);
  const junctionPsiNewNameRef = useRef<HTMLInputElement>(null);
  const [junctionPsiFileNotice, setJunctionPsiFileNotice] = useState<{ title: string; lines: string[]; tone: "error" | "info" } | null>(null);
  const junctionPsiFileInputRef = useRef<HTMLInputElement>(null);

  const defaultsCheckReady = workspaceResourcePort.availability === "available";
  const effectiveDefaultsPath =
    (defaultsPath || "").trim() || (fallbackDefaultsPath || "").trim();
  const [selectedDefaults, setSelectedDefaults] = useKeyedState(
    effectiveDefaultsPath,
    effectiveDefaultsPath
  );
  const [selectedExists, setSelectedExists] = useKeyedState<boolean | null>(
    `${effectiveDefaultsPath}\0${defaultsCheckReady ? "ready" : "unavailable"}`,
    null
  );
  const primaryZoneForSpaceLabels = useMemo(
    () => zones.find((zone) => !zone.isPlaceholder)?.id,
    [zones]
  );

  const junctionPsiFallbackPath = (junctionPsiDefaultsPath || "").trim();
  const { table37: junctionPsiShownAsDefault, label: junctionPsiFallbackLabel } = junctionPsiSource({
    junctionPsiDefaultsPath,
    junctionPsiDefaultsMap,
    junctionPsiDefaultsError,
    junctionPsiDefaultsProblems,
    junctionPsiDefaultsUnused,
  });
  const junctionPsiDropdownOptions = useMemo(() => {
    const base = junctionPsiCsvOptions.map((path) => ({
      value: path,
      label: junctionPsiFileLabel(path),
    }));
    if (
      !junctionPsiShownAsDefault &&
      !base.some((option) => option.value === junctionPsiFallbackPath)
    ) {
      base.unshift({
        value: junctionPsiFallbackPath,
        label: junctionPsiFileLabel(junctionPsiFallbackPath),
      });
    }
    // The two ways to make a file sit at the end of the same list, like an "Add from …" entry.
    return [
      { value: "", label: "Table 3.7" },
      ...base,
      { value: JUNCTION_PSI_ADD_FILE, label: "Add a ψ file" },
      { value: JUNCTION_PSI_START_FROM_TABLE_37, label: "New ψ file from Table 3.7" },
    ];
  }, [junctionPsiCsvOptions, junctionPsiFallbackPath, junctionPsiShownAsDefault]);
  const [junctionPsiFallbackExpanded] =
    useKeyedState(
      `${junctionPsiFallbackPath}\0${junctionPsiDefaultsError ?? ""}`,
      Boolean(!junctionPsiShownAsDefault || junctionPsiDefaultsError)
    );

  /** The ψ files in the folder; the shipped copy only once the user has changed its values. */
  const listJunctionPsiFiles = useCallback(async () => {
    const entries = await workspaceResourcePort.list(JUNCTION_PSI_DEFAULTS_DIR, { withKind: true });
    const paths = entries
      .filter((entry) =>
        typeof entry === "string"
          ? entry.endsWith(".csv")
          : entry.kind === "file" && entry.name.endsWith(".csv")
      )
      .map((entry) => `${JUNCTION_PSI_DEFAULTS_DIR}/${typeof entry === "string" ? entry : entry.name}`)
      .sort((left, right) => left.localeCompare(right));
    if (!paths.includes(DEFAULT_JUNCTION_PSI_CSV_RELATIVE_PATH)) return paths;
    // A shipped copy Vulcan cannot read stays listed: choosing it shows why.
    const shippedText = await workspaceResourcePort
      .readText(DEFAULT_JUNCTION_PSI_CSV_RELATIVE_PATH)
      .catch(() => undefined);
    const shipped = shippedText === undefined ? undefined : checkJunctionPsiDefaultsCsv(shippedText);
    const unchanged = shipped !== undefined && holdsOnlyTable37(shipped);
    return unchanged ? paths.filter((path) => path !== DEFAULT_JUNCTION_PSI_CSV_RELATIVE_PATH) : paths;
  }, [workspaceResourcePort]);

  // The chosen file loads again each time the group opens: the user may have edited it in the folder.
  const geometryStoreApi = useGeometryStoreApi();
  useEffect(() => {
    if (!thermalBridgingExpanded || !defaultsCheckReady) return;
    const chosen = (geometryStoreApi.getState().junctionPsiDefaultsPath || "").trim();
    if (chosen) setJunctionPsiDefaultsPath(chosen);
  }, [defaultsCheckReady, thermalBridgingExpanded, geometryStoreApi, setJunctionPsiDefaultsPath]);

  useEffect(() => {
    if (!thermalBridgingExpanded || !defaultsCheckReady) return;
    let cancelled = false;
    listJunctionPsiFiles()
      .then((paths) => {
        if (!cancelled) setJunctionPsiCsvOptions(paths);
      })
      .catch(() => {
        if (!cancelled) setJunctionPsiCsvOptions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [defaultsCheckReady, thermalBridgingExpanded, listJunctionPsiFiles]);

  /** Writes a ψ file into the folder (after the user agrees to replace one of the same name) and chooses it. */
  /** `reservedName` says what to do when the name is the one Vulcan keeps for its copy of Table 3.7. */
  const saveJunctionPsiFile = useCallback(async (path: string, text: string, reservedName: string): Promise<boolean> => {
    const label = junctionPsiFileLabel(path);
    if (path === DEFAULT_JUNCTION_PSI_CSV_RELATIVE_PATH) {
      setJunctionPsiFileNotice({ title: `Vulcan keeps this name for its copy of Table 3.7. ${reservedName}`, lines: [], tone: "error" });
      return false;
    }
    if (
      // A failed check asks too: the user's file is never replaced unasked.
      (await workspaceResourcePort.exists(path).catch(() => true)) &&
      !await ask({ title: 'Replace ψ file', message: `A ψ file named "${label}" is in the folder. Replace it?`, answer: 'Replace', danger: true })
    ) {
      return false;
    }
    try {
      await workspaceResourcePort.ensureDirectory(JUNCTION_PSI_DEFAULTS_DIR);
      await workspaceResourcePort.writeText(path, text);
    } catch {
      setJunctionPsiFileNotice({ title: `Vulcan cannot save "${label}" in your workspace folder.`, lines: [], tone: "error" });
      return false;
    }
    setJunctionPsiFileNotice(null);
    setJunctionPsiDefaultsPath(path);
    // The chosen file is always in the list, so a failed listing only leaves the other names as they were.
    try {
      setJunctionPsiCsvOptions(await listJunctionPsiFiles());
    } catch {
      // The chosen file shows; the list refreshes the next time the group opens.
    }
    return true;
  }, [listJunctionPsiFiles, setJunctionPsiDefaultsPath, workspaceResourcePort]);

  const addJunctionPsiFile = useCallback(async (file: File) => {
    const label = junctionPsiFileLabel(junctionPsiFilePath(file.name));
    let text: string;
    try {
      text = await file.text();
    } catch {
      setJunctionPsiFileNotice({ title: `Vulcan cannot read "${label}".`, lines: [], tone: "error" });
      return;
    }
    const { problems } = checkJunctionPsiDefaultsCsv(text);
    if (problems.length > 0) {
      setJunctionPsiFileNotice({
        title: `Vulcan did not add "${label}". Correct the file and add it again:`,
        lines: problems.map((problem) => problem.reason),
        tone: "error",
      });
      return;
    }
    // Codes Vulcan does not use show under the list once the file loads, as for any chosen file.
    await saveJunctionPsiFile(junctionPsiFilePath(file.name), text, "Rename the file and add it again.");
  }, [saveJunctionPsiFile]);

  const startJunctionPsiFileFromTable37 = useCallback(async (name: string) => {
    if (!junctionPsiFileStem(name)) return;
    // A refused name keeps the name box open with the name in it, so the user can change it.
    if (await saveJunctionPsiFile(junctionPsiFilePath(name), table37StartingCsv(), "Use another name.")) setJunctionPsiNewName(null);
  }, [saveJunctionPsiFile]);

  /** Shows the chosen ψ file in a new tab. */
  const openJunctionPsiFile = useCallback(async () => {
    const path = junctionPsiFallbackPath;
    if (!path) return;
    let text: string;
    try {
      text = await workspaceResourcePort.readText(path);
    } catch {
      setJunctionPsiFileNotice({ title: `Vulcan cannot read "${junctionPsiFileLabel(path)}".`, lines: [], tone: "error" });
      return;
    }
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    window.open(url, "_blank", "noopener,noreferrer");
    window.setTimeout(() => URL.revokeObjectURL(url), 120_000);
  }, [junctionPsiFallbackPath, workspaceResourcePort]);

  const sourceComparisonGlobalInfo = useMemo(
    () => {
      void sourceComparisonSnapshot.revision;
      return sourceComparisonPort.globalInfo();
    },
    [sourceComparisonPort, sourceComparisonSnapshot.revision]
  );
  const comparisonGlobalFieldIndicators =
    sourceComparisonGlobalInfo?.fieldIndicators ?? {};

  const derivedGFA = useMemo(
    () => calculateGroundFloorArea(Object.values(elementsById)),
    [elementsById]
  );
  const derivedLW = useMemo(
    () =>
      calculateDwellingLengthWidthFromGroundElements(
        Object.values(elementsById)
      ),
    [elementsById]
  );
  const dwellingDetailsSuggestion = useMemo(
    () => calculateDwellingDetailsSuggestion(Object.values(elementsById)),
    [elementsById]
  );
  // A file's build type the editor cannot hold (an HEM:EPC built form) is shown and saved as is.
  const fileBuildType =
    complianceSettings.unreadMetadataRows?.General_build_type || undefined;
  // The floors cannot tell house from flat (a ground-floor flat stands on the ground too): the
  // assessor states it, or HEM:EPC's converter works it out from the party walls.
  const effectiveBuildType = complianceSettings.build_type;
  const buildTypes = targetBuildTypes(targetRoot);
  const shownBuildType = complianceSettings.build_type ?? fileBuildType;
  const effectiveStoreysInDwelling =
    complianceSettings.storeys_in_dwelling ??
    dwellingDetailsSuggestion.storeysInDwelling;
  // The built form the conversion works out from the party walls (HEM:EPC).
  const convertedBuiltForm = useGeometryStore((state) => state.targetValidation?.builtForm);
  const drawnSize = useGeometryStore((state) => state.targetValidation?.drawnSize);
  const storeysFromConversion = constructionBands;
  const effectiveStoreyOfDwelling =
    complianceSettings.storey_of_dwelling ??
    dwellingDetailsSuggestion.storeyOfDwelling;
  // An upper flat is often drawn on F1, where every plan starts: F1 with no floor on the ground does not say its storey.
  const drawnStoreyOfDwelling = dwellingDetailsSuggestion.storeyOfDwelling;
  const storeyOnlyFromF1 = drawnStoreyOfDwelling === 1 && !dwellingDetailsSuggestion.hasGroundElement;
  const overAnotherHome = isHouseType(shownBuildType) !== true && (effectiveStoreyOfDwelling ?? 1) > 1 && !dwellingDetailsSuggestion.hasGroundElement;
  const isBuildTypeManual = complianceSettings.build_type !== undefined;
  const isStoreysInDwellingManual =
    !storeysFromConversion && complianceSettings.storeys_in_dwelling !== undefined;
  const isStoreyOfDwellingManual =
    complianceSettings.storey_of_dwelling !== undefined;

  const suggestedVentHeight = useMemo(
    () =>
      calculateSuggestedVentilationHeight(Object.values(elementsById), floors, { offset: globalOrientationOffset }),
    [elementsById, floors, globalOrientationOffset]
  );
  const isVentHeightManualOverride =
    complianceSettings.AirPermeability_ventilation_zone_height !== undefined;
  // Where the target derives the height (an existing building), it is the converter's, which the
  // live target check reports; the editor's sum of storey heights is not used there.
  const ventHeightFromConverter = derivedRows.has("AirPermeability_ventilation_zone_height");
  const convertedVentHeight = useGeometryStore((state) => state.targetValidation?.ventilationZoneHeight);
  const shownVentHeight = ventHeightFromConverter ? convertedVentHeight ?? 0 : suggestedVentHeight;
  const drawnVentBaseHeight = useMemo(
    () =>
      calculateSuggestedVentilationBaseHeight(
        Object.values(elementsById),
        floors,
        {
          buildType: effectiveBuildType,
          storeysInDwelling: effectiveStoreysInDwelling,
          storeyOfDwelling: effectiveStoreyOfDwelling,
          ventilationZoneHeight: complianceSettings.AirPermeability_ventilation_zone_height,
        }
      ),
    [
      elementsById,
      floors,
      effectiveBuildType,
      effectiveStoreysInDwelling,
      effectiveStoreyOfDwelling,
      complianceSettings.AirPermeability_ventilation_zone_height,
    ]
  );
  // On an existing building the converter replaces a height below the ground with its lowest storey's (`hemie.rs`), so that one is shown.
  const statedVentBaseHeight = complianceSettings.Ventilation_ventilation_zone_base_height;
  const sentVentBaseHeight = constructionBands && Math.min(drawnVentBaseHeight, statedVentBaseHeight ?? 0) < 0
    ? rowDerivedDefaults(convertedDerived, "/InfiltrationVentilation")?.ventilation_zone_base_height as number | undefined : undefined;
  const suggestedVentBaseHeight = sentVentBaseHeight ?? drawnVentBaseHeight;
  const isVentBaseHeightManualOverride = statedVentBaseHeight !== undefined && !(constructionBands && statedVentBaseHeight < 0);

  const loadDefaultsList = useCallback(async (): Promise<{
    available: string[];
    compatibility: Map<string, GlobalSettingsDefaultsCompatibility>;
    facts: Map<string, DefaultsFileFacts>;
  }> => {
    if (!defaultsCheckReady) {
      return { available: [], compatibility: new Map(), facts: new Map() };
    }
    try {
      const fromDefaultsDirectory = await listJsonFilesRecursively(
        workspaceResourcePort,
        "input/defaults"
      );
      const effective = effectiveDefaultsPath;
      const extras: string[] = [];
      if (
        effective &&
        (await workspaceResourcePort.exists(effective).catch(() => false))
      ) {
        extras.push(effective);
      }
      if (
        fallbackDefaultsPath &&
        effective !== fallbackDefaultsPath &&
        (await workspaceResourcePort
          .exists(fallbackDefaultsPath)
          .catch(() => false))
      ) {
        extras.push(fallbackDefaultsPath);
      }
      const sorted = [...new Set([...fromDefaultsDirectory, ...extras])].sort(
        (left, right) => {
          const leftName = left.split("/").pop() || left;
          const rightName = right.split("/").pop() || right;
          if (leftName !== rightName) return leftName.localeCompare(rightName);
          return left.localeCompare(right);
        }
      );
      const nextCompatibility = new Map<
        string,
        GlobalSettingsDefaultsCompatibility
      >();
      const facts = new Map<string, DefaultsFileFacts>();
      // A pinned target runs only its own defaults, byte for byte (target preparation checks the hash).
      const pinnedText = pinnedDefaultsPath
        ? await workspaceResourcePort.readText(pinnedDefaultsPath).catch(() => undefined)
        : undefined;
      for (const path of sorted) {
        let text: string;
        try {
          text = await workspaceResourcePort.readText(path);
        } catch {
          if (inspectDefaultsCompatibility) {
            nextCompatibility.set(path, {
              warnings: ["File cannot be read"],
              foundTypes: [],
              hasRequiredRootSections: false,
            });
          }
          continue;
        }
        if (inspectDefaultsCompatibility) nextCompatibility.set(path, inspectDefaultsCompatibility(text));
        facts.set(path, {
          family: defaultsFileFamily(text),
          runsOnTarget: pinnedText === undefined ? undefined : text === pinnedText,
        });
      }
      return { available: sorted, compatibility: nextCompatibility, facts };
    } catch (error) {
      console.warn("[GlobalSettingsModal] refresh defaults failed", error);
      return { available: [], compatibility: new Map(), facts: new Map() };
    }
  }, [
    defaultsCheckReady,
    effectiveDefaultsPath,
    fallbackDefaultsPath,
    inspectDefaultsCompatibility,
    pinnedDefaultsPath,
    workspaceResourcePort,
  ]);

  // The target's fabric files: an EPC target lists HEM:EPC files, any other the FHS ones. Files for
  // another target, and files with no model in them, are left out; the file in use always shows, first.
  const defaultsListForDisplay = useMemo(() => {
    const effective = (selectedDefaults || effectiveDefaultsPath).trim();
    const family = epcTarget ? "epc" : "fhs";
    const filtered = availableDefaults.filter((path) => path !== effective && defaultsFacts.get(path)?.family === family);
    return effective ? [effective, ...filtered] : filtered;
  }, [
    availableDefaults,
    defaultsFacts,
    effectiveDefaultsPath,
    selectedDefaults,
    epcTarget,
  ]);

  useEffect(() => {
    if (!defaultsCheckReady) return;
    let cancelled = false;
    const effective = effectiveDefaultsPath;
    if (!effective) return;
    workspaceResourcePort
      .exists(effective)
      .then((exists) => {
        if (!cancelled) setSelectedExists(exists);
      })
      .catch(() => {
        if (!cancelled) setSelectedExists(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    defaultsCheckReady,
    effectiveDefaultsPath,
    setSelectedExists,
    workspaceResourcePort,
  ]);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    void loadDefaultsList().then((next) => {
      if (!cancelled) setDefaultsList(next);
    });
    return () => {
      cancelled = true;
    };
  }, [
    isOpen,
    loadDefaultsList,
  ]);

  const defaultsTabIndicator = useMemo<GlobalSettingsIndicator | null>(() => {
    if (!effectiveDefaultsPath) {
      return {
        variant: "error",
        issues: ["No defaults file is selected."],
      };
    }
    if (selectedExists !== false) return null;
    return {
      variant: "error",
      issues: [
        `Defaults file not found: ${defaultsFileLabel(
          selectedDefaults || effectiveDefaultsPath
        )}`,
      ],
    };
  }, [effectiveDefaultsPath, selectedDefaults, selectedExists]);
  // The Fabric tab's dot: its defaults file problem, and the run blockers one of its preset rows fixes.
  const presetBlockerGroups = usePresetBlockers(runBlockerItems);
  const fabricTabIndicator = useMemo<GlobalSettingsIndicator | null>(() => mergeIndicators(defaultsTabIndicator, presetBlockerGroups.length
    ? { variant: "error", issues: presetBlockerGroups.map((group) => `${group.preset.heading}: ${presetBlockerText(group)}`) }
    : null), [defaultsTabIndicator, presetBlockerGroups]);

  // The defaults file a model cannot run with, in words, with the way back to the target's own file.
  const defaultsFileProblem = !defaultsCheckReady
    ? undefined
    : !effectiveDefaultsPath
      ? "This model has no defaults file."
      : selectedExists === false
        ? `The defaults file "${defaultsFileLabel(effectiveDefaultsPath)}" is missing.`
        : defaultsFacts.get(effectiveDefaultsPath)?.runsOnTarget === false
          ? defaultsFacts.get(effectiveDefaultsPath)?.family === (epcTarget ? "epc" : "fhs")
            ? `The defaults file "${defaultsFileLabel(effectiveDefaultsPath)}" differs from the one this HEM version runs, so the model does not run.`
            : `The defaults file "${defaultsFileLabel(effectiveDefaultsPath)}" is for another target, so the model does not run.`
          : undefined;

  // Each blocking setting with the field it belongs to: the field, its section and the tab mark it.
  const allRequiredRows = useMemo(() => {
    const issues: GlobalSettingsFieldIssue[] = [];
    // Every model-input row the save would leave out: the same check that blocks the model.
    issues.push(...unsetMetadataInputRows(
      { zones, elementsById, spaceLabelsById, spaceLabelIds, complianceSettings, floors, globalOrientationOffset, elements: Object.values(elementsById) },
      targetRoot,
      defaultsJson,
      { requiredMetadataRows, storeyBuildTypes, desnzDefaultRows, derivedMetadataRows, constructionBands },
    ));
    // HEM:EPC takes no bedroom as one, with its notice (`epc_mappings.rs`): only HEM:FHS refuses it.
    const bedroomCountIssue = fhsInputRules ? fhsBedroomCountIssue(complianceSettings.NumberOfBedrooms) : undefined;
    if (bedroomCountIssue) {
      issues.push({ key: "NumberOfBedrooms", message: bedroomCountIssue, severity: "error" });
    }
    const oneBedroom = oneBedroomCountWarning(
      complianceSettings.NumberOfBedrooms,
      zones.filter((zone) => !zone.isPlaceholder).reduce((sum, zone) => sum + (zone.floorArea || 0), 0),
      aggregateDwellingCounts(spaceLabelIds.flatMap((id) => spaceLabelsById[id] ?? []), dwellingCountZoneIds(zones)).hasLabelledFootprints,
    );
    if (oneBedroom) issues.push({ key: "NumberOfBedrooms", message: oneBedroom, severity: "warning" });
    if (
      typeof effectiveStoreysInDwelling === "number" &&
      effectiveStoreysInDwelling < 1
    ) {
      issues.push({ key: "General_storeys_in_dwelling", message: "Storeys in dwelling must be at least 1.", severity: "error" });
    }
    if (
      showStoreysInBuilding &&
      buildTypeHasStoreyRows(targetRoot, shownBuildType, storeyBuildTypes) &&
      typeof complianceSettings.storeys_in_building === "number"
    ) {
      if (complianceSettings.storeys_in_building < 1) {
        issues.push({ key: "General_storeys_in_building", message: "Storeys in building must be at least 1.", severity: "error" });
      } else if (
        typeof effectiveStoreysInDwelling === "number" &&
        complianceSettings.storeys_in_building < effectiveStoreysInDwelling
      ) {
        issues.push({
          key: "General_storeys_in_building",
          message: "Storeys in building should be greater than or equal to storeys in dwelling.",
          severity: "error",
        });
      }
    }
    if (complianceSettings.ColdWaterSource === undefined) {
      issues.push({ key: "ColdWaterSource", message: `Global Settings: ${REQUIRED_SETTINGS_LABELS.ColdWaterSource} is not set. ${settingsVerb("ColdWaterSource")} a value in Global Settings.`,
        // Required on HEM:EPC; elsewhere the converter takes its default and the run goes ahead.
        severity: requiredMetadataRows?.includes("ColdWaterSource") ? "error" : "warning" });
    }
    // One message per setting: a required row is also an unset model-input row.
    return issues.filter((issue, index) => issues.findIndex((other) => other.key === issue.key) === index);
  }, [
    complianceSettings,
    shownBuildType,
    effectiveStoreysInDwelling,
    elementsById,
    floors,
    globalOrientationOffset,
    spaceLabelIds,
    spaceLabelsById,
    targetRoot,
    defaultsJson,
    requiredMetadataRows,
    storeyBuildTypes,
    showStoreysInBuilding,
    desnzDefaultRows,
    derivedMetadataRows,
    constructionBands,
    fhsInputRules,
    zones,
  ]);

  // Red means the run is blocked: a row the converter fills from the defaults template is a warning.
  const fhsRequiredRows = useMemo(() => allRequiredRows.filter((row) => row.severity === "error"), [allRequiredRows]);
  const requiredRowWarnings = useMemo(
    () => allRequiredRows.flatMap((row) => row.severity === "warning" ? [inGlobalSettingsWords(row.message)] : []),
    [allRequiredRows],
  );
  const fhsComplianceRequiredIssues = useMemo(() => fhsRequiredRows.map((row) => row.message), [fhsRequiredRows]);
  // The message at each field, in Global Settings' own words.
  const fieldIssues = useMemo(
    () => Object.fromEntries(fhsRequiredRows.map((row) => [row.key, atFieldWords(row.message)])) as Record<string, string | undefined>,
    [fhsRequiredRows],
  );
  // Blocking settings per section, as the section's count: the HEM:EPC form groups Property apart from Dwelling.
  const requiredRowsIn = (section: "property" | "dwelling" | "airTightness" | "ventilation") =>
    fhsRequiredRows.filter((row) => {
      const own = globalSettingsFieldSection(row.key) ?? "dwelling";
      if (section === "property") return epcTarget && EPC_PROPERTY_ROWS.has(row.key);
      if (section === "dwelling") return (own === "dwelling" || own === "target") && !(epcTarget && EPC_PROPERTY_ROWS.has(row.key));
      return own === section;
    });
  const requiredBadge = (section: Parameters<typeof requiredRowsIn>[0]) => requiredCountIn(section) > 0 ? (
    <span aria-hidden title={`${requiredCountIn(section)} blocking issue(s)`} style={{ ...collapsedIssueBadgeBaseStyle, ...collapsedIssueBadgeStyles.error, marginLeft: 8 }}>{requiredCountIn(section)}</span>
  ) : null;
  const requiredCountIn = (section: Parameters<typeof requiredRowsIn>[0]) => requiredRowsIn(section).length;
  // A blocking setting whose field shows no message of its own keeps its message in the section's strip.
  const unmarkedIssuesIn = (section: Parameters<typeof requiredRowsIn>[0]) =>
    requiredRowsIn(section).flatMap((row) => FIELD_MESSAGE_KEYS.has(row.key) || /^(NumberOf|Appliances_)/.test(row.key) ? [] : [inGlobalSettingsWords(row.message)]);

  const comparisonGlobalSections = useMemo(() => ({
    compliance: sourceComparisonGlobalInfo?.sectionItems.compliance ?? [],
    airTightness: sourceComparisonGlobalInfo?.sectionItems.airTightness ?? [],
    ventilation: sourceComparisonGlobalInfo?.sectionItems.ventilation ?? [],
    other: sourceComparisonGlobalInfo?.sectionItems.other ?? [],
  }), [sourceComparisonGlobalInfo]);
  const complianceComparisonIssues = useMemo(
    () => [...comparisonGlobalSections.compliance, ...comparisonGlobalSections.other],
    [comparisonGlobalSections]
  );
  const dwellingCountSpaceLabelMismatchState = useMemo(
    () =>
      getDwellingCountSpaceLabelMismatchState(
        zones,
        spaceLabelIds,
        spaceLabelsById,
        complianceSettings
      ),
    [complianceSettings, spaceLabelIds, spaceLabelsById, zones]
  );
  const dwellingCountVersusSpaceLabelWarnings = useMemo(
    () =>
      dwellingCountSpaceLabelMismatchState.mismatches.map(dwellingCountMismatchWarning),
    [dwellingCountSpaceLabelMismatchState.mismatches]
  );
  const globalSettingsWarnings = useMemo(
    () =>
      collectGlobalSettingsWarnings({
        elements: elementIds.flatMap((id) => elementsById[id] ?? []),
        floors,
        complianceSettings,
        storeysFromConversion: constructionBands,
        targetRoot,
      }).map((warning) => warning.message),
    [
      targetRoot,
      constructionBands,
      complianceSettings,
      elementsById,
      elementIds,
      floors,
    ]
  );
  const globalSettingsWarningIssues = useMemo(
    () => [...dwellingCountVersusSpaceLabelWarnings, ...globalSettingsWarnings, ...requiredRowWarnings],
    [dwellingCountVersusSpaceLabelWarnings, globalSettingsWarnings, requiredRowWarnings]
  );
  // Every warning, for the tab and section counts: a warning shown at its own field is not repeated in the strip.
  const allSettingsWarnings = useMemo(
    () => [...globalSettingsWarningIssues, ...(heatingControlWarning ? [heatingControlWarning] : [])],
    [globalSettingsWarningIssues, heatingControlWarning]
  );
  // Room counts describe the dwelling, so they span every non-placeholder zone
  // (a two-zone FHS model keeps its bedrooms in "Rest of Dwelling").
  const dwellingRoomCounts = useMemo(() => {
    const labels = spaceLabelIds
      .map((id) => spaceLabelsById[id])
      .filter((label): label is NonNullable<typeof label> => !!label);
    const result = aggregateDwellingCounts(labels, dwellingCountZoneIds(zones));
    return result.hasLabelledFootprints ? result.dwellingCounts : null;
  }, [spaceLabelIds, spaceLabelsById, zones]);
  const applyAllRoomCountsFromSpaceLabels = useCallback(() => {
    if (!primaryZoneForSpaceLabels || !dwellingRoomCounts) return;
    setComplianceSettings(fullDwellingCountsCompliancePatch(dwellingRoomCounts));
  }, [primaryZoneForSpaceLabels, dwellingRoomCounts, setComplianceSettings]);
  const settingsTabIndicator = useMemo<GlobalSettingsIndicator | null>(() => {
    if (fhsComplianceRequiredIssues.length > 0) {
      return { variant: "error", issues: fhsComplianceRequiredIssues, focusKey: fhsRequiredRows[0]?.key };
    }
    if (allSettingsWarnings.length > 0) {
      return { variant: "warning", issues: allSettingsWarnings };
    }
    const informational = Object.values(comparisonGlobalSections).flat();
    return informational.length > 0
      ? { variant: "info", issues: informational }
      : null;
  }, [comparisonGlobalSections, fhsComplianceRequiredIssues, fhsRequiredRows, allSettingsWarnings]);
  const indicator = useMemo<GlobalSettingsIndicator | null>(() => {
    const merged = mergeIndicators(defaultsTabIndicator ? { ...defaultsTabIndicator, focusKey: "DefaultsPath" } : null, settingsTabIndicator);
    return preparationError ? mergeIndicators({ variant: "error", issues: [preparationError] }, merged) : merged;
  }, [defaultsTabIndicator, settingsTabIndicator, preparationError]);
  useEffect(() => {
    onIndicatorChange?.(indicator);
  }, [indicator, onIndicatorChange]);

  const titleId = useId();
  const containerRef = useRef<HTMLDialogElement | null>(null);
  // A control that goes while it has focus (a menu item, a row's Remove) leaves focus on the page, outside the
  // dialog's key handler: Escape there still closes the dialog. Focus anywhere else is another dialog's, and so is
  // Escape while another dialog (the Defaults editor) is open over this one.
  const onCloseRef = useRef(onClose);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    if (!isOpen) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.activeElement && document.activeElement !== document.body) return;
      if (!isTopModal(containerRef.current)) return;
      onCloseRef.current();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [isOpen]);
  // The tabs share one scrolling body: each tab opens at its top (a field asked for scrolls there after).
  const bodyRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [activeTab]);
  // Focus lands inside the dialog on open so Escape reaches its key handler.
  const attachContainer = useCallback((el: HTMLDialogElement | null) => {
    containerRef.current = el;
    // Re-attached (a new model's first renders), it keeps a field's focus.
    if (el && !el.contains(document.activeElement)) el.focus();
  }, []);

  // focusFieldKey: a new request opens its tab and section during render; the effect
  // then scrolls to and focuses the field, also when they were already open.
  const focusRequest = isOpen ? focusFieldKey ?? null : null;
  const [focusRequestOpened, setFocusRequestOpened] = useKeyedState(focusRequest ?? "", false);
  if (focusRequest && !focusRequestOpened) {
    setFocusRequestOpened(true);
    const section = globalSettingsFieldSection(focusRequest);
    if (section) {
      setActiveTab(section === "fabric" ? "fabric" : "settings");
      if (section === "dwelling") setComplianceSettingsExpanded(true);
      if (section === "airTightness") setAirTightnessExpanded(true);
      // Distant shading is read out above Site's More.
      if (section === "ventilation" && focusRequest !== "HEMIE_distant_shading") setVentilationEnvExpanded(true);
      if (section === "thermalBridging") setThermalBridgingExpanded(true);
    }
  }
  useEffect(() => {
    const container = containerRef.current;
    if (!focusRequest || !container) return;
    const fieldSelector = `[data-field-key="${CSS.escape(focusRequest)}"]`;
    const target =
      container.querySelector(fieldSelector)
      ?? container.querySelector(`[data-field-section="${globalSettingsFieldSection(focusRequest)}"]`);
    target?.scrollIntoView?.({ block: "center" });
    // The field (its label and control) highlighted for a moment, so the eye finds where a signpost or error sent it.
    const field = target?.closest(".standard-input-container, .standard-dropdown-container") ?? target;
    field?.setAttribute("data-signposted", "");
    const unmark = window.setTimeout(() => field?.removeAttribute("data-signposted"), 2400);
    // A labelled input, else a field's segmented answer, else its own buttons (the pathway switch).
    const control = target?.closest("label")?.control
      ?? (target?.matches(fieldSelector) ? target.querySelector<HTMLElement>("[data-segmented-control] button") ?? target.querySelector<HTMLElement>("button") : null);
    control?.focus({ preventScroll: true });
    // A second signpost within the moment leaves no first field outlined.
    return () => {
      window.clearTimeout(unmark);
      field?.removeAttribute("data-signposted");
    };
  }, [focusRequest]);
  // Closed, the modal only reports its indicator (above); the form below is built when open.
  if (!isOpen || typeof document === "undefined") return null;
  /** A build type pick: the target's suggestion is stored as unset, and the user's choice replaces the file's. */
  const setBuildType = (value: string) => {
            if (value === shownBuildType) return;
            const next =
              value === ""
                ? undefined
                : value;
            const patch: Parameters<
              typeof setComplianceSettings
            >[0] = {
              build_type: next,
            };
            const nextEffectiveBuildType = next;
            if (nextEffectiveBuildType !== undefined && !buildTypeHasStoreyRows(targetRoot, nextEffectiveBuildType, storeyBuildTypes)) {
              // Only a storey value that is there: a write takes the row from the file (`fileRowsAfterWrite`).
              if (complianceSettings.storey_of_dwelling !== undefined) patch.storey_of_dwelling = undefined;
              if (complianceSettings.storeys_in_building !== undefined) patch.storeys_in_building = undefined;
            }
            setComplianceSettings(patch);
  };
  // In a postcode area that spans two nations, the model states the nation, on any target (Part O reads it). It goes under the Postcode.
  const nationField = borderArea ? (
        <StandardDropdown
          label={helpLabel("Nation", HEMIE_NATION)}
          value={complianceSettings.hemieSettings?.[HEMIE_NATION] ?? ""}
          onChange={(value) => {
            const others = { ...complianceSettings.hemieSettings };
            delete others[HEMIE_NATION];
            setComplianceSettings({ hemieSettings: value ? { ...others, [HEMIE_NATION]: value } : others });
          }}
          options={NATIONS.map((nation) => ({ value: nation, label: nation }))}
          placeholder="Choose the nation"
          helperText={`Postcode area ${borderArea} spans two nations.`}
          variant="ghost"
          size="md"
        />
  ) : null;
  // A flat or maisonette's storey rows, where the target takes them.
  const storeyRowFields = buildTypeHasStoreyRows(targetRoot, shownBuildType, storeyBuildTypes) ? (
                          <>
                            {showStoreyOfDwelling && (
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: "var(--spacing-xs)",
                              }}
                            >
                              <StandardInput
                                type="number"
                                integer
                                unit={complianceFieldUnit("General_storey_of_dwelling", "Storey of dwelling")}
                                label={
                                  <div
                                    style={{
                                      display: "flex",
                                      alignItems: "center",
                                      gap: "6px",
                                      flexWrap: "wrap",
                                    }}
                                  >
                                    {complianceFieldLabel(
                                      "Storey of dwelling",
                                      "General_storey_of_dwelling",
                                      dwellingDetailsSuggestion.explanation
                                    )}
                                  </div>
                                }
                                labelExtra={<SourceTag shown={isStoreyOfDwellingManual && storeyOnlyFromF1 ? undefined : drawnStoreyOfDwelling} overridden={isStoreyOfDwellingManual}
                                  fieldLabel="Storey of dwelling" note="from the floors drawn" useLabel="Use the floors drawn" onUse={() => setComplianceSettings({ storey_of_dwelling: undefined })} />}
                                value={
                                  effectiveStoreyOfDwelling?.toString() || ""
                                }
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  if (raw === "") {
                                    setComplianceSettings({
                                      storey_of_dwelling: undefined,
                                    });
                                    return;
                                  }
                                  const val = Number(raw);
                                  setComplianceSettings({
                                    storey_of_dwelling:
                                      val ===
                                      dwellingDetailsSuggestion.storeyOfDwelling
                                        ? undefined
                                        : val,
                                  });
                                }}
                                placeholder={dwellingDetailsSuggestion.storeyOfDwelling?.toString() ?? "—"}
                                helperText={epcTarget ? "The ground floor is 1." : undefined}
                                variant="ghost"
                                size="md"
                                error={fieldIssues["General_storey_of_dwelling"]}
                              />
                            </div>
                            )}

                            {showStoreysInBuilding && (
                            <StandardInput
                              type="number"
                              integer
                              unit={complianceFieldUnit("General_storeys_in_building", "Storeys in building")}
                              label={complianceFieldLabel(
                                "Storeys in building",
                                "General_storeys_in_building"
                              )}
                              value={
                                complianceSettings.storeys_in_building?.toString() ||
                                ""
                              }
                              onChange={(e) => {
                                const raw = e.target.value;
                                const val =
                                  raw === ""
                                    ? undefined
                                    : Number(raw);
                                setComplianceSettings({
                                  storeys_in_building: val,
                                });
                              }}
                              placeholder="Required for flats"
                              variant="ghost"
                              size="md"
                              error={fieldIssues["General_storeys_in_building"]}
                            />
                            )}
                          </>
  ) : null;
  const joinPartsRow = complianceSettings.ContextShadingJoinParts || joinPartsNeeded ? (
    <div style={{ marginTop: "var(--spacing-md)" }}>
    <YesNoField label={CONTEXT_SHADING_JOIN_PARTS_LABEL} fieldKey="ContextShadingJoinParts"
      value={complianceSettings.ContextShadingJoinParts}
      onChange={(value) => setComplianceSettings({ ContextShadingJoinParts: value })} />
    <div style={EPC_HELP}>When HEM needs fewer segments, this joins neighbouring parts of one object at the nearer distance.</div>
    </div>
  ) : null;
  // Thermal bridging defaults: every target but an existing building's, which takes none.
  const thermalBridgingSection = constructionBands ? null : (
              <div
                data-field-section="thermalBridging"
                style={{
                  marginTop: "var(--spacing-md)",
                  borderTop: "1px solid var(--border-subtle)",
                  paddingTop: "var(--spacing-md)",
                }}
              >
                <button
                  type="button"
                  className="btn-bare"
                  aria-expanded={thermalBridgingExpanded}
                  onClick={() =>
                    setThermalBridgingExpanded(!thermalBridgingExpanded)
                  }
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    cursor: "pointer",
                    padding: "var(--spacing-sm)",
                    borderRadius: "var(--radius-md)",
                    background: thermalBridgingExpanded
                      ? "var(--bg-secondary)"
                      : "transparent",
                    transition: "var(--transition-colors)",
                  }}
                >
                  <span
                    style={{
                      fontWeight: "var(--font-weight-semibold)",
                      fontSize: "var(--font-size-md)",
                      flex: "1 1 auto",
                      minWidth: 0,
                    }}
                  >
                    Thermal bridging
                  </span>
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    style={{
                      transform: thermalBridgingExpanded
                        ? "rotate(180deg)"
                        : "rotate(0deg)",
                      transition: "transform var(--transition-normal) ease",
                      flexShrink: 0,
                    }}
                  >
                    <path
                      d="M6 9l6 6 6-6"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>

                {thermalBridgingExpanded && (
                  <div
                    style={{
                      padding: "var(--spacing-md)",
                      display: "flex",
                      flexDirection: "column",
                      gap: "var(--spacing-md)",
                    }}
                  >
                    {externalDetailProfileSection}

                    <GroupAccordion flush label="Fallback ψ source" hint={junctionPsiFallbackLabel} reveal={focusRequest === "JunctionPsiDefaultsPath" ? focusRequest : junctionPsiFallbackExpanded ? "stated" : ""}>
                      <div
                        style={{
                          marginTop: 10,
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                        }}
                      >
                        {!junctionPsiShownAsDefault && (
                          <div
                            style={{
                              fontSize: 11,
                              color: "var(--text-secondary)",
                            }}
                          >
                            For a junction that the file does not list, Vulcan uses the Table 3.7 value.
                          </div>
                        )}
                        {defaultsCheckReady ? (
                          <div
                            style={{
                              display: "flex",
                              flexDirection: "column",
                              gap: 8,
                              alignItems: "stretch",
                            }}
                          >
                              <StandardDropdown
                                hint={`Vulcan keeps ψ files in input › ${JUNCTION_PSI_DEFAULTS_FOLDER} in your workspace folder. Edit a file there to change its values.`}
                                aria-label="Fallback ψ source"
                                value={junctionPsiShownAsDefault ? "" : junctionPsiFallbackPath}
                                onChange={(v) => {
                                  setJunctionPsiFileNotice(null);
                                  if (v === JUNCTION_PSI_ADD_FILE) {
                                    junctionPsiFileInputRef.current?.click();
                                  } else if (v === JUNCTION_PSI_START_FROM_TABLE_37) {
                                    setJunctionPsiNewName("");
                                    window.setTimeout(() => junctionPsiNewNameRef.current?.focus(), 0);
                                  } else {
                                    setJunctionPsiDefaultsPath(v || undefined);
                                  }
                                }}
                                options={junctionPsiDropdownOptions}
                                variant="ghost"
                                size="md"
                              />
                            {junctionPsiNewName !== null && (
                              <div className="element-editor-preset-actions">
                                <input
                                  ref={junctionPsiNewNameRef}
                                  type="text"
                                  aria-label="Name of the new ψ file"
                                  className="standard-input standard-input-md standard-input-ghost"
                                  placeholder="Name of the new ψ file"
                                  value={junctionPsiNewName}
                                  onChange={(event) => setJunctionPsiNewName(event.target.value)}
                                  onKeyDown={(event) => {
                                    if (event.key === "Enter") void startJunctionPsiFileFromTable37(junctionPsiNewName);
                                    if (event.key === "Escape") {
                                      event.preventDefault();
                                      setJunctionPsiNewName(null);
                                    }
                                  }}
                                  style={{ flex: "1 1 auto", minWidth: 0 }}
                                />
                                <Tooltip tier="hint">
                                <button
                                  type="button"
                                  className="preset-icon-btn preset-icon-btn-confirm"
                                  aria-label="Make the copy"
                                  disabled={!junctionPsiFileStem(junctionPsiNewName)}
                                  onClick={() => void startJunctionPsiFileFromTable37(junctionPsiNewName)}
                                >
                                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                    <polyline points="20 6 9 17 4 12" />
                                  </svg>
                                </button>
                                </Tooltip>
                                <Tooltip tier="hint">
                                <button
                                  type="button"
                                  className="preset-icon-btn"
                                  aria-label="Cancel"
                                  onClick={() => setJunctionPsiNewName(null)}
                                >
                                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                    <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
                                  </svg>
                                </button>
                                </Tooltip>
                              </div>
                            )}
                            <div
                              style={{
                                display: "flex",
                                flexWrap: "wrap",
                                gap: 8,
                                alignItems: "center",
                              }}
                            >
                              {!junctionPsiShownAsDefault && (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-small"
                                  onClick={() => void openJunctionPsiFile()}
                                >
                                  View
                                </button>
                              )}
                              <input
                                ref={junctionPsiFileInputRef}
                                type="file"
                                aria-hidden="true"
                                tabIndex={-1}
                                accept=".csv"
                                style={{ display: "none" }}
                                onChange={(event) => {
                                  const file = event.target.files?.[0];
                                  event.target.value = "";
                                  if (file) void addJunctionPsiFile(file);
                                }}
                              />
                              {junctionPsiDefaultsLoading && (
                                <span
                                  style={{
                                    fontSize: 11,
                                    color: "var(--text-muted)",
                                  }}
                                >
                                  Loading…
                                </span>
                              )}
                            </div>
                            {junctionPsiFileNotice ? (
                              <div
                                role={junctionPsiFileNotice.tone === "error" ? "alert" : "status"}
                                style={{
                                  fontSize: 11,
                                  color: junctionPsiFileNotice.tone === "error" ? "var(--text-danger, #f87171)" : "var(--text-secondary)",
                                }}
                              >
                                <div>{junctionPsiFileNotice.title}</div>
                                {junctionPsiFileNotice.lines.length > 0 && (
                                  <ul style={{ margin: "4px 0 0", paddingLeft: 16 }}>
                                    {junctionPsiFileNotice.lines.map((line) => (
                                      <li key={line}>{line}</li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                            ) : null}
                            {junctionPsiDefaultsError ? (
                              <div
                                style={{
                                  fontSize: 11,
                                  color: "var(--text-danger, #f87171)",
                                }}
                              >
                                {junctionPsiDefaultsError}
                              </div>
                            ) : null}
                            {junctionPsiDefaultsProblems.length > 0 && (
                              <div style={{ fontSize: 11, color: "var(--text-warning, #f59e0b)" }}>
                                <div>{`Vulcan uses "${junctionPsiFallbackLabel}", but some lines have problems:`}</div>
                                <ul style={{ margin: "4px 0 0", paddingLeft: 16 }}>
                                  {junctionPsiDefaultsProblems.map((problem) => (
                                    <li key={problem.reason}>{`${problem.reason} ${problem.effect}`}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                            {junctionPsiDefaultsUnused.length > 0 && (
                              <div style={{ fontSize: 11, color: "var(--text-secondary)" }}>
                                {`Vulcan does not use the lines for ${junctionPsiDefaultsUnused.join(", ")}, because they are not junction types in Table 3.7.`}
                              </div>
                            )}
                          </div>
                        ) : (
                          <div
                            style={{ fontSize: 11, color: "var(--text-muted)" }}
                          >
                            Open a workspace folder to use a ψ file of your own.
                          </div>
                        )}
                      </div>
                    </GroupAccordion>
                  </div>
                )}
              </div>
  );
  const surveyFields = (
    <>
      <StandardInput
        type="text"
        label={helpLabel("Property postcode", "Postcode")}
        value={propertyPostcode ?? ""}
        onChange={(event) => {
          const value = event.target.value.toUpperCase();
          setPropertyPostcode(value || undefined);
        }}
        placeholder="e.g. MK40 1AA"
        autoComplete="postal-code"
        variant="ghost"
        size="md"
        error={fieldIssues["Postcode"]}
      />
      {nationField}

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "var(--spacing-xs)",
        }}
      >
        <SettingsDropdown row="General_build_type" issues={fieldIssues}
          label={
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "6px",
                flexWrap: "wrap",
              }}
            >
              {complianceFieldLabel(
                "Build type",
                "General_build_type",
                dwellingDetailsSuggestion.explanation
              )}
            </div>
          }
          labelExtra={derivedRows.has("General_build_type") ? <SourceNote>from the party walls</SourceNote> : null}
          value={shownBuildType || ""}
          onChange={setBuildType}
          options={[
            // Unset: "—" where the party walls give it once the model converts.
            { value: "", label: derivedRows.has("General_build_type") ? "—" : "Choose" },
            ...buildTypes.map((type) => ({ value: type, label: buildTypeLabel(type) })),
            ...(fileBuildType && !complianceSettings.build_type && !buildTypes.includes(fileBuildType)
              ? [{ value: fileBuildType, label: fileBuildType }]
              : []),
          ]}
          placeholder="Choose"
          size="md"
        />
      </div>
    </>
  );
  // HEM:EPC Global values: the pathway, then the survey's order (property, rooms and services, air
  // test, site). A value the model gives shows as a placeholder with its source; rows the run drops are not shown.
  const existingBuilding = complianceSettings.IsExistingBuilding === true;
  const appliances = Object.values(elementsById);
  const airTest =
    complianceSettings.AirPermeability_test_pressure === "Standard" ? "blower"
    : complianceSettings.AirPermeability_test_pressure === "Pulse test only" ? "pulse"
    // An existing building with no test takes HEMIE's estimate; a new build must state its test.
    : existingBuilding && complianceSettings.AirPermeability_test_result === undefined ? "none" : "";
  // With no result, the conversion estimates the leakage, whatever the pressure, and asks these inputs.
  const leakageEstimated = existingBuilding && complianceSettings.AirPermeability_test_result === undefined;
  // With no result, the converter's area is the one for HEM:EPC's estimate, not a test's: not shown.
  const shownEnvelopeArea = !leakageEstimated && typeof convertedEnvelopeArea === "number" ? Math.round(convertedEnvelopeArea * 10) / 10 : 0;
  const region = postcodeRegion(propertyPostcode, complianceSettings.hemieSettings?.[HEMIE_NATION]);
  // Shelter waits under More where the conversion takes it from the terrain (an existing building);
  // a new build must state it, so it is asked with the other site inputs.
  const shelterInMore = derivedRows.has("Ventilation_shield_class");
  // The class an unstated shelter takes, as the existing-building conversion maps the terrain
  // (`hemie.rs` wind_sheltering_level).
  const terrainShelter = complianceSettings.Ventilation_terrain_class
    ? ({ OpenWater: "Open", OpenField: "Open", Suburban: "Normal", Urban: "Shielded" } as const)[complianceSettings.Ventilation_terrain_class]
    : undefined;
  // The zone height has a source (the drawing): it opens More only while it is required and nothing gives it.
  const siteMoreNeeded = requiredRows.has("AirPermeability_ventilation_zone_height") && complianceSettings.AirPermeability_ventilation_zone_height === undefined
    && !(suggestedVentHeight > 0) && !ventHeightFromConverter;
  // A field's label, with the host's evidence line where its value expects evidence.
  const epcLabel = (text: string, key: string) => (
    <span style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
      {helpLabel(text, key)}
      {renderEvidencePill(key, text)}
    </span>
  );
  // One tag for the row of room counts: they share their source (the UI conventions §1).
  const roomCountsTag = dwellingCountSpaceLabelMismatchState.mismatches.length > 0 ? (
    <ResetFieldButton align="note" label={USE_SPACE_LABELS_EVERY_COUNT} hint="Set every room count, typed ones too, from the space labels"
      ariaLabel="Room counts: use the space labels for every count" onClick={applyAllRoomCountsFromSpaceLabels} />
  ) : dwellingRoomCounts && primaryZoneForSpaceLabels ? (
    <SourceNote link="from the space labels" title="Open the space labels on the plan" onGo={() => {
      openSpaceLabeller(primaryZoneForSpaceLabels);
      onClose();
    }} />
  ) : null;
  const shelterField = (
    <SettingsDropdown row="Ventilation_shield_class" issues={fieldIssues}
      label={helpLabel(EPC_FORM_LABELS.Ventilation_shield_class, "Ventilation_shield_class")}
      labelExtra={!shelterInMore ? undefined : complianceSettings.Ventilation_shield_class === undefined ? (
        <SourceNote>from the terrain</SourceNote>
      ) : terrainShelter && terrainShelter !== complianceSettings.Ventilation_shield_class ? (
        <ResetFieldButton align="note" label={`Use the terrain: ${terrainShelter}`} hint={`Use the terrain: ${terrainShelter}`}
          ariaLabel={`Shelter: use the terrain, ${terrainShelter}`} onClick={() => setComplianceSettings({ Ventilation_shield_class: undefined })} />
      ) : null}
      className={shelterInMore && complianceSettings.Ventilation_shield_class === undefined ? "field-value--source" : ""}
      // Unstated on an existing building: the class the terrain gives shows chosen, with its tag; picking it again keeps
      // it following the terrain. "—" before the terrain is chosen.
      value={complianceSettings.Ventilation_shield_class || (shelterInMore ? terrainShelter ?? "" : "")}
      onChange={(value) => {
        if (shelterInMore && complianceSettings.Ventilation_shield_class === undefined && value === terrainShelter) return;
        setComplianceSettings({ Ventilation_shield_class: (value || undefined) as "Open" | "Normal" | "Shielded" | undefined });
      }}
      options={[
        ...(shelterInMore && !terrainShelter ? [{ value: "", label: "—" }] : []),
        ...choiceOptions("Ventilation_shield_class"),
      ]}
      placeholder="Choose"
      size="md"
    />
  );
  // The rows that hold the user's value and that this form does not show now (the other form's, or one the target's
  // schema leaves out), when the target does not read them: one line under the target, with Clear.
  const readRows = new Set([...requiredMetadataRows, ...derivedMetadataRows, ...Object.keys(desnzDefaultRows)]);
  const schemaHiddenRows = new Set<string>([
    ...ROOM_COUNT_COMPLIANCE_ROWS.flatMap((row) => (roomCountRows.includes(row) ? [] : [row.field])),
    ...(showGroundFloorArea ? [] : ["GroundFloorArea"]), ...(showPartOCooling ? [] : ["PartO_active_cooling_required"]),
    ...(showKitchenHood ? [] : ["KitchenExtractorHoodExternal"]), ...(showBuildingLength ? [] : ["BuildingLength"]),
    ...(showBuildingWidth ? [] : ["BuildingWidth"]), ...(showStoreyOfDwelling ? [] : ["General_storey_of_dwelling"]),
    ...(showStoreysInBuilding ? [] : ["General_storeys_in_building"]),
  ]);
  const ownRows = new Set((epcTarget ? EPC_FORM_ROWS : FHS_FORM_ROWS).filter((row) => !schemaHiddenRows.has(row)));
  const rowValue = (row: string): unknown => row.startsWith("HEMIE_")
    ? complianceSettings.hemieSettings?.[row]
    : (complianceSettings as Record<string, unknown>)[metadataSettingKey(row)];
  // What the drawing gives a row (the DerivedNumberField's value, a labelled room count, a drawn appliance): a stored
  // value equal to it is the drawing's, not the user's.
  const drawnRowValue = (row: string): unknown => {
    if (row === "GroundFloorArea") return derivedGFA;
    if (row === "BuildingLength") return derivedLW.lengthM;
    if (row === "BuildingWidth") return derivedLW.widthM;
    if (row.startsWith("Appliances_")) return drawnApplianceValue(appliances, row);
    const counts = dwellingRoomCounts as Partial<Record<string, number>> | null;
    return counts?.[row] === undefined ? undefined : Math.max(0, Math.round(counts[row]!));
  };
  const usersValue = (row: string) => {
    const value = rowValue(row);
    const drawn = drawnRowValue(row);
    if (value === undefined || value === "") return false;
    return typeof drawn === "number" ? Math.abs(Number(value) - drawn) > 0.005 : value !== drawn;
  };
  const keptRows = [...new Set([...FHS_FORM_ROWS, ...EPC_FORM_ROWS])]
    .filter((row) => !ownRows.has(row) && !readRows.has(row) && usersValue(row));
  const clearKeptRows = () => {
    const hemieSettings = { ...complianceSettings.hemieSettings };
    const patch: Record<string, unknown> = {};
    for (const row of keptRows) {
      if (row.startsWith("HEMIE_")) delete hemieSettings[row];
      else patch[metadataSettingKey(row)] = undefined;
    }
    // One write, one undo step.
    setComplianceSettings({ ...patch, ...(keptRows.some((row) => row.startsWith("HEMIE_")) ? { hemieSettings } : {}) } as Parameters<typeof setComplianceSettings>[0]);
  };
  const keptRowsLine = (
    <KeptValuesLine target={keptTargetName(globalRules)} items={keptRows.map((row) => keptRowItem(row, rowValue(row)))} onClear={clearKeptRows} />
  );
  const epcGlobalValues = (
    <>
      {calculationTargetSection}

      {/* The pathway, directly under the target: with it, it decides which inputs and defaults the model takes. */}
      <div data-field-section="target" data-field-key="IsExistingBuilding" style={EPC_FIELD}>
        <span className="standard-input-label">The dwelling is</span>
        <CompactSegmentedControl
          ariaLabel="The dwelling is"
          value={complianceSettings.IsExistingBuilding === undefined ? "" : existingBuilding ? "existing" : "new"}
          options={[{ value: "existing", label: "An existing building" }, { value: "new", label: "A new build" }]}
          // A switch to existing building starts its roofs at an unknown insulation location, as a new model does.
          onChange={(value) => setComplianceSettings(value === "existing" && !existingBuilding
            ? { IsExistingBuilding: true, hemieSettings: withRoofStart(complianceSettings.hemieSettings) }
            : { IsExistingBuilding: value === "existing" })}
        />
        {fieldIssues.IsExistingBuilding ? <div className="standard-input-error-text">{fieldIssues.IsExistingBuilding}</div> : null}
      </div>
      {keptRowsLine}

      <section style={EPC_GROUP}>
        <h3 style={EPC_GROUP_TITLE}>{EPC_GLOBAL_VALUES_TITLES.property}{requiredBadge("property")}</h3>
        <div style={EPC_COLUMNS}>
          {/* An existing building's region comes from it; a new build's input takes none, unless the host reads
              it or one is stated (New model asks it), so a stated postcode can always be changed here. */}
          {(constructionBands || postcodeNeeded || propertyPostcode) && <StandardInput
            type="text"
            label={helpLabel("Postcode", "Postcode")}
            value={propertyPostcode ?? ""}
            onChange={(event) => setPropertyPostcode(event.target.value.toUpperCase() || undefined)}
            placeholder="e.g. MK40 1AA"
            helperText={borderArea ? undefined : region}
            autoComplete="postal-code"
            error={postcodeUnrecognised(propertyPostcode) ? "Postcode not recognised" : undefined}
            variant="ghost"
            size="md"
          />}
          <div style={EPC_FIELD}>
            <SettingsDropdown row="General_build_type" issues={fieldIssues}
              label={helpLabel(EPC_FORM_LABELS.General_build_type, "General_build_type")}
              labelExtra={isBuildTypeManual || fileBuildType ? (
                <ResetFieldButton align="note" label="Use the party walls" hint="Use the built form the party walls give"
                  ariaLabel="Built form: use the party walls" onClick={() => setBuildType("")} />
              ) : <SourceNote>from the party walls</SourceNote>}
              className={shownBuildType ? "" : "field-value--source"}
              value={shownBuildType || ""}
              onChange={setBuildType}
              options={[
                // Unset, the conversion's built form is the party walls' (once set, it echoes the pick); before it converts, not known.
                { value: "", label: convertedBuiltForm && !shownBuildType ? buildTypeLabel(convertedBuiltForm) : "—" },
                ...buildTypes.map((type) => ({ value: type, label: buildTypeLabel(type) })),
                ...(fileBuildType && !complianceSettings.build_type && !buildTypes.includes(fileBuildType)
                  ? [{ value: fileBuildType, label: fileBuildType }]
                  : []),
              ]}
              size="md"
            />
          </div>
        </div>
        {(constructionBands || postcodeNeeded || propertyPostcode) && nationField}
        {storeyRowFields}
        {/* Required for HEM:EPC's leakage estimate; with an air test it still says whether the model needs a front door. */}
        {existingBuilding && (shownBuildType === "flat" || shownBuildType === "maisonette") ? (
          <StandardDropdown
            label={helpLabel(HEMIE_AIR_TEST_LABELS[HEMIE_HEAT_LOSS_CORRIDOR], HEMIE_HEAT_LOSS_CORRIDOR)}
            value={complianceSettings.hemieSettings?.[HEMIE_HEAT_LOSS_CORRIDOR] ?? ""}
            onChange={(value) => setHemieSetting(HEMIE_HEAT_LOSS_CORRIDOR, value)}
            options={[
              ...(leakageEstimated ? [] : [{ value: "", label: "Not stated" }]),
              ...Object.entries(CORRIDORS).map(([value, label]) => ({ value, label })),
            ]}
            placeholder="Choose"
            variant="ghost"
            size="md"
          />
        ) : null}
        {drawnSize ? (
          <div style={EPC_COLUMNS}>
            <DrawnReadout label="Length × width" value={`${metres(drawnSize.building_length)} m × ${metres(drawnSize.building_width)} m`} />
            <DrawnReadout label={overAnotherHome ? "Lowest floor area" : "Ground floor area"} value={metres(drawnSize.ground_floor_area)} unit="m²" />
            {drawnSize.General ? <DrawnReadout label="Storeys" value={String(drawnSize.General.storeys_in_dwelling)} /> : null}
          </div>
        ) : null}
      </section>

      <section data-field-section="dwelling" style={EPC_GROUP}>
        <h3 style={EPC_GROUP_TITLE}>{EPC_GLOBAL_VALUES_TITLES.dwelling}{requiredBadge("dwelling")}</h3>
        <div style={EPC_FIELD}>
          <div style={EPC_ROOMS}>
            {roomCountRows.map((row) => (
              <StandardInput
                key={row.field}
                error={fieldIssues[row.field]}
                type="number"
                integer
                label={epcLabel(ROOM_COUNT_SHORT_LABELS[row.field] ?? row.label, row.field)}
                value={complianceSettings[row.field]?.toString() ?? ""}
                onChange={(e) => setComplianceSettings({
                  [row.field]: e.target.value === "" ? undefined : Number(e.target.value),
                })}
                // Unset, the save writes the space-label count: show it.
                placeholder={dwellingRoomCounts ? String(Math.max(0, Math.round(dwellingRoomCounts[row.field]))) : "—"}
                variant="ghost"
                size="md"
              />
            ))}
          </div>
          {roomCountsTag}
        </div>
        <div style={EPC_COLUMNS}>
          <SettingsDropdown row="HeatingControlType" issues={fieldIssues}
            label={epcLabel(EPC_FORM_LABELS.HeatingControlType, "HeatingControlType")}
            value={complianceSettings.HeatingControlType || ""}
            onChange={(value) => setComplianceSettings({
              HeatingControlType: (value || undefined) as "SeparateTempControl" | "SeparateTimeAndTempControl" | undefined,
            })}
            options={choiceOptions("HeatingControlType")}
            placeholder="Choose"
            size="md"
          />
          <div data-field-key="ColdWaterSource" style={EPC_FIELD}>
            {/* The label's own key comes after the field's, so a signpost finds the field. */}
            <span className="standard-input-label">{epcLabel(REQUIRED_SETTINGS_LABELS.ColdWaterSource, "ColdWaterSource")}</span>
            <CompactSegmentedControl<"mains water" | "header tank" | "">
              ariaLabel={REQUIRED_SETTINGS_LABELS.ColdWaterSource}
              value={complianceSettings.ColdWaterSource ?? ""}
              onChange={(value) => { if (value && value !== complianceSettings.ColdWaterSource) setComplianceSettings({ ColdWaterSource: value }); }}
              options={choiceOptions("ColdWaterSource")}
            />
            {fieldIssues["ColdWaterSource"] ? <div className="standard-input-error-text">{fieldIssues["ColdWaterSource"]}</div> : null}
          </div>
          <YesNoField label={EPC_FORM_LABELS.HasElectricitySmartMeter} fieldKey="HasElectricitySmartMeter"
            value={complianceSettings.HasElectricitySmartMeter}
            onChange={(value) => setComplianceSettings({ HasElectricitySmartMeter: value })} error={fieldIssues["HasElectricitySmartMeter"]} />
          <YesNoField label="Water use meets Part G" shownLabel={helpLabel("Water use meets Part G", "PartGcompliance")} fieldKey="PartGcompliance"
            value={complianceSettings.PartGcompliance}
            onChange={(value) => setComplianceSettings({ PartGcompliance: value })} error={fieldIssues["PartGcompliance"]} />
        </div>
        {complianceSettings.HasElectricitySmartMeter === true || complianceSettings.ElectricitySmartMeterGUID ? (
          <StandardInput
            type="text"
            label={helpLabel("Smart meter GUID", "ElectricitySmartMeterGUID")}
            value={complianceSettings.ElectricitySmartMeterGUID ?? ""}
            onChange={(event) => setComplianceSettings({ ElectricitySmartMeterGUID: event.target.value.trim() || undefined })}
            placeholder="e.g. 0A1B2C3D4E5F6071"
            error={fieldIssues.ElectricitySmartMeterGUID}
            variant="ghost"
            size="md"
          />
        ) : null}
        <div style={EPC_APPLIANCES}>
          {APPLIANCE_ROWS.map((key) => (
            <YesNoField key={key} label={APPLIANCE_LABELS[key]} fieldKey={key} error={fieldIssues[key]}
              value={complianceSettings[key]}
              given={derivedApplianceValue(appliances, key, targetRoot)}
              // HEM:EPC refuses No while the plan has the appliance (`epc_mappings.rs` E_EPC_APPLIANCE_PRESENCE).
              noRefused={derivedApplianceValue(appliances, key, targetRoot) ? "Remove this appliance from the plan to answer No." : undefined}
              source="from the drawing"
              useLabel="Use the drawing"
              onChange={(value) => setComplianceSettings({ [key]: value })} />
          ))}
        </div>
      </section>

      <section data-field-section="airTightness" style={EPC_GROUP}>
        <h3 style={EPC_GROUP_TITLE}>{EPC_GLOBAL_VALUES_TITLES.airTightness}{requiredBadge("airTightness")}</h3>
        <div data-field-key="AirPermeability_test_pressure" style={EPC_FIELD}>
          <CompactSegmentedControl
            ariaLabel="Air test"
            value={airTest}
            options={[
              // An existing building needs no air test; a new build states its test.
              ...(existingBuilding ? [{ value: "none" as const, label: "Not tested" }] : []),
              { value: "blower" as const, label: "Blower door (50 Pa)" },
              { value: "pulse" as const, label: "Pulse (4 Pa)" },
            ]}
            onChange={(value) => setComplianceSettings(value === "none"
              // One step: no dormant result is kept for a later test.
              ? { AirPermeability_test_pressure: undefined, AirPermeability_test_result: undefined, AirPermeability_env_area: undefined }
              : { AirPermeability_test_pressure: value === "blower" ? "Standard" : "Pulse test only" })}
          />
          {fieldIssues.AirPermeability_test_pressure ? <div className="standard-input-error-text">{fieldIssues.AirPermeability_test_pressure}</div> : null}
          {leakageEstimated ? (
            <span style={EPC_HELP}>HEM:EPC estimates the air leakage from the age band and construction.</span>
          ) : null}
        </div>
        {leakageEstimated ? (
          <div style={EPC_COLUMNS}>
            <StandardInput
              type="number"
              label={helpLabel(HEMIE_AIR_TEST_LABELS[HEMIE_OPEN_FIREPLACES], HEMIE_OPEN_FIREPLACES)}
              helperText="Open to the outside, for example a chimney."
              value={complianceSettings.hemieSettings?.[HEMIE_OPEN_FIREPLACES] ?? ""}
              onChange={(e) => setHemieSetting(HEMIE_OPEN_FIREPLACES, e.target.value)}
              variant="ghost"
              size="md"
            />
            {doubleGlazed ? (
              <StandardDropdown
                label={helpLabel(HEMIE_AIR_TEST_LABELS[HEMIE_DOUBLE_GLAZING_PERIOD], HEMIE_DOUBLE_GLAZING_PERIOD)}
                value={complianceSettings.hemieSettings?.[HEMIE_DOUBLE_GLAZING_PERIOD] ?? ""}
                onChange={(value) => setHemieSetting(HEMIE_DOUBLE_GLAZING_PERIOD, value)}
                labelExtra={windowsPeriodSource}
                className={windowsPeriodUsed ? "field-value--source" : ""}
                options={[
                  ...(windowsPeriodUsed ? [{ value: "", label: windowsPeriodLabel! }] : []),
                  ...Object.entries(DOUBLE_GLAZING_PERIODS).map(([value, label]) => ({ value, label })),
                ]}
                placeholder="Choose"
                variant="ghost"
                size="md"
              />
            ) : null}
          </div>
        ) : null}
        {airTest === "blower" || airTest === "pulse" || complianceSettings.AirPermeability_test_result !== undefined ? (
          <div style={EPC_COLUMNS}>
            <StandardInput
              type="number"
              unit={complianceFieldUnit("AirPermeability_test_result", "Test result")}
              label={epcLabel("Test result", "AirPermeability_test_result")}
              value={complianceSettings.AirPermeability_test_result?.toString() ?? ""}
              onChange={(e) => {
                const value = e.target.value === "" ? undefined : parseFloat(e.target.value);
                setComplianceSettings({ AirPermeability_test_result: value === undefined || isNaN(value) ? undefined : value });
              }}
              variant="ghost"
              size="md"
              error={fieldIssues["AirPermeability_test_result"]}
            />
            {hemDatabaseProducts ? (
              <DerivedNumberField
                label={helpLabel("Envelope area", "AirPermeability_env_area")}
                unit="m²"
                derivedValue={shownEnvelopeArea}
                sourceBeforeValue
                manualValue={complianceSettings.AirPermeability_env_area}
                onChange={(next) => setComplianceSettings({ AirPermeability_env_area: next })}
                resetTitle={`Use the ${existingBuilding ? "calculated" : "drawn"} envelope area (${shownEnvelopeArea} m²)`}
                resetAriaLabel={`Envelope area: use the ${existingBuilding ? "calculated area" : "drawing"}`}
                error={fieldIssues["AirPermeability_env_area"]}
              />
            ) : null}
          </div>
        ) : null}
      </section>

      <section data-field-section="ventilation" style={EPC_GROUP}>
        <h3 style={EPC_GROUP_TITLE}>{EPC_GLOBAL_VALUES_TITLES.ventilation}{requiredBadge("ventilation")}</h3>
        <div style={EPC_COLUMNS}>
          <SettingsDropdown row="Ventilation_terrain_class" issues={fieldIssues}
            label={helpLabel(EPC_FORM_LABELS.Ventilation_terrain_class, "Ventilation_terrain_class")}
            value={complianceSettings.Ventilation_terrain_class || ""}
            onChange={(value) => setComplianceSettings({
              Ventilation_terrain_class: (value || undefined) as "OpenWater" | "OpenField" | "Suburban" | "Urban" | undefined,
            })}
            options={choiceOptions("Ventilation_terrain_class")}
            placeholder="Choose"
            size="md"
          />
          <StandardInput
            type="number"
            unit="m"
            label={helpLabel("Altitude", "Ventilation_altitude")}
            value={complianceSettings.Ventilation_altitude?.toString() ?? ""}
            onChange={(e) => {
              const value = e.target.value === "" ? undefined : parseFloat(e.target.value);
              setComplianceSettings({ Ventilation_altitude: value === undefined || isNaN(value) ? undefined : value });
            }}
            placeholder="Above sea level"
            variant="ghost"
            size="md"
            error={fieldIssues["Ventilation_altitude"]}
          />
        </div>
        <div style={EPC_COLUMNS}>
          <YesNoField label={EPC_FORM_LABELS.Ventilation_cross_vent_possible} shownLabel={helpLabel(EPC_FORM_LABELS.Ventilation_cross_vent_possible, "Ventilation_cross_vent_possible")} fieldKey="Ventilation_cross_vent_possible"
            value={complianceSettings.Ventilation_cross_vent_possible}
            onChange={(value) => setComplianceSettings({ Ventilation_cross_vent_possible: value })} error={fieldIssues["Ventilation_cross_vent_possible"]} />
          {/* HEM:EPC is removing the noise nuisance input, so it is not asked: blank takes the default No.
              A stated one (a model from HEM:FHS) reaches the run, so it shows until it goes back to the default. */}
          {complianceSettings.Ventilation_noise_nuisance === undefined ? null : (
            <YesNoField label="Noise nuisance" fieldKey="Ventilation_noise_nuisance" value={complianceSettings.Ventilation_noise_nuisance}
              shownLabel={helpLabel("Noise nuisance", "Ventilation_noise_nuisance")}
              given={false} source="default" useLabel="Use default"
              onChange={(value) => setComplianceSettings({ Ventilation_noise_nuisance: value })} />
          )}
          {shelterInMore ? null : shelterField}
        </div>
        {distantShadingSection}
        <GroupAccordion flush label="More" hint={moreHint([...(shelterInMore ? ["shelter"] : []), "ventilation zone height", "ventilation zone base height"])}
          // Open while one of them is stated: a stated value is never folded away.
          openInitially={(shelterInMore && complianceSettings.Ventilation_shield_class !== undefined)
            || complianceSettings.AirPermeability_ventilation_zone_height !== undefined
            || complianceSettings.Ventilation_ventilation_zone_base_height !== undefined}
          reveal={focusRequest && globalSettingsFieldSection(focusRequest) === "ventilation" && focusRequest !== "HEMIE_distant_shading"
            && focusRequest !== "Ventilation_cross_vent_possible" && (shelterInMore || focusRequest !== "Ventilation_shield_class") ? focusRequest : siteMoreNeeded ? "required" : ""}>
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--spacing-md)", paddingTop: "var(--spacing-md)" }}>
            {shelterInMore ? shelterField : null}
            <div style={EPC_COLUMNS}>
              <DerivedNumberField
                label={helpLabel(EPC_FORM_LABELS.AirPermeability_ventilation_zone_height, "AirPermeability_ventilation_zone_height")}
                unit="m"
                derivedValue={shownVentHeight}
                manualValue={complianceSettings.AirPermeability_ventilation_zone_height}
                onChange={(next) => setComplianceSettings({ AirPermeability_ventilation_zone_height: next })}
                // A typed height takes the converter's place; clearing the field returns to the drawing.
                sourceBeforeValue={ventHeightFromConverter}
                resetTitle={`Use the drawn zone height (${shownVentHeight} m)`}
                resetAriaLabel="Ventilation zone height: use the drawing"
                error={fieldIssues["AirPermeability_ventilation_zone_height"]}
              />
              <div style={EPC_FIELD}>
                <StandardInput
                  type="number"
                  unit="m"
                  label={<FieldLabelRow
                    label={helpLabel("Ventilation zone base height", "Ventilation_ventilation_zone_base_height")}
                    labelExtra={isVentBaseHeightManualOverride ? (
                      <ResetFieldButton align="note" label={`Use the drawing: ${suggestedVentBaseHeight} m`}
                        hint={`Use the drawn base height (${suggestedVentBaseHeight} m)`} ariaLabel="Ventilation zone base height: use the drawing"
                        onClick={() => setComplianceSettings({ Ventilation_ventilation_zone_base_height: undefined })} />
                    ) : <SourceNote>from the drawing</SourceNote>}
                  />}
                  value={isVentBaseHeightManualOverride ? statedVentBaseHeight.toString() : ""}
                  onChange={(e) => {
                    const value = e.target.value === "" ? undefined : parseFloat(e.target.value);
                    setComplianceSettings({
                      Ventilation_ventilation_zone_base_height:
                        value === undefined || isNaN(value) || (constructionBands && value < 0) || Math.abs(value - suggestedVentBaseHeight) < 1e-9 ? undefined : value,
                    });
                  }}
                  placeholder={suggestedVentBaseHeight.toString()}
                  variant="ghost"
                  size="md"
                  error={fieldIssues["Ventilation_ventilation_zone_base_height"]}
                />
              </div>
            </div>
          </div>
        </GroupAccordion>
      </section>
      {thermalBridgingSection}
{joinPartsRow}
    </>
  );


  return ReactDOM.createPortal(
    <div
      role="presentation"
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => onEscapeKey(e, onClose)}
    >
      <dialog
        open
        ref={attachContainer}
        tabIndex={-1}
        className="modal-container"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div style={{ flexShrink: 0 }}>
          <ModalHeader
            title="Global Settings"
            titleId={titleId}
            onClose={() => onClose()}
          />
          <div
            role="tablist"
            style={{
              display: "flex",
              width: "100%",
              borderBottom: "1px solid var(--border-subtle)",
              marginTop: 4,
              boxSizing: "border-box",
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "fabric"}
              onClick={() => setActiveTab("fabric")}
              style={{
                flex: "1 1 0",
                minWidth: 0,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
                padding: "10px 8px",
                border: "none",
                background: "transparent",
                borderBottom:
                  activeTab === "fabric"
                    ? "2px solid var(--accent-primary)"
                    : "2px solid transparent",
                color:
                  activeTab === "fabric"
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
                fontWeight: 500,
                cursor: "pointer",
                fontSize: 14,
                lineHeight: 1.2,
                whiteSpace: "nowrap",
                transition:
                  "color var(--transition-normal), border-color var(--transition-normal)",
              }}
            >
              <span>Fabric</span>
              <span
                aria-hidden
                style={{
                  width: 12,
                  height: 12,
                  flexShrink: 0,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {fabricTabIndicator ? (
                  <ValidationIndicator
                    hasIssues
                    issues={fabricTabIndicator.issues}
                    size="small"
                    variant={fabricTabIndicator.variant}
                  />
                ) : null}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "settings"}
              onClick={() => setActiveTab("settings")}
              style={{
                flex: "1 1 0",
                minWidth: 0,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
                padding: "10px 8px",
                border: "none",
                background: "transparent",
                borderBottom:
                  activeTab === "settings"
                    ? "2px solid var(--accent-primary)"
                    : "2px solid transparent",
                color:
                  activeTab === "settings"
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
                fontWeight: 500,
                cursor: "pointer",
                fontSize: 14,
                lineHeight: 1.2,
                whiteSpace: "nowrap",
                transition:
                  "color var(--transition-normal), border-color var(--transition-normal)",
              }}
            >
              <span>Global values</span>
              <span
                aria-hidden
                style={{
                  width: 12,
                  height: 12,
                  flexShrink: 0,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {settingsTabIndicator ? (
                  <ValidationIndicator
                    hasIssues
                    issues={settingsTabIndicator.issues.map(inGlobalSettingsWords)}
                    size="small"
                    variant={settingsTabIndicator.variant}
                  />
                ) : null}
              </span>
            </button>
          </div>
        </div>

        <div
          ref={bodyRef}
          className="modal-body"
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 8,
            minHeight: 0,
            alignItems: "stretch",
          }}
        >
          {/* The model could not be prepared for its HEM target; a defaults file problem is worded on the Fabric tab. */}
          {preparationError && !defaultsFileProblem ? (
            <div role="alert" className="standard-input-error-text" data-field-key="preparation">{preparationError}</div>
          ) : null}
          {/* Fabric tab: what an element takes when it states no fabric of its own. */}
          {activeTab === "fabric" && (
            <FabricTabCloseContext value={onClose}>
              {defaultsFileProblem ? (
                <div
                  role="alert"
                  data-field-key="DefaultsPath"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 8,
                    padding: "8px 10px",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 4,
                    fontSize: 12,
                    lineHeight: 1.45,
                    color: "var(--error-text)",
                  }}
                >
                  <span style={{ flex: "1 1 220px" }}>{defaultsFileProblem}</span>
                  {pinnedDefaultsPath && pinnedDefaultsPath !== effectiveDefaultsPath ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-small"
                      onClick={() => {
                        setSelectedDefaults(pinnedDefaultsPath);
                        setDefaultsPath(pinnedDefaultsPath);
                      }}
                    >
                      Use the {defaultsFileLabel(pinnedDefaultsPath)}
                    </button>
                  ) : null}
                </div>
              ) : null}
              {constructionBands ? (
                // An existing building's fabric is its age band and constructions; its defaults file has none.
                fabricSection
              ) : (
                <>
                  {/* A host that pins no target lets the model pick its defaults file; a pinned target runs only its own. */}
                  {pinnedDefaultsPath ? null : (
                  <>
                  <div
                    style={{
                      fontSize: 12,
                      color: "var(--text-subtle)",
                      fontWeight: 500,
                      padding: "4px 0 0",
                    }}
                  >
                    Defaults file
                  </div>
                  <div
                    role="listbox"
                    aria-label="Defaults files"
                    style={{
                      maxHeight: 168,
                      flexShrink: 0,
                      overflow: "auto",
                      border: "1px solid var(--border-subtle)",
                      borderRadius: 4,
                      background: "var(--bg-secondary)",
                    }}
                  >
                    {!defaultsCheckReady ? (
                      <div style={{ padding: 8, fontSize: 12, color: "var(--text-subtle)" }}>
                        Use Files to choose or reconnect a workspace folder and list
                        default JSON files.
                      </div>
                    ) : defaultsListForDisplay.length === 0 ? (
                      <div style={{ padding: 8, fontSize: 12, color: "var(--text-subtle)" }}>
                        No JSON files found under input/defaults/
                      </div>
                    ) : (
                      defaultsListForDisplay.map((p) => {
                        const selected = p === selectedDefaults;
                        const compat = compatibilityMap.get(p);
                        const hasWarnings = !!compat?.warnings?.length;
                        const choose = async () => {
                          if (selected) return;
                          setSelectedDefaults(p);
                          const ok = await workspaceResourcePort.exists(p).catch(() => false);
                          setSelectedExists(!!ok);
                          if (ok) setDefaultsPath(p);
                        };
                        // A click anywhere on the row chooses the file; the name button is the keyboard control.
                        return (
                          <div
                            key={p}
                            role="presentation"
                            data-fabric-file={p}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 10,
                              padding: "8px 10px",
                              cursor: "pointer",
                              background: selected ? "var(--row-highlight-bg)" : "transparent",
                              borderBottom: "1px solid var(--border-subtle)",
                              boxShadow: selected ? "inset 3px 0 0 var(--row-highlight-border)" : "none",
                              minWidth: 0,
                            }}
                            onClick={choose}
                          >
                            <Tooltip tier="hint" text={p}>
                            <button
                              type="button"
                              className="btn-bare"
                              aria-pressed={selected}
                              onClick={(e) => { e.stopPropagation(); void choose(); }}
                              style={{
                                fontWeight: 500,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                                flex: "1 1 0",
                                minWidth: 0,
                              }}
                            >
                              {defaultsFileLabel(p)}
                              {selected && selectedExists === false ? (
                                <span style={{ color: "var(--error-text)", fontSize: 12, fontWeight: 400 }}> (not found)</span>
                              ) : null}
                            </button>
                            </Tooltip>
                            <span style={{ fontSize: 12, color: "var(--text-muted)", flexShrink: 0 }}>{defaultsFileTag(p)}</span>
                            {hasWarnings && (
                              <span
                                style={{ fontSize: 10, color: "var(--warning-text, #ff8c00)", flexShrink: 0 }}
                                title={`Template coverage only; the merged model determines compatibility: ${(compat?.warnings ?? []).join("; ")}`}
                              >
                                ⚠️
                              </span>
                            )}
                            {onEditDefaults ? (
                              <Tooltip tier="hint">
                              <button
                                type="button"
                                className="btn btn-ghost btn-small"
                                aria-label="Edit defaults file"
                                style={{ padding: "2px 6px", flexShrink: 0 }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onEditDefaults(p, compat);
                                }}
                              >
                                <DefaultsEditIcon />
                              </button>
                              </Tooltip>
                            ) : null}
                          </div>
                        );
                      })
                    )}
                  </div>
                  </>
                  )}
                  <FabricTable
                    workspaceResourcePort={workspaceResourcePort}
                    family={presetFamily}
                    fileLabel={effectiveDefaultsPath ? defaultsFileLabel(effectiveDefaultsPath) : "Defaults file"}
                  />
                </>
              )}
            </FabricTabCloseContext>
          )}

          {/* Global values: on HEM:EPC the pathway and the survey groups; on any other target the sections below. */}
          {activeTab === "settings" && epcTarget && epcGlobalValues}
          {activeTab === "settings" && !epcTarget && (
            <>
              {calculationTargetSection}
              {keptRowsLine}

              {/* Dwelling Details Section */}
              <div data-field-section="dwelling" style={{ marginTop: "var(--spacing-md)" }}>
                <GlobalSettingsAccordionHeader
                  title={GLOBAL_SETTINGS_SECTION_TITLES.dwelling}
                  expanded={complianceSettingsExpanded}
                  onToggle={() =>
                    setComplianceSettingsExpanded(!complianceSettingsExpanded)
                  }
                  errorCount={requiredCountIn("dwelling")}
                  warningCount={allSettingsWarnings.length}
                  infoCount={complianceComparisonIssues.length}
                />
                <GlobalSettingsSectionValidationStrip
                  expanded={complianceSettingsExpanded}
                  errorIssues={unmarkedIssuesIn("dwelling")}
                  warningIssues={globalSettingsWarningIssues}
                  infoIssues={complianceComparisonIssues}
                />

                {complianceSettingsExpanded && (
                  <div
                    style={{
                      padding: "var(--spacing-md)",
                      display: "flex",
                      flexDirection: "column",
                      gap: "var(--spacing-md)",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: "var(--spacing-sm)",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          gap: "var(--spacing-md)",
                        }}
                      >
                        {surveyFields}

                        {!epcTarget && (
                        <SettingsDropdown row="General_built_form" issues={fieldIssues}
                          label={complianceFieldLabel(
                            "SAP built form",
                            "General_built_form"
                          )}
                          value={
                            complianceSettings.built_form?.toString() || ""
                          }
                          onChange={(value) => {
                            const code = Number(value);
                            setComplianceSettings({
                              built_form:
                                value !== "" &&
                                Number.isInteger(code) &&
                                code >= 1 &&
                                code <= 6
                                  ? (code as SapBuiltFormCode)
                                  : undefined,
                            });
                          }}
                          options={[
                            { value: "", label: "Choose" },
                            { value: "1", label: "Detached" },
                            { value: "2", label: "Semi-detached" },
                            { value: "3", label: "End-terrace" },
                            { value: "4", label: "Mid-terrace" },
                            { value: "5", label: "Enclosed end-terrace" },
                            { value: "6", label: "Enclosed mid-terrace" },
                          ]}
                          placeholder="Choose"
                          size="md"
                        />
                        )}

                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: "var(--spacing-xs)",
                          }}
                        >
                          <StandardInput
                            type="number"
                            integer
                            unit={complianceFieldUnit("General_storeys_in_dwelling", "Storeys in dwelling")}
                            label={
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: "6px",
                                  flexWrap: "wrap",
                                }}
                              >
                                {complianceFieldLabel(
                                  "Storeys in dwelling",
                                  "General_storeys_in_dwelling",
                                  dwellingDetailsSuggestion.explanation
                                )}
                              </div>
                            }
                            labelExtra={<SourceTag shown={dwellingDetailsSuggestion.storeysInDwelling} overridden={isStoreysInDwellingManual}
                              fieldLabel="Storeys in dwelling" note="from the floors drawn" useLabel="Use the floors drawn" onUse={() => setComplianceSettings({ storeys_in_dwelling: undefined })} />}
                            value={effectiveStoreysInDwelling?.toString() || ""}
                            onChange={(e) => {
                              const raw = e.target.value;
                              if (raw === "") {
                                setComplianceSettings({
                                  storeys_in_dwelling: undefined,
                                });
                                return;
                              }
                              const val = Number(raw);
                              setComplianceSettings({
                                storeys_in_dwelling:
                                  val ===
                                  dwellingDetailsSuggestion.storeysInDwelling
                                    ? undefined
                                    : val,
                              });
                            }}
                            placeholder={dwellingDetailsSuggestion.storeysInDwelling?.toString() ?? "—"}
                            variant="ghost"
                            size="md"
                            error={fieldIssues["General_storeys_in_dwelling"]}
                          />
                        </div>

                        {storeyRowFields}
                      </div>

                      {showPartOCooling && (
                      <div
                        style={{
                          marginTop: "var(--spacing-sm)",
                          paddingTop: "var(--spacing-sm)",
                          borderTop: "1px solid var(--border-subtle)",
                        }}
                      >
                        <YesNoField label="Part O active cooling required" fieldKey="PartO_active_cooling_required"
                          shownLabel={<>{complianceFieldLabel("Part O active cooling required", "PartO_active_cooling_required")}
                            {renderEvidencePill("PartO_active_cooling_required", "Part O active cooling")}</>}
                          {...defaultYesNo("PartO_active_cooling_required")}
                          onChange={(value) => setComplianceSettings({ PartO_active_cooling_required: value })} />
                      </div>
                      )}

                      <div
                        style={{
                          marginTop: "var(--spacing-sm)",
                          padding: "var(--spacing-md)",
                          borderRadius: "var(--radius-md)",
                          border: "1px solid var(--border-subtle)",
                          background: "var(--bg-secondary)",
                          display: "flex",
                          flexDirection: "column",
                          gap: "var(--spacing-md)",
                        }}
                      >
                        {roomCountsTag ? <div className="field-label-row"><span /><span className="field-label-row__source">{roomCountsTag}</span></div> : null}

                        {roomCountRows.map((row) => {
                          const comparisonMessages = row.comparisonFieldKey
                            ? comparisonGlobalFieldIndicators[row.comparisonFieldKey]
                            : undefined;
                          const derived = dwellingRoomCounts
                            ? Math.max(
                                0,
                                Math.round(dwellingRoomCounts[row.field])
                              )
                            : 0;
                          return (
                            <div
                              key={row.field}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: "var(--spacing-xs)",
                              }}
                            >
                              <StandardInput
                                error={fieldIssues[row.field]}
                                type="number"
                                integer
                                unit={complianceFieldUnit(row.field, row.label)}
                                label={
                                  <div
                                    style={{
                                      display: "flex",
                                      alignItems: "center",
                                      gap: "6px",
                                      flexWrap: "wrap",
                                    }}
                                  >
                                    {complianceFieldLabel(row.label, row.field)}
                                    {comparisonMessages?.length ? (
                                      <ValidationIndicator
                                        hasIssues
                                        issues={comparisonMessages}
                                        size="small"
                                        variant="info"
                                      />
                                    ) : null}
                                    {renderEvidencePill(
                                      row.field,
                                      row.evidenceShort
                                    )}
                                  </div>
                                }
                                value={
                                  complianceSettings[row.field]?.toString() ||
                                  ""
                                }
                                onChange={(e) => {
                                  const val =
                                    e.target.value === ""
                                      ? undefined
                                      : Number(e.target.value);
                                  setComplianceSettings({ [row.field]: val });
                                }}
                                // Unset, the save writes the space-label count: show it.
                                placeholder={dwellingRoomCounts ? String(derived) : "—"}
                                variant="ghost"
                                size="md"
                              />
                            </div>
                          );
                        })}
                      </div>

                      {showGroundFloorArea ? (
                      <div>
                        <DerivedNumberField
                          label={complianceFieldLabel(
                            "Ground floor area (m²)",
                            "GroundFloorArea"
                          )}
                          derivedValue={derivedGFA}
                          unit={complianceFieldUnit("GroundFloorArea", "Ground floor area (m²)")}
                          manualValue={complianceSettings.GroundFloorArea}
                          onChange={(next) =>
                            setComplianceSettings({ GroundFloorArea: next })
                          }
                          labelAccessory={renderEvidencePill(
                            "GroundFloorArea",
                            "Ground floor area"
                          )}
                          resetTitle={`Reset to geometry-derived ground floor area (${derivedGFA} m²)`}
                          resetAriaLabel="Reset ground floor area to derived value"
                          error={fieldIssues["GroundFloorArea"]}
                        />
                      </div>
                      ) : null}

                      {showBuildingLength ? (
                      <DerivedNumberField
                        label={complianceFieldLabel(
                          "Building length (m)",
                          "BuildingLength",
                          derivedLW.detail +
                            (derivedLW.warning ? ` — ${derivedLW.warning}` : "")
                        )}
                        derivedValue={derivedLW.lengthM}
                        unit={complianceFieldUnit("BuildingLength", "Building length (m)")}
                        manualValue={complianceSettings.BuildingLength}
                        onChange={(next) =>
                          setComplianceSettings({ BuildingLength: next })
                        }
                        labelAccessory={renderEvidencePill(
                          "BuildingLength",
                          "Building length"
                        )}
                        autoTagMarginLeft={4}
                        resetTitle={`Reset to geometry-derived building length (${derivedLW.lengthM} m)`}
                        resetAriaLabel="Reset building length to derived value"
                        error={fieldIssues["BuildingLength"]}
                      />
                      ) : null}

                      {showBuildingWidth ? (
                      <DerivedNumberField
                        label={complianceFieldLabel(
                          "Building width (m)",
                          "BuildingWidth"
                        )}
                        derivedValue={derivedLW.widthM}
                        unit={complianceFieldUnit("BuildingWidth", "Building width (m)")}
                        manualValue={complianceSettings.BuildingWidth}
                        onChange={(next) =>
                          setComplianceSettings({ BuildingWidth: next })
                        }
                        labelAccessory={renderEvidencePill(
                          "BuildingWidth",
                          "Building width"
                        )}
                        autoTagMarginLeft={4}
                        resetTitle={`Reset to geometry-derived building width (${derivedLW.widthM} m)`}
                        resetAriaLabel="Reset building width to derived value"
                        error={fieldIssues["BuildingWidth"]}
                      />
                      ) : null}

                      <SettingsDropdown row="HeatingControlType" issues={fieldIssues}
                        label={
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "6px",
                            }}
                          >
                            {complianceFieldLabel(
                              "Heating control type",
                              "HeatingControlType"
                            )}
                            {renderEvidencePill(
                              "HeatingControlType",
                              "Heating control type"
                            )}
                          </div>
                        }
                        value={complianceSettings.HeatingControlType || ""}
                        onChange={(value) =>
                          setComplianceSettings({
                            HeatingControlType: value as
                              | "SeparateTempControl"
                              | "SeparateTimeAndTempControl"
                              | undefined,
                          })
                        }
                        options={choiceOptions("HeatingControlType")}
                        placeholder="Choose"
                        size="md"
                        warning={heatingControlWarning}
                      />

                      <SettingsDropdown row="ColdWaterSource" issues={fieldIssues}
                        label={
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "6px",
                            }}
                          >
                            {complianceFieldLabel(
                              "Cold water source",
                              "ColdWaterSource"
                            )}
                            {renderEvidencePill(
                              "ColdWaterSource",
                              "Cold water source"
                            )}
                          </div>
                        }
                        value={complianceSettings.ColdWaterSource || ""}
                        onChange={(value) => {
                          const next =
                            value === ""
                              ? undefined
                              : (value as "mains water" | "header tank");
                          setComplianceSettings({ ColdWaterSource: next });
                        }}
                        options={choiceOptions("ColdWaterSource")}
                        placeholder="Choose"
                        size="md"
                      />

                      <YesNoField label="Part G compliance" fieldKey="PartGcompliance"
                        shownLabel={<>{complianceFieldLabel("Part G compliance", "PartGcompliance")}
                          {renderEvidencePill("PartGcompliance", "Part G compliance")}</>}
                        value={complianceSettings.PartGcompliance}
                        onChange={(value) => setComplianceSettings({ PartGcompliance: value })} />
                      {showKitchenHood && (
                      <YesNoField label="Kitchen cooker hood extracts to outside" fieldKey="KitchenExtractorHoodExternal"
                        shownLabel={<>{complianceFieldLabel("Kitchen cooker hood extracts to outside", "KitchenExtractorHoodExternal")}
                          {renderEvidencePill("KitchenExtractorHoodExternal", "Kitchen hood")}</>}
                        {...defaultYesNo("KitchenExtractorHoodExternal")}
                        onChange={(value) => setComplianceSettings({ KitchenExtractorHoodExternal: value })} />
                      )}
                      <ElectricitySupplyFields targetRoot={targetRoot} defaultsJson={defaultsJson} label={(text, key) => complianceFieldLabel(text, key)} />
                    </div>
                  </div>
                )}
              </div>

              {/* Air Tightness Settings Section */}
              <div
                data-field-section="airTightness"
                style={{
                  marginTop: "var(--spacing-md)",
                  borderTop: "1px solid var(--border-subtle)",
                  paddingTop: "var(--spacing-md)",
                }}
              >
                <GlobalSettingsAccordionHeader
                  title={GLOBAL_SETTINGS_SECTION_TITLES.airTightness}
                  expanded={airTightnessExpanded}
                  onToggle={() => setAirTightnessExpanded(!airTightnessExpanded)}
                  errorCount={requiredCountIn("airTightness")}
                  infoCount={comparisonGlobalSections.airTightness.length}
                />
                <GlobalSettingsSectionValidationStrip
                  expanded={airTightnessExpanded}
                  errorIssues={unmarkedIssuesIn("airTightness")}
                  infoIssues={comparisonGlobalSections.airTightness}
                />

                {airTightnessExpanded && (
                  <div
                    style={{
                      padding: "var(--spacing-md)",
                      display: "flex",
                      flexDirection: "column",
                      gap: "var(--spacing-md)",
                    }}
                  >
                    <SettingsDropdown row="AirPermeability_test_pressure" issues={fieldIssues}
                      label={
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: "6px",
                          }}
                        >
                          {helpLabel("Test pressure", "AirPermeability_test_pressure")}
                          {renderEvidencePill(
                            "AirPermeability_test_pressure",
                            "Test pressure"
                          )}
                        </div>
                      }
                      value={
                        complianceSettings.AirPermeability_test_pressure || ""
                      }
                      onChange={(value) => {
                        setComplianceSettings({
                          AirPermeability_test_pressure:
                            value === ""
                              ? undefined
                              : (value as "Standard" | "Pulse test only"),
                        });
                      }}
                      options={[
                        { value: "Standard", label: fhsInputRules ? "Standard" : "Blower door (50 Pa)" },
                        { value: "Pulse test only", label: fhsInputRules ? "Pulse test only" : "Pulse (4 Pa)" },
                      ]}
                      placeholder="Choose"
                      size="md"
                    />

                    <StandardInput
                      type="number"
                      unit={complianceFieldUnit("AirPermeability_test_result", "Test result")}
                      label={
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: "6px",
                          }}
                        >
                          {helpLabel("Test result", "AirPermeability_test_result")}
                          {comparisonGlobalFieldIndicators.AirPermeability_test_result
                            ?.length ? (
                            <ValidationIndicator
                              hasIssues
                              issues={
                                comparisonGlobalFieldIndicators.AirPermeability_test_result
                              }
                              size="small"
                              variant="info"
                            />
                          ) : null}
                          {renderEvidencePill(
                            "AirPermeability_test_result",
                            "Test result"
                          )}
                        </div>
                      }
                      value={
                        complianceSettings.AirPermeability_test_result?.toString() ||
                        ""
                      }
                      onChange={(e) => {
                        setComplianceSettings({
                          AirPermeability_test_result: e.target.value === "" ? undefined : Number(e.target.value),
                        });
                      }}
                      variant="ghost"
                      size="md"
                      error={fieldIssues["AirPermeability_test_result"]}
                    />
                  </div>
                )}
              </div>

              {/* Ventilation Environment Settings Section */}
              <div
                data-field-section="ventilation"
                style={{
                  marginTop: "var(--spacing-md)",
                  borderTop: "1px solid var(--border-subtle)",
                  paddingTop: "var(--spacing-md)",
                }}
              >
                <GlobalSettingsAccordionHeader
                  title={GLOBAL_SETTINGS_SECTION_TITLES.ventilation}
                  expanded={ventilationEnvExpanded}
                  onToggle={() =>
                    setVentilationEnvExpanded(!ventilationEnvExpanded)
                  }
                  errorCount={requiredCountIn("ventilation")}
                  infoCount={comparisonGlobalSections.ventilation.length}
                />
                <GlobalSettingsSectionValidationStrip
                  expanded={ventilationEnvExpanded}
                  errorIssues={unmarkedIssuesIn("ventilation")}
                  infoIssues={comparisonGlobalSections.ventilation}
                />

                {ventilationEnvExpanded && (
                  <div
                    style={{
                      padding: "var(--spacing-md)",
                      display: "flex",
                      flexDirection: "column",
                      gap: "var(--spacing-md)",
                    }}
                  >
                    <StandardInput
                      type="number"
                      unit={complianceFieldUnit("AirPermeability_ventilation_zone_height", "Ventilation zone height (m)")}
                      label={
                        <>
                          {complianceFieldLabel(
                            "Ventilation zone height (m)",
                            "AirPermeability_ventilation_zone_height"
                          )}
                          {renderEvidencePill(
                            "AirPermeability_ventilation_zone_height",
                            "Ventilation zone height"
                          )}
                        </>
                      }
                      // Where the target derives it, the source is known before the model converts.
                      labelExtra={ventHeightFromConverter && !isVentHeightManualOverride && !(shownVentHeight > 0)
                        ? <SourceNote>from the drawing</SourceNote>
                        : <SourceTag shown={shownVentHeight > 0 ? shownVentHeight : undefined} overridden={isVentHeightManualOverride} unit="m"
                            fieldLabel="Ventilation zone height" onUse={() => setComplianceSettings({ AirPermeability_ventilation_zone_height: undefined })} />}
                      value={
                        isVentHeightManualOverride
                          ? complianceSettings.AirPermeability_ventilation_zone_height!.toString()
                          : shownVentHeight > 0
                          ? shownVentHeight.toString()
                          : ""
                      }
                      onChange={(e) => {
                        const val = e.target.value === "" ? NaN : parseFloat(e.target.value);
                        setComplianceSettings({
                          AirPermeability_ventilation_zone_height:
                            isNaN(val) || (shownVentHeight > 0 && Math.abs(val - shownVentHeight) < 1e-9) ? undefined : val,
                        });
                      }}
                      placeholder={shownVentHeight > 0 ? shownVentHeight.toString() : "—"}
                      className={isVentHeightManualOverride ? "" : "field-value--source"}
                      variant="ghost"
                      size="md"
                      error={fieldIssues["AirPermeability_ventilation_zone_height"]}
                    />

                    {/* Where DESNZ derives shield class from the terrain class, terrain comes first. */}
                    <div style={{ display: "flex", flexDirection: "column", gap: "var(--spacing-md)" }}>
                    <div style={{ order: requiredRows.has("Ventilation_terrain_class") ? 2 : 1 }}>
                    <SettingsDropdown row="Ventilation_shield_class" issues={fieldIssues}
                      label={helpLabel("Shield class", "Ventilation_shield_class")}
                      labelExtra={complianceSettings.Ventilation_shield_class || requiredRows.has("Ventilation_shield_class") ? undefined
                        : <SourceNote>{derivedRows.has("Ventilation_shield_class") ? "from the terrain" : "default"}</SourceNote>}
                      className={complianceSettings.Ventilation_shield_class ? "" : "field-value--source"}
                      // A blank that follows the terrain stays a choice; a plain default shows as the chosen class, with the tag.
                      value={complianceSettings.Ventilation_shield_class || (derivedRows.has("Ventilation_shield_class") || requiredRows.has("Ventilation_shield_class") ? "" : "Normal")}
                      onChange={(value) => {
                        const val =
                          value === ""
                            ? undefined
                            : (value as "Open" | "Normal" | "Shielded");
                        setComplianceSettings({
                          Ventilation_shield_class: val,
                        });
                      }}
                      options={[
                        ...(derivedRows.has("Ventilation_shield_class") ? [{ value: "", label: terrainShelter ?? "—" }] : []),
                        ...choiceOptions("Ventilation_shield_class"),
                      ]}
                      size="md"
                    />

                    </div>
                    <div style={{ order: requiredRows.has("Ventilation_terrain_class") ? 1 : 2 }}>
                    <SettingsDropdown row="Ventilation_terrain_class" issues={fieldIssues}
                      label={helpLabel("Terrain class", "Ventilation_terrain_class")}
                      labelExtra={complianceSettings.Ventilation_terrain_class || !terrainDefault ? undefined : <SourceNote>default</SourceNote>}
                      className={complianceSettings.Ventilation_terrain_class ? "" : "field-value--source"}
                      // On a Core model a blank shows its default as the chosen class, with the default tag, so the list names each class once.
                      value={complianceSettings.Ventilation_terrain_class || (terrainDefault ?? "")}
                      onChange={(value) => {
                        const val =
                          value === ""
                            ? undefined
                            : (value as
                                | "OpenWater"
                                | "OpenField"
                                | "Suburban"
                                | "Urban");
                        setComplianceSettings({
                          Ventilation_terrain_class: val,
                        });
                      }}
                      options={choiceOptions("Ventilation_terrain_class")}
                      size="md"
                    />

                    </div>
                    </div>
                    <StandardInput
                      type="number"
                      unit={complianceFieldUnit("Ventilation_altitude", "Altitude (m)")}
                      label={complianceFieldLabel("Altitude (m)", "Ventilation_altitude")}
                      value={
                        complianceSettings.Ventilation_altitude?.toString() ||
                        ""
                      }
                      onChange={(e) => {
                        const val =
                          e.target.value === ""
                            ? undefined
                            : parseFloat(e.target.value);
                        setComplianceSettings({
                          Ventilation_altitude:
                            val !== undefined && isNaN(val) ? undefined : val,
                        });
                      }}
                      variant="ghost"
                      size="md"
                      placeholder={requiredRows.has("Ventilation_altitude") ? "Above sea level" : "30"}
                      labelExtra={requiredRows.has("Ventilation_altitude") || complianceSettings.Ventilation_altitude !== undefined ? undefined : <SourceNote>default</SourceNote>}
                      error={fieldIssues["Ventilation_altitude"]}
                    />

                    <StandardInput
                      type="number"
                      unit={complianceFieldUnit("Ventilation_ventilation_zone_base_height", "Ventilation zone base height (m)")}
                      label={
                        <>
                          {complianceFieldLabel(
                            "Ventilation zone base height (m)",
                            "Ventilation_ventilation_zone_base_height"
                          )}
                          {renderEvidencePill(
                            "Ventilation_ventilation_zone_base_height",
                            "Ventilation zone base height"
                          )}
                        </>
                      }
                      labelExtra={<SourceTag shown={suggestedVentBaseHeight} overridden={isVentBaseHeightManualOverride} unit="m"
                        fieldLabel="Ventilation zone base height" onUse={() => setComplianceSettings({ Ventilation_ventilation_zone_base_height: undefined })} />}
                      className={isVentBaseHeightManualOverride ? "" : "field-value--source"}
                      value={
                        isVentBaseHeightManualOverride
                          ? complianceSettings.Ventilation_ventilation_zone_base_height!.toString()
                          : suggestedVentBaseHeight.toString()
                      }
                      onChange={(e) => {
                        const val = e.target.value === "" ? NaN : parseFloat(e.target.value);
                        setComplianceSettings({
                          Ventilation_ventilation_zone_base_height:
                            isNaN(val) || Math.abs(val - suggestedVentBaseHeight) < 1e-9 ? undefined : val,
                        });
                      }}
                      variant="ghost"
                      size="md"
                      placeholder={suggestedVentBaseHeight.toString()}
                      error={fieldIssues["Ventilation_ventilation_zone_base_height"]}
                    />

                    <YesNoField label="Noise nuisance" fieldKey="Ventilation_noise_nuisance"
                      shownLabel={helpLabel("Noise nuisance", "Ventilation_noise_nuisance")}
                      value={complianceSettings.Ventilation_noise_nuisance}
                      onChange={(value) => setComplianceSettings({ Ventilation_noise_nuisance: value })} />
                  </div>
                )}
              </div>

              {thermalBridgingSection}
{joinPartsRow}
            </>
          )}
        </div>
      </dialog>
    </div>,
    document.body
  );
}
