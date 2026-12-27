// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A choice the selected target cannot run, as the converter lists it from the target's pinned
 * data when the target loads (vulcan-model-transform `unsupported::target_choices`, the one owner). The editor disables the choice where the
 * assessor makes it, with `reason` as the tooltip; a saved model that holds one keeps it and shows
 * the converter's error on the element.
 */
export type UnsupportedChoice = Readonly<{
  /** An element type, a System row's subcategory, or an existing building's construction type. */
  on: string;
  /** `/`-separated path below the element's own object (a System row's plant); `*` is any key. None: the element itself. */
  field?: string;
  /** The value that cannot run; none: the field cannot be stated. */
  value?: unknown;
  /** Only while the object states one of these values at this field. */
  when?: Readonly<{ field: string; values: readonly unknown[] }>;
  /** Fields below the object that, all stated, lift the refusal (a room heater's flue duct from a CSV row). */
  unless?: readonly string[];
  /** The converter's error code; none: the target leaves the element out with no error. */
  code?: string;
  reason: string;
  method_note: string;
}>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The values at a `/`-separated path below `object`; `*` takes every key. */
const valuesAt = (object: unknown, path: string): unknown[] => path.split('/').reduce<unknown[]>(
  (found, key) => found.flatMap((value) => !isRecord(value) ? [] : key === '*' ? Object.values(value) : key in value ? [value[key]] : []),
  [object],
);

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The `on` of the one choice that refuses every choice while the list is not known (`pickerChoices`). */
const ANY_CHOICE = '*';

/**
 * Why the target cannot run `value` at `field` on `on`, or undefined when it can. `object` is the
 * element's own object (a plant), read for a choice that holds only while it states another value.
 * With no `field`, whether the element type itself is refused.
 */
export function unsupportedReason(
  choices: readonly UnsupportedChoice[],
  on: string,
  field?: string,
  value?: unknown,
  object?: unknown,
): string | undefined {
  return choices.find((choice) => choice.on === ANY_CHOICE || (choice.on === on
    && choice.field === field
    && (choice.value === undefined || (value !== undefined && same(choice.value, value)))
    && (!choice.when || valuesAt(object, choice.when.field).some((stated) => choice.when!.values.some((want) => same(want, stated))))
    && !lifted(choice, object)))?.reason;
}

/** Whether `object` states every field that lifts the choice (`unless`), as the converter's `unsupported::lifted` reads it. */
const lifted = (choice: UnsupportedChoice, object: unknown): boolean => !!choice.unless?.length
  && choice.unless.every((field) => valuesAt(object, field).some((value) => value !== null && value !== undefined));

/**
 * The object a choice's condition reads for a form field at `segments` (the field's decoded path
 * in the form's `data`): a System row's plant (`HeatSourceWet` > `hp`), whichever of the row's
 * plants the field is on; else the form's own data.
 */
export function choiceObject(data: unknown, segments: readonly string[] | undefined, systemRow: boolean): unknown {
  if (!systemRow) return data;
  if (!segments || segments.length < 3) return undefined;
  const section = isRecord(data) ? data[segments[0]!] : undefined;
  return isRecord(section) ? section[segments[1]!] : undefined;
}

/** The element types the target does not take, each with its reason: placing one is disabled. */
export function excludedElementTypes(choices: readonly UnsupportedChoice[]): Readonly<Record<string, { reason: string }>> {
  return Object.fromEntries(choices.flatMap((choice) => (choice.field === undefined && choice.on !== ANY_CHOICE ? [[choice.on, { reason: choice.reason }]] : [])));
}

/** Why the target refuses `field` on `subcategory`'s plants whatever its value (an existing building's heat pump boiler). */
export function refusedPlantField(choices: readonly UnsupportedChoice[], subcategory: string, field: string): string | undefined {
  return choices.find((choice) => choice.on === subcategory && choice.field === field && choice.value === undefined && !choice.when)?.reason;
}

/** The plants of `subcategory` that state a field the target refuses whatever its value: the form offers to remove each. */
export function heldRefusedPlantFields(
  choices: readonly UnsupportedChoice[],
  subcategory: string,
  extraJson: unknown,
): { plant: string; field: string; reason: string }[] {
  const section = isRecord(extraJson) ? extraJson[subcategory] : undefined;
  if (!isRecord(section)) return [];
  return Object.entries(section).flatMap(([plant, data]) => (!isRecord(data) ? [] : Object.entries(data).flatMap(([field, value]) => {
    const reason = value === null || value === undefined ? undefined : refusedPlantField(choices, subcategory, field);
    return reason ? [{ plant, field, reason }] : [];
  })));
}

/** `extraJson` with `field` removed from one plant of `subcategory`. */
export function withoutPlantField(extraJson: Record<string, unknown>, subcategory: string, plant: string, field: string): Record<string, unknown> {
  const section = isRecord(extraJson[subcategory]) ? extraJson[subcategory] as Record<string, unknown> : {};
  const data = isRecord(section[plant]) ? section[plant] as Record<string, unknown> : {};
  const { [field]: _removed, ...rest } = data;
  return { ...extraJson, [subcategory]: { ...section, [plant]: rest } };
}

/** Options with each refused value disabled, its reason as the tooltip. */
export function withUnsupportedOptions<T extends { value: string }>(
  options: readonly T[],
  choices: readonly UnsupportedChoice[],
  on: string,
  field: string,
  object?: unknown,
): (T & { disabled?: boolean; title?: string })[] {
  return options.map((option) => {
    const reason = unsupportedReason(choices, on, field, option.value, object);
    return reason ? { ...option, disabled: true, title: reason } : option;
  });
}

/**
 * The selected target's refused choices as the host read them for one target and form (`existing`:
 * the existing-building form), or why it could not. The host reads them when the target loads or
 * the form changes, in two parts on a target that references products: `fixed`, the part that needs
 * no product data (`unsupported::fixed_choices`, every refusal of an element type), read at once,
 * which placement waits for; then `choices`, the whole list, which the pickers wait for.
 */
export type TargetChoices = Readonly<{
  targetBundleId?: string;
  existing: boolean;
  choices?: readonly UnsupportedChoice[];
  fixed?: readonly UnsupportedChoice[];
  error?: string;
}>;

const NONE: readonly UnsupportedChoice[] = [];

/** What placement shows while the host reads the target's refused choices. */
export const CHECKING_TARGET_CHOICES = 'Checking which choices this HEM version can run.';

type TargetChoicesState = Readonly<{
  targetChoices: TargetChoices | null;
  targetBundleId?: string;
  complianceSettings?: Readonly<Record<string, unknown>> | null;
}>;

/** The host's read for the open target and form, if it is for them. */
const readNow = (state: TargetChoicesState): TargetChoices | undefined => {
  const read = state.targetChoices;
  const existing = state.complianceSettings?.IsExistingBuilding === true;
  return read && read.targetBundleId === state.targetBundleId && read.existing === existing ? read : undefined;
};

/** The refused choices for the open target and form; `known` false until the host has read them for both. */
export function targetChoicesNow(state: TargetChoicesState): { choices: readonly UnsupportedChoice[]; known: boolean; error?: string } {
  const read = readNow(state);
  if (!read) return { choices: NONE, known: false };
  return read.choices ? { choices: read.choices, known: true } : { choices: NONE, known: false, error: read.error };
}

/**
 * The refused choices placing an element reads: the whole list once it is read, else its part that needs no product
 * data (`TargetChoices.fixed`), which holds every refusal of an element type. `known` false until either is read.
 */
export function placementChoices(state: TargetChoicesState): { choices: readonly UnsupportedChoice[]; known: boolean; error?: string } {
  const now = targetChoicesNow(state);
  const fixed = readNow(state)?.fixed;
  return now.known || !fixed ? now : { choices: fixed, known: true };
}

/** Why a choice waits on a target that references products, while `now` is not known: not read yet, or not readable. */
const waitFor = (now: { known: boolean; error?: string }, hemDatabaseProducts: boolean): { reason: string; failed: boolean } | undefined => {
  if (!hemDatabaseProducts || now.known) return undefined;
  return now.error ? { reason: now.error, failed: true } : { reason: CHECKING_TARGET_CHOICES, failed: false };
};

/**
 * Why placing or drawing an element, or changing its type, waits on a target that references products: the refusals
 * of element types are not read yet (`placementChoices`), or could not be read (`failed`: the host's plain words, and
 * the type list asks again when opened). Undefined when placement can go ahead.
 */
export function placementWait(state: TargetChoicesState, hemDatabaseProducts: boolean): { reason: string; failed: boolean } | undefined {
  return waitFor(placementChoices(state), hemDatabaseProducts);
}

/**
 * Whether the whole list could not be read: a picker then refuses with the host's words (`pickerChoices`), and opening
 * an element type list asks again.
 */
export function targetChoicesFailed(state: TargetChoicesState, hemDatabaseProducts: boolean): boolean {
  return waitFor(targetChoicesNow(state), hemDatabaseProducts)?.failed === true;
}

const waitingChoices = new Map<string, readonly UnsupportedChoice[]>();

/**
 * The refused choices every picker reads: the target's once the whole list is read. While it is not
 * read yet, or the read failed, one choice that refuses every value, with the wait's words as its
 * reason, so each picker keeps its saved value and offers no other. Placement waits only for the
 * element type refusals (`placementWait`); validation reads only the target's list (`targetChoicesNow`).
 */
export function pickerChoices(state: TargetChoicesState, hemDatabaseProducts: boolean): readonly UnsupportedChoice[] {
  const wait = waitFor(targetChoicesNow(state), hemDatabaseProducts);
  if (!wait) return targetChoicesNow(state).choices;
  let choices = waitingChoices.get(wait.reason);
  if (!choices) {
    choices = [{ on: ANY_CHOICE, reason: wait.reason, method_note: '' }];
    waitingChoices.set(wait.reason, choices);
  }
  return choices;
}
