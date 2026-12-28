// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import modelFileWords from '../../../../crates/vulcan-model-transform/src/model_file_words.json';

/**
 * The open area of a part that opens is its Approved Document O equivalent area, from Tables D1 to D9. The rule
 * lives once, in Rust (`vulcan-model-transform` `window_open_area.rs`); a host whose WASM carries it registers it
 * here (`window_open_area`). The editor and overheating read it through `tableOpenArea`; the converter applies the
 * same rule to a blank open area. method-note: fhs-openable-windows
 */

/** How the part opens. D3 lists the types the tables cover; sliding and tilt-and-turn have no table value. */
export type OpeningStyle = 'side_hung' | 'top_hung' | 'bottom_hung' | 'centre_pivot' | 'sash' | 'sliding' | 'tilt_and_turn';
/** How it opens, on a window (one opening) or on each part. The key overheating used first, kept. */
export const OPENING_STYLE_KEY = modelFileWords.keys.opening_style;
/** Opens to: the angle in degrees, one of the tables' 10° steps. */
export const OPENING_ANGLE_KEY = modelFileWords.keys.opening_angle;
/** The part's width as a share of the window width, above 0 and at most 1. Blank is the equal share. */
export const WIDTH_FRACTION_KEY = modelFileWords.keys.width_fraction;

export const OPENING_STYLES: readonly { value: OpeningStyle; label: string }[] = [
  { value: 'side_hung', label: 'Side hung' },
  { value: 'top_hung', label: 'Top hung' },
  { value: 'bottom_hung', label: 'Bottom hung' },
  { value: 'centre_pivot', label: 'Centre pivot' },
  { value: 'sash', label: 'Sash' },
  { value: 'sliding', label: 'Sliding' },
  { value: 'tilt_and_turn', label: 'Tilt and turn' },
];
export const OPENING_ANGLES = [10, 20, 30, 40, 50, 60, 70, 80, 90] as const;

/** A hinged part opens to an angle (Opens to); a sash, sliding or tilt-and-turn part has none. */
export const isHingedStyle = (style: OpeningStyle | undefined): boolean =>
  style === 'side_hung' || style === 'top_hung' || style === 'bottom_hung' || style === 'centre_pivot';

/** A table value: the area in m² (to 0.01) and the table it is read from, 1 (D1, 10°) to 9 (D9, 90° and every sash). */
export type TableOpenArea = { areaM2: number; table: number };
/**
 * Why the tables give none: no style chosen, a hinged part with no listed angle, a sliding or tilt-and-turn part
 * (typed only), a size outside the tables, or no width or free area height.
 */
export type NoTableOpenArea = { none: 'no_style' | 'no_angle' | 'typed_only' | 'outside_tables' | 'no_size' };

/** The WASM's `window_open_area`: `{style, angle, width_m, height_m}` JSON in, `{area_m2, table}` or `{none}` out. */
export type WindowOpenAreaRule = (inputJson: string) => string;

let rule: WindowOpenAreaRule | null = null;

// ── When the rules arrive ───────────────────────────────────────────────────────────────────────
/**
 * A host that loads its WASM after the editor first renders (the web app, the Community app) says so before it
 * starts (`expectModelRules`). Until the rules arrive, a value they derive is pending (`ModelRulesPending`): the form
 * shows it as pending, and the store derives it when they arrive. A host that never registers them still throws.
 */
let expected = false;
let rulesVersion = 0;
const rulesListeners = new Set<() => void>();

/** Thrown for a value the converter's rules derive, while a host that said it would register them has not yet. */
export class ModelRulesPending extends Error {
  constructor(rule: string) {
    super(`The converter is still loading (${rule}).`);
    this.name = 'ModelRulesPending';
  }
}

/** Thrown for a value the converter's rules derive, where the host registers none: a tool with no WASM says how to get it. */
export class ModelRuleMissing extends Error {}

/**
 * What a reader of the converter's rule `rule` throws when no host has registered it: pending while the host said it
 * would, else `fault`, naming the export to register.
 */
export const missingModelRule = (rule: string, fault: string): Error =>
  (expected ? new ModelRulesPending(rule) : new ModelRuleMissing(`${fault}: register ${rule}.`));

/** The host loads its WASM later: until it registers the rules, the values they derive are pending. */
export function expectModelRules(later = true): void {
  expected = later;
  failure = null;
  rulesChanged();
}

/**
 * Why the host could not register the rules (its WASM did not start: `failModelRules`), or null. The canvas then says so, with Reload,
 * instead of waiting for ever (`ModelRulesGate`).
 */
let failure: string | null = null;

/** The host's WASM did not start: `reason` says why, in the words the user sees. Hosts call `failModelRules`. */
export function failWindowRules(reason: string): void {
  failure = reason;
  rulesChanged();
}

/** Why the converter's rules could not load, or null while they load or once they are in. */
export const modelRulesFailure = (): string | null => (modelRulesReady() ? null : failure);

/** What a field or check that waits for the converter's rules says meanwhile. */
export const MODEL_RULES_PENDING_TEXT = 'Vulcan is still loading.';

/**
 * False while a host that loads its WASM later (`expectModelRules`) has not registered the window rules yet. A reader
 * that runs at any time (a render, an idle check) waits until it is true, and says meanwhile that Vulcan is loading.
 * A host that never registers the rules answers true, so its readers throw.
 */
export const modelRulesReady = (): boolean =>
  !expected || (rule !== null && midHeightRule !== null && oldRuleRule !== null);

/**
 * Resolves once the converter's rules are in, at once when the host does not load them later
 * (`expectModelRules`): a rule it never registered then throws where it is read.
 * An open waits for it: a saved model's storeys and roofs are read with the rules. Rejects with the host's reason
 * when they could not load.
 */
export function modelRulesSettled(): Promise<void> {
  return new Promise((resolve, reject) => {
    let stop = () => {};
    const settle = () => {
      const ready = modelRulesReady();
      if (!ready && failure === null) return;
      stop();
      if (ready) resolve();
      else reject(new Error(failure!));
    };
    stop = subscribeWindowRules(settle);
    settle();
  });
}

/** Calls `listener` each time a window rule is registered or removed. */
export function subscribeWindowRules(listener: () => void): () => void {
  rulesListeners.add(listener);
  return () => rulesListeners.delete(listener);
}

/** Goes up each time a window rule is registered or removed (for `useSyncExternalStore`). */
export const windowRulesVersion = (): number => rulesVersion;

/** Above 0 while `registeringWindowRules` sets several rules: the listeners hear once, after the last. */
let registering = 0;

function rulesChanged(): void {
  rulesVersion += 1;
  if (registering > 0) return;
  for (const listener of [...rulesListeners]) {
    try {
      listener();
    } catch (error) {
      // A listener's fault must not stop the host registering its rules (initWasm goes on), and it is not hidden: it
      // is thrown again on its own task, where the host's error reporting sees it.
      queueMicrotask(() => {
        throw error;
      });
    }
  }
}

/**
 * Runs `register`, which sets several rules, and tells the listeners once, after all of them are set: a listener
 * that reads one rule then sees every other (a window's mid height reads its preset's Part that opens).
 */
export function registeringWindowRules(register: () => void): void {
  registering += 1;
  try {
    register();
  } finally {
    registering -= 1;
  }
  if (registering === 0) rulesChanged();
}

/** Registers the converter's rule (the web WASM's `window_open_area`); null removes it. */
export function setWindowOpenAreaRule(next: WindowOpenAreaRule | null): void {
  rule = next;
  rulesChanged();
}

export function hasWindowOpenAreaRule(): boolean {
  return rule !== null;
}

/**
 * The open area AD O Tables D1 to D9 give a part `widthM` wide with a free area height of `heightM`, opening the
 * `style` way to `angle`. Null when no host registered the rule (the value is not known yet: show `—`).
 */
export function tableOpenArea(input: {
  style: OpeningStyle | undefined;
  angle: number | undefined;
  widthM: number | undefined;
  heightM: number | undefined;
}): TableOpenArea | NoTableOpenArea | null {
  if (!rule) return null;
  const answer = JSON.parse(rule(JSON.stringify({
    ...(input.style ? { style: input.style } : {}),
    ...(input.angle !== undefined ? { angle: input.angle } : {}),
    width_m: input.widthM ?? 0,
    height_m: input.heightM ?? 0,
  }))) as { area_m2?: number; table?: number; none?: NoTableOpenArea['none'] };
  return answer.none ? { none: answer.none } : { areaM2: answer.area_m2!, table: answer.table! };
}

/** The tag a table value shows: `from AD O Table D3`. */
export const tableTag = (table: number): string => `from AD O Table D${table}`;

/**
 * The WASM's `window_mid_height`: `{base_m, height_m, part, free_m, pitch}` JSON in, the mid height of the part that
 * opens (m, to 0.01) or `null` out. The rule is the converter's (`window_open_area.rs` `opening_mid_height`).
 */
export type WindowMidHeightRule = (inputJson: string) => string;

let midHeightRule: WindowMidHeightRule | null = null;

/** Registers the converter's mid height rule (the web WASM's `window_mid_height`); null removes it. */
export function setWindowMidHeightRule(next: WindowMidHeightRule | null): void {
  midHeightRule = next;
  rulesChanged();
}

export const hasWindowMidHeightRule = (): boolean => midHeightRule !== null;

/**
 * The mid height of the part that opens: the window's base plus the distance up it to the centre of the part (Whole,
 * Top or Bottom, with its free area height), times how far the window rises per metre. Null without a height above 0.
 * Throws when no host registered the rule: every place that places an opening needs it. While a host that said it would
 * register it has not yet, throws `ModelRulesPending`: the value is pending.
 */
export function windowMidHeight(input: {
  baseM: number;
  heightM: number;
  part: 'whole' | 'top' | 'bottom';
  freeM?: number;
  pitch?: number;
}): number | null {
  if (!midHeightRule) throw missingModelRule('window_mid_height', 'This host cannot place a window opening');
  const finite = (value: number | undefined) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
  return JSON.parse(midHeightRule(JSON.stringify({
    base_m: input.baseM,
    height_m: input.heightM,
    part: input.part,
    ...(finite(input.freeM) !== undefined ? { free_m: input.freeM } : {}),
    ...(finite(input.pitch) !== undefined ? { pitch: input.pitch } : {}),
  }))) as number | null;
}

/**
 * The WASM's `window_old_rule_open_area`: `{area, free_area_height, height, widths}` JSON in, `{old_rule}` out. True
 * when the area is the one an earlier Vulcan wrote as width × free area height for one of the widths (the converter's
 * check, `window_open_area.rs`). Detection only: no value is worked out from it.
 */
export type WindowOldRuleRule = (inputJson: string) => string;

let oldRuleRule: WindowOldRuleRule | null = null;

/** Registers the converter's old-rule check (the WASM's `window_old_rule_open_area`); null removes it. */
export function setWindowOldRuleRule(next: WindowOldRuleRule | null): void {
  oldRuleRule = next;
  rulesChanged();
}

/**
 * True when `areaM2` is the open area an earlier Vulcan wrote as width × free area height, for any of `widthsM` (a
 * part's own width and the whole window's: "Add opening" once copied the window's into part 1). Throws, as
 * `windowMidHeight` does, when no host registered the check.
 */
export function isOldRuleOpenArea(input: { areaM2: number; freeM: number | undefined; heightM: number | undefined; widthsM: readonly number[] }): boolean {
  if (!oldRuleRule) throw missingModelRule('window_old_rule_open_area', 'This host cannot check a saved open area');
  const answer = JSON.parse(oldRuleRule(JSON.stringify({
    area: input.areaM2,
    free_area_height: input.freeM ?? null,
    height: input.heightM ?? null,
    widths: input.widthsM,
  }))) as { old_rule?: boolean; error?: unknown };
  if (typeof answer.old_rule !== 'boolean') throw new Error(`window_old_rule_open_area gave no answer: ${JSON.stringify(answer)}`);
  return answer.old_rule;
}

export const hasWindowOldRuleRule = (): boolean => oldRuleRule !== null;
