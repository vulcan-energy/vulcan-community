// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** Plain names for shipped library files whose file name is shorthand. Geometry and Scenarios both name them so. */
export const LIBRARY_LABELS: Record<string, string> = {
  a2a_heat_pump: 'Air-to-air heat pump',
  exhaust_air_mev_heat_pump: 'Exhaust air heat pump, MEV',
  hp: 'Heat pump',
  hp_large: 'Heat pump, large',
  hp_no_wc: 'Heat pump, no weather compensation',
  hp_wc: 'Heat pump, weather compensation',
  elec_storage_heater: 'Electric storage heater',
  instant_elec_heater: 'Instant electric heater',
  hwo_heat_pump_cylinder: 'Hot-water-only heat pump cylinder',
  no_cooling: 'Cooling as drawn',
  mvhr_standard: 'MVHR, standard',
  mvhr_high_efficiency: 'MVHR, high efficiency',
  mev_standard: 'MEV, standard',
  mev_intermittent: 'MEV, intermittent',
  pv_uk_ja_solar_415w: 'PV, JA Solar class, 415 Wp',
  pv_uk_jinko_tiger_440w: 'PV, Jinko Tiger class, 440 Wp',
  pv_uk_longi_himo_430w: 'PV, LONGi Hi-MO class, 430 Wp',
  pv_uk_qcells_qpeak_duo_400w: 'PV, Qcells Q.PEAK DUO class, 400 Wp',
  pv_uk_trina_vertex_s_425w: 'PV, Trina Vertex S class, 425 Wp',
  pv_system: 'PV system',
  fhs_reference: 'FHS reference',
  add_25deg: 'Turned 25° clockwise',
  compliance_2bed_2bath: '2 bedrooms, 2 bathrooms',
  compliance_3bed_2bath: '3 bedrooms, 2 bathrooms',
  compliance_4bed_3bath: '4 bedrooms, 3 bathrooms',
  continuous_daytime_15c: 'Continuous daytime, 15 °C at other times',
  ratio_40pct_0to90: '40% glazing on faces 0° to 90°',
  time_of_use_control_realistic: 'Time-of-use control',
  detailed_heating_cooling: 'Detailed heating and cooling',
};

/**
 * The name a workspace file shows in Geometry and Scenarios: a shipped library file by its LIBRARY_LABELS name, only
 * when it is the library's file (`libraryFile`), as the user's own file named "hp" is theirs; else its id with spaces,
 * in sentence case ("gas_boiler" is "Gas boiler"). Capitals in the id stay ("RAF_Bedford_01" is "RAF Bedford 01").
 */
export function libraryFileLabel(id: string, libraryFile: boolean): string {
  if (libraryFile && Object.prototype.hasOwnProperty.call(LIBRARY_LABELS, id)) return LIBRARY_LABELS[id]!;
  const text = id.replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
