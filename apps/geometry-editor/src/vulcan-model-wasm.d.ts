// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

declare module '*vulcan_model_wasm.js' {
  export default function init(moduleOrPath?: unknown): Promise<unknown>;
  export function initSync(options: { module: BufferSource }): unknown;

  export function convert_geometry_csv_request(requestJson: string): string;
  export function epc_fixed_choices(existing: boolean): string;
  export function fabric_presets(): string;
  export function fabric_preset_check(text: string): string;
  export function fabric_preset_element(presetJson: string | undefined, elementType: string, elementJson: string): string;
  export function fabric_preset_family(profile: string, hemieForm: boolean): string;
  export function fhs_wrapper_version(): string;
  export function ground_floor_u_value(elementJson: string, windSpeedMps: number | undefined, wholeBasement: boolean): number | undefined;
  export function hem_core_version(): string;
  export function system_field_defaults(epc: boolean): string;
  export function validate_fhs_preflight(modelJson: string): string;
  export function window_mid_height(inputJson: string): string;
  export function window_old_rule_open_area(inputJson: string): string;
  export function rooms_in_roof(elementsJson: string): string;
  export function room_in_roof_errors(rowsJson: string): string;
  export function fabric_rows(rowsJson: string): string;
  export function ground_floor(rowsJson: string, baseHeight?: number | null): string;
  export function window_open_area(inputJson: string): string;
}
