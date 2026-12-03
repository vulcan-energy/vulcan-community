// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The converter's floor zone, read through the fabric preset rules (fabricPreset.ts sets the
// source when the host registers them, or the reason it has none). A module of its own, so that
// storey code reads it without importing the preset rules, which import storey code.

let source: (() => number) | null = null;
let failure: string | null = null;

export function setConverterFloorZoneSource(next: (() => number) | null, reason: string | null = null): void {
  source = next;
  failure = next ? null : reason;
}

/**
 * The converter's floor zone (`hemie_band_defaults` `floor_zone_m`), or undefined until the host
 * has the rules: the editor holds no copy of it. Displays show none until then; a wall that needs
 * it refuses with {@link floorZoneUnavailable}.
 */
export function converterFloorZone(): number | undefined {
  return source ? source() : undefined;
}

/** Why the floor zone cannot be read, in the words the Fabric tab uses. */
export function floorZoneUnavailable(): string {
  return failure
    ? `Vulcan cannot read the floor zone, because the fabric presets could not load. ${failure}`
    : 'Vulcan cannot read the floor zone, because the fabric presets are not available. Reload the page.';
}
