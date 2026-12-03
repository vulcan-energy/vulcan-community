// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Helpers behind the one source treatment in components/FieldSource.tsx.

// The Fabric tab is reached through any key its section owns; an element's own row is `fabricRowField`.
const FABRIC_TAB_FIELD = 'DefaultAssembly';

/** Opens Global Settings at `field` (the host listens for this event). */
export function openGlobalSettingsField(field: string): void {
  window.dispatchEvent(new CustomEvent('open-global-settings', { detail: { field } }));
}

/** Opens Global Settings on the Fabric tab, at `field` when given. */
export function openFabricTab(field: string = FABRIC_TAB_FIELD): void {
  openGlobalSettingsField(field);
}

// The preset row the Fabric tab opens next ("Edit Timber-clad wall…", a "from <preset>" tag): its
// type and id (none for the type's first). The tab reads it when it opens, and listens while open.
let presetRowRequest: { row: string; id: string | null } | null = null;
const presetRowListeners = new Set<() => void>();

/** Opens Global Settings on the Fabric tab with one preset's row open. */
export function openFabricPresetRow(row: string, id: string | null): void {
  presetRowRequest = { row, id };
  for (const listener of presetRowListeners) listener();
  openFabricTab(`FabricRow_${row}`);
}

/** The preset row asked for last, if any: the Fabric tab takes it once (`take`). */
export function fabricPresetRowRequest(take = false): { row: string; id: string | null } | null {
  const request = presetRowRequest;
  if (take) presetRowRequest = null;
  return request;
}

export function subscribeFabricPresetRowRequests(listener: () => void): () => void {
  presetRowListeners.add(listener);
  return () => { presetRowListeners.delete(listener); };
}

/** Opens the floor picker, where a storey's base and height are typed. */
export function openFloorPicker(): void {
  window.dispatchEvent(new CustomEvent('open-floor-picker'));
}

/** Rounds for display only: at most three decimals, no trailing zeros. */
export function formatSourceValue(value: number): string {
  return String(Number(value.toFixed(3)));
}

/** True when a stated number differs from its source. Blank follows the source. */
export function isOverridden(derived: number | null | undefined, current: number | '' | null | undefined, tolerance = 0.005): boolean {
  if (derived === null || derived === undefined || !Number.isFinite(derived)) return false;
  return typeof current === 'number' && Number.isFinite(current) && Math.abs(current - derived) > tolerance;
}

/** A More summary from the labels of what it holds, in lower case: the first three and a count past four (UI_Conventions §3). */
export const moreHint = (labels: readonly string[]) => (labels.length > 4 ? `${labels.slice(0, 3).join(', ')} and ${labels.length - 3} more` : labels.join(', '));
