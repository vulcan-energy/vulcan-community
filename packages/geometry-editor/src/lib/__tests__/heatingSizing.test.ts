// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { NO_CYLINDER_RULE, NO_HEAT_PUMP_CAPACITY, sizeHeating, type DesignHeatLoss, type HeatPumpCapacity } from '../heatingSizing';

const zoneLoss = (designLossKw: number, htcWPerK = (designLossKw * 1000) / 22) => ({
  htcWPerK,
  fabricWPerK: htcWPerK,
  thermalBridgesWPerK: 0,
  ventilationWPerK: 0,
  designLossKw,
});

const loss = (zones: Record<string, number>, coldestHourC = -1): DesignHeatLoss => ({
  coldestHourC,
  setpointC: 21,
  weatherName: 'Bedford',
  zones: Object.fromEntries(Object.entries(zones).map(([k, v]) => [k, zoneLoss(v)])),
});

// One radiator, c chosen so output at 55 C flow is exactly 6 kW. The engine's emitter
// formula is c x (mean water - room)^n; with variable flow inside its range the return is
// flow - temp_diff_emit_dsgn (5 K), so the mean water temperature is 55 - 2.5 = 52.5 C.
const C6 = 6 / 31.5 ** 1.3;
/** kW carried per l/min per K of water (1 kg/l, 4184 J/kg K, as the engine). */
const K_WATER = 4.184 / 60;
const radiator = (c = C6) => ({ wet_emitter_type: 'radiator', c, n: 1.3, frac_convective: 0.7 });

const wet = (over: Record<string, unknown> = {}) => ({
  type: 'WetDistribution',
  HeatSource: { name: 'hp' },
  Zone: 'zone 1',
  design_flow_temp: 55,
  temp_diff_emit_dsgn: 5,
  // Wide enough that every load below 34.9 kW (100 l/min x 5 K) runs at the design drop.
  variable_flow: true,
  min_flow_rate: 1,
  max_flow_rate: 100,
  emitters: [radiator()],
  ecodesign_controller: { ecodesign_control_class: 1 },
  ...over,
});

const testRow = (letter: string, flow: number, capacity: number, temp: number) => ({
  test_letter: letter,
  design_flow_temp: flow,
  capacity,
  temp_test: temp,
  temp_outlet: flow,
  temp_source: temp,
  cop: 3,
});

const heatPump = (over: Record<string, unknown> = {}) => ({
  type: 'HeatPump',
  source_type: 'OutsideAir',
  sink_type: 'Water',
  modulating_control: true,
  min_modulation_rate_35: 0.4,
  min_modulation_rate_55: 0.5,
  backup_ctrl_type: 'TopUp',
  power_max_backup: 3,
  test_data_EN14825: [testRow('A', 35, 8, -7), testRow('A', 55, 6, -7), testRow('F', 35, 7, -10), testRow('F', 55, 5, -10)],
  ...over,
});

const boiler = { type: 'Boiler', rated_power: 24, modulation_load: 0.25 };

const model = (systems: Record<string, unknown>, sources: Record<string, unknown> = { hp: heatPump() }) => ({
  SpaceHeatSystem: systems,
  HeatSourceWet: sources,
});

/** A heat pump output fixture: kW at a flow (C). Default: 8 kW at 35 C to 6 kW at 55 C, linear, flat outside. */
type Curve = (flowC: number) => number;
const line = (kw35: number, kw55: number): Curve => (f) => kw35 + ((Math.min(55, Math.max(35, f)) - 35) * (kw55 - kw35)) / 20;
const DEFAULT_CURVE = line(8, 6);

/**
 * The design heat loss with each heat pump's output, as the engine gives it (DesignHeatLoss.heatPumps; the Rust
 * and Python tests check the engine's own numbers): `curve` at every 0.1 C from 20 to 120 C; nothing at or below
 * temp_lower_operating_limit; a reason for a source other than outside air or a heat network.
 */
function withEngine(m: { HeatSourceWet: Record<string, unknown> }, l: DesignHeatLoss, curve: Curve = DEFAULT_CURVE): DesignHeatLoss {
  if (l.heatPumps) return l;
  const heatPumps: Record<string, HeatPumpCapacity> = {};
  for (const [name, raw] of Object.entries(m.HeatSourceWet)) {
    const src = raw as Record<string, unknown>;
    if (src.type !== 'HeatPump') continue;
    if (src.source_type !== 'OutsideAir' && src.source_type !== 'HeatNetwork') { heatPumps[name] = { reason: 'Not known.' }; continue; }
    const limit = (src.temp_lower_operating_limit as number | undefined) ?? -20;
    const stops = l.coldestHourC <= limit;
    heatPumps[name] = {
      sourceTempC: l.coldestHourC, lowerLimitC: limit, stops,
      capacity: stops ? [] : Array.from({ length: 1001 }, (_, i) => (200 + i) / 10).map((flowC) => ({ flowC, kw: curve(flowC) })),
    };
  }
  return { ...l, heatPumps };
}
const size = (m: { HeatSourceWet: Record<string, unknown> } & Record<string, unknown>, l: DesignHeatLoss, curve?: Curve) => sizeHeating(m, withEngine(m, l, curve));

describe('sizeHeating: heat sources', () => {
  it.each([
    // [design loss kW, expected verdict, maxKw, minKw]
    [5, 'ok', 6, 3],
    // The 3 kW TopUp backup covers a 1 kW gap, not a 4 kW one.
    [7, 'uses-backup', 6, 3],
    [10, 'too-small', 6, 3],
    [2, 'too-big', 6, 3],
  ] as const)('heat pump with %s kW loss is %s', (designLossKw, verdict, maxKw, minKw) => {
    const [hp] = size(model({ s: wet() }), loss({ 'zone 1': designLossKw })).heatSources;
    expect(hp).toMatchObject({ status: 'ok', verdict, maxKw, minKw, flowTempC: 55, systems: ['s'] });
  });

  it('reads the engine output at the design flow and interpolates the modulation between 35 and 55 C', () => {
    const [hp] = size(model({ s: wet({ design_flow_temp: 45 }) }), loss({ 'zone 1': 5 })).heatSources;
    expect(hp.maxKw).toBeCloseTo(7);
    expect(hp.minKw).toBeCloseTo(0.45 * 7);
  });

  it('reports shortfall, balance point and backup when too small', () => {
    const l = loss({ 'zone 1': 8.8 }); // HTC 400 W/K
    const [hp] = size(model({ s: wet() }), l).heatSources;
    expect(hp.verdict).toBe('uses-backup');
    expect(hp.shortfallKw).toBeCloseTo(2.8);
    expect(hp.balancePointC).toBeCloseTo(21 - 6000 / 400);
    expect(hp.backup).toEqual({ kw: 3, replacesHeatPump: false });
  });

  it.each([
    // [backup kW, backup_ctrl_type, verdict, need]: TopUp needs the 2.8 kW gap; Substitute the whole 8.8 kW.
    [3, 'TopUp', 'uses-backup', 2.8],
    [2, 'TopUp', 'too-small', 2.8],
    [3, 'Substitute', 'too-small', 8.8],
    [9, 'Substitute', 'uses-backup', 8.8],
  ] as const)('a %s kW %s backup heater: %s', (kw, ctrl, verdict, need) => {
    const src = heatPump({ power_max_backup: kw, backup_ctrl_type: ctrl });
    const [hp] = size(model({ s: wet() }, { hp: src }), loss({ 'zone 1': 8.8 })).heatSources;
    expect(hp.verdict).toBe(verdict);
    expect(hp.backupNeedKw).toBeCloseTo(need);
  });

  it('a heat pump that stops needs the whole loss from its backup heater', () => {
    const src = heatPump({ temp_lower_operating_limit: -5, power_max_backup: 5 });
    const [hp] = size(model({ s: wet() }, { hp: src }), loss({ 'zone 1': 4 }, -7)).heatSources;
    expect(hp).toMatchObject({ verdict: 'uses-backup', backupNeedKw: 4 });
  });

  it.each([
    ['absent', { power_max_backup: undefined }],
    ['null', { power_max_backup: null }],
  ])('power_max_backup %s means no backup heater', (_label, over) => {
    const src = heatPump(over);
    const [hp] = size(model({ s: wet() }, { hp: src }), loss({ 'zone 1': 8 })).heatSources;
    expect(hp.backup).toBeNull();
  });

  it('a backup boiler counts as a backup heater of its rated power; Substitute replaces the heat pump', () => {
    const src = { ...heatPump({ boiler: { rated_power: 10 }, backup_ctrl_type: 'Substitute' }), power_max_backup: undefined };
    const [hp] = size(model({ s: wet() }, { hp: src }), loss({ 'zone 1': 8 })).heatSources;
    expect(hp.backup).toEqual({ kw: 10, replacesHeatPump: true });
  });

  it('a backup boiler without rated_power is an error that names the heat pump', () => {
    const src = { ...heatPump({ boiler: {} }), power_max_backup: undefined };
    const [hp] = size(model({ s: wet() }, { hp: src }), loss({ 'zone 1': 8 })).heatSources;
    expect(hp).toMatchObject({ status: 'error', reason: 'The backup boiler of heat pump "hp" has no rated_power.' });
  });

  // The engine's own output on the design day (DesignHeatLoss.heatPumps).
  it('a heat pump the engine stops on the design day gives 0 kW: too small, the gap from its limit', () => {
    const src = heatPump({ temp_lower_operating_limit: -5 });
    const [hp] = size(model({ s: wet() }, { hp: src }), loss({ 'zone 1': 4 }, -7)).heatSources;
    expect(hp).toMatchObject({ status: 'ok', verdict: 'too-small', maxKw: 0, minKw: null, shortfallKw: 4, stopsAtC: -5, balancePointC: null });
  });

  it('a capacity at or below zero is an error that names the heat pump', () => {
    const engine: HeatPumpCapacity = { sourceTempC: 20, lowerLimitC: -5, stops: false, capacity: [{ flowC: 55, kw: -0.25 }] };
    const [hp] = sizeHeating(model({ s: wet() }), { ...loss({ 'zone 1': 4 }), heatPumps: { hp: engine } }).heatSources;
    expect(hp).toMatchObject({ status: 'error', verdict: null, maxKw: null });
    expect(hp.reason).toBe('The test data of heat pump "hp" gives no heat at 55 °C flow on the design day. Check the capacity at each test point.');
  });

  it('a heat pump the engine cannot read is an error for that heat pump only', () => {
    const [hp] = sizeHeating(model({ s: wet() }), { ...loss({ 'zone 1': 4 }), heatPumps: { hp: { error: 'Expected 5 records for each design flow temperature' } } }).heatSources;
    expect(hp).toMatchObject({ status: 'error', reason: 'The HEM engine cannot read heat pump "hp": Expected 5 records for each design flow temperature' });
  });

  it('backup_ctrl_type None has no backup heater, whatever power_max_backup says (the engine sets it to 0)', () => {
    const [hp] = size(model({ s: wet() }, { hp: heatPump({ backup_ctrl_type: 'None' }) }), loss({ 'zone 1': 8 })).heatSources;
    expect(hp.backup).toBeNull();
  });

  it('a target build without heat pump output has no data for the heat pump, and still sizes the radiators', () => {
    const result = sizeHeating(model({ s: wet() }), loss({ 'zone 1': 4 }));
    expect(result.heatSources[0]).toMatchObject({ status: 'no-data', reason: NO_HEAT_PUMP_CAPACITY });
    expect(result.systems[0]).toMatchObject({ status: 'ok', verdict: 'ok' });
  });

  it('a heat network heat pump is sized from the engine output', () => {
    const [hp] = size(model({ s: wet() }, { hp: heatPump({ source_type: 'HeatNetwork', temp_distribution_heat_network: 20 }) }), loss({ 'zone 1': 5 })).heatSources;
    expect(hp).toMatchObject({ status: 'ok', verdict: 'ok', maxKw: 6 });
  });

  it('absent min modulation leaves minKw null and never says too big', () => {
    const src = heatPump({ min_modulation_rate_55: undefined });
    const [hp] = size(model({ s: wet() }, { hp: src }), loss({ 'zone 1': 0.5 })).heatSources;
    expect(hp).toMatchObject({ status: 'ok', verdict: 'ok', minKw: null });
    expect(hp.notes.join(' ')).toMatch(/minimum modulation rate is not given/);
  });

  it('air sink uses min_modulation_rate_20 at the low end', () => {
    const src = heatPump({ sink_type: 'Air', min_modulation_rate_20: 0.2, min_modulation_rate_35: undefined });
    const [hp] = size(model({ s: wet() }, { hp: src }), loss({ 'zone 1': 5 })).heatSources;
    expect(hp.minKw).toBeCloseTo(0.5 * 6);
  });

  it.each([
    [1, 'ok'],
    [10, 'too-small'],
  ] as const)('on/off heat pump with %s kW loss is %s, never too big', (designLossKw, verdict) => {
    const src = heatPump({ modulating_control: false });
    const [hp] = size(model({ s: wet() }, { hp: src }), loss({ 'zone 1': designLossKw })).heatSources;
    expect(hp).toMatchObject({ minKw: null, maxKw: 6, verdict });
    expect(hp.notes.join(' ')).toMatch(/cycles by design/);
  });

  it.each(['Ground', 'WaterGround', 'WaterSurface', 'ExhaustAirMEV', 'ExhaustAirMVHR', 'ExhaustAirMixed'])(
    '%s heat pumps are unsupported',
    (source_type) => {
      const [hp] = size(model({ s: wet() }, { hp: heatPump({ source_type }) }), loss({ 'zone 1': 4 })).heatSources;
      expect(hp).toMatchObject({ status: 'unsupported', maxKw: null, designLossKw: 4 });
      expect(hp.reason).toMatch(/^[A-Z][a-z ]+ heat pumps are not sized yet\.$/);
    },
  );

  it('a heat pump that charges a thermal store is unsupported, naming the store', () => {
    const store = { type: 'PrimaryThermalStore', HeatSource: { 'from ashp': { type: 'HeatSourceWet', name: 'hp' } } };
    const [hp, ts] = size(
      model({ s: wet({ HeatSource: [{ name: 'thermal store' }] }) }, { hp: heatPump(), 'thermal store': store }),
      loss({ 'zone 1': 4 }),
    ).heatSources;
    expect(hp).toMatchObject({ status: 'unsupported', reason: 'It only feeds "thermal store", which is not sized yet.' });
    expect(ts).toMatchObject({ status: 'unsupported', systems: ['s'] });
  });

  it('boiler range is modulation_load x rated_power to rated_power', () => {
    const [b] = size(model({ s: wet({ HeatSource: { name: 'b' } }) }, { b: boiler }), loss({ 'zone 1': 5 }))
      .heatSources;
    expect(b).toMatchObject({ kind: 'Boiler', status: 'ok', minKw: 6, maxKw: 24, verdict: 'too-big', backup: null });
  });

  it.each(['HeatBattery', 'HIU'])('%s is unsupported', (type) => {
    const [h] = size(model({ s: wet() }, { hp: { type } }), loss({ 'zone 1': 5 })).heatSources;
    expect(h).toMatchObject({ status: 'unsupported', designLossKw: 5, verdict: null });
  });

  it('sums the zones a heat source serves and counts a shared zone once', () => {
    const result = size(
      model({
        a: wet({ Zone: 'z1' }),
        b: wet({ Zone: 'z2', design_flow_temp: 45 }),
        c: wet({ Zone: 'z2', design_flow_temp: 45 }),
        d: wet({ Zone: 'z3', HeatSource: { name: 'b' } }),
      }, { hp: heatPump(), b: boiler }),
      loss({ z1: 3, z2: 4, z3: 2 }),
    );
    const [hp, b] = result.heatSources;
    expect(hp).toMatchObject({ systems: ['a', 'b', 'c'], designLossKw: 7, flowTempC: 55, verdict: 'uses-backup' });
    expect(hp.notes.join(' ')).toMatch(/highest \(55 C\)/);
    expect(b).toMatchObject({ systems: ['d'], designLossKw: 2 });
    // b and c share z2: neither is judged against the whole zone's loss.
    expect(result.systems.map((s) => [s.name, s.status, s.verdict])).toEqual([
      ['a', 'ok', 'ok'], ['b', 'unsupported', null], ['c', 'unsupported', null], ['d', 'ok', 'ok'],
    ]);
    expect(result.systems[1]).toMatchObject({ reason: 'More than one space heating serves this zone.', curve: [], minFlowC: null, designLossKw: 4 });
  });

  it('a zone split between two heat sources: each source is unsupported, as are its systems', () => {
    const result = size(
      model({ r: wet({ Zone: 'z' }), s: wet({ Zone: 'z', HeatSource: { name: 'b' } }) }, { hp: heatPump(), b: boiler }),
      loss({ z: 5 }),
    );
    for (const entry of [...result.systems, ...result.heatSources]) {
      expect(entry).toMatchObject({ status: 'unsupported', reason: 'More than one space heating serves this zone.', verdict: null });
    }
  });

  it('a direct electric backup in the zone (as the FHS demo) leaves the radiators sized', () => {
    const m = {
      ...model({ radiators: wet({ Zone: 'whole dwelling' }), backup: { type: 'InstantElecHeater', rated_power: 3 } }),
      Zone: { 'whole dwelling': { SpaceHeatSystem: ['radiators', 'backup'] } },
    };
    const result = size(m, loss({ 'whole dwelling': 5 }));
    expect(result.systems.map((s) => s.status)).toEqual(['ok', 'unsupported']);
    expect(result.heatSources[0]).toMatchObject({ status: 'ok', verdict: 'ok', otherSystemsInZone: true });
    expect(size(model({ radiators: wet({ Zone: 'whole dwelling' }) }), loss({ 'whole dwelling': 5 })).heatSources[0].otherSystemsInZone).toBe(false);
  });

  it('a heat source no system uses has no data', () => {
    const [, b] = size(model({ s: wet() }, { hp: heatPump(), b: boiler }), loss({ 'zone 1': 5 })).heatSources;
    expect(b).toMatchObject({ status: 'no-data', systems: [], designLossKw: null });
  });

  it('a heat source serving a system with an unknown zone loss is an error', () => {
    const [hp] = size(model({ s: wet({ Zone: 'ghost' }) }), loss({ 'zone 1': 5 })).heatSources;
    expect(hp).toMatchObject({ status: 'error', designLossKw: null });
  });

  it('a heat source serving a warm air system is unsupported', () => {
    const [hp] = size(
      model({ s: { type: 'WarmAir', HeatSource: { name: 'hp' }, Zone: 'zone 1' } }),
      loss({ 'zone 1': 5 }),
    ).heatSources;
    expect(hp.status).toBe('unsupported');
  });

  it.each([0, -1])('design loss %s kW: heat source and system have no data', (designLossKw) => {
    const result = size(model({ s: wet() }), loss({ 'zone 1': designLossKw }));
    expect(result.heatSources[0]).toMatchObject({ status: 'no-data', verdict: null, designLossKw });
    expect(result.systems[0]).toMatchObject({ status: 'no-data', verdict: null, minFlowC: null, designLossKw });
    expect(result.systems[0].reason).toMatch(/zero or negative/);
  });
});

describe('sizeHeating: emitters', () => {
  it('radiator output uses the mean water temperature (flow - drop / 2) and finds the minimum flow', () => {
    const [s] = size(model({ s: wet() }), loss({ 'zone 1': 3 })).systems;
    expect(s).toMatchObject({ status: 'ok', verdict: 'ok', flowTempAtDesignC: 55, designFlowTempC: 55 });
    expect(s.outputAtDesignKw).toBeCloseTo(6, 9);
    expect(s.curve).toHaveLength(41);
    // 3 kW needs a mean water temperature 31.5 x 0.5^(1/1.3) K above the room; the flow is 2.5 K above that.
    expect(s.minFlowC).toBe(Math.ceil((21 + 2.5 + 31.5 * 0.5 ** (1 / 1.3)) * 10) / 10);
  });

  it('sums several radiators, c_per_m x length included', () => {
    const emitters = [radiator(), { wet_emitter_type: 'radiator', c_per_m: C6 / 2, length: 2, n: 1.3 }];
    const [s] = size(model({ s: wet({ emitters }) }), loss({ 'zone 1': 3 })).systems;
    expect(s.outputAtDesignKw).toBeCloseTo(12, 9);
  });

  it('too small when output is below loss, with no minimum flow up to 100 C', () => {
    const [s] = size(model({ s: wet() }), loss({ 'zone 1': 50 })).systems;
    expect(s).toMatchObject({ verdict: 'too-small', minFlowC: null });
  });

  it('design flow above 70 C: the curve reaches it and the minimum flow is found above 70 C', () => {
    // 12 kW needs a mean water temperature 31.5 x 2^(1/1.3) K above 21 C, so 21 + 2.5 + 53.7 = 77.2 C flow.
    const [s] = size(model({ s: wet({ design_flow_temp: 80 }) }), loss({ 'zone 1': 12 })).systems;
    expect(s.verdict).toBe('ok');
    expect(s.curve.at(-1)!.flowC).toBe(80);
    expect(s.minFlowC).toBe(Math.ceil((23.5 + 31.5 * 2 ** (1 / 1.3)) * 10) / 10);
    expect(s.flowTempAtDesignC! >= s.minFlowC!).toBe(true);
  });

  it('fractional design flow: the minimum flow is exact to 0.1 C and agrees with the verdict', () => {
    const fiveAt533 = C6 * (53.3 - 2.5 - 21) ** 1.3;
    const [s] = size(model({ s: wet({ design_flow_temp: 53.3 }) }), loss({ 'zone 1': fiveAt533 })).systems;
    expect(s).toMatchObject({ verdict: 'ok', minFlowC: 53.3, flowTempAtDesignC: 53.3 });
    const [short] = size(model({ s: wet({ design_flow_temp: 53.3 }) }), loss({ 'zone 1': fiveAt533 + 0.001 })).systems;
    expect(short).toMatchObject({ verdict: 'too-small', minFlowC: 53.4 });
  });

  it.each([30, 41.7, 53.25, 55, 68.9, 80, 95])('verdict is ok exactly when the design flow (%s C) reaches the minimum flow', (flow) => {
    for (const designLossKw of [1, 2.5, 4, 6, 7.3, 9, 14, 30]) {
      for (const circuit of [{}, { variable_flow: false, design_flow_rate: 8 }, { max_flow_rate: 10 }]) {
        const [s] = size(model({ s: wet({ design_flow_temp: flow, ...circuit }) }), loss({ 'zone 1': designLossKw })).systems;
        expect(s.verdict === 'ok').toBe(s.minFlowC !== null && s.flowTempAtDesignC! >= s.minFlowC);
        // The output at the design flow and the verdict say the same thing.
        expect(s.outputAtDesignKw! >= designLossKw - 1e-9).toBe(s.verdict === 'ok');
      }
    }
  });

  it('no flow up to 100 C covers the loss: no minimum flow', () => {
    const [s] = size(model({ s: wet({ design_flow_temp: 55 }) }), loss({ 'zone 1': 25 })).systems;
    expect(s).toMatchObject({ verdict: 'too-small', minFlowC: null });
  });

  // One radiator with n = 1 and c = 0.2 kW/K gives closed forms. At output P the water drops
  // dT(P) = P / (K_WATER x rate); the radiator gives c x (flow - dT(P) / 2 - 21).
  const linear = [{ wet_emitter_type: 'radiator', c: 0.2, n: 1 }];
  it('fixed flow: the return comes from the energy balance at design_flow_rate', () => {
    const kq = K_WATER * 6; // 6 l/min
    const [s] = size(model({ s: wet({ emitters: linear, variable_flow: false, design_flow_rate: 6 }) }), loss({ 'zone 1': 4 })).systems;
    // P = 0.2 x (55 - P / (2 kq) - 21)  =>  P = 0.2 x 34 / (1 + 0.2 / (2 kq)) = 5.488 kW
    expect(s.outputAtDesignKw).toBeCloseTo((0.2 * 34) / (1 + 0.2 / (2 * kq)), 9);
    // 4 kW: flow = 21 + 4 / 0.2 + 4 / (2 kq) = 45.78 C
    expect(s.minFlowC).toBe(Math.ceil((21 + 20 + 4 / (2 * kq)) * 10) / 10);
  });

  it('variable flow above max_flow_rate: the flow rate stays at the maximum and the drop grows', () => {
    // 6 l/min x 5 K carries 2.09 kW. Above that the circuit runs as fixed flow at 6 l/min.
    const kq = K_WATER * 6;
    const [s] = size(model({ s: wet({ emitters: linear, max_flow_rate: 6 }) }), loss({ 'zone 1': 4 })).systems;
    expect(s.outputAtDesignKw).toBeCloseTo((0.2 * 34) / (1 + 0.2 / (2 * kq)), 9);
    expect(s.minFlowC).toBe(Math.ceil((41 + 4 / (2 * kq)) * 10) / 10);
    // 1 kW is inside the range: the drop is the design 5 K, so 21 + 5 + 2.5 = 28.5 C.
    const [low] = size(model({ s: wet({ emitters: linear, max_flow_rate: 6 }) }), loss({ 'zone 1': 1 })).systems;
    expect(low.minFlowC).toBe(28.5);
  });

  it('variable flow below min_flow_rate: the flow rate stays at the minimum and the drop shrinks', () => {
    // 20 l/min x 5 K is 6.97 kW. At 30 C flow the output is below that, so the rate is 20 l/min.
    const kq = K_WATER * 20;
    const [s] = size(model({ s: wet({ emitters: linear, min_flow_rate: 20, design_flow_temp: 30 }) }), loss({ 'zone 1': 1 })).systems;
    expect(s.outputAtDesignKw).toBeCloseTo((0.2 * 9) / (1 + 0.2 / (2 * kq)), 9);
  });

  it.each([
    ['no variable_flow', { variable_flow: undefined }, /variable_flow/],
    ['variable flow without max_flow_rate', { max_flow_rate: undefined }, /min_flow_rate and max_flow_rate/],
    ['variable flow without temp_diff_emit_dsgn', { temp_diff_emit_dsgn: undefined }, /temp_diff_emit_dsgn/],
    ['fixed flow without design_flow_rate', { variable_flow: false }, /design_flow_rate/],
  ])('%s has no data', (_label, over, reason) => {
    const [s] = size(model({ s: wet(over) }), loss({ 'zone 1': 3 })).systems;
    expect(s).toMatchObject({ status: 'no-data', verdict: null, curve: [], reason: expect.stringMatching(reason) });
  });

  it('a bypass that recirculates return water is not sized yet', () => {
    const [s] = size(model({ s: wet({ bypass_fraction_recirculated: 0.2 }) }), loss({ 'zone 1': 3 })).systems;
    expect(s).toMatchObject({ status: 'unsupported', verdict: null });
    expect(size(model({ s: wet({ bypass_fraction_recirculated: 0 }) }), loss({ 'zone 1': 3 })).systems[0].status).toBe('ok');
  });

  it('design flow at or below set-point gives zero output', () => {
    const [s] = size(model({ s: wet({ design_flow_temp: 20 }) }), loss({ 'zone 1': 3 })).systems;
    expect(s).toMatchObject({ outputAtDesignKw: 0, verdict: 'too-small' });
  });

  it.each([
    // [coldest C, flow at design]: min_outdoor -5, max_outdoor 15, min_flow 35, design 55
    [20, 35],
    [-8, 55],
    [5, 45],
  ])('weather compensation at %s C runs %s C flow', (coldest, flow) => {
    const ctrl = { ecodesign_control_class: 2, min_outdoor_temp: -5, max_outdoor_temp: 15, min_flow_temp: 35 };
    const [s] = size(model({ s: wet({ ecodesign_controller: ctrl }) }), loss({ 'zone 1': 3 }, coldest)).systems;
    expect(s.flowTempAtDesignC).toBeCloseTo(flow);
  });

  it('weather compensation without its limits has no data', () => {
    const [s] = size(
      model({ s: wet({ ecodesign_controller: { ecodesign_control_class: 3 } }) }),
      loss({ 'zone 1': 3 }),
    ).systems;
    expect(s.status).toBe('no-data');
  });

  it.each([
    ['ufh', [{ wet_emitter_type: 'ufh' }]],
    ['fancoil', [{ wet_emitter_type: 'fancoil' }]],
    ['mixed', [radiator(), { wet_emitter_type: 'ufh' }]],
  ])('%s emitters are unsupported', (_label, emitters) => {
    const [s] = size(model({ s: wet({ emitters }) }), loss({ 'zone 1': 3 })).systems;
    expect(s).toMatchObject({ status: 'unsupported', outputAtDesignKw: null, curve: [], designLossKw: 3 });
    expect(s.reason).toMatch(_label === 'fancoil' ? /^Fan coils are not sized yet\.$/ : /^Underfloor heating is not sized yet\.$/);
  });

  it.each([
    ['no Zone', wet({ Zone: undefined }), 'error', /no Zone/],
    ['zone missing from design heat loss', wet({ Zone: 'loft' }), 'error', /Zone "loft" has no design heat loss/],
    ['no emitters', wet({ emitters: [] }), 'no-data', /no emitters/],
    ['electric storage', { type: 'ElecStorageHeater', Zone: 'zone 1' }, 'unsupported', /^Electric storage heaters are not sized yet\.$/],
    ['unknown type', { type: 'Mystery', Zone: 'zone 1' }, 'unsupported', /^This system type is not sized yet\.$/],
  ])('system with %s', (_label, system, status, reason) => {
    const [s] = size(model({ s: system }), loss({ 'zone 1': 3 })).systems;
    expect(s.status).toBe(status);
    expect(s.reason).toMatch(reason);
  });

  it('emitters with no heat source are still sized and noted', () => {
    const result = size(model({ s: wet({ HeatSource: { name: 'missing' } }) }, {}), loss({ 'zone 1': 3 }));
    expect(result.systems[0]).toMatchObject({ status: 'ok', verdict: 'ok' });
    expect(result.systems[0].notes).toEqual(['Heat source "missing" is not in HeatSourceWet.']);
    expect(result.heatSources).toEqual([]);
    expect(result.notes).toEqual([]);
  });

  it('names shared across zones, systems and heat sources stay separate', () => {
    const result = size(
      model({ x: wet({ Zone: 'x', HeatSource: { name: 'x' } }) }, { x: heatPump() }),
      loss({ x: 5 }),
    );
    expect(result.systems[0]).toMatchObject({ name: 'x', zone: 'x', heatSources: ['x'], designLossKw: 5 });
    expect(result.heatSources[0]).toMatchObject({ name: 'x', systems: ['x'], verdict: 'ok' });
  });
});

describe('sizeHeating: suggested lower flow', () => {
  // 5 kW: the mean water is 21 + 31.5 x (5/6)^(1/1.3) = 48.4 C, so the radiators cover it from 50.9 C
  // flow: 51 C. The heat pump at 51 C: 6.4 kW down to 0.48 x 6.4 = 3.1 kW, so 5 kW is inside its range.
  const suggested = (systems: Record<string, unknown>, sources?: Record<string, unknown>, kw = 5, coldest = -1, curve?: Curve) =>
    size(model(systems, sources), loss({ 'zone 1': kw }, coldest), curve).systems[0].suggestedFlowC;
  it('suggests ceil(minFlowC) when the heat pump is still big enough and not too big there', () => {
    expect(suggested({ s: wet() })).toBe(51);
  });
  it('none when the heat pump stops on the design day (at or below its operating limit)', () => {
    expect(suggested({ s: wet() }, { hp: heatPump({ temp_lower_operating_limit: -1 }) })).toBeNull();
  });
  it('none when lowering the flow makes the heat pump too small', () => {
    // 5.2 kW at 55 C covers 5 kW; at 51 C it is 3 + 0.8 x 2.2 = 4.76 kW.
    expect(suggested({ s: wet() }, undefined, 5, -1, line(3, 5.2))).toBeNull();
  });
  it('none when the heat pump is too big at the lower flow', () => {
    // 2 kW: 38 C. The heat pump turns down only to 0.415 x 7.7 = 3.2 kW there.
    expect(suggested({ s: wet() }, undefined, 2)).toBeNull();
  });
  it('none for a boiler, or a heat pump with a boiler on the same system', () => {
    expect(suggested({ s: wet({ HeatSource: { name: 'b' } }) }, { b: boiler })).toBeNull();
    expect(suggested({ s: wet({ HeatSource: [{ name: 'hp' }, { name: 'b' }] }) }, { hp: heatPump(), b: boiler })).toBeNull();
  });
  it('none when ceil(minFlowC) is less than 1 C below the design flow', () => {
    // 5.875 kW is covered from 54.5 C: 55 C is not lower.
    expect(suggested({ s: wet() }, undefined, 6 * (31 / 31.5) ** 1.3)).toBeNull();
  });
  it('none when weather compensation runs a milder design day below the setting', () => {
    const ctrl = { ecodesign_control_class: 2, min_outdoor_temp: -5, max_outdoor_temp: 15, min_flow_temp: 35 };
    expect(suggested({ s: wet({ ecodesign_controller: ctrl }) }, undefined, 5, 5)).toBeNull();
    // At -8 C the design day runs the 55 C setting.
    expect(suggested({ s: wet({ ecodesign_controller: ctrl }) }, undefined, 5, -8)).toBe(51);
  });
  it('none when the radiators are too small', () => {
    expect(suggested({ s: wet() }, undefined, 7)).toBeNull();
  });
  it('none below the weather compensation lower limit (min_flow_temp), which the engine clamps to', () => {
    // At -8 C both controllers run the 55 C setting, but would never run 51 C.
    const limits = { ecodesign_control_class: 2, min_outdoor_temp: -5, max_outdoor_temp: 15, min_flow_temp: 52 };
    expect(suggested({ s: wet({ ecodesign_controller: limits }) }, undefined, 5, -8)).toBeNull();
    const curve = { ecodesign_control_class: 2, weather_comp_a: 0, weather_comp_b: 0, weather_comp_c: 60, min_flow_temp: 52 };
    expect(suggested({ s: wet({ ecodesign_controller: curve }) }, undefined, 5, -8)).toBeNull();
  });
  it('none below the heat pump lowest tested design_flow_temp', () => {
    const rows = [testRow('A', 52, 6, -7), testRow('A', 55, 6, -7)];
    expect(suggested({ s: wet() }, { hp: heatPump({ test_data_EN14825: rows }) }, 5, -1, () => 6)).toBeNull();
  });
  it('none below the chart first flow (30 C)', () => {
    // 0.5 kW is covered from 28.2 C; the heat pump is tested from 25 C and turns down far enough.
    const hp = heatPump({
      test_data_EN14825: [testRow('A', 25, 8, -7), testRow('A', 55, 6, -7)],
      min_modulation_rate_35: 0.01,
      min_modulation_rate_55: 0.01,
    });
    expect(suggested({ s: wet() }, { hp }, 0.5, -1, () => 7)).toBeNull();
  });
  it('none when a heat source of the system serves another system', () => {
    const result = size(
      model({ s: wet(), t: wet({ Zone: 'zone 2' }) }),
      loss({ 'zone 1': 2.5, 'zone 2': 2.5 }),
    );
    expect(result.heatSources[0].verdict).toBe('ok');
    expect(result.systems.map((s) => s.suggestedFlowC)).toEqual([null, null]);
  });
});

describe('sizeHeating: model shapes', () => {
  it('HEM:EPC HeatSource lists: each named heat source serves the system, with a note when shared', () => {
    const system = wet({ HeatSource: [{ name: 'hp' }, { name: 'b' }] });
    const result = size(model({ s: system }, { hp: heatPump(), b: boiler }), loss({ 'zone 1': 5 }));
    expect(result.systems[0].heatSources).toEqual(['hp', 'b']);
    expect(result.heatSources.map((h) => h.systems)).toEqual([['s'], ['s']]);
    expect(result.heatSources[0].notes.join(' ')).toMatch(/several heat sources/);
  });

  it.each([
    // HEM:EPC curve 0.00625 T^2 - 1.125 T + 40, clamped to 30..55
    [-1, 0.00625 + 1.125 + 40],
    [-20, 55],
    [15, 30],
  ])('HEM:EPC weather compensation curve at %s C', (coldest, flow) => {
    const ctrl = { ecodesign_control_class: 2, min_flow_temp: 30, weather_comp_a: 0.00625, weather_comp_b: -1.125, weather_comp_c: 40 };
    const [s] = size(model({ s: wet({ ecodesign_controller: ctrl }) }), loss({ 'zone 1': 3 }, coldest)).systems;
    expect(s.flowTempAtDesignC).toBeCloseTo(flow);
  });

  // HEM:EPC emitters.py temp_flow_return: load compensation runs only where load_comp_a is set, in
  // class I, IV, V or VIII, or in class II, III, VI or VII on a weather_comp curve.
  const loadComp = { load_comp_a: 0, load_comp_b: 5, load_comp_c: 40 };
  const curve = { min_flow_temp: 30, weather_comp_a: 0.00625, weather_comp_b: -1.125, weather_comp_c: 40 };
  it.each([
    ['class V', { ecodesign_control_class: 5, min_flow_temp: 30, ...loadComp }],
    ['class I', { ecodesign_control_class: 1, min_flow_temp: 30, ...loadComp }],
    ['class II on a weather_comp curve', { ecodesign_control_class: 2, ...curve, ...loadComp }],
  ])('load compensation the engine applies (%s) has no data', (_label, ctrl) => {
    const [s] = size(model({ s: wet({ ecodesign_controller: ctrl }) }), loss({ 'zone 1': 3 })).systems;
    expect(s).toMatchObject({ status: 'no-data', reason: expect.stringMatching(/Load compensation/) });
  });

  it.each([
    ['class II on outdoor limits', { ecodesign_control_class: 2, min_outdoor_temp: -5, max_outdoor_temp: 15, min_flow_temp: 35, ...loadComp }, 55],
    ['class I without load_comp_a', { ecodesign_control_class: 1, load_comp_b: 5, load_comp_c: 40 }, 55],
  ])('load compensation fields the engine ignores (%s) are sized', (_label, ctrl, flow) => {
    const [s] = size(model({ s: wet({ ecodesign_controller: ctrl }) }), loss({ 'zone 1': 3 }, -8)).systems;
    expect(s).toMatchObject({ status: 'ok', flowTempAtDesignC: flow });
  });

  it('a system without its own Zone takes the zone that lists it', () => {
    const m = { ...model({ heater: { type: 'InstantElecHeater', rated_power: 3 } }), Zone: { z: { SpaceHeatSystem: ['heater'] } } };
    const [s] = sizeHeating(m, loss({ z: 4 })).systems;
    expect(s).toMatchObject({ zone: 'z', status: 'unsupported', designLossKw: 4 });
  });
});

describe('sizeHeating: model', () => {
  it('a model with no SpaceHeatSystem or HeatSourceWet gives an empty result', () => {
    expect(sizeHeating({}, loss({}))).toEqual({ coldestHourC: -1, cylinder: null, setpointC: 21, weatherName: 'Bedford', zoneCount: 0, systems: [], heatSources: [], notes: [] });
  });

  it('gives the weather file and the number of zones, so a one-zone loss reads as the house\'s', () => {
    expect(size(model({ s: wet() }), loss({ 'zone 1': 3 }))).toMatchObject({ weatherName: 'Bedford', zoneCount: 1 });
    expect(size(model({ s: wet() }), loss({ 'zone 1': 3, 'zone 2': 2 })).zoneCount).toBe(2);
  });

  it('notes that hot water is not included when a heat source is sized', () => {
    expect(size(model({ s: wet() }), loss({ 'zone 1': 3 })).notes).toEqual([
      'Heat sources are sized for space heating only, not for hot water.',
    ]);
  });
});

describe('sizeHeating: cylinder', () => {
  const rule = { dailyHotWaterP75Kwh: 8.2, ruleVolumeL: 180, ruleDailyLossKwh: 1.1, dwellingVolumeL: 150 };
  const withTank = (tank: Record<string, unknown> = { type: 'StorageTank', volume: 150 }) =>
    ({ ...model({ s: wet() }), HotWaterSource: { 'hw cylinder': tank } });

  it('compares the core input volume with the rule volume', () => {
    expect(size(withTank(), { ...loss({ 'zone 1': 4 }), cylinder: rule }).cylinder)
      .toEqual({ status: 'ok', reason: null, volumeL: 150, standardVolumeL: 180, dailyHotWaterP75Kwh: 8.2 });
  });
  it('a target build without the rule names it; a wrapper error is an error', () => {
    expect(size(withTank(), loss({ 'zone 1': 4 })).cylinder).toMatchObject({ status: 'no-data', reason: NO_CYLINDER_RULE });
    expect(size(withTank(), { ...loss({ 'zone 1': 4 }), cylinder: { error: 'boom' } }).cylinder).toMatchObject({ status: 'error', reason: 'boom' });
  });
  it('a cylinder without a volume is named, never a default', () => {
    expect(size(withTank({ type: 'StorageTank' }), { ...loss({ 'zone 1': 4 }), cylinder: rule }).cylinder)
      .toMatchObject({ status: 'no-data', reason: 'The cylinder has no volume.' });
  });
  it('nothing to compare: no StorageTank, or a notional with no cylinder', () => {
    expect(size(withTank({ type: 'CombiBoiler' }), { ...loss({ 'zone 1': 4 }), cylinder: rule }).cylinder).toBeNull();
    expect(size(model({ s: wet() }), { ...loss({ 'zone 1': 4 }), cylinder: rule }).cylinder).toBeNull();
    expect(size(withTank(), { ...loss({ 'zone 1': 4 }), cylinder: { noCylinder: true } }).cylinder).toBeNull();
  });
});
