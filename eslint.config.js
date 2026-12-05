// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// ESLint for this repository's TypeScript source.
//
// The config is rooted here deliberately so a standalone checkout always has lint coverage.
// Import-boundary policy is enforced separately from ESLint because it checks dependency
// direction and package resolution rather than a fixed list of path spellings.
//
// eslint-plugin-react-hooks is pinned to an exact 7.1.1 rather than a range. 5.2.0 drops the
// compiler-backed recommended rules, which turns the 272 recorded errors into zero — so a
// floating version would silently change what this gate measures rather than what the code
// does. Pin it, and change it deliberately or not at all.
//
// react-refresh is loaded even though its only rule is a Vite HMR ergonomics check, because
// 11 files still carry `eslint-disable react-refresh/only-export-components` comments from
// earlier revisions. Without the plugin ESLint raises "Definition for rule ... was not found"
// rather than checking the code those comments annotate.
//
// The raw lint command exits non-zero while known debt remains. scripts/quality-gate.mjs
// compares these results with quality-baseline.json and fails only when a metric worsens.

import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'

// A pitch is classified by `pitchFacing` (geometry/constants.ts), never compared with 90: a wall
// drawn at 89.6° is vertical, and a raw `pitch < 90` calls it a slope. A pitch is a variable or
// property named `pitch`, or ending in `Pitch`, with or without `Degrees`.
const PITCH_NAME = /^(?:pitch|\w*Pitch)(?:Degrees|Deg)?$/;
// The name a comparison reads a pitch by, through `as`, `!`, `?.` and `?? fallback` wrappers.
const pitchName = (node) => {
  if (node.type === 'TSAsExpression' || node.type === 'TSNonNullExpression' || node.type === 'ChainExpression') return pitchName(node.expression);
  if (node.type === 'LogicalExpression' && node.operator === '??') return pitchName(node.left);
  if (node.type === 'Identifier') return node.name;
  return node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier' ? node.property.name : '';
};
const noRawPitchCompare = {
  meta: { type: 'problem', schema: [], messages: { raw: 'Use pitchFacing() from geometry/constants, not a comparison of a pitch with 90.' } },
  create: (context) => ({
    BinaryExpression(node) {
      if (!['<', '<=', '>', '>=', '==', '===', '!=', '!=='].includes(node.operator)) return;
      const [a, b] = [node.left, node.right];
      const is90 = (n) => n.type === 'Literal' && n.value === 90;
      if ((is90(b) && PITCH_NAME.test(pitchName(a))) || (is90(a) && PITCH_NAME.test(pitchName(b)))) context.report({ node, messageId: 'raw' });
    },
  }),
};

// The UI conventions §8: one control for each kind of answer. A choice from a list is StandardDropdown; a raw <select>
// belongs only in a canvas toolbar, where an eslint-disable comment says so. With `yesNo` (the element editor and its
// forms, and the overheating fields), a Yes/No answer is YesNoControl or CompactSegmentedControl: never a checkbox, radio buttons or a
// "Yes"/"No" option of its own. A Mixed multi-select row keeps its dropdown with YES_NO_OPTIONS, and a multi-select
// list (the days a period covers) keeps its checkboxes under an eslint-disable comment that names it.
// With `copy` (the same forms), the UI conventions §1, §6 and §7: an option label or placeholder shows a value, `—`,
// Choose or Not stated, never its source or "(default)", "Select…", "From …", "Default …" or an ellipsis (the source
// is the label row's tag); a helper or source note is one line of at most 45 characters (its explanation goes in the
// field's tooltip).
// Exported so a host lints its code by the same rule.
const YES_NO_LABEL = /^(Yes|No)(\s·|$)/;
const BLANK_CHOICE_COPY = /\(default\)|^(select|from|default)\s|\.\.\.|…/i;
const HELPER_MAX_CHARS = 45;
const NOTE_CLASS = /(^|\s)(element-editor-note|field-source-note)(\s|$)/;
// The strings an expression can show: literals, a template's fixed text, and both sides of `?:`, `||` and `??`.
const shownStrings = (node) => {
  if (!node) return [];
  if (node.type === 'Literal') return typeof node.value === 'string' ? [node.value] : [];
  if (node.type === 'TemplateLiteral') return [node.quasis.map((quasi) => quasi.value.cooked).join('')];
  if (node.type === 'ConditionalExpression') return [...shownStrings(node.consequent), ...shownStrings(node.alternate)];
  if (node.type === 'LogicalExpression') return [...shownStrings(node.left), ...shownStrings(node.right)];
  if (node.type === 'JSXExpressionContainer') return shownStrings(node.expression);
  if (node.type === 'JSXElement' || node.type === 'JSXFragment') return [shownText(node.children)];
  return [];
};
// The fixed text an element shows: its text and literal children, nested elements included, the longer side of a choice.
const shownText = (children) => children.map((child) => {
  if (child.type === 'JSXText') return child.value;
  if (child.type === 'JSXElement' || child.type === 'JSXFragment') return shownText(child.children);
  return shownStrings(child).reduce((longest, text) => (text.length > longest.length ? text : longest), '');
}).join('').replace(/\s+/g, ' ').trim();
// A list beside visible text hidden from assistive technology (aria-hidden), within two levels and outside a <label>:
// the text names the list for the eye only, so a click on it does not reach the list.
const hidesItsLabelText = (node) => {
  for (let parent = node.parent, depth = 0; parent?.type === 'JSXElement' && depth < 2; parent = parent.parent, depth += 1) {
    if (parent.openingElement.name.name === 'label') return false;
    if (parent.children.some((child) => child.type === 'JSXElement'
      && child.openingElement.attributes.some((attribute) => attribute.type === 'JSXAttribute' && attribute.name.name === 'aria-hidden')
      && shownText(child.children) !== '')) return true;
  }
  return false;
};
export const designSystemControls = {
  meta: {
    type: 'suggestion',
    schema: [{ type: 'object', properties: { yesNo: { type: 'boolean' }, copy: { type: 'boolean' } }, additionalProperties: false }],
    messages: {
      select: 'Use StandardDropdown (UI conventions §8): a raw <select> belongs only in a canvas toolbar.',
      yesNo: 'A Yes/No answer is YesNoControl (UI conventions §8): not a checkbox, a switch or Yes/No options of its own.',
      radio: 'Radio buttons: use CompactSegmentedControl or StandardDropdown (UI conventions §8).',
      blankChoice: 'An option or placeholder shows the value alone, or —, Choose or Not stated (UI conventions §7); the source is the label row\'s tag (§1).',
      hiddenLabel: 'Name a list by its visible text: pass it as StandardDropdown `label` (`inlineLabel` to sit beside the list), UI conventions §8. Hidden text and an aria-label leave a click on the text dead.',
      helper: `A helper or source note is one line of at most ${HELPER_MAX_CHARS} characters (UI conventions §6): put the explanation in the field's tooltip.`,
      limit: "StandardInput renders a text field, so min, max and step do nothing: a field's limits come from the target's schema (validateElement, targetFieldRange), and a method's own range from the field's refuse rule.",
    },
  },
  create: (context) => {
    const yesNo = context.options[0]?.yesNo === true;
    const copy = context.options[0]?.copy === true;
    const checkChoice = (node, value) => {
      if (copy && shownStrings(value).some((text) => BLANK_CHOICE_COPY.test(text))) context.report({ node, messageId: 'blankChoice' });
    };
    return {
      JSXAttribute(node) {
        if (node.name.name === 'placeholder') checkChoice(node, node.value);
        if (copy && node.name.name === 'helperText' && shownStrings(node.value).some((text) => text.length > HELPER_MAX_CHARS)) {
          context.report({ node, messageId: 'helper' });
        }
      },
      JSXElement(node) {
        const opening = node.openingElement;
        if (opening.name.type === 'JSXIdentifier' && opening.name.name === 'StandardDropdown' && hidesItsLabelText(node)) {
          context.report({ node: opening, messageId: 'hiddenLabel' });
        }
        if (!copy) return;
        const className = opening.attributes.find((attribute) => attribute.type === 'JSXAttribute' && attribute.name.name === 'className')?.value;
        const isNote = (opening.name.type === 'JSXIdentifier' && opening.name.name === 'SourceNote')
          || shownStrings(className).some((name) => NOTE_CLASS.test(name));
        if (isNote && shownText(node.children).length > HELPER_MAX_CHARS) context.report({ node: opening, messageId: 'helper' });
      },
      JSXOpeningElement(node) {
        if (node.name.type !== 'JSXIdentifier') return;
        if (node.name.name === 'select') context.report({ node, messageId: 'select' });
        // A second copy of the schema's limits that nothing reads (UI conventions §5); a date field keeps its own.
        if (node.name.name === 'StandardInput') {
          const attribute = (name) => node.attributes.find((a) => a.type === 'JSXAttribute' && a.name.name === name);
          const type = attribute('type')?.value;
          const kind = type?.type === 'Literal' ? type.value : type?.expression?.value;
          if (!/^(date|time|datetime-local|month|week)$/.test(kind ?? '')) {
            for (const name of ['min', 'max', 'step']) if (attribute(name)) context.report({ node: attribute(name), messageId: 'limit' });
          }
        }
        if (!yesNo) return;
        if (node.name.name === 'CompactSwitch') context.report({ node, messageId: 'yesNo' });
        if (node.name.name !== 'input') return;
        const type = node.attributes.find((attribute) => attribute.type === 'JSXAttribute' && attribute.name.name === 'type')?.value;
        const kind = type?.type === 'Literal' ? type.value : type?.expression?.value;
        if (kind === 'checkbox') context.report({ node, messageId: 'yesNo' });
        if (kind === 'radio') context.report({ node, messageId: 'radio' });
      },
      Property(node) {
        const key = node.computed ? undefined : (node.key.name ?? node.key.value);
        // A `label` is an option's when its object has a `value` too; a menu action's ("Share…") opens a dialog and keeps its ellipsis.
        const isOption = node.parent?.type === 'ObjectExpression'
          && node.parent.properties.some((property) => property.type === 'Property' && !property.computed && (property.key.name ?? property.key.value) === 'value');
        if ((key === 'label' && isOption) || key === 'placeholder') checkChoice(node, node.value);
        if (!yesNo || key !== 'label') return;
        if (node.value.type === 'Literal' && typeof node.value.value === 'string' && YES_NO_LABEL.test(node.value.value)) {
          context.report({ node, messageId: 'yesNo' });
        }
      },
    };
  },
};

// An error's own text ("The request is not allowed by the user agent…", a JS TypeError, a server or
// worker message) is not written for an assessor. A user sees a plain reason: `shownErrorText` /
// `shownFailureText` (a `plainMessageError`'s own sentence, else a fixed one), presetFailureReason, or
// a sentence of your own; the error goes to the console. Code that reads an error's text for a
// classifier, a log or telemetry reads it through errorMessageFromUnknown (lib/jsonTypes.ts).
// Exported so a host lints its code by the same rules.
//
// What it flags (ESLint selectors work on the syntax tree, so an "error" is a name, not a binding):
// - `x instanceof Error ? x.message : …`, and `(x as Error).message` or `(x as any).message` anywhere;
// - inside a failure's own code (a `catch` clause, a `.catch(…)` or `.then(…, onRejected)` callback, an
//   `onerror` / `onmessageerror` handler, an `onError` callback, or an 'error' / 'unhandledrejection' listener):
//   `x.message` and `x.toString()` for a name that reads as an error (e, err, error, ex, exc, cause, caught,
//   reason, or one ending in Error/Err), and `String(x)`, `${x}` and `'…' + x` for the same names less `cause`
//   and `reason`, which name a plain string as often as an error there;
// - errorMessageFromUnknown(…) passed to alert/confirm, a React setter (`setX(…)`, `setState`) or JSX.
// Not flagged: an argument of console.* or of `new …Error(…)` (an unmarked error's message is never
// shown); an error's text under another name (`const text = e.message` is flagged, `text` later is
// not); errorMessageFromUnknown returned or stored any other way; a relayed string field (a worker's or
// a server's `error`): a reply carries a reason code, and `plain: true` only where the sender wrote the
// words, and the host words the code (the relay rule).
const ERROR_NAME = '/^(e|err|error|ex|exc|cause|caught|reason)$|(Error|Err)$/'
const ERROR_VALUE_NAME = '/^(e|err|error|ex|exc|caught)$|(Error|Err)$/'
const IN_FAILURE = [
  'CatchClause > BlockStatement',
  "CallExpression[callee.property.name='catch'] > :function",
  "CallExpression[callee.property.name='then'][arguments.length=2] > :function:last-child",
  'AssignmentExpression[left.property.name=/^on(error|messageerror)$/] > :function',
  "Property[key.name='onError'] > :function",
  "JSXAttribute[name.name='onError'] :function",
  "CallExpression[callee.property.name='addEventListener'][arguments.0.value=/^(error|unhandledrejection)$/] > :function",
]
const ERROR_TEXT = [
  `MemberExpression[property.name='message'][object.name=${ERROR_NAME}]`,
  `CallExpression[callee.property.name='toString'][callee.object.name=${ERROR_NAME}]`,
  `CallExpression[callee.name='String'][arguments.0.name=${ERROR_VALUE_NAME}]`,
  `TemplateLiteral > Identifier[name=${ERROR_VALUE_NAME}]`,
  `BinaryExpression[operator='+'] > Identifier[name=${ERROR_VALUE_NAME}]`,
]
const NOT_SHOWN = ":not(CallExpression[callee.object.name='console'] *):not(NewExpression[callee.name=/Error$/] *)"
export const RAW_ERROR_TEXT_SELECTORS = [
  `ConditionalExpression[test.operator='instanceof'][test.right.name='Error'] > MemberExpression.consequent[property.name='message']${NOT_SHOWN}`,
  `MemberExpression[property.name='message'][object.type='TSAsExpression']:matches([object.typeAnnotation.typeName.name=/Error$/], [object.typeAnnotation.type='TSAnyKeyword'])${NOT_SHOWN}`,
  ...IN_FAILURE.flatMap((scope) => ERROR_TEXT.map((text) => `${scope} ${text}${NOT_SHOWN}`)),
  `CallExpression[callee.name=/^(alert|confirm|set[A-Z]\\w*)$/] CallExpression[callee.name='errorMessageFromUnknown']`,
  "JSXExpressionContainer CallExpression[callee.name='errorMessageFromUnknown']",
]

export default tseslint.config(
  {
    files: ['**/*.{ts,tsx}'],
    ignores: ['**/__tests__/**', '**/*.test.{ts,tsx}'],
    plugins: { vulcan: { rules: { 'no-raw-pitch-compare': noRawPitchCompare, 'design-system-controls': designSystemControls } } },
    rules: { 'vulcan/no-raw-pitch-compare': 'error' },
  },
  {
    files: ['packages/geometry-editor/src/components/**/*.tsx'],
    ignores: ['**/__tests__/**', '**/*.test.tsx', 'packages/geometry-editor/src/components/StandardDropdown.tsx'],
    rules: { 'vulcan/design-system-controls': ['error', { copy: true }] },
  },
  {
    files: ['packages/geometry-editor/src/components/elementForms/**/*.tsx', 'packages/geometry-editor/src/components/ElementCreator.tsx',
      'packages/geometry-editor/src/components/WindowTreatmentFields.tsx'],
    ignores: ['**/__tests__/**', '**/*.test.tsx'],
    rules: { 'vulcan/design-system-controls': ['error', { yesNo: true, copy: true }] },
  },
  {
    files: ['packages/geometry-editor/src/components/GlobalSettingsModal.tsx'],
    rules: { 'vulcan/design-system-controls': ['error', { yesNo: true, copy: true }] },
  },
  // .vite-cache (Vite dependency pre-bundles, carrying inline eslint directives against
  // unloaded plugins) and apps/*/src/generated (wasm-pack output, including a .d.ts the
  // TS glob matches) are gitignored build products. Linting them makes the quality gate's
  // result depend on whether the dev server or WASM build has run on that machine.
  { ignores: ['**/dist', '**/coverage', '**/node_modules', '**/.vite-cache', 'apps/*/src/generated', 'crates', 'data', 'third_party'] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': [
        'warn',
        { allowConstantExport: true },
      ],
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': 'warn',
      'react-hooks/rules-of-hooks': 'warn',
      'no-case-declarations': 'warn',
      'prefer-const': 'warn',
      '@typescript-eslint/no-require-imports': 'warn',
      'react-hooks/exhaustive-deps': 'warn',
      'no-restricted-syntax': [
        'error',
        ...RAW_ERROR_TEXT_SELECTORS.map((selector) => ({
          selector,
          message: "Do not show an error's own text: give a plain reason (shownErrorText, presetFailureReason, or your own sentence) and log the error.",
        })),
      ],
    },
  },
  {
    // The CSV and model readers. parseFloat reads "2.7m" as 2.7 and drops the rest of the cell unnoticed.
    // Rules of their own, so the no-restricted-syntax ratchet above still applies to these files.
    files: ['packages/geometry-editor/src/geometry/io/**/*.{ts,tsx}', 'packages/geometry-editor/src/stores/geometryStore/slices/ioSlice.ts'],
    rules: {
      'no-restricted-globals': ['error', { name: 'parseFloat', message: 'Read a number cell with metadataNumber or num(), which refuse unreadable text.' }],
      'no-restricted-properties': ['error', ...['Number', 'globalThis', 'window'].map((object) => (
        { object, property: 'parseFloat', message: 'Read a number cell with metadataNumber or num(), which refuse unreadable text.' }))],
    },
  },

  // Tests and dev tooling show nothing to a user.
  { files: ['**/*.test.{ts,tsx}', '**/__tests__/**', 'scripts/**'], rules: { 'no-restricted-syntax': 'off' } },
)
