// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

export type GeometrySchemaMode = 'core' | 'fhs';

/** Structural JSON Schema node; the public host contract does not own a schema implementation. */
export type GeometrySchemaNode = Readonly<Record<string, unknown>>;

/** Public tooltip shape compatible with Vulcan's existing schema parameter information. */
export interface GeometrySchemaParameterInfo {
  name: string;
  title?: string;
  description?: string;
  type: string | string[];
  units?: string | null;
  constraints?: Readonly<{
    min?: number;
    max?: number;
    enum?: readonly unknown[];
  }>;
  jsonPath: string;
  parentKeys: readonly string[];
  param: GeometrySchemaNode;
  variants?: readonly string[];
}

/**
 * The value scale a wrapper maps the areal heat capacity classes (Very light to Very heavy) to:
 * `surface`, EN ISO 52016-1 Table B.14 (HEM:FHS 1.0.0a7); `full_depth`, the full depth of the
 * element (HEM:FHS 1.0.0a9, HEM:EPC). The values are `AREAL_HEAT_CAPACITY_CLASSES` in the editor.
 */
export type ArealHeatCapacityScale = 'surface' | 'full_depth';

/** The areal heat capacity a target takes. */
export interface ArealHeatCapacityInput {
  /** What the target's wrapper reads a class as. */
  classes: ArealHeatCapacityScale;
  /** Element types that take a number in J/(m²·K) in place of a class; `all` for every type. */
  numberTypes: readonly string[] | 'all';
}

/**
 * The Rust HEM:FHS 1.0.0a7 target: what an unpinned CSV is, what the community tools convert with,
 * and the pin they write. Vulcan's UNPINNED_CSV_TARGET is the same id.
 */
export const A7_TARGET_BUNDLE_ID = 'rust-fhs-a7-62d3df70-c5ba2673';
/** A pin's engine id: a -vN suffix (pins saved before the content store) names a build of the same target. */
export const targetEngineId = (id: string): string => id.replace(/-v\d+$/, '');

/** The HEM:EPC pins the bundled HEM:EPC 0.13.2 schema serves (Vulcan's targets of that version). */
export const EPC_TARGET_IDS: readonly string[] = ['python-epc-0.13.2-6367f1ec-18032feb', 'python-epc-0.13.2-6367f1ec-18032feb-faster'];
/** Whether a pin is one of {@link EPC_TARGET_IDS}. */
export const isEpcTargetPin = (id: string | undefined): boolean => !!id && EPC_TARGET_IDS.includes(targetEngineId(id));

/** HEM:FHS 1.0.0a7, the target an unpinned CSV converts as: classes only, on the surface scale. */
export const A7_AREAL_HEAT_CAPACITY_INPUT: ArealHeatCapacityInput = Object.freeze({ classes: 'surface', numberTypes: Object.freeze([]) });

/** A host's areal heat capacity input for a pinned target id; undefined for a pin it cannot resolve. */
export type PinnedArealHeatCapacity = (targetBundleId: string) => ArealHeatCapacityInput | undefined;

/**
 * The areal heat capacity a document's own target takes, from its TargetBundleId: an unpinned
 * or a7-pinned document converts as HEM:FHS 1.0.0a7; any other pin goes to the host's resolver.
 * Undefined when the host has no resolver or cannot resolve the pin: the caller keeps the
 * values as they are and says so.
 */
export function documentArealHeatCapacity(
  targetBundleId: string | undefined,
  pinned: PinnedArealHeatCapacity | undefined,
): ArealHeatCapacityInput | undefined {
  return targetBundleId === undefined || targetEngineId(targetBundleId) === A7_TARGET_BUNDLE_ID ? A7_AREAL_HEAT_CAPACITY_INPUT : pinned?.(targetBundleId);
}

/** A host's per-target rules the schema cannot state. */
export interface TargetRules {
  /** Checks that the model is complete and consistent for this target, such as a wet emitter needing a heat source. */
  modelValidityChecks: boolean;
  /**
   * The FHS wrapper's own input rules: the living-room area split, thermal bridging, the FHS
   * missing-element rows, discrete areal heat capacity, the glazing limit. A target that reads
   * the FHS schema without the FHS wrapper sets this false.
   */
  fhsInputRules: boolean;
  /** Building Regulations checks, such as Part F and Part O. */
  buildingRegulationsChecks: boolean;
  /**
   * The host checks the model against this target as it is edited (the converter's live
   * preflight, `TargetValidation`). That check owns which inputs block the run: an element field
   * is required only where its report has an error, and a value the converter fills shows as a
   * default. Without one, the schema's required list stands in.
   */
  liveTargetCheck: boolean;
  /** The target as the user reads it ("HEM:EPC 0.13.2"): lines that name it use it. */
  targetLabel: string;
  /**
   * Field keys the target does not read, per element type: no form or Advanced field shows them. A value an element
   * states for one stays in the model, and the panel's kept-values line lists it, with Clear, unless Vulcan writes it
   * (`derivedFields`).
   */
  hiddenFields: Readonly<Record<string, readonly string[]>>;
  /**
   * Of `hiddenFields`, the keys Vulcan writes itself, per element type: from the drawing, a default it fills or a
   * picker. The kept-values line lists one only when the user owns its value (`userOwnsDerivedField`): Clear would
   * not hold, because Vulcan writes it again.
   */
  derivedFields: Readonly<Record<string, readonly string[]>>;
  /**
   * Field keys the schema requires that this target does not, per element type: the converter
   * supplies them (for example from construction bands), and an element may still state one.
   * Keyed by element type, or by `Type:subtype` (`WetEmitter:radiator`) for one subtype only.
   * With a live target check, only the editor's own field checks read it.
   */
  optionalFields: Readonly<Record<string, readonly string[]>>;
  /**
   * Systems take HEM Database products, which the product slot picker chooses. The host's other
   * product sources, such as a sample/catalogue source switch and element presets, do not apply.
   */
  hemDatabaseProducts: boolean;
  /**
   * Metadata rows the user must state for this target: no defaults-file value fills one, and an
   * unset one is an error. Global Settings shows a row that only some targets take (such as
   * `HasElectricitySmartMeter`) only when it is listed here.
   */
  requiredMetadataRows: readonly string[];
  /**
   * Metadata rows that take a DESNZ-defined default when unset, with that default as the user
   * reads it. Global Settings offers the row unset, with the default as its placeholder.
   */
  desnzDefaultRows: Readonly<Record<string, string>>;
  /**
   * Metadata rows the schema requires but the converter works out when unset (for example the
   * built form from the party walls). An unset one is no issue and no defaults value fills it.
   */
  derivedMetadataRows: readonly string[];
  /**
   * A battery states its age, grid charging and grid export; each one left unset takes a
   * DESNZ-defined default in the converter, which the battery form shows.
   */
  batteryGridInputs: boolean;
  /**
   * Build types that take the storey of dwelling and storeys in building rows, where the
   * target's schema states no condition for them.
   */
  storeyBuildTypes: readonly string[];
  /**
   * Fabric comes from construction bands: the model's age band and a construction per
   * construction type (the `HEMIE_` model settings), which an element may override. The host's
   * fabric defaults replace the default assemblies. It also offers the bay window and
   * conservatory bundles, which HEMIE Geometry takes.
   */
  constructionBands: boolean;
  /**
   * HEM:EPC before the model says whether the dwelling is a new build or an existing building: which of its values the
   * run uses is not known yet, so no line says a value is not used.
   */
  pathwayUnstated: boolean;
  /** The first zone states its living-room and rest-of-dwelling areas (the target's zone schema requires both). */
  zoneAreaSplit: boolean;
  /** The areal heat capacity the target takes: what a class means, and where a number goes instead. */
  arealHeatCapacity: ArealHeatCapacityInput;
  /** The converter's model profile the target converts under (vulcan-model-transform `ModelProfile`). */
  modelProfile: 'core' | 'fhs' | 'epc';
  /**
   * The wrapper starts the heating early (its advanced start) only under separate time and temperature control:
   * under temperature control alone the heating comes on at the start of each heating period.
   */
  noEarlyStartWithTempControl: boolean;
  /**
   * A party wall takes a U-value only for a cavity that lets heat through (HEM 1.0.0a8 on). An older
   * target asks every party wall for one (vulcan-model-transform `name_missing_fabric`).
   */
  partyWallUByCavity: boolean;
}

interface GeometrySchemaPropertyValidation {
  valid: boolean;
  errors?: readonly string[];
}

/**
 * Schema capability contributed by an editor host. Public editor modules depend
 * on this contract rather than a particular schema cache or runtime package.
 */
export interface GeometrySchemaPort {
  readonly availability: 'available' | 'unavailable';
  /** Notify mounted editors when the selected schema is cleared or becomes ready. */
  subscribe?(listener: () => void): () => void;
  /** Wraps the moment a loaded schema comes into use, so a store can read its model on each side (`asSchemaArrival`). */
  aroundArrival?(run: (arrive: () => void) => void): () => void;
  getRevision?(): number;
  /** The selected target's rules for these model settings; a rule it leaves out keeps the default of {@link targetRules}. */
  targetRules?(modelSettings: Readonly<Record<string, unknown>>): Partial<TargetRules> | undefined;
  /** The selected target's model type; undefined when the host has no target catalogue. */
  targetSchemaMode?(): GeometrySchemaMode | undefined;
  preload(mode: GeometrySchemaMode): Promise<void>;
  /** The schema's last load failed (its files could not be fetched); `preload` retries it. */
  loadFailed?(mode: GeometrySchemaMode): boolean;
  getRootSchema(mode: GeometrySchemaMode): GeometrySchemaNode | null;
  getElementSubschema(
    mode: GeometrySchemaMode,
    elementType: string,
    subtype?: string,
  ): GeometrySchemaNode | null;
  getBaseFieldsForElementType(elementType: string): readonly string[];
  getApplianceKeys(mode: GeometrySchemaMode): readonly string[];
  getStrictestIntegerKeysForElementType(
    elementType: string,
    subtype?: string,
  ): ReadonlySet<string>;
  getSchemaSubtypeForElementData(
    elementType: string,
    elementData: Readonly<Record<string, unknown>> | null | undefined,
  ): string | undefined;
  getConditionalRequiredFields(
    mode: GeometrySchemaMode,
    elementType: string,
    elementData: Readonly<Record<string, unknown>> | null | undefined,
    subtype?: string,
  ): readonly string[];
  validateProperty(
    mode: GeometrySchemaMode,
    elementType: string,
    subtype: string | undefined,
    propertyName: string,
    value: unknown,
  ): GeometrySchemaPropertyValidation;
  findParameter(
    paramId: string,
    contextPath?: readonly string[],
    elementType?: string,
    mode?: GeometrySchemaMode,
  ): GeometrySchemaParameterInfo | null;
}

/**
 * The model type of the selected target. With no port, or a host with no target catalogue, it is
 * the HEM 1.0.0a7 target an unpinned CSV converts as, and every pinned target, today: FHS. A new
 * model type, such as EPC, comes from the host's target here.
 */
export function targetSchemaMode(port?: GeometrySchemaPort): GeometrySchemaMode {
  return port?.targetSchemaMode?.() ?? 'fhs';
}

/** The ventilation design loads: no engine reads them, and saved models hold the values that Vulcan's defaults wrote. */
export const UNREAD_VENTILATION_LOADS = ['design_zone_heating_covered_by_mech_vent', 'design_zone_cooling_covered_by_mech_vent'];

/**
 * The host's rules over the defaults: model-validity checks run for every target, the FHS input
 * rules and Building Regulations checks for an FHS target, nothing is excluded or hidden,
 * products come from the host's own sources, no Metadata row is required beyond what the
 * schema and defaults decide, fabric comes from elements and default assemblies, no HEMIE
 * bundles are offered, areal heat capacity is HEM:FHS 1.0.0a7's (a number on a Core schema), and
 * the model profile is the schema's.
 */
export function targetRules(
  port: GeometrySchemaPort | undefined,
  modelSettings: Readonly<Record<string, unknown>>,
): TargetRules {
  return {
    modelValidityChecks: true,
    fhsInputRules: targetSchemaMode(port) === 'fhs',
    buildingRegulationsChecks: targetSchemaMode(port) === 'fhs',
    liveTargetCheck: false,
    targetLabel: 'this HEM version',
    // A heating system's floor area: only HEM:EPC on an existing building reads it (`editorTargetRules`).
    hiddenFields: { System: ['heated_floor_area'], MechanicalVentilation: UNREAD_VENTILATION_LOADS },
    derivedFields: { MechanicalVentilation: UNREAD_VENTILATION_LOADS },
    optionalFields: {},
    hemDatabaseProducts: false,
    requiredMetadataRows: [],
    desnzDefaultRows: {},
    derivedMetadataRows: [],
    batteryGridInputs: false,
    storeyBuildTypes: ['flat'],
    constructionBands: false,
    pathwayUnstated: false,
    zoneAreaSplit: targetSchemaMode(port) === 'fhs',
    // A Core-shaped schema takes a number on every element.
    arealHeatCapacity: targetSchemaMode(port) === 'fhs' ? A7_AREAL_HEAT_CAPACITY_INPUT : { classes: 'surface', numberTypes: 'all' },
    modelProfile: targetSchemaMode(port),
    noEarlyStartWithTempControl: false,
    partyWallUByCavity: false,
    ...port?.targetRules?.(modelSettings),
  };
}

function unavailable(operation: string): never {
  throw new Error(`Geometry schema ${operation} is unavailable`);
}

/** Explicit no-schema composition; callers must gate schema-backed behavior. */
export const unavailableGeometrySchemaPort: GeometrySchemaPort = Object.freeze({
  availability: 'unavailable',
  preload: async () => unavailable('preload'),
  getRootSchema: () => unavailable('root lookup'),
  getElementSubschema: () => unavailable('element lookup'),
  getBaseFieldsForElementType: () => unavailable('base-field lookup'),
  getApplianceKeys: () => unavailable('appliance-key lookup'),
  getStrictestIntegerKeysForElementType: () => unavailable('numeric-typing lookup'),
  getSchemaSubtypeForElementData: () => unavailable('subtype lookup'),
  getConditionalRequiredFields: () => unavailable('conditional-required lookup'),
  validateProperty: () => unavailable('property validation'),
  findParameter: () => unavailable('parameter lookup'),
});
