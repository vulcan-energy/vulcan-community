// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { isRecord, readRecord } from './jsonTypes';
import { fieldPointer } from './schemaRefResolver';

/** The host's Rust `system_field_defaults` (`epc_mappings.rs`): the JSON list for the target. */
export type SystemFieldDefaultsRule = (epc: boolean) => string;
type Row = { pattern: string[]; type: string; field: string; value: unknown; unless?: string };

let rule: SystemFieldDefaultsRule | null = null;
const lists = new Map<boolean, readonly Row[]>();

export function setSystemFieldDefaultsRule(next: SystemFieldDefaultsRule | null): void {
  rule = next;
  lists.clear();
}

/** Each `[path segments, object]` under `node` that `pattern` names (`*`: any key). */
function matching(node: unknown, pattern: readonly string[], at: string[] = []): [string[], Record<string, unknown>][] {
  if (!pattern.length) return isRecord(node) ? [[at, node]] : [];
  const [head, ...rest] = pattern;
  const record = readRecord(node);
  const keys = head === '*' ? Object.keys(record) : head in record ? [head] : [];
  return keys.flatMap((key) => matching(record[key], rest, [...at, key]));
}

/**
 * The defaults a System row's blank fields take that need only the system's type (the engine's, and on HEM:EPC the
 * converter's), by each field's pointer in the row's data, before a check has run. The check's derived list gives
 * the rest. None until the host registers the rule (`registerModelRules`).
 */
export function systemFieldDefaults(extraJson: unknown, epc: boolean): Record<string, unknown> {
  if (!rule) return {};
  let rows = lists.get(epc);
  if (!rows) lists.set(epc, (rows = JSON.parse(rule(epc)) as Row[]));
  const out: Record<string, unknown> = {};
  for (const row of rows) {
    for (const [segments, system] of matching(extraJson, row.pattern)) {
      if (system.type !== row.type || (row.unless !== undefined && system[row.unless] != null)) continue;
      out[fieldPointer(...segments, row.field)] = row.value;
    }
  }
  return out;
}
