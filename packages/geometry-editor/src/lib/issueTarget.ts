// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** Where a HEM input validation path lands in the editor. */
export type IssueTarget = {
  zoneId?: string;
  /** Every zone the row is about, where it names the Zone section as a whole (several zones on HEM:EPC); `zoneId` is the first. */
  zoneIds?: readonly string[];
  elementId?: string;
  fieldKey?: string;
  section?: string;
  /** The object that owns the issue (element, zone-level key or top-level entry), as decoded segments. */
  ownerKey: string;
  /** The zone's and the element's names as the editor shows them, when the model has them. */
  zoneName?: string;
  elementName?: string;
  /** The drawing has no zone: a Zone path then names the defaults template's placeholder zone. */
  noZoneDrawn?: boolean;
};

// Zone-level HEM keys whose editor control has a different field key.
const ZONE_FIELD_KEYS: Record<string, string> = { ThermalBridging: 'simplifiedThermalBridging', area: 'floorArea' };

/**
 * Splits a JSON pointer (leading '/' optional) into decoded segments. One of several batteries on a supply has its
 * place before its name in the model (`1 Garage`, `builder.rs` `battery_key`): its segment is the name.
 */
export const issuePathSegments = (path?: string) =>
  (path ?? '').replace(/^(\/?EnergySupply\/[^/]+\/ElectricBattery\/)\d+ /, '$1').split('/').filter(Boolean).map((segment) => segment.replace(/~1/g, '/').replace(/~0/g, '~'));

/** A field's model path under its object's. */
export const childPointer = (path: string | undefined, field: string) => `${path ?? ''}/${field.replace(/~/g, '~0').replace(/\//g, '~1')}`;

export type IssueModel = {
  zones: ReadonlyArray<{ id: string; name?: string }>;
  elements: Iterable<{ id: string; name?: string; zoneId?: string; extra_json?: unknown } | undefined>;
};

/** A System row's plant sits under its own key: `extra_json.HotWaterSource['hw cylinder']`. */
const holdsPlant = (extra: unknown, section: string, key: string) => {
  const plants = (extra as Record<string, unknown> | undefined)?.[section];
  return typeof plants === 'object' && plants !== null && Object.prototype.hasOwnProperty.call(plants, key);
};

/**
 * Resolves a validation path to the zone/element and field the user should edit. The path names
 * the element: names match exactly within their zone; array indices after the field are dropped
 * (window_part_list/0 → window_part_list). A top-level plant path names a key, so it goes to the unique
 * Systems row that holds it, before a row of that name. The hot water demand as a whole goes to the unique hot water
 * system, and the Zone section as a whole to every zone.
 */
export function resolveIssueTarget(path: string | undefined, model: IssueModel): IssueTarget {
  const target = model.zones.length === 0 ? { ...resolvePath(path, model), noZoneDrawn: true } : resolvePath(path, model);
  if (target.elementId) return target;
  const elements = [...model.elements].filter((element) => element && (!target.zoneId || element.zoneId === target.zoneId));
  const s = issuePathSegments(path);
  // The hot water demand as a whole belongs to the hot water system it is drawn from.
  if (s[0] === 'HotWaterDemand' && !s[1]) {
    const systems = elements.filter((element) => {
      const sources = (element!.extra_json as Record<string, unknown> | undefined)?.HotWaterSource;
      return typeof sources === 'object' && sources !== null;
    });
    return systems.length === 1 ? { ...target, elementId: systems[0]!.id } : target;
  }
  if (s[0] === 'Zone' && !s[1] && model.zones.length > 0) return { ...target, zoneId: model.zones[0]!.id, zoneIds: model.zones.map((zone) => zone.id) };
  return target;
}

/** A converter error as the WASM writes it (`ValidationError`): `row_path` is the CSV row that built the object `path` names. */
export type ConverterValidationError = Readonly<{ code: string; path: string; message: string; row_path?: string }>;

/**
 * The saved check's issues on one element, each once, with the field it is on. Each lands where its row path
 * names, else its path, as every other issue does.
 */
export function savedIssuesOn(errors: ReadonlyArray<ConverterValidationError>, model: IssueModel, elementId: string): Array<{ text: string; fieldKey?: string }> {
  const issues = new Map<string, string | undefined>();
  for (const error of errors) {
    const target = resolveIssueTarget(error.row_path ?? error.path, model);
    if (target.elementId !== elementId) continue;
    const text = `Schema: ${error.path ? `${error.path}: ` : ''}${error.message}`;
    if (!issues.has(text)) issues.set(text, target.fieldKey);
  }
  return [...issues].map(([text, fieldKey]) => ({ text, fieldKey }));
}

/** The row of a plant's own Type: the element's type (System) has the key `type`. */
export const PLANT_TYPE_FIELD = 'plant_type';

/**
 * The key of a field's row (`data-field-key`) in a plant's form, from its path there: its own name, but a heater's field
 * (<section>/<system>/HeatSource/<heater>/<field>) is its whole path, as a tank holds a field of that name for each heater.
 */
export const fieldRowKey = (s: readonly string[]): string => (s.length === 5 && s[2] === 'HeatSource' ? s.reduce(childPointer, '') : s[s.length - 1] ?? '');

/**
 * The control a plant path is on: a plant field, a tank heater's own field (`fieldRowKey`; under More: the go-to opens
 * More at it), a space heating system's heat source (HeatSource/name), a heating circuit's
 * controller field (ecodesign_controller/min_flow_temp), or a heat network factor
 * (EnergySupply_heat_network/factor/<factor>), or a test point's figure (test_data_EN14825/<n>/<field>, its table's
 * cell `test_data_EN14825.<n>.<field>`). The controller as a whole is its class, the first field it asks for.
 * Other deeper paths have no control of their own.
 */
const plantField = (s: string[]): string | undefined =>
  s.length === 3 ? (s[2] === 'ecodesign_controller' ? 'ecodesign_control_class' : s[2] === 'type' ? PLANT_TYPE_FIELD : s[2])
    : s.length === 4 && s[2] === 'ecodesign_controller' ? s[3]
      : s.length === 4 && s[0] === 'SpaceHeatSystem' && s[2] === 'HeatSource' ? 'HeatSource'
        : s.length === 5 && s[2] === 'test_data_EN14825' ? s.slice(2).join('.')
          : s.length === 5 && (s[2] === 'HeatSource' || s[3] === 'factor') ? fieldRowKey(s) : undefined;

function resolvePath(path: string | undefined, model: IssueModel): IssueTarget {
  const s = issuePathSegments(path);
  // A fan or a hot water outlet: /<section>/<kind>/<name>/<field>, never a row named as its kind.
  const kindThenName = (s[0] === 'InfiltrationVentilation' && s[1] === 'MechanicalVentilation') || s[0] === 'HotWaterDemand';
  if (kindThenName && s[2]) {
    const matches = [...model.elements].filter((element) => element?.name === s[2]);
    return {
      section: s[0],
      elementId: matches.length === 1 ? matches[0]!.id : undefined,
      // Deeper paths and `ductwork` have no control on the fan: its ducts are separate elements.
      fieldKey: matches.length === 1 && s.length === 4 && s[3] !== 'ductwork' ? s[3] : undefined,
      ownerKey: JSON.stringify(s.slice(0, 3)),
    };
  }
  if (s[0] !== 'Zone' || !s[1]) {
    // A plant by its key, which another row may have as its name; an entry that is an element (a panel) by its unique name.
    const holders = s[1] ? [...model.elements].filter((element) => holdsPlant(element?.extra_json, s[0]!, s[1]!)) : [];
    const matches = holders.length === 1 ? holders : s[1] && !kindThenName ? [...model.elements].filter((element) => element?.name === s[1]) : [];
    return {
      section: s[0],
      elementId: matches.length === 1 ? matches[0]!.id : undefined,
      elementName: matches.length === 1 ? matches[0]!.name : undefined,
      // An existing building's panel fields sit
      // under panels/<n> (/OnSiteGeneration/PV/panels/0/mounting_type).
      fieldKey: matches.length !== 1 ? undefined : holdsPlant(matches[0]!.extra_json, s[0]!, s[1]!) ? plantField(s) : s[2] === 'panels' ? s[4] : s[2],
      ownerKey: JSON.stringify(s.slice(0, 2)),
    };
  }
  const zone = model.zones.find((candidate) => candidate.name === s[1]);
  // A building element, or a junction's thermal bridge, by its name.
  if ((s[2] === 'BuildingElement' || s[2] === 'ThermalBridging') && s[3]) {
    let elementId: string | undefined;
    if (zone) {
      for (const element of model.elements) {
        if (element && element.zoneId === zone.id && element.name === s[3]) {
          elementId = element.id;
          break;
        }
      }
    }
    // A field of one of a window's parts or glazing sections (window_part_list/<n>/<field>) is that one's row
    // (`window_part_list.<n>.<field>`: WindowOpeningParts, GlazingSectionsField).
    const fieldKey = (s[4] === 'window_part_list' || s[4] === 'window_sections') && s[5] && s[6] ? `${s[4]}.${s[5]}.${s[6]}` : s[4];
    return { section: 'Zone', zoneId: zone?.id, zoneName: zone?.name, elementId, elementName: elementId ? s[3] : undefined, fieldKey, ownerKey: JSON.stringify(s.slice(0, 4)) };
  }
  return {
    section: 'Zone',
    zoneId: zone?.id,
    zoneName: zone?.name,
    fieldKey: s[2] && (ZONE_FIELD_KEYS[s[2]] ?? s[2]),
    ownerKey: JSON.stringify(s.slice(0, 3)),
  };
}
