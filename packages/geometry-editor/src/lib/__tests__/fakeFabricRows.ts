// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A stand-in for the host's Rust `fabric_rows` (`hemie_fabric_row.rs` `fabric_rows_json`), which the test setup registers
 * for every test. `fabricRows.test.ts` holds it to the Rust answers in
 * `vulcan-model-transform/tests/fixtures/fabric_rows_parity.json`. It reads each element as it is drawn; the Rust rule
 * answers from the conversion, so a test of a vaulted ceiling or a flat plane beside a room uses the real one (the CLI's tests).
 * For an older file it compares no constructions: it states all that the row gave. A test of a changed result takes the
 * Rust answer from the table (`bandRows.test.ts`).
 */
import hemieTables from '../../../../../crates/vulcan-model-transform/src/hemie_tables.json';
import { pitchFacing } from '../../geometry/constants';
import type { FabricRowsRule } from '../fabricRows';
import { fakeRoomsInRoof } from './fakeRoomsInRoof';

type Row = Readonly<Record<string, unknown>> & { Name: string; Type: string; Zone: string; coords: string; extra_json?: Readonly<Record<string, unknown>> };
const { model_band: modelBand, no_band: noBand, own_type: ownType, located } = hemieTables.row_by_band;
const OWN_U = ['u_value', 'thermal_resistance_construction', 'thermal_resistance_floor_construction', 'vulcan_assembly_v1', 'wall_layers'];
const BAY_VALUES = ['u_value', 'thermal_resistance_construction', 'areal_heat_capacity'];
const FLOORS: Readonly<Record<string, string>> = {
  Slab_no_edge_insulation: 'not_edge_insulated_ground_attached_floor', Slab_edge_insulation: 'edge_insulated_ground_attached_floor',
  Suspended_floor: 'suspended_floor', Heated_basement: 'heated_basement_floor', Unheated_basement: 'unheated_basement_floor',
};
const value = (row: Row, key: string) => {
  const own = row[key] !== undefined && row[key] !== null && row[key] !== '' ? row[key] : row.extra_json?.[key];
  return own === null || own === '' ? undefined : own;
};
const points = (row: Row) => (row.coords ? row.coords.split('|').map((point) => point.split(',').map(Number)) : []);
const level = (row: Row) => Math.round(points(row)[0]?.[2] ?? 0);
const hostOf = (row: Row, rows: readonly Row[]) => {
  const host = value(row, 'linked_wall') ?? value(row, 'parent_element');
  return host === undefined ? undefined : rows.find((other) => other.Name === host);
};

/** `drawn_type`. */
function drawnType(row: Row, rows: readonly Row[], room: number | null, parkHome: boolean): string | undefined {
  const pitch = value(row, 'pitch');
  const facing = typeof pitch === 'number' ? pitchFacing(pitch) : undefined;
  const line = points(row).length === 2;
  const part = value(row, 'hemie_bundle') as { kind?: string; role?: string; part?: string } | undefined;
  const park = parkHome && !row.extra_json?.dormer_bundle && part?.kind !== 'bay' && part?.kind !== 'conservatory';
  switch (row.Type) {
    case 'BuildingElementTransparent': return 'window';
    case 'BuildingElementPartyWall': return line ? 'party_wall' : undefined;
    case 'BuildingElementAdjacentUnconditionedSpace_Simple': return line ? 'sheltered_wall' : facing === 'down' ? 'above_internal_unconditioned_area_floor' : undefined;
    case 'BuildingElementGround': return park ? 'park_home_floor' : FLOORS[String(value(row, 'floor_type'))];
    case 'BuildingElementAdjacentConditionedSpace':
      return line || value(row, '_vulcan_ui_party_element') !== true ? undefined : facing === 'down' ? 'party_floor' : 'party_ceiling';
    case 'BuildingElementOpaque': break;
    default: return undefined;
  }
  if (value(row, 'is_external_door') === true) {
    return ['BuildingElementPartyWall', 'BuildingElementAdjacentUnconditionedSpace_Simple'].includes(String(hostOf(row, rows)?.Type)) ? 'party_or_sheltered_door' : 'external_door';
  }
  if (line) return park && level(row) !== room ? 'park_home_wall' : 'external_wall';
  // A bay's own roof, or a member of the roof part fitted over it.
  const overBay = part?.kind === 'roof' && rows.some((other) => {
    const tag = value(other, 'hemie_bundle') as { kind?: string; bundle_id?: string } | undefined;
    return tag?.kind === 'bay' && part.part !== undefined && tag.bundle_id === part.part;
  });
  if (((part?.kind === 'bay' && part.role === 'roof') || overBay) && facing) return pitch === 0 ? 'mini_flat_roof' : 'mini_pitched_roof';
  const ceiling = room !== null && (level(row) === room || level(row) === room + 1);
  if (facing === 'down') return 'above_external_area_floor';
  if (facing !== 'up') return undefined;
  if (pitch === 0) return ceiling ? 'unheated_pitched_roof' : park ? 'park_home_flat_roof' : 'flat_roof';
  if (value(row, 'is_unheated_pitched_roof') !== true) return 'heated_pitched_roof';
  return park && !ceiling ? 'park_home_pitched_roof' : value(row, 'thatched') === true ? 'thatched_roof' : 'unheated_pitched_roof';
}

export const fakeFabricRows: FabricRowsRule = (rowsJson) => {
  const { Metadata = [], ...sections } = JSON.parse(rowsJson) as Record<string, Row[]> & { Metadata?: { Field: string; Value: unknown }[] };
  const setting = (field: string) => (Metadata as unknown as { Field: string; Value: unknown }[]).find((row) => row.Field === field)?.Value;
  const rows = Object.values(sections).flat() as Row[];
  const room = (JSON.parse(fakeRoomsInRoof(JSON.stringify(rows.filter((row) => points(row).length >= 2).map((row) => ({ ...row.extra_json, ...row, type: row.Type, coords: points(row) }))))) as { level: number | null }).level;
  const answer = (row: Row): Record<string, unknown> | null => {
    const type = drawnType(row, rows, room, setting('General_build_type') === 'park home');
    if (!type) return null;
    // `construction_host`: a bay wall with none of these values takes its host wall's construction.
    const tag = value(row, 'hemie_bundle') as { kind?: string; role?: string; host_wall?: string } | undefined;
    const bayHost = tag?.kind === 'bay' && tag.role?.endsWith('-wall') && BAY_VALUES.every((key) => value(row, key) === undefined)
      ? rows.find((other) => other.Name === tag.host_wall) : undefined;
    if (bayHost) {
      const { takes, on_open: open } = answer(bayHost) as { takes: Record<string, unknown>; on_open?: { had?: unknown; has?: unknown } };
      const stated = ['wall_construction_type', 'retrofit_insulation', 'u_value', 'areal_heat_capacity'].flatMap((key) => { const own = value(bayHost, key); return own === undefined ? [] : [[key, own]]; });
      return { construction_type: type, takes: { ...takes, ...Object.fromEntries(stated) }, host: bayHost.Name, ...(open?.had ? { on_open: { own: {}, states: {}, had: open.had, has: open.has } } : {}) };
    }
    let whole: Record<string, unknown> = {};
    try {
      whole = JSON.parse(String(setting(`HEMIE_construction_${type}`) ?? '{}')) as Record<string, unknown>;
    } catch { /* As the converter: a row it cannot read states nothing. */ }
    if (type === 'window') delete whole.age_band;
    if (value(row, 'thermal_resistance_floor_construction') !== undefined) {
      delete whole.insulation_thickness;
      delete whole.insulation_thermal_conductivity;
    }
    const host = type.endsWith('_door') ? hostOf(row, rows) : undefined;
    const own = value(row, 'age_band') ?? (host && value(host, 'age_band'));
    const model = setting('HEMIE_age_band');
    const older = Number(setting('VulcanCsvVersion') ?? 1) < 7;
    const had = (key: string) => value(row, key) ?? whole[key] ?? undefined;
    // `enter_zero_insulation`: 0 mm, a flat bay roof with no thickness, and a flat roof of band A to D whose location is not known.
    const notInsulated = older && located.includes(type) && type !== 'mini_pitched_roof' && had('insulation_location') !== undefined
      && (had('insulation_thickness') === 0 || (['insulation_thickness', ...OWN_U].every((key) => had(key) === undefined)
        && (type === 'mini_flat_roof' || (type === 'flat_roof' && had('insulation_location') === 'unknown' && 'ABCD'.includes(String(own ?? model)))))) ? { not_insulated: true } : {};
    const layered = type === 'external_wall' || type === 'sheltered_wall';
    const typed = layered && value(row, 'wall_construction_type') !== undefined;
    const banded = own !== undefined && !!model && own !== model && !noBand.includes(type);
    if (!banded && !typed) return { construction_type: type, takes: whole, ...notInsulated };
    const notForIt = (key: string) => (banded && modelBand.includes(key)) || (typed && ownType.includes(key));
    const read = (key: string) => (key === 'vulcan_assembly_v1' || key === 'wall_layers' ? layered : key !== 'thermal_resistance_floor_construction' || (row.Type === 'BuildingElementGround' && type !== 'park_home_floor'));
    const ownU = OWN_U.some((key) => read(key) && value(row, key) !== undefined);
    const hasLocation = banded && located.includes(type) && (!ownU || (whole.insulation_location ?? null) !== null);
    const bandOnly = Object.fromEntries(Object.entries(whole).filter(([key, stated]) => notForIt(key) && ![null, false, '', 'as built', 'unknown'].includes(stated as never)
      && value(row, key) === undefined && !(key === 'u_value' && ownU)));
    if (!older) {
      const takes = { ...Object.fromEntries(Object.entries(whole).filter(([key]) => !notForIt(key))), ...(hasLocation ? { insulation_location: 'unknown' } : {}) };
      return { construction_type: type, takes, ...(typed ? { own_type: true } : {}), ...(banded ? { other_band: own } : {}), ...(Object.keys(bandOnly).length ? { band_only: bandOnly } : {}) };
    }
    const noLocation = hasLocation && !ownU && had('insulation_location') === undefined && had('u_value') === undefined;
    if (noLocation && had('insulation_thickness') === undefined && !type.startsWith('mini_')) bandOnly.insulation_thickness = 0;
    // What the host says the row gave by mistake is not stated.
    const mistaken = (typed && type === 'external_wall' ? setting('NotOfRow') ?? [] : []) as readonly string[];
    const [states, lost] = [false, true].map((is) => Object.fromEntries(Object.entries(bandOnly).filter(([key]) => mistaken.includes(key) === is)));
    const isUnlocated = noLocation && Number(had('insulation_thickness') ?? 0) !== 0;
    return { construction_type: type, takes: whole, ...(typed ? { own_type: true } : {}), ...(Object.keys(bandOnly).length ? { on_open: { own: states, states, ...(Object.keys(lost).length ? { had: lost, has: {} } : {}) } } : {}), ...(isUnlocated ? { unlocated: true } : {}), ...notInsulated };
  };
  const answers = rows.map((row) => [`/Zone/${row.Zone}/BuildingElement/${row.Name.replace(/~/g, '~0').replace(/\//g, '~1')}`, answer(row)] as const);
  // Of two rows of one name the first answers, as in the map the Rust rule gives.
  return JSON.stringify(Object.fromEntries(answers.reverse()));
};
