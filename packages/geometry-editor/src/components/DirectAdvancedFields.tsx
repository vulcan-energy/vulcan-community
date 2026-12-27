// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Direct renderers for advanced fields and explicit editor specs.
 *
 * `DirectAdvancedFields` walks resolved schema properties; `DirectSpecFields` walks
 * caller-supplied layout/spec trees. Both share control selection, field presentation,
 * and segment-safe JSON path helpers. Nullable schema nodes are unwrapped before control
 * selection, so the picker only handles the resolved property shape.
 *
 * The module intentionally has no `@jsonforms/*` imports. Controls receive local
 * structural props and are rendered directly.
 */

import React from 'react';
import { validateValueAgainstPropertyNode } from '../lib/schemaCache';
import { moreHint } from '../lib/fieldSource';
import { ResetFieldButton } from './ResetFieldButton';
import { dereferenceSchemaNodeInRoot } from '../lib/subschemaCache';
import {
  buildConvertToSingleOpeningPatch,
  buildRemainingOpeningPatch,
  classifyWindowOpenings,
  windowOpeningRepairMessages,
  windowOpeningsUseTable,
  type WindowOpeningSource,
} from '../lib/windowOpenings';
import { useGeometryStore } from '../stores/geometryStore';
import type { Element } from '../geometry/types';
import type { ArealHeatCapacityScale } from '../../../geometry-editor-host/src/schemaPort';
import { arealHeatCapacityBandFromJPerM2K } from '../lib/assemblyCalculator';
import { resolveSchemaPointer } from '../lib/schemaRefResolver';
import {
  getAtPath,
  isRecord,
  readRecord,
  segmentsFromLayoutScope,
  setAtPath,
} from '../lib/jsonTypes';
import { blocksField, type TargetBlocked } from '../lib/buildErrorDisplay';
import { childPointer, fieldRowKey } from '../lib/issueTarget';
import { resolveFieldLabelContent } from '../lib/schemaDescriptionOverrides';
import { isNonEmptyEnumLike, schemaTypeList, unwrapNullableSchema } from '../lib/schemaShape';
import type { AdvancedFieldsLayoutNode } from '../lib/systemAdvancedUischema';
import {
  BooleanControl,
  EnumControl,
  GroupAccordion,
  NumberControl,
  TextControl,
  WindowPartListControl,
  schemaIsJsonLike,
  validateAdvancedFieldPrimitive,
} from './jsonformsRenderers';

export type DirectAdvancedFieldsProps = {
  /** The built subschema (has .properties, maybe .$defs, maybe .required) — same object AdvancedFieldsEditor's retired <JsonForms> mount used to receive as its `schema` prop. */
  schema: Record<string, unknown>;
  /** advancedFieldsData — the flat extra_json record for this element. */
  data: Record<string, unknown>;
  /** The SAME `advancedFieldsConfig` object AdvancedFieldsEditor builds (elementType, schemaPort, …). */
  config: Record<string, unknown>;
  /**
   * System only: the manually-built layout spec from `buildSystemAdvancedUischema`.
   * When present, the property walk below is driven by this tree instead of
   * `schema.properties` — System's retired JsonForms path mounted this SAME spec as
   * the JsonForms `uischema` prop rather than letting JsonForms auto-generate one, so
   * matching it here (not `schema.properties`) is what parity meant for System.
   */
  layout?: AdvancedFieldsLayoutNode;
  onDataChange: (next: Record<string, unknown>) => void;
  /** Shown after the fields and before the "More" group (`config.collapsedEngineFields`). */
  beforeMore?: React.ReactNode;
  /** Controls shown just above or below a field, wherever that field shows (a pipe size above its diameters). Flat fields only. */
  fieldExtras?: Readonly<Record<string, { before?: React.ReactNode; after?: React.ReactNode }>>;
  /** Host fields shown last inside the "More" group, named in its hint; `stated` opens it. */
  /** `reveal`: the keys of its fields that need a value now, which open More (as `emptyRequiredInMore` does). */
  hostMore?: { fields: React.ReactNode; stated: boolean; labels: readonly string[]; keys?: readonly string[]; reveal?: string };
  /** A field the user was sent to (an error link); "More" opens when it holds it. */
  focusFieldKey?: string | null;
  focusFieldVersion?: number;
};

// Prop shape accepted by the five custom controls, inferred (not imported) from the
// control components themselves so this module never touches `@jsonforms/*` types.
type DirectControlProps = React.ComponentProps<typeof TextControl>;

/**
 * Control picker for the direct-render path.
 *
 * HISTORY (R4.3, Baz-approved post-review design change): Advanced Fields UI was
 * required not to change AT ALL for that slice — zero intentional divergences, not
 * even ones that look like corrections. This function was therefore an EXECUTED-table
 * port, not a written-table one: it reproduced exactly what the `standardRenderers`
 * tester table (bottom of `components/jsonformsRenderers.tsx`) actually dispatched to
 * under the FLAT generated-uischema on the (now-deleted) JsonForms mount, bugs
 * included (verified empirically on @jsonforms 3.6.0, adversarial-review finding kept
 * from the R4.2 spike): JsonForms hands every TESTER the unresolved PARENT object
 * schema, not the scoped property, so only testers that resolve the scope THEMSELVES
 * (`@jsonforms/core`'s own `isBooleanControl` / `isNumberControl` / `isIntegerControl`
 * / `isStringControl`, each built on `schemaMatches` -> `resolveSchema`) could ever
 * see the real per-property type; our OWN rank-1000/1100 enum testers and the rank-5
 * GenericControl fallback either read the wrong (parent) schema or were only reached
 * once every built-in typed tester had already failed to match. Net effect: BOOLEAN
 * and STRING type outranked ENUM-ness outright — a boolean-with-enum
 * (`security_risk`) rendered a plain checkbox, and a string-with-enum
 * (`areal_heat_capacity`, `mass_distribution_class`, `shield_fact_location`,
 * `ColdWaterSource`, the `battery_location` $ref probe, …) rendered TextControl's own
 * `extractOptions` dropdown fallback instead of EnumControl — the identical
 * StandardDropdown component either way, but with validation-error forwarding and
 * helper text dropped, since only EnumControl forwards those.
 *
 * R4.3b (this slice, tracked in the parent repo's Community refactor plan, R4 section; Baz-approved, every
 * visual delta screenshot-reviewed before merge): the strict-preservation constraint
 * above is DELIBERATELY LIFTED for exactly this function. Enum-like now wins outright,
 * ahead of type — this is the "written-table correction" the R4.3 docstring used to
 * defer to a follow-up slice; that follow-up is this one. Net effect: every
 * enum-carrying field (boolean-with-enum or string-with-enum) now routes to
 * EnumControl, gaining forwarded validation-error text (visible ON MOUNT for invalid
 * persisted values, where TextControl's fallback hardcoded `error={undefined}` and
 * only ever showed a LOCAL error after an interaction), option-description /
 * "Default: X" helper text, and — for number-coerced enums — a unit adornment.
 * `ecodesign_control_class` ({type:'integer', oneOf:[{const,title},…]}) is unaffected
 * either way: it already reached EnumControl under the OLD order too, via the
 * enum-before-integer check the old fallback rule buried at the bottom
 * (adversarial-review REAL finding, R4.3 — an integer-before-enum order there
 * rendered NumberControl's dropdown fallback instead, visibly diverging in the unset
 * state). Promoting that check to the top of the function (see the function body)
 * changes nothing for that field; it only changes the boolean/string-typed enum
 * fields the old type-first order used to shadow.
 *
 * Net dispatch order, evaluated against the RESOLVED, NULLABLE-UNWRAPPED property
 * schema (R4.6a: every caller passes the node through `unwrapNullableSchema` first, so
 * no rule below has to know that HEM writes optional scalars as
 * `anyOf:[X,{type:'null'}]` — see that function and the CLOSED IN R4.6a section):
 *  (a) leaf key `window_part_list` -> WindowPartListControl (handled by the caller,
 *      before this function runs — see `renderControlForProperty`).
 *  (b) NON-EMPTY enum-like (`.enum` with >=1 member, or a non-empty oneOf/anyOf where
 *      every branch is a bare `const`) -> EnumControl. R4.3b's new leading rule — see
 *      above and `isNonEmptyEnumLike`'s own docstring (`../lib/schemaShape`) for why
 *      "non-empty" is load-bearing here, not a stylistic nicety.
 *  (c) type list includes 'boolean' -> BooleanControl.
 *  (d) type list includes 'string' -> TextControl.
 *  (e) type list includes 'number' OR 'integer' -> NumberControl. (On the retired
 *      JsonForms mount, `isNumberControl` matched the EXACT type 'number' only —
 *      `integer` needed the old fallback rule's own separate check to reach
 *      NumberControl. Folding integer in here changes nothing observable: same
 *      destination control, just one rule instead of two.)
 *  (f) everything else — object, array, type-less, combinators not caught by (b) or
 *      collapsed by `unwrapNullableSchema` (3+ branches, no null branch, …) —
 *      TextControl.
 *      R4.6a CORRECTION: this rule used to claim "anyOf number|null falls here too:
 *      no live HEM property has that exact shape", citing `area_per_perimeter_vent`
 *      (a plain `{type:'number'}` in both profiles, correctly) as evidence that the
 *      R4.2 spike's example had been a stale docstring claim. The example was stale;
 *      the generalization from it was wrong. TWENTY-THREE live number routes carry
 *      `anyOf:[{type:'number',…},{type:'null'}]` across both profiles — including
 *      every `u_value` — and each of them landed here, on a text box with no
 *      `min`/`max`. The single field checked happened to be one HEM does NOT wrap.
 *      Nullable wrappers no longer reach this rule at all; they are collapsed before
 *      dispatch.
 *
 * A nested object-typed property (e.g. MechanicalVentilation FHS's `position_exhaust`
 * in its non-flat mode) needs NO special case: the generator does not recurse past the
 * schema root (verified against `generateUISchema` in node_modules/@jsonforms/core —
 * the `currentRef === '#' && types[0] === 'object'` recursion guard only ever fires
 * for the very first call), so a nested object property gets ONE flat Control bound to
 * the whole object. An object schema carries no `.enum`/oneOf-const of its own, so
 * rule (b) still misses it and it still falls through to (f) -> TextControl's own
 * `isJsonLike` branch JSON.stringifies the object — unaffected by R4.3b's reordering,
 * since enum-like-ness was never true for it under either order. Mounting both paths
 * against the same MechanicalVentilation FHS position_exhaust fixture confirmed the
 * retired JsonForms path and the direct path rendered the identical single blob row,
 * byte-for-byte, with zero code here dedicated to it (see
 * `AdvancedFieldsEditor.directRender.test.tsx`, "MechanicalVentilation, non-MVHR:
 * position_exhaust nested-object blob" — config 5 in the matrix is MVHR specifically,
 * per the brief, which never reaches position-object mode; this is exercised in a
 * dedicated adjacent test instead).
 *
 * FIXED (R4.3b adversarial review round 2, REAL finding — this used to be documented
 * here as an unreachable divergence; it was neither): empty `.enum: []` / `oneOf: []`
 * / `anyOf: []` are NOT enum-like for this picker. The shared `schemaHasEnum` /
 * `schemaHasConstAlternatives` predicates WERE vacuously true on an empty array
 * (`[].every(...)` is true) until R4.6b-2 moved them to `../lib/schemaShape` and made
 * non-emptiness part of what they mean — harmless under the OLD type-first order (a
 * type-bearing schema matched rule (c)/(d) first regardless), but under R4.3b's enum-first
 * promotion that vacuous truth would fire FIRST, routing an empty-alternatives field
 * to EnumControl with ZERO options — permanently uneditable, not merely different.
 * `pickDirectControl` therefore requires NON-EMPTY alternatives (`isNonEmptyEnumLike`), with one exception: a field that
 * links to something the model holds (`links_to`, `linkChoices`) is a list also while there is nothing to link. Its list
 * says so and offers to add one; a text box there would take a name that nothing has.
 *
 * CLOSED IN R4.6a — the whole nullable-wrapper class, not one field at a time. The
 * paragraphs this replaces described a "KNOWN GAP" with "TWO LIVE INSTANCES, BOTH
 * INLINED UPSTREAM": neither `isNonEmptyEnumLike` NOR type dispatch routes
 * `anyOf: [X, {type:'null'}]` anywhere sensible, because the WRAPPER carries no
 * top-level `type`/`enum` of its own — `isNonEmptyEnumLike` only recognizes a bare
 * `.enum` or oneOf/anyOf where EVERY branch carries `const`, and rule (c)-(e) have no
 * type to read, so every such property fell to rule (f) -> TextControl. That framing
 * was too narrow twice over, as R4.6a's dispatch sweep showed
 * (`AdvancedFieldsEditor.directRender.test.tsx`, "R4.6a standing invariant" — see
 * there for exactly what is and is not swept).
 *
 * COUNTS, AND WHAT THEY ARE COUNTS OF (review round 1 asked for this precision, and
 * getting it wrong is what produced the retracted claim below): the unit is a ROUTE —
 * one (profile, element type or System subtype, property) triple — because the same
 * property can be reached by more than one walk, and a property that is unreachable is
 * not a bug. Sweeping the flat walk (every element type × every subtype, both
 * profiles) and the System layout walk finds 43 routes carrying a nullable wrapper, of
 * which 26 dispatched to the wrong control. It is not an ENUM problem: 23 of the 26
 * are NUMBERS (`u_value`, `thermal_resistance_construction`, `mvhr_eff`,
 * `orientation360`, `pitch`, the duct dimensions, the `ach_*` limits, the CombiBoiler
 * loss factors, …), where TextControl silently drops `min`/`max`/the numeric draft
 * buffer/the unit adornment. Two are enums and one is a boolean. Chasing that one
 * $ref-to-enum field at a time — `shield_fact_location`, then `mvhr_location` a slice
 * later — was never going to converge.
 *
 * RETRACTED (review round 1, REAL WRONG CLAIM — this docstring asserted it on R4.6a's
 * first commit): "FHS carries none — HEM's FHS wrapper flattens nullables away". There
 * is no such flattening mechanism. `input_fhs.schema.json` carries FIVE property-level
 * nullable wrappers, byte-identical in shape to Core's; four of them are LIVE and are
 * among the 26 moved (`HotWaterSource` / `hw cylinder` / `allOf[4].then`, the
 * `{type:'CombiBoiler'}` branch: `rejected_energy_1`, `rejected_factor_3`,
 * `storage_loss_factor_1`, `storage_loss_factor_2`; the fifth,
 * `HeatSourceWet`/`boiler`/`cost_schedule_hybrid`, wraps an OBJECT and so is a JSON
 * blob before and after). What is true is narrower and is the actual reason FHS-only
 * verification kept missing this shape: FHS puts its wrappers inside `allOf`/`then`
 * CONDITIONAL branches, which a scan of top-level `properties` — the natural way to
 * "check the schema" — never reaches. The lesson is about how the schema was looked
 * at, not about what the profile contains.
 *
 * `unwrapNullableSchema` (below) now collapses the wrapper to its non-null branch at
 * the three points where a property schema is RESOLVED, so `pickDirectControl` and
 * every control downstream see the real node. No rule in this picker knows about
 * nullability at all; see that function's docstring for the exact pattern it matches
 * and for why unwrapping the resolved NODE (rather than special-casing dispatch) is
 * the load-bearing half of the fix.
 *
 * PRE-EXISTING, NOT INTRODUCED BY THE R4.3 PORT (checked against the deleted registry
 * itself, `git show ba61e8c^:…/jsonformsRenderers.tsx`, not from memory): the retired
 * rank-280 `advancedFieldsNumericTester` DID carry a `schemaIsNullableNumberAnyOf`
 * arm for exactly this shape, but it read the schema argument JsonForms hands
 * TESTERS — the unresolved PARENT object schema (the flat-dispatch quirk this
 * docstring opens with) — which has no top-level `anyOf`, so the arm never fired for
 * any per-property nullable wrapper. Dispatch then fell through rank 1000/1100
 * (parent again, no `enum`/const-alternatives), rank 90/80 (`isNumberControl` /
 * `isStringControl` / `isBooleanControl` DO resolve the scope, and a wrapper with no
 * top-level `type` matches none of them) to the rank-5 `GenericControl` fallback,
 * whose own enum/boolean/number checks read the RESOLVED wrapper and all missed it
 * too -> TextControl. Same wrong control, same missing `min`/`max`, on both paths.
 * The A/B parity matrix DID cover core-mode `BuildingElementOpaque` (config 2) and
 * captured `row('u_value', 'U-Value', TEXT(null))` from a GREEN run with the
 * JsonForms mount still live — a literal recording of the JsonForms path rendering
 * this field as a bare, constraint-free text box. R4.3's executed-table port
 * reproduced the bug faithfully, which is what it was asked to do; what nobody did
 * until R4.6a was ask whether the behaviour being preserved was correct.
 *
 * STILL INLINED UPSTREAM, DELIBERATELY: `shield_fact_location`'s flat-enum override in
 * `AdvancedFieldsEditor.tsx`'s subschema memo survives R4.6a and is NOT redundant —
 * it is not a nullable wrapper on either profile (FHS: a bare `{enum:[…]}`; Core: a
 * bare `$ref` with a sibling `description`), so `unwrapNullableSchema` never touches
 * it, and what it actually pins is the LABEL. See the corrected comment at that site.
 * `mvhr_location`'s override, added in R4.5 review round 1 for the Core-only
 * `anyOf:[{$ref:'#/$defs/MVHRLocation'},{type:'null'}]` shape, WAS redundant once the
 * generic unwrap landed and is gone.
 *
 * VERIFIED NOT LIVE, three other `$defs` properties carry the
 * anyOf-wraps-a-$ref-to-an-enum shape in `core-input.schema.json` but are unreachable
 * through EITHER walk, so they never reach this picker at all (not accepted divergences
 * — genuinely dead paths, checked directly). A route spans both walks, as this docstring
 * insists 60 lines above, so element-subschema reachability alone is only half an
 * argument; each entry below therefore has to fail the System layout walk too, and the
 * reason it does is NOT structural in two of the three cases:
 *  - `ControlChargeTarget.logic_type` — `ControlChargeTarget` is a nested `$def`, so no
 *    element-subschema route reaches it. It is not reachable through the System walk
 *    either, but only because `Control` is not one of the seven `SystemSubcategory`
 *    values this editor mounts; nothing about the shape prevents it.
 *  - `ShowerMixer.WWHRS_configuration` — `ShowerMixer` has no element-subschema route of
 *    its own, and the System walk stops one level short: `buildControlsForSchema` only
 *    recurses into a child with non-empty `properties`, so it emits ONE Control for
 *    `Shower` itself and never descends to the item schema this property lives on. On
 *    CORE — the profile this list is scoped to — the node that walk sees is the nullable
 *    WRAPPER `anyOf:[dict,{type:'null'}]`, because the layout is built before
 *    `unwrapNullableSchema` runs; it has no `properties` either, so the conclusion holds
 *    on both profiles, but by way of the wrapper on Core and the bare dictionary on FHS.
 *  - `Zone.temp_setpnt_basis` — `Zone` is neither an HEM element type this editor mounts
 *    Advanced Fields for nor a `SystemSubcategory`. This one IS structural.
 * (`BuildingElementPartyWall.party_wall_lining_type`, listed here through R4.5, is
 * reachable via `getElementSubschema('core','BuildingElementPartyWall')` but is a
 * PartyWall BASE field — `getBaseFieldsForElementType`, `lib/schemaCache.ts` — so
 * `advancedProperties` filters it out one layer ABOVE this picker rather than the
 * schema never offering it. Same net effect, different reason; R4.6a's standing
 * invariant asserts its dispatch anyway, since the base-field list is not this
 * module's to depend on.)
 * RE-CHECK THAT LIST if Core's System flattening is ever completed. Today
 * `flattenIfThenAllOfProperties` resolves FHS's `allOf`/`if`/`then` but never selects a
 * branch of Core's discriminated `oneOf`, so Core's System walk contributes almost
 * nothing beyond `InfiltrationVentilation` and `HotWaterDemand` — measured, 2, 1, 1 and 1
 * combinator routes for `HeatSourceWet`, `HotWaterSource`, `SpaceCoolSystem` and
 * `SpaceHeatSystem` respectively, none of them wrappers. Open those branches and plant
 * subschemas expand into real property trees, at which point the first two entries above
 * need re-deriving rather than trusting.
 *
 * The `Group` accordion renderer (rank 100) WAS ported, in R4.5: it survives as
 * `GroupAccordion` (`components/jsonformsRenderers.tsx`), imported at the top of this
 * file and rendered by `DirectSpecFields`' own `Group` branch for web's fabric and
 * snippet specs. What remains true is the second half, which is why no Group appears in
 * THIS picker's world: no Advanced Fields uischema — generated flat walk or
 * manually-built System layout spec — ever emits a `Group` node, so
 * `AdvancedFieldsLayoutNode` does not name one and `renderLayoutNode` has no branch for
 * one. See `lib/systemAdvancedUischema.ts` for why the System builder deliberately
 * emits none.
 */

/**
 * R4.6b-2 MOVE NOTE: `unwrapNullableSchema` (with its `isBareNullSchema` /
 * `unwrapNullableSchemaLayer` internals) and `isNonEmptyEnumLike` used to be written out
 * here. Both are `../lib/schemaShape` now — see the imports at the top of this file and
 * that module's docstring for why a schema-shape question stopped living in a component.
 * `isNonEmptyEnumLike` also SHRANK in the move: it used to re-check non-emptiness on top
 * of `jsonformsRenderers.tsx`'s vacuously-true `schemaHasEnum` /
 * `schemaHasConstAlternatives`, and those two now own the rule, so it is a plain
 * disjunction of them. The reachability argument the guard exists FOR (an FHS
 * `hw cylinder` with no wet heat-source plants yet manufactures
 * `{type:'string', oneOf: []}`, which must reach TextControl and not a zero-option
 * dropdown) moved with it, to `isNonEmptyEnumLike`'s own docstring.
 */

export function pickDirectControl(resolved: Record<string, unknown>): 'enum' | 'number' | 'boolean' | 'text' {
  // R4.3b: NON-EMPTY enum-like wins outright, ahead of type — see the module
  // docstring above and `isNonEmptyEnumLike`'s own docstring (`../lib/schemaShape`)
  // for the full
  // before/after rationale (including why "non-empty" is load-bearing, not
  // stylistic). This is also where `ecodesign_control_class`
  // ({type:'integer', oneOf:[{const,title},…]} via applyEcodesignControlClassEnum)
  // has always landed (adversarial-review REAL finding, R4.3: an integer-before-enum
  // order rendered NumberControl's dropdown fallback instead, visibly diverging in
  // the unset state) — promoting the check to the top of the function changes
  // nothing for that field, only for the boolean/string-typed enum fields the old
  // type-first order used to shadow.
  // A link (`linkChoices`) is a list also while the model has nothing to link: a typed name would name nothing.
  if (isNonEmptyEnumLike(resolved) || resolved.links_to !== undefined) {
    return 'enum';
  }
  const types = schemaTypeList(resolved);
  if (types.includes('boolean')) return 'boolean';
  if (types.includes('string')) return 'text';
  if (types.includes('number') || types.includes('integer')) return 'number';
  return 'text';
}

/**
 * R4.3 (Stage 2.5): mirrors `@jsonforms/core`'s `generateUISchema` type-derivation
 * gate for whether the FLAT (non-System) generator emits a control for a property AT
 * ALL. Verified against node_modules/@jsonforms/core: combinators (non-empty
 * oneOf/anyOf/allOf) always get a control (`isCombinator` short-circuits before
 * `deriveTypes` runs); otherwise a property needs some derivable type — an
 * explicit/array `type`, non-empty `properties`/`additionalProperties` (implies
 * object), non-empty `items` (implies array), or a non-empty `enum` — approximating
 * `deriveTypes`. A schema with none of these (const-only, or genuinely type-less)
 * derives no type; the generator's `types.length === 0` branch returns null without
 * pushing anything to `schemaElements`, so the property never gets a control at all.
 * KNOWN over-approximation (adversarial review, unreachable in both live schemas):
 * `deriveTypes` derives enum types from the enum VALUES via lodash `isEmpty`, so an
 * all-numeric/boolean enum ({enum:[1,2]}), `additionalProperties: true`, or empty
 * `items` derive NOTHING there (generator drops the property) while this gate emits a
 * control. Every live type-less enum is all-string; tighten alongside R4.3b if a
 * schema update ever adds such a shape.
 *
 * System's layout-spec mode does NOT use this gate: its Control nodes come from
 * `buildSystemAdvancedUischema` (unchanged, no type gate of its own — every property
 * present in the plant schema gets a Control), which is exactly the uischema the
 * retired JsonForms mount rendered verbatim for System (it was passed as the
 * `uischema` prop, bypassing JsonForms' own generator entirely). Matching that spec
 * exactly, gate-free, is what parity meant for System.
 */
function schemaEmitsControl(resolved: Record<string, unknown>): boolean {
  if (Object.keys(resolved).length === 0) return false;
  if (Array.isArray(resolved.oneOf) && resolved.oneOf.length > 0) return true;
  if (Array.isArray(resolved.anyOf) && resolved.anyOf.length > 0) return true;
  if (Array.isArray(resolved.allOf) && resolved.allOf.length > 0) return true;

  if (schemaTypeList(resolved).length > 0) return true;

  const properties = resolved.properties;
  const hasProperties =
    !!properties &&
    typeof properties === 'object' &&
    !Array.isArray(properties) &&
    Object.keys(properties as Record<string, unknown>).length > 0;
  if (hasProperties || !!resolved.additionalProperties) return true;

  if (resolved.items !== undefined && resolved.items !== null) return true;

  if (Array.isArray(resolved.enum) && resolved.enum.length > 0) return true;

  return false;
}

/**
 * Label for one property: the schema `title` when it is ADMISSIBLE, else the key,
 * through the R4.6b-3 content rule (`resolveFieldLabelContent`,
 * `../lib/schemaDescriptionOverrides`). Title-first is unchanged; what changed is that a
 * title which only restates its own key — a pydantic class name, or the key's words run
 * together — no longer beats the key it was derived from. The rule is shared with the
 * System walk's `titleOrKeyFromSchema` (`../lib/systemAdvancedUischema`) so that the
 * same field cannot be called two things depending on which walk reached it.
 *
 * Note WHICH node's title this sees: the DEREFERENCED, nullable-unwrapped node, so a
 * `$ref`'d enum's `$def` title is visible here and is exactly what the type-name arm of
 * the rule exists for.
 *
 * SPIKE FINDING (still holds under R4.3/R4.4): no `*` is appended for required fields,
 * even though JsonForms core's own `computeLabel(label, required, hideRequiredAsterisk)`
 * would append one. None of TextControl / NumberControl / BooleanControl / EnumControl
 * in jsonformsRenderers.tsx read the `required` prop or call `computeLabel` — the
 * retired JsonForms path never rendered a required-asterisk either (verified in
 * `AdvancedFieldsEditor.electricBattery.test.tsx`'s direct-render characterization
 * test, back when it still compared against the JsonForms mount). The R4.2 brief's
 * original spec ("append '*' … mirrors JsonForms' computeLabel") did not hold for this
 * renderer stack; matching what the JsonForms path actually did (not the brief) was
 * what parity meant, and the direct path still renders no asterisk today.
 */
function labelForProperty(
  key: string,
  resolved: Record<string, unknown>,
  elementType: string | undefined,
): string {
  return resolveFieldLabelContent(key, resolved.title, elementType);
}

/**
 * R4.6b-2 MOVE NOTE: `segmentsFromLayoutScope`, `isCanonicalArrayIndexSegment`,
 * `getAtPath`, `setAtPathNode` and `setAtPath` used to be written out here, between
 * `labelForProperty` above and `renderControlForProperty` below. They are `../lib/jsonTypes`
 * now, docstrings and logic byte-for-byte — a walk over plain JSON data has no business
 * living behind a React component module, and BOTH walks in this file (plus, once the
 * paired parent PR lands, whatever else needs a data path) reach it from there. The
 * `lodash/fp` array-hop contract and every divergence note travelled with the code.
 */

/**
 * Renders one property's control, shared by the flat walk and the layout-spec walk.
 * A plain function (not a JSX component) deliberately: it is reconstructed on every
 * `DirectAdvancedFields` render (closures aside, it takes everything as arguments), so
 * using it as a component TYPE (`<renderControlForProperty/>`) would give React a
 * fresh identity every render and force-remount every control underneath. Calling it
 * as a function and returning the real control elements (EnumControl, NumberControl,
 * …) keeps their identity stable across renders instead.
 */
const TEST_POINT_TABLE_COPY = {
  hint: 'Scroll horizontally to see all test fields.',
  invalid: 'Test data must be an array of test-point objects. Correct the saved data before editing test points.',
  caption: 'test points',
  rowHeader: 'Point',
  rowLabel: 'Point',
  removeLabel: 'test point',
  empty: 'Add the product’s test points before calculating.',
  addLabel: 'Add test point',
};

const WINDOW_PART_TABLE_COPY = {
  hint: 'Each row is one opening. Heights are above ground level.',
  invalid: 'Window parts must be an array of objects. Correct the saved data before editing them.',
  caption: 'window parts',
  rowHeader: 'Part',
  rowLabel: 'Part',
  removeLabel: 'window part',
  empty: 'Add the window’s openings before calculating.',
  addLabel: 'Add openable part',
};

function SystemPerformanceTable({ args, copy = TEST_POINT_TABLE_COPY, issues, reveal }: {
  args: Parameters<typeof renderControlForProperty>[0];
  /** Opens the table: a message sent the user to it, or to one of its cells. */
  reveal?: string;
  copy?: typeof TEST_POINT_TABLE_COPY;
  issues?: readonly string[];
}) {
  const { resolved, schema, value, config, segments, label, scope, applyChange } = args;
  const item = readRecord(dereferenceSchemaNodeInRoot(resolved.items, schema));
  const columns = Object.entries(readRecord(item.properties));
  const rows = Array.isArray(value) ? value : [];
  const rowCount = rows.length;
  // HEM points have no IDs; remount on add/remove so shifted rows cannot inherit input drafts.
  const rowKeys = React.useMemo(() => Array.from({ length: rowCount }, () => crypto.randomUUID()), [rowCount]);
  const baseline = getAtPath(readRecord(config.systemSampleBaselineExtraJson), segments);
  const changed = JSON.stringify(value) !== JSON.stringify(baseline);
  const useSample = `Use ${typeof config.systemSampleLabel === 'string' ? config.systemSampleLabel : 'the sample'} for all test points`;
  const listKey = segments[segments.length - 1];
  return <GroupAccordion label={label} count={rows.length} openInitially={rows.length <= 3} reveal={reveal} fieldKeys={[listKey!]}>
    <p className="field-source-note" style={{ marginTop: 0 }}>{copy.hint}</p>
    {config.systemSampleMode === true && changed && Array.isArray(baseline) && <div style={{ marginBottom: 8 }}>
      <ResetFieldButton align="note" label={useSample} hint={useSample} ariaLabel={`${label}: ${useSample.charAt(0).toLowerCase()}${useSample.slice(1)}`} onClick={() => applyChange(segments, structuredClone(baseline))} />
    </div>}
    {((!Array.isArray(value) && value != null) || rows.some((row) => !isRecord(row))) ? <p role="alert">{copy.invalid}</p> : <>
      {/* A cell's message goes above the table, not in its narrow column or under its last row (FieldIssueMessages). */}
      <div data-table-with-messages data-field-keys={listKey}><div data-table-messages /><div style={{ overflowX: 'auto', maxWidth: '100%' }}>
        <table style={{ borderCollapse: 'collapse', width: '100%' }} aria-label={`${label} ${copy.caption}`}>
          <thead><tr><th scope="col">{copy.rowHeader}</th>{columns.map(([key, field]) => <th key={key} scope="col" style={{ textAlign: 'left', padding: 4 }}>{labelForProperty(key, readRecord(field), undefined)}</th>)}<th scope="col">Actions</th></tr></thead>
          <tbody>{rows.map((row, index) => <tr key={rowKeys[index]}>
            <th scope="row">{index + 1}</th>
            {columns.map(([key, field]) => <td key={key} data-field-keys={`${listKey}.${index}.${key}`} style={{ minWidth: 112, padding: 4, verticalAlign: 'top' }}>
              {renderControlForProperty({ ...args, config: { ...config, tableCell: true, compact: true }, segments: [...segments, String(index), key], resolved: unwrapNullableSchema(readRecord(field)), value: readRecord(row)[key], label: `${copy.rowLabel} ${index + 1} · ${labelForProperty(key, readRecord(field), undefined)}`, scope: `${scope}/items/properties/${key}`, required: Array.isArray(item.required) && item.required.includes(key), applyChange: (_cellSegments, nextValue) => {
                const next = rows.map((entry, i) => i === index ? setAtPath(readRecord(entry), [key], nextValue) : entry);
                applyChange(segments, next);
              } })}
            </td>)}
            <td style={{ verticalAlign: 'top', padding: 4 }}><button type="button" className="btn btn-nav btn-small" aria-label={`Remove ${copy.removeLabel} ${index + 1}`} onClick={() => applyChange(segments, rows.filter((_, i) => i !== index))}>Remove</button></td>
          </tr>)}</tbody>
        </table>
      </div></div>
      {issues?.map((issue) => <p key={issue} role="alert">{issue}</p>)}
      {!rows.length && copy.empty && <p role="alert">{copy.empty}</p>}
      <button type="button" className="btn btn-nav btn-small" onClick={() => applyChange(segments, [...rows, {}])}>{copy.addLabel}</button>
    </>}
  </GroupAccordion>;
}

/**
 * a8/a9 window parts. The selected window's main form owns its openings (one in its inputs, more as rows);
 * here only a list it cannot read is converted, and a list without a window (bulk edits) shows as a table.
 */
function PhysicalWindowPartsField({ args }: { args: Parameters<typeof renderControlForProperty>[0] }) {
  const selected = useGeometryStore((state) => (
    state.selection?.type === 'element' ? state.getElementById(state.selection.id) : undefined
  ));
  const updateElement = useGeometryStore((state) => state.updateElement);
  const element = selected?.type === 'BuildingElementTransparent' ? selected : undefined;
  const source: WindowOpeningSource = element
    ? element as unknown as WindowOpeningSource
    : { extra_json: { window_part_list: args.value } };
  const openings = classifyWindowOpenings(source);

  if (element) {
    if (openings.kind !== 'repair' || openings.reason === 'incomplete_parts') return null;
    return <div style={{ fontSize: 12 }}>
      <p role="alert" style={{ marginTop: 0 }}>{windowOpeningRepairMessages(openings).join(' ')}</p>
      <button type="button" className="btn btn-nav btn-small" onClick={() => updateElement(element.id, buildConvertToSingleOpeningPatch(source) as Partial<Element>)}>
        Convert to a single opening
      </button>
      <p style={{ color: 'var(--text-secondary)', marginBottom: 0 }}>This removes the current window part list. The window keeps one opening.</p>
    </div>;
  }

  if (windowOpeningsUseTable(source)) {
    return <SystemPerformanceTable
      args={{
        ...args,
        applyChange: (segments, next) => {
          if (Array.isArray(next) && next.length === 1 && isRecord(next[0])) {
            // The window's one opening: the list's normal form and the part's host keys, beside the list.
            const parent = segments.slice(0, -1);
            const extra = { window_part_list: undefined, ...buildRemainingOpeningPatch(source, next[0]).extra_json };
            args.applyChanges(Object.entries(extra).map(([key, value]) => [[...parent, key], value] as const));
          } else {
            args.applyChange(segments, next);
          }
        },
      }}
      copy={WINDOW_PART_TABLE_COPY}
      issues={openings.kind === 'repair' ? openings.partIssues : undefined}
    />;
  }
  return openings.kind === 'repair'
    ? <p role="alert" style={{ fontSize: 12, marginTop: 0 }}>{windowOpeningRepairMessages(openings).join(' ')}</p>
    : null;
}

/** A value that is one of a few named bands or a number (a construction's areal heat capacity). */
function bandsOrNumberShape(resolved: Record<string, unknown>): { bands: unknown[]; number: Record<string, unknown> } | null {
  const options = Array.isArray(resolved.anyOf) ? (resolved.anyOf as Record<string, unknown>[]) : [];
  if (options.length !== 2) return null;
  const bands = options.find((option) => Array.isArray(option.enum) && option.enum.length > 0);
  const number = options.find((option) => option.type === 'number');
  return bands && number ? { bands: bands.enum as unknown[], number } : null;
}

const NUMBER_CHOICE = 'number';

/**
 * A dropdown of the bands plus a number choice, which opens a number input; a number is saved as a
 * number. A number the layers give reads in the dropdown as its class and value ("Very light ·
 * 230 kJ/m²K"), marked "from the layers": no number field. A stated number keeps its field, which
 * carries the row's source; the dropdown's choice ("Number") has no value to compare.
 */
function BandsOrNumberControl(props: DirectControlProps & { shape: { bands: unknown[]; number: Record<string, unknown> } }): React.ReactElement {
  const { shape, data, handleChange, schema, errors, ...rest } = props;
  const [numberChosen, setNumberChosen] = React.useState(false);
  const number = data;
  const config = (rest.config ?? {}) as { assemblySourceValues?: Record<string, unknown>; arealHeatCapacityClasses?: ArealHeatCapacityScale };
  const fromLayers = !numberChosen && typeof number === 'number' && config.assemblySourceValues?.[rest.propKey] === number;
  const isNumber = !fromLayers && (numberChosen || typeof number === 'number');
  const { description, title } = schema as { description?: unknown; title?: unknown };
  const layersLabel = () => {
    const kJ = `${Math.round((number as number) / 1000)} kJ/m²·K`;
    const band = config.arealHeatCapacityClasses && arealHeatCapacityBandFromJPerM2K(number as number, config.arealHeatCapacityClasses);
    return band ? `${band} · ${kJ}` : kJ;
  };
  return (
    <>
      <EnumControl
        {...rest}
        config={isNumber ? { ...config, hideSource: true } : rest.config}
        errors={errors}
        data={isNumber ? NUMBER_CHOICE : data}
        schema={{
          type: 'string',
          oneOf: [
            ...(fromLayers ? [{ const: String(number), title: layersLabel() }] : []),
            ...shape.bands.map((band) => ({ const: band, title: String(band) })),
            { const: NUMBER_CHOICE, title: 'Number (J/m²·K)' },
          ],
          ...(typeof description === 'string' ? { description } : {}),
          ...(typeof title === 'string' ? { title } : {}),
        }}
        handleChange={(path, value) => {
          if (fromLayers && value === String(number)) return;
          setNumberChosen(value === NUMBER_CHOICE);
          handleChange(path, value === NUMBER_CHOICE ? undefined : value);
        }}
      />
      {isNumber && <NumberControl {...rest} errors={errors} data={number} handleChange={handleChange} schema={shape.number} label={`${props.label} (number)`} />}
    </>
  );
}

function renderControlForProperty(args: {
  segments: string[];
  resolved: Record<string, unknown>;
  value: unknown;
  label: string;
  scope: string;
  schema: Record<string, unknown>;
  config: Record<string, unknown>;
  elementType: string | undefined;
  required: boolean;
  /**
   * Layout-spec (System) mode only. Empirical asymmetry (adversarial probes, both
   * verified live before the JsonForms mount was retired): the JsonForms path's Ajv
   * errors DID reach EnumControl for required-and-unset fields in System's
   * layout-spec mount (`ecodesign_control_class` showed "is a required property"),
   * but did NOT in flat generated-uischema mounts (OnSiteGeneration FHS's
   * `ventilation_strategy` IS required in the schema, was probed unset, and rendered
   * error-free on both paths). Replicating the message in flat mode would therefore
   * CREATE a divergence, not fix one.
   *
   * R4.3b: NOT superseded by the enum-first `pickDirectControl` reorder —
   * `validateAdvancedFieldPrimitive` deliberately never emits required errors
   * (Advanced Fields are mostly-empty-by-design), so the System layout-spec path
   * still needs this replicated message. It now ALSO fires for System fields that
   * only became enum-routed because of R4.3b's reordering (any required-and-unset
   * boolean/string-typed enum field in a System plant, not just
   * `ecodesign_control_class`'s pre-existing integer+oneOf shape): on the retired
   * JsonForms path those fields rendered via BooleanControl/TextControl, which
   * ignored the `errors` prop outright, so no required-error ever showed for them.
   * Showing one now is a deliberate R4.3b improvement, not a parity gap.
   */
  replicateRequiredError: boolean;
  /** The field a message sent the user to, with its request's number. */
  focus?: string;
  applyChange: (segments: string[], value: unknown) => void;
  /** Several changes as one data change: applyChange twice would write the second over the first. */
  applyChanges: (changes: readonly (readonly [string[], unknown])[]) => void;
}): React.ReactElement {
  const { segments, resolved, value, label, scope, schema, config, elementType, replicateRequiredError, applyChange } = args;
  // A live target check names the fields the run needs (`targetBlocked`): only those are required, and a
  // value it fills shows as the placeholder. Without one, an unstated field whose default the run applies is
  // not "required", and under a product rule the conversion picks the product or names the one to pick.
  const defaults = config as { derivedDefaults?: Record<string, unknown>; defaultProducts?: Record<string, unknown>; productRule?: boolean; targetBlocked?: TargetBlocked };
  const pointer = segments.reduce<string>(childPointer, '');
  const defaultApplies = defaults.derivedDefaults?.[pointer] !== undefined || defaults.defaultProducts?.[pointer] !== undefined
    || (!!defaults.productRule && segments[segments.length - 1] === 'product_id');
  // Until the check has checked the element as it now is (`pending`), the schema's list stands in.
  // A blank field that takes a default is never "required": a check that blocks on it then has
  // another cause (two heaters at the default position), which its own message names.
  const required = (defaults.targetBlocked instanceof Set ? blocksField(defaults.targetBlocked, pointer) : args.required)
    && !(defaultApplies && (value == null || value === ''));

  const path = segments.join('.');
  const leafKey = segments[segments.length - 1] ?? path;

  // TYPED, not cast (R4.6b-2 review): `Omit<DirectControlProps, 'errors'>` is what makes
  // the required-prop contract this slice introduced actually bite HERE, at the only two
  // production mounts. Both render sites used to go through `as unknown as
  // DirectControlProps`, which would have swallowed a dropped `propKey` silently — a
  // required prop nothing checks is a comment, not a contract. The four fields beyond the
  // control prop type (`visible`, `required`, `id`, `rootSchema`) are declared in the
  // intersection rather than deleted: they are populated for parity with the original
  // JsonForms `ControlProps` shape and read by none of the five controls, which is a
  // separate decision from this one and is documented at `AdvancedControlProps`.
  const baseProps: Omit<DirectControlProps, 'errors'> & {
    visible: boolean;
    required: boolean;
    id: string;
    rootSchema: Record<string, unknown>;
  } = {
    data: value,
    path,
    // R4.6b-2: the decoded leaf segment travels as its own prop. This walk has held it
    // all along; the controls used to re-derive it from `path` and get it wrong for any
    // leaf key containing a '.'. See `AdvancedControlProps.propKey`.
    propKey: leafKey,
    rowKey: fieldRowKey(segments),
    label,
    schema: resolved,
    uischema: { type: 'Control', scope },
    // The one narrowing left: `config` arrives here as an open `Record<string, unknown>`
    // (the host's `advancedFieldsConfig`) and the controls read it as their own
    // `RendererConfig`, which is not exported from `jsonformsRenderers.tsx`. Cast the one
    // field rather than the whole object, so every other prop — `propKey` included — is
    // still checked.
    config: {
      ...config, systemSamplePathSegments: segments,
      // A Yes/No the run needs and takes no default for: blank, it is the field this form calls required (so its control
      // and its message agree); answered, it stays a Yes/No and does not turn into a checkbox.
      schemaRequired: args.required && !defaultApplies && (required || (value != null && value !== '')),
      ...(elementType === 'System' ? { validateValue: (next: unknown) => {
        if (next === undefined || next === null || next === '') return required ? { valid: false, errors: ['Required, no default'] } : { valid: true };
        return validateValueAgainstPropertyNode(schema, resolved, elementType, leafKey, next);
      } } : {}),
    } as DirectControlProps['config'],
    enabled: true,
    visible: true,
    required,
    id: `direct-${path}`,
    // R4.3b: ignore the string `path` argument a control hands back to its own
    // `handleChange(path, value)` call — that string is the SAME dot-joined `path`
    // above, re-derived by the control itself, and carries the residual '.'-in-a-
    // leaf-segment risk noted below. `segments` is this function's own closed-over,
    // pre-decoded source of truth for where to write, so route every control's
    // change straight through it instead of trusting the string it echoes back.
    handleChange: (_path: string, v: unknown) => applyChange(segments, v),
    rootSchema: schema,
  };
  // R4.3b residual, CLOSED IN R4.6b-2. It read: `path = segments.join('.')` is still
  // safe for the control components' OWN propKey derivation
  // (`jsonformsRenderers.tsx`'s controls each did `path.split('.').pop()`) only because
  // leaf keys are HEM schema property keys, never user names — with one pre-existing
  // exception, the degenerate no-properties-plant Control
  // (`systemAdvancedUischema.ts`'s `buildControlsForSchema` returns
  // `[{ type: 'Control', scope: scopePrefix }]` when a plant schema itself has no
  // `.properties`), where the scope's final segment IS the raw plant key, so a plant key
  // containing '.' corrupted that downstream split. No control derives a propKey any
  // more; `baseProps.propKey` above is the decoded segment itself. `path` survives as
  // the control's data address (`handleChange`'s echoed argument, the row `id`, and the
  // System Sample baseline lookup), none of which SPLITS it into segments — with one
  // honest exception: `EnumControl`'s junction-type check still asks
  // `path.includes('junction_type')`, and that substring arm is the one that decides,
  // since the key test beside it now reads `propKey`. A plant key containing
  // 'junction_type' anywhere would still answer yes on a non-ThermalBridgeLinear
  // element — pre-existing, unchanged by this slice, and gated behind
  // `elementType === 'ThermalBridgeLinear'` in practice.

  // Stage 2.2: window_part_list routes to WindowPartListControl BEFORE the type-based
  // picker — it is an array-typed property that would otherwise never reach a sane
  // control via pickDirectControl (no enum/number/boolean match, falls to 'text',
  // which would JSON-blob the row instead of the real multi-row editor). HISTORY: this
  // special case originally mirrored one the retired JsonForms registry's own
  // GenericControl fallback carried (`jsonformsRenderers.tsx`, deleted in R4.5 — see
  // the R4.5 deletion note above `schemaHasIntegerType` there); this file has owned
  // the check outright since R4.3, and GenericControl no longer exists to mirror.
  if (leafKey === 'window_part_list') {
    const partItem = readRecord(dereferenceSchemaNodeInRoot(resolved.items, schema));
    if (isRecord(partItem.properties) && !('mid_height_air_flow_path' in partItem.properties)) {
      return <PhysicalWindowPartsField key={path} args={args} />;
    }
    return (
      <WindowPartListControl key={path} {...baseProps} errors="" />
    );
  }

  // A stopped fan's leakage is an object of two choices: one dropdown each, not a text box over JSON.
  if (leafKey === 'leakage_when_stopped' && isRecord(resolved.properties)) {
    const parts = readRecord(resolved.properties);
    const stated = isRecord(value) ? value : {};
    const requiredParts = Array.isArray(resolved.required) ? resolved.required : [];
    return (
      <React.Fragment key={path}>
        {Object.keys(parts).map((part) => {
          const partResolved = unwrapNullableSchema(readRecord(dereferenceSchemaNodeInRoot(parts[part], schema)));
          return renderControlForProperty({
            ...args,
            segments: [...segments, part],
            resolved: partResolved,
            value: stated[part],
            label: labelForProperty(part, partResolved, elementType),
            scope: `${scope}/properties/${part}`,
            required: required && requiredParts.includes(part),
          });
        })}
      </React.Fragment>
    );
  }

  if (elementType === 'System' && leafKey === 'test_data_EN14825' && isRecord(resolved.items)) {
    return <SystemPerformanceTable key={path} args={args} reveal={args.focus?.split('.')[0] === leafKey ? args.focus : undefined} />;
  }

  // A plant whose schema is a union the editor has no form for (HEM:EPC's product-shaped plants):
  // no text box over an object; the inputs are kept as saved, and a mismatch reads in words.
  if (elementType === 'System' && isRecord(value) && !schemaIsJsonLike(resolved)) {
    const check = validateValueAgainstPropertyNode(schema, resolved, elementType, leafKey, value);
    return (
      <div key={path} style={{ fontSize: 12 }}>
        <p style={{ color: 'var(--text-secondary)', margin: 0 }}>{label}: {Object.keys(value).length} inputs, kept as saved. This target has no form for them yet.</p>
        {!check.valid && check.errors?.[0] && <div className="standard-input-error-text">{check.errors[0]}</div>}
      </div>
    );
  }

  // A schema `const` allows one value: offer only that value, and lock it once it is set.
  if (Object.prototype.hasOwnProperty.call(resolved, 'const')) {
    baseProps.schema = { ...resolved, enum: [resolved.const] };
    if (value === resolved.const) baseProps.uischema = { type: 'Control', scope, options: { readOnly: true } };
  }

  const bandsOrNumber = bandsOrNumberShape(resolved);
  const control = pickDirectControl(baseProps.schema as Record<string, unknown>);
  const validation = validateAdvancedFieldPrimitive(
    baseProps.config,
    elementType,
    leafKey,
    value,
  );
  // Of the five controls, only EnumControl forwards this string to its input
  // (StandardDropdown `error`); Number/Boolean/Text/WindowPartListControl ignore the
  // prop and self-validate. Through R4.3, that forwarding only ever reached a
  // handful of fields (rules (b)-(e) in `pickDirectControl` sent most enum-carrying
  // fields to Boolean/TextControl instead). R4.3b's enum-first `pickDirectControl`
  // means EnumControl now wins for EVERY enum-carrying field, not just the ones
  // type-dispatch used to miss — so this forwarding, previously the exception, is now
  // the common case. That is the headline of this slice: validation errors for an
  // invalid persisted enum value become visible ON MOUNT instead of silently hidden
  // behind TextControl's own hardcoded `error={undefined}`.
  let errors = (validation.errors ?? []).join('\n');
  if (replicateRequiredError && control === 'enum' && required && value === undefined && !errors) {
    // Retired-JsonForms-path parity (adversarial probe, System/ecodesign_control_class):
    // for a required-and-unset field, EnumControl on the (now-deleted) JsonForms mount
    // forwarded @jsonforms/core's defaultErrorTranslator required message verbatim.
    // validateAdvancedFieldPrimitive deliberately never emits required errors
    // (Advanced Fields are mostly-empty-by-design), so replicate the exact message
    // for this one state. Set-but-invalid values could differ in message TEXT between
    // the two validators, but no live shape reaches that state through the dropdown
    // UI (options are schema-sourced). R4.4 retired the JsonForms mount and its
    // fallback flags, so this replication is permanent behaviour of the layout-spec
    // path, not a transitional parity shim. R4.3b's enum-first `pickDirectControl`
    // widens which fields reach this branch (`control === 'enum'` now also holds for
    // required-and-unset boolean/string-typed enum System fields, not just
    // integer+oneOf ones like `ecodesign_control_class`) — a deliberate R4.3b
    // improvement, since those fields rendered via BooleanControl/TextControl on the
    // retired JsonForms path and neither ever surfaced a required error.
    errors = 'Required, no default';
  }
  // The live check's own message on a heat source link says what to do, with its Link button: the field adds none.
  if (resolved.links_to === 'HeatSourceWet' && defaults.targetBlocked instanceof Set && blocksField(defaults.targetBlocked, pointer)) errors = '';
  const controlProps = { ...baseProps, errors };

  if (bandsOrNumber) return <BandsOrNumberControl key={path} {...controlProps} shape={bandsOrNumber} />;
  switch (control) {
    case 'enum':
      return <EnumControl key={path} {...controlProps} />;
    case 'number':
      return <NumberControl key={path} {...controlProps} />;
    case 'boolean':
      return <BooleanControl key={path} {...controlProps} />;
    default:
      return <TextControl key={path} {...controlProps} />;
  }
}

const NO_ENGINE_FIELDS: ReadonlySet<string> = new Set();
const isStated = (value: unknown) => value !== undefined && value !== null && value !== '';
/** "heat capacity, mass distribution and 3 more": what "More" holds, in a few words. */

export function DirectAdvancedFields({
  schema,
  data,
  config,
  layout,
  onDataChange,
  beforeMore,
  fieldExtras,
  hostMore,
  focusFieldKey,
  focusFieldVersion,
}: DirectAdvancedFieldsProps): React.ReactElement {
  const properties = readRecord(schema.properties);
  const requiredList = Array.isArray(schema.required)
    ? (schema.required as unknown[]).filter((v): v is string => typeof v === 'string')
    : [];
  const elementType = typeof config.elementType === 'string' ? config.elementType : undefined;

  // Resolution root for $ref lookups, built once per render (cheap: just wraps the
  // $defs the property schemas point into). Falls back to config.$defs the same way
  // AdvancedFieldsEditor's advancedFieldsConfig does ("Pass $defs through config so
  // TextControl can resolve references") for callers that hand DirectAdvancedFields an
  // unfiltered subschema without its own $defs (see the EnumControl $ref probe test).
  const defs = (schema as { $defs?: unknown }).$defs ?? (config as { $defs?: unknown }).$defs;
  const resolutionRoot = { $defs: defs };

  const applyChanges = React.useCallback(
    (changes: readonly (readonly [string[], unknown])[]) => {
      onDataChange(changes.reduce((next, [segments, value]) => setAtPath(next, segments, value), data));
    },
    [data, onDataChange],
  );
  const applyChange = React.useCallback(
    (segments: string[], value: unknown) => applyChanges([[segments, value]]),
    [applyChanges],
  );

  const engineKeys = (config as { collapsedEngineFields?: ReadonlySet<string> }).collapsedEngineFields ?? NO_ENGINE_FIELDS;
  const collapseStatedRequired = (config as { collapsedStatedRequired?: boolean }).collapsedStatedRequired === true;
  const emptyRequiredInMore: string[] = [];
  const moreNodes: AdvancedFieldsLayoutNode[] = [];
  let collectingMore = true;
  function renderLayoutNode(node: AdvancedFieldsLayoutNode, key: React.Key): React.ReactElement | null {
    if (node.type === 'VerticalLayout') {
      // Stage 2.3: nesting is visual-only today (no Group/accordion chrome in Advanced
      // Fields uischemas) — a plain div reproduces that with no extra styling.
      return <div key={key}>{(node.elements ?? []).map((child, i) => renderLayoutNode(child, i))}</div>;
    }
    if (!node.scope) return null;
    // R4.3b: decoded SEGMENTS, not a dot-joined path — see `segmentsFromLayoutScope`.
    // node.scope's tokens are RFC-6901-escaped by `buildSystemAdvancedUischema`, so a
    // raw '/' or '.' in a user plant-key name round-trips correctly here.
    const segments = segmentsFromLayoutScope(node.scope);
    const leafKey = segments[segments.length - 1] ?? '';

    // Stage 2.3: resolve the property schema by walking the SAME pointer (the node's
    // `scope`) through `schema` that buildSystemAdvancedUischema used to build the
    // scope in the first place, then $ref-resolve exactly like the flat walk does.
    const propertySchemaNode = resolveSchemaPointer(schema, node.scope);
    // R4.6a: unwrap AFTER dereferencing, never before. `dereferenceSchemaNodeInRoot`
    // recurses through every key and array element (`derefSchema`, lib/subschemaCache.ts),
    // so a `$ref` sitting INSIDE an `anyOf` branch — which is how HEM writes every
    // nullable enum, e.g. `anyOf:[{$ref:'#/$defs/MVHRLocation'},{type:'null'}]` — is
    // already inlined by this point and the surviving branch is a real schema, not a
    // pointer. Unwrapping first would hand back a bare `{$ref}` node with nothing for
    // `pickDirectControl` to dispatch on.
    const resolved = unwrapNullableSchema(readRecord(dereferenceSchemaNodeInRoot(propertySchemaNode, resolutionRoot)));
    const label = node.label ?? labelForProperty(leafKey, resolved, elementType);
    const value = getAtPath(data, segments);
    // Required from the PARENT schema's `required` list, mirroring how the retired
    // JsonForms path's Ajv required-missing errors used to attach to this control
    // (adversarial-review finding: the required-error replication in
    // renderControlForProperty needs this to fire for nested System fields like
    // ecodesign_control_class; the `required` PROP itself is still unused by every
    // control).
    //
    // R4.3b: this lookup still works unchanged on an escaped `node.scope` — every
    // escaped token has had its own raw '/' turned into '~1', so no token can contain
    // an unescaped '/' by construction, meaning `lastIndexOf('/properties/')` still
    // finds the true last hop rather than a false match inside a raw plant-key name.
    const parentScopeEnd = node.scope.lastIndexOf('/properties/');
    const parentSchema =
      parentScopeEnd > 0
        ? readRecord(
            dereferenceSchemaNodeInRoot(resolveSchemaPointer(schema, node.scope.slice(0, parentScopeEnd)), resolutionRoot),
          )
        : schema;
    const parentRequired = Array.isArray(parentSchema.required)
      ? (parentSchema.required as unknown[]).filter((v): v is string => typeof v === 'string')
      : [];
    // A field under "More" renders there, after the others, in the same order; a required one stays in
    // view. With `collapsedStatedRequired` (a cylinder, whose heaters state their settings when added)
    // it stays under More too, which opens while one of them is empty or blocks the run: a field never moves as it is typed in.
    // Placement reads the schema, so a field never moves as it is typed in: whether the run needs it is
    // `renderControlForProperty`'s (a live target check's, where there is one).
    const required = parentRequired.includes(leafKey);
    if (collectingMore && engineKeys.has(leafKey) && (!required || collapseStatedRequired)) {
      moreNodes.push(node);
      const { targetBlocked } = config as { targetBlocked?: TargetBlocked };
      if (required && (!isStated(value) || (targetBlocked instanceof Set && blocksField(targetBlocked, segments.reduce<string>(childPointer, ''))))) emptyRequiredInMore.push(leafKey);
      return null;
    }
    return renderControlForProperty({
      segments,
      resolved,
      value,
      label,
      scope: node.scope,
      schema,
      config,
      elementType,
      required,
      replicateRequiredError: true,
      focus: focusFieldKey ? `${focusFieldKey}:${focusFieldVersion ?? 0}` : undefined,
      applyChange,
      applyChanges,
    });
  }

  // Property walk deliberately mirrors JsonForms' generated-uischema enumeration:
  // `Object.keys(schema.properties)` insertion order. Iteration order is load-bearing
  // — review history: ordering drift is the one bug class that has survived review in
  // this file. Do not "helpfully" sort these keys.
  const flatEntries: { key: string; resolved: Record<string, unknown> }[] = [];
  if (!layout) {
    for (const key of Object.keys(properties)) {
      // R4.6a: unwrap AFTER dereferencing — see the same note in `renderLayoutNode`
      // above for why the order matters. `schemaEmitsControl`'s verdict is unchanged
      // by unwrapping every live wrapper: it short-circuited TRUE on the non-empty
      // combinator before, and now finds a derivable `type` on the surviving branch.
      const resolved = unwrapNullableSchema(readRecord(dereferenceSchemaNodeInRoot(properties[key], resolutionRoot)));
      if (schemaEmitsControl(resolved)) {
        flatEntries.push({ key, resolved });
      }
    }
  }

  // Flat fields: the caller picks only fields with a default (an existing building's construction values, a colour's coefficient).
  const inMore = (key: string) => engineKeys.has(key);
  const engineEntries = flatEntries.filter(({ key }) => inMore(key));
  const renderFlatEntry = ({ key, resolved }: { key: string; resolved: Record<string, unknown> }) => {
    const control = renderControlForProperty({
      // R4.3b: flat mode's segments are always a single-element array.
      segments: [key],
      resolved,
      value: data[key],
      label: labelForProperty(key, resolved, elementType),
      scope: `#/properties/${key}`,
      schema,
      config,
      elementType,
      required: requiredList.includes(key),
      replicateRequiredError: false,
      applyChange,
      applyChanges,
    });
    const extras = fieldExtras?.[key];
    return extras ? <React.Fragment key={key}>{extras.before}{control}{extras.after}</React.Fragment> : control;
  };

  const laidOut = layout ? renderLayoutNode(layout, 'root') : null;
  collectingMore = false;
  const moreKeys = layout ? moreNodes.map((node) => fieldRowKey(segmentsFromLayoutScope(node.scope ?? ''))) : engineEntries.map(({ key }) => key);
  // A cylinder's field of a part ("Coil · Heater Position") is named by its part; others by the field.
  const moreLabels = (layout ? moreNodes.map((node) => segmentsFromLayoutScope(node.scope ?? '').pop() ?? '') : moreKeys).map((key, i) => {
    const part = collapseStatedRequired && moreNodes[i]?.label?.includes(' · ') ? moreNodes[i]!.label!.split(' · ').slice(-2)[0] : undefined;
    return part
      ? part.replace(/^[A-Z](?=[a-z])/, (letter) => letter.toLowerCase())
      : labelForProperty(key, {}, elementType).replace(/\b([A-Z])(?=[a-z])/g, (letter) => letter.toLowerCase());
  });
  // "More" opens for a field the user was sent to (an error link), and stays open while it is the one asked for.
  // A cell of a table in it ("test_data_EN14825.0.cop") is asked for by its table.
  const moreReveal = focusFieldKey && (moreKeys.includes(focusFieldKey) || moreKeys.includes(focusFieldKey.split('.')[0]!) || hostMore?.keys?.includes(focusFieldKey)) ? `${focusFieldKey}:${focusFieldVersion ?? 0}`
    : [...emptyRequiredInMore, ...(hostMore?.reveal ? [hostMore.reveal] : [])].join(' ');
  const moreStated = layout
    ? !collapseStatedRequired && moreNodes.some((node) => isStated(getAtPath(data, segmentsFromLayoutScope(node.scope ?? ''))))
    : engineEntries.some(({ key }) => isStated(data[key]));
  // A system's own performance figures, all from its sample: the fold names them and the sample, and counts what was changed.
  const { foldFromSample, systemSampleLabel, systemSampleBaselineExtraJson } = config as { foldFromSample?: string; systemSampleLabel?: string; systemSampleBaselineExtraJson?: unknown };
  const changedInFold = foldFromSample ? moreNodes.filter((node) => {
    const segments = segmentsFromLayoutScope(node.scope ?? '');
    const [now, sample] = [getAtPath(data, segments), getAtPath(readRecord(systemSampleBaselineExtraJson), segments)];
    return (isStated(now) || isStated(sample)) && JSON.stringify(now) !== JSON.stringify(sample);
  }).length : 0;
  const sampleHint = `${changedInFold ? `${changedInFold} changed ` : ''}from ${systemSampleLabel ?? 'the preset'}`;
  return (
    <div data-testid="direct-advanced-fields">
      {layout ? laidOut : flatEntries.map((entry) => (inMore(entry.key) ? null : renderFlatEntry(entry)))}
      {beforeMore}
      {((layout ? moreNodes.length : engineEntries.length) > 0 || hostMore) && (
        // Open while the user has stated one of these; otherwise their defaults stay out of the way.
        <GroupAccordion label={foldFromSample ?? 'More'} hint={foldFromSample ? sampleHint : moreHint([...new Set([...moreLabels, ...(hostMore?.labels ?? [])])])} openInitially={moreStated || hostMore?.stated} reveal={moreReveal} fieldKeys={[...moreKeys, ...(hostMore?.keys ?? [])]}>
          {layout ? moreNodes.map((node, i) => renderLayoutNode(node, `more-${i}`)) : engineEntries.map(renderFlatEntry)}
          {hostMore?.fields}
        </GroupAccordion>
      )}
    </div>
  );
}

/**
 * The explicit uischema-spec tree `DirectSpecFields` interprets, structurally
 * matching what the host app's simplified fabric editor and JsonForms presentation build by hand and used
 * to mount as a raw JsonForms `uischema` prop. Unknown `options` keys are ignored —
 * see `DirectSpecFields`'s own docstring for the one that matters (`helperText`).
 */
export type DirectSpecNode =
  | { type: 'VerticalLayout'; elements: DirectSpecNode[] }
  | {
      type: 'Group';
      label?: string;
      elements: DirectSpecNode[];
      options?: { schemaOverride?: object; pathOverride?: string; openInitially?: boolean };
    }
  | {
      type: 'Control';
      scope: string;
      label?: string;
      options?: { schemaOverride?: object };
    };

export type DirectSpecFieldsProps = {
  /** Resolution root for `Control` nodes with no `options.schemaOverride` of their
   * own — walked-through-tokens schemas $ref-resolve against this (see
   * `walkSchemaPropertiesByTokens` below), the same pattern `DirectAdvancedFields`'
   * System layout walk uses against this same prop. */
  schema: Record<string, unknown>;
  /** The full flat data record the spec edits (e.g. web's own extra_json / snippet payload). */
  data: Record<string, unknown>;
  /** The SAME config object DirectAdvancedFields' controls read (elementType, schemaPort, …). */
  config: Record<string, unknown>;
  /** The explicit uischema-spec tree — see the module docstring and this component's own. */
  spec: DirectSpecNode;
  onDataChange: (next: Record<string, unknown>) => void;
};

/**
 * `options.schemaOverride`, narrowed to a record. `options` is typed with the
 * deliberately loose `object` for `schemaOverride` (see `DirectSpecNode`), so this is
 * a defensive narrow, not just a cast.
 */
function directSpecSchemaOverride(
  options: { schemaOverride?: object } | undefined,
): Record<string, unknown> | undefined {
  const override = options?.schemaOverride;
  return isRecord(override) ? override : undefined;
}

/**
 * Walks `schema` through `tokens` one `.properties` hop at a time — deliberately NOT
 * a pointer-resolve against a fixed root (unlike `resolveSchemaPointer`), because
 * `schema` here may already be a NARROWED `contextSchema` (a `Group`'s
 * `options.schemaOverride`) with no reachable pointer back to the outer
 * `DirectSpecFieldsProps.schema` root at all. $ref-resolution happens once, on the
 * final walked node — see the caller.
 */
function walkSchemaPropertiesByTokens(schema: Record<string, unknown>, tokens: string[]): Record<string, unknown> {
  let node: Record<string, unknown> = schema;
  for (const token of tokens) {
    node = readRecord(readRecord(node.properties)[token]);
  }
  return node;
}

/**
 * R4.5: the second direct renderer — see the module docstring above for how this
 * relates to `DirectAdvancedFields`. Interprets the EXPLICIT uischema-spec trees
 * web's SnippetEditor (`lib/jsonFormsPresentUi.ts`) and SimplifiedFabricEditor
 * (`components/SimplifiedFabricEditor.tsx`'s `ui` memo, parent repo, read-only) build
 * by hand, the way `DirectAdvancedFields.layout` above interprets
 * `buildSystemAdvancedUischema`'s System layout spec.
 *
 * WALK CONTEXT: `contextSchema` (starts at `schema`) and `contextSegments: string[]`
 * (starts `[]`) thread through the recursion below.
 *  - `VerticalLayout`: plain `<div>` wrapper, context passed through unchanged.
 *  - `Group`: renders `GroupAccordion` (label = `node.label ?? ''`, count =
 *    `node.elements.length`, `openInitially` from `options`); its children see a
 *    NARROWED context — `contextSchema = options.schemaOverride ?? contextSchema`,
 *    `contextSegments = options.pathOverride != null ? options.pathOverride.split('.')
 *    : contextSegments`. `pathOverride` is a dot-joined ABSOLUTE instance path built
 *    by web from object keys (REPLACE, not append) — a '.' inside a raw data key is a
 *    pre-existing limitation of the WEB BUILDERS' own dot-joined `pathOverride`, not
 *    of this walker; noted here, not fixed here (out of scope — this module does not
 *    own that encoding).
 *  - `Control`: `scope` is decoded into segments by the SAME `segmentsFromLayoutScope`
 *    the System layout walk above uses. Every scope either builder emits is prefixed
 *    `'#/properties/'` (the prefix itself never varies — both builders always start
 *    from `'#'` and append `/properties/<key>` repeatedly), so
 *    `segmentsFromLayoutScope`'s existing `'#/properties/'`-prefix assumption did not
 *    need loosening here — see the FIDELITY NOTE below for the DEPTH/NESTING
 *    corrections to this claim from review round 1 (the prefix always holds; how many
 *    hops and what they contain does not). Resolved property schema =
 *    `options.schemaOverride` if present, else `contextSchema` walked through those
 *    same tokens' `.properties` hops and then $ref-resolved via
 *    `dereferenceSchemaNodeInRoot` against `schema` (the same pattern
 *    `renderLayoutNode` above uses for System). Full data-path segments =
 *    `contextSegments.concat(tokens)` — reuses `renderControlForProperty` verbatim
 *    (same five controls, same enum-first `pickDirectControl` dispatch as every other
 *    walk in this file).
 *
 * FIDELITY NOTE (CORRECTED, R4.5 review round 1 — the original version of this note
 * both undersold the scope shapes AND overstated what was verified; both builders
 * were re-read line-by-line for this correction, not just the bundled flat fixtures):
 * concatenating `contextSegments` with a `Control`'s FULL token list — not just its
 * last hop — genuinely reproduces `@jsonforms/core`'s own path composition
 * (`Paths.compose`/`toDataPathSegments` concatenates every scope segment onto the
 * parent path unconditionally, with no de-duplication against what the parent already
 * carries). This is BYTE-IDENTICAL to the old `composeWithUi` behaviour on BOTH the
 * retired JsonForms path and this one — broken (or at least redundant) on both sides
 * alike, not a regression this walker introduces. Two shapes this note previously
 * claimed did not occur, DO occur in `SimplifiedFabricEditor.tsx`'s `ui` memo (parent
 * repo) as currently written:
 *  - its OBJECT branch (nested-object properties) DOES emit a `Group` nested two
 *    levels deep, with the inner Controls' scopes accumulated through the OUTER
 *    `basePtr` (not reset at the inner `Group`) — exactly the double-walk this note
 *    describes above, genuinely reachable, not hypothetical.
 *  - its ARRAY branch nests a `Group`-of-`Group`s THREE deep and uses the JSON-schema
 *    keyword `items` INSIDE the scope pointer itself (e.g.
 *    `'#/properties/layers/items/properties/thickness'`) — `segmentsFromLayoutScope`'s
 *    literal `'/properties/'`-split glues `'layers/items'` into one bogus segment
 *    there (no real data key is named that), a DIFFERENT kind of garbage than the
 *    object branch's double-walk, but garbage on the RETIRED JsonForms path too (its
 *    own `Paths.compose` would have composed the identical nonsense segment) — not a
 *    new divergence.
 * Both are moot for what ships: the PAIRED web PR changes BOTH the object and array
 * branches to self-root each nested/per-item `Group` (fresh `schemaOverride` +
 * absolute `pathOverride`, single-hop child `Control` scopes) before the migration to
 * `DirectSpecFields` lands, so neither the double-walk nor the `items`-laden pointer
 * ever reaches this file in the migrated specs — see
 * `AdvancedFieldsEditor.directRender.test.tsx`'s array-shaped-fabric-spec test for the
 * shape that DOES ship. That self-rooted array shape only writes correctly because of
 * this SAME review round's `setAtPath`/`getAtPath` array-hop fix (see their
 * docstrings below) — without it, a self-rooted per-item `Group`'s first edit would
 * have silently replaced the whole array with `{}`.
 *
 * DEAD OPTION, DELIBERATELY UNHANDLED: web's fabric builder also passes an
 * `options.helperText` React node on `Control` nodes. It was ALREADY DEAD on the
 * retired JsonForms path — no control in `jsonformsRenderers.tsx` ever reads
 * `options.helperText` off its `uischema`; `TextControl`/`NumberControl` both
 * hardcode `helperText={undefined}` on their own StandardInput element regardless of
 * what the uischema carries. This component does not read it either. Reviving
 * `helperText` support is a product decision for a future slice, not a migration
 * default this walker should invent.
 *
 * HOST-VISIBLE SIMPLIFICATION: the retired JsonForms mount echoed an initial
 * `onChange` call on mount (its own internal Ajv-validated data round-trip), which is
 * why both `SnippetEditor` and `SimplifiedFabricEditor` carried suppress-first-change
 * guards around their `onChange` handlers. `DirectSpecFields` emits NOTHING until a
 * real user edit — `applyChange` only ever fires from a control's own `handleChange` —
 * so web's migration can drop those guards; that is this component's business, not a
 * regression to replicate.
 */
export function DirectSpecFields({
  schema,
  data,
  config,
  spec,
  onDataChange,
}: DirectSpecFieldsProps): React.ReactElement {
  const elementType = typeof config.elementType === 'string' ? config.elementType : undefined;

  // Same resolution-root pattern as DirectAdvancedFields above.
  const defs = (schema as { $defs?: unknown }).$defs ?? (config as { $defs?: unknown }).$defs;
  const resolutionRoot = { $defs: defs };

  const applyChanges = React.useCallback(
    (changes: readonly (readonly [string[], unknown])[]) => {
      onDataChange(changes.reduce((next, [segments, value]) => setAtPath(next, segments, value), data));
    },
    [data, onDataChange],
  );
  const applyChange = React.useCallback(
    (segments: string[], value: unknown) => applyChanges([[segments, value]]),
    [applyChanges],
  );

  function renderNode(
    node: DirectSpecNode,
    key: React.Key,
    contextSchema: Record<string, unknown>,
    contextSegments: string[],
  ): React.ReactElement {
    if (node.type === 'VerticalLayout') {
      return (
        <div key={key}>
          {node.elements.map((child, i) => renderNode(child, i, contextSchema, contextSegments))}
        </div>
      );
    }
    if (node.type === 'Group') {
      const nextSchema = directSpecSchemaOverride(node.options) ?? contextSchema;
      const nextSegments =
        node.options?.pathOverride != null ? node.options.pathOverride.split('.') : contextSegments;
      return (
        <GroupAccordion
          key={key}
          label={node.label ?? ''}
          count={node.elements.length}
          openInitially={node.options?.openInitially}
        >
          {node.elements.map((child, i) => renderNode(child, i, nextSchema, nextSegments))}
        </GroupAccordion>
      );
    }

    // Control.
    const tokens = segmentsFromLayoutScope(node.scope);
    const leafKey = tokens[tokens.length - 1] ?? node.scope;
    const schemaOverride = directSpecSchemaOverride(node.options);
    // R4.6a: unwrap here too, and around BOTH arms — see `renderLayoutNode`'s note
    // above for the deref-then-unwrap ordering. The `schemaOverride` arm is included
    // deliberately even though it never passes through `dereferenceSchemaNodeInRoot`:
    // web's builders lift each override straight off a resolved HEM property schema
    // (`SimplifiedFabricEditor`'s `ui` memo, parent repo), so an override IS a live
    // HEM node and can be a nullable wrapper just like a walked one. Unwrapping only
    // the walked arm would have left the two hosts disagreeing about the same field.
    const resolved = unwrapNullableSchema(
      schemaOverride ??
        readRecord(dereferenceSchemaNodeInRoot(walkSchemaPropertiesByTokens(contextSchema, tokens), resolutionRoot)),
    );
    const fullSegments = [...contextSegments, ...tokens];
    const label = node.label ?? labelForProperty(leafKey, resolved, elementType);
    const value = getAtPath(data, fullSegments);
    return renderControlForProperty({
      segments: fullSegments,
      resolved,
      value,
      label,
      scope: node.scope,
      schema,
      config,
      elementType,
      required: false,
      replicateRequiredError: false,
      applyChange,
      applyChanges,
    });
  }

  return renderNode(spec, 'root', schema, []);
}
