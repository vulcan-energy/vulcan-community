// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * method-note: epc-heating-circuit-flow-rates
 * HEM:EPC 0.13.2: the input schema states an existing building's heating circuit (its `hemie`
 * model) without the rules HEMIE 0.18.1 checks it against after preparation
 * (`hemie/schemas/hemie_input.json`, `SpaceHeatSystemWetDistribution.allOf`, copied unchanged):
 * with fixed flow no minimum or maximum flow rate, with variable flow no design flow rate, and a
 * thermal mass with radiators. Without them a run fails after Run ("21.0 is not of type 'null'").
 * With them the editor hides the fields the flow mode does not take, and preparation leaves a saved
 * value out with its omission notice. HEMIE's other conditionals are on models HEM:EPC fills from
 * products (heat pump, HIU, radiator) or only narrow a type (a direct feed's energy supply).
 * The one owner of the rule: the CLI (convert.ts) and the app both apply it.
 */
const HEMIE_CIRCUIT = 'hem_epc_orchestrator__models__hemie__SpaceHeatSystemWetDistribution';
const HEMIE_CIRCUIT_FIELDS = ['variable_flow', 'min_flow_rate', 'max_flow_rate', 'design_flow_rate', 'thermal_mass', 'emitters'];
const HEMIE_CIRCUIT_RULES = [
  {
    if: { properties: { variable_flow: { const: true } }, required: ['variable_flow'] },
    then: { properties: { design_flow_rate: { type: 'null' }, max_flow_rate: { not: { type: 'null' } }, min_flow_rate: { not: { type: 'null' } } }, required: ['min_flow_rate', 'max_flow_rate'] },
    else: { properties: { max_flow_rate: { type: 'null' }, min_flow_rate: { type: 'null' } } },
  },
  {
    if: { properties: { emitters: { contains: { properties: { wet_emitter_type: { const: 'radiator' } } } } } },
    then: { properties: { thermal_mass: { not: { type: 'null' } } }, required: ['thermal_mass'] },
  },
];

/**
 * The HEM:EPC 0.13.2 input schema with HEMIE's heating circuit rules. Throws once the schema no
 * longer has the gap (the circuit is gone, states its own rules, or lacks the fields), so a re-pin
 * cannot carry a stale correction. `name` names the schema in that error.
 */
export function withHemieCircuitRules(schemaText: string, name: string): string {
  const schema = JSON.parse(schemaText);
  const circuit = schema.$defs?.[HEMIE_CIRCUIT];
  const properties = Object.keys(circuit?.properties ?? {});
  if (!circuit || circuit.allOf || !HEMIE_CIRCUIT_FIELDS.every((key) => properties.includes(key))) {
    throw new Error(`Schema correction for ${name} no longer applies`);
  }
  circuit.allOf = structuredClone(HEMIE_CIRCUIT_RULES);
  return JSON.stringify(schema);
}
