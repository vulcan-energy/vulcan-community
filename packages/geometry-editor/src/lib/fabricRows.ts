// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import modelFileWords from '../../../../crates/vulcan-model-transform/src/model_file_words.json';
import type { Element } from '../geometry/types';
import { elementCsvSection } from '../geometry/io/geometryCsvLayouts';
import { elementRow } from './elementRow';
import { missingModelRule, ModelRulesPending } from './windowOpenArea';

/**
 * What an element takes from its Fabric tab row, as the HEM:EPC conversion takes it: its construction type, and the row's
 * facts. The rule lives once, in Rust (`vulcan-model-transform` `hemie_fabric_row.rs`); a host whose WASM carries it
 * registers it here (`fabric_rows`, through `registerModelRules`). The panel, the row's count and the open step ask it;
 * there is no second rule to guess with.
 */

/** The WASM's `fabric_rows`: the model's rows by section as JSON in, a JSON map from element path to its answer or null out. */
export type FabricRowsRule = (rowsJson: string) => string;

export type FabricRow = Readonly<{
  constructionType: string;
  /** The row's facts the element takes. */
  takes: Readonly<Record<string, unknown>>;
  /** The element's age band, when the row's insulation and U-value are not for it. */
  otherBand?: string;
  /** A bay wall with no U-value, resistance or heat capacity of its own: the name of its host wall, whose construction HEM:EPC gets for it. `takes` is that construction. */
  host?: string;
  /** A wall that states a wall type of its own: the row's U-value, layers and heat capacity are not for it. */
  ownType?: true;
  /** With `otherBand` or `ownType`: the row's facts that are not for the element, less those it states and the defaults. */
  bandOnly?: Readonly<Record<string, unknown>>;
  /** For an element of another band, or a wall of its own type, in a file older than the rule: what the open of the file does to it. */
  onOpen?: BandRowOnOpen;
  /** In a file older than the rule: its thickness has no location, which stopped the run. */
  unlocated?: boolean;
  /** In a file older than the rule: it holds an insulation location that the converter now leaves out, as the roof has no insulation. */
  notInsulated?: boolean;
}>;

/**
 * What the open of an older file writes on an element (`own`), the same by the row's field as the notice shows it
 * (`states`), and, where HEM then gets another construction than before, what the element had and what it has now. The
 * converter compares the two (`hemie_fabric_row.rs` `on_open`); with no `had`, HEM gets the same.
 */
export type BandRowOnOpen = Readonly<Record<'own' | 'states', Readonly<Record<string, unknown>>> & Partial<Record<'had' | 'has', Readonly<Record<string, unknown>>>>>;

/**
 * What the rule reads besides the elements: the Fabric tab's rows, the build type, and the version the file is of.
 * `notOfRow`: on an open of an older file, the external wall row's fields that an external wall of its own type took by mistake
 * (`IoSliceOptions.notOfRow`).
 */
export type FabricModel = Readonly<{ settings?: Readonly<Record<string, string>>; buildType?: string; csvVersion?: number; notOfRow?: readonly string[] }>;

type Answer = Record<string, { construction_type: string; takes: Record<string, unknown>; other_band?: string; own_type?: true; host?: string; band_only?: Record<string, unknown>; on_open?: BandRowOnOpen; unlocated?: boolean; not_insulated?: boolean } | null>;
const sameSettings = (a: FabricModel['settings'], b: FabricModel['settings']) => a === b
  || (!!a && !!b && Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([key, value]) => b[key] === value));
type Asked = { elements: readonly Element[]; settings: FabricModel['settings']; model: string; rows: Map<Element, FabricRow | undefined> };

let rule: FabricRowsRule | null = null;
// A model is asked about many times over between edits, with its settings (a panel, the Fabric tab) and without.
let asked: Asked[] = [];
const KEPT = 4;

/** Registers the converter's rule (the WASM's `fabric_rows`); null removes it. */
export function setFabricRowsRule(next: FabricRowsRule | null): void {
  rule = next;
  asked = [];
}

const ZONE = 'Z';
const pathOf = (name: string) => `/Zone/${ZONE}/BuildingElement/${name.replace(/~/g, '~0').replace(/\//g, '~1')}`;

function ask(elements: readonly Element[], { settings, buildType, csvVersion = modelFileWords.csv_version.current, notOfRow }: FabricModel): Asked['rows'] {
  const model = `${csvVersion} ${buildType ?? ''} ${notOfRow ?? ''}`;
  const known = asked.find((one) => sameSettings(one.settings, settings) && one.model === model && one.elements.length === elements.length
    && one.elements.every((element, index) => element === elements[index]));
  if (known) return known.rows;
  if (!rule) throw missingModelRule('fabric_rows', 'This host cannot read the Fabric tab rows');
  const sections: Record<string, Record<string, unknown>[]> = { Metadata: Object.entries({ ...settings, VulcanCsvVersion: csvVersion, General_build_type: buildType, NotOfRow: notOfRow })
    .flatMap(([Field, Value]) => (Value === undefined ? [] : [{ Field, Value }])) };
  // An answer is by name. Of two elements of one name (which the converter refuses) an opening's wall is the first.
  const names = new Map<Element, string>();
  const taken = new Set<string>();
  elements.forEach((element, index) => {
    names.set(element, taken.has(element.name) ? `${element.name} ${element.id ?? index}` : element.name);
    taken.add(names.get(element)!);
  });
  for (const element of elements) {
    const section = elementCsvSection(element.type);
    if (section) (sections[section] ??= []).push({ ...elementRow(element, ZONE), Name: names.get(element)! });
  }
  const answer = JSON.parse(rule(JSON.stringify(sections))) as Answer;
  const rows = new Map(elements.map((element) => {
    const said = answer[pathOf(names.get(element)!)];
    return [element, said ? { constructionType: said.construction_type, takes: said.takes, ...(said.other_band ? { otherBand: said.other_band } : {}), ...(said.own_type ? { ownType: true as const } : {}), ...(said.host ? { host: said.host } : {}),
      ...(said.band_only ? { bandOnly: said.band_only } : {}), ...(said.on_open ? { onOpen: said.on_open } : {}), ...(said.unlocated ? { unlocated: true } : {}), ...(said.not_insulated ? { notInsulated: true } : {}) } : undefined] as const;
  }));
  asked = [{ elements: [...elements], settings, model, rows }, ...asked].slice(0, KEPT);
  return rows;
}

/**
 * What each element takes from its row; undefined for one HEM:EPC gives no construction. Throws `ModelRulesPending` while
 * the host loads the rule.
 */
export const fabricRows = (elements: readonly Element[], model: FabricModel): ReadonlyMap<Element, FabricRow | undefined> => ask(elements, model);

/** What `element` takes, in the model `elements` draw; an edited copy stands in for the one of its id. As `fabricRows`. */
export function fabricRow(element: Element, elements: readonly Element[], model: FabricModel): FabricRow | undefined {
  const at = elements.indexOf(element);
  const drawn = at >= 0 ? elements
    : elements.some((other) => other.id === element.id) ? elements.map((other) => (other.id === element.id ? element : other)) : [...elements, element];
  return fabricRows(drawn, model).get(element);
}

/** `fabricRows` for a panel, which can render while the host loads the rule: no answer yet. */
export function shownFabricRows(elements: readonly Element[], model: FabricModel): ReadonlyMap<Element, FabricRow | undefined> {
  try {
    return ask(elements, model);
  } catch (error) {
    if (error instanceof ModelRulesPending) return new Map();
    throw error;
  }
}
