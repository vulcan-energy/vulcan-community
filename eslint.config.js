// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// ESLint for this repository's TypeScript source.
//
// The config is rooted here deliberately so a standalone checkout always has lint coverage.
// Import-boundary policy is enforced separately from ESLint because it checks dependency
// direction and package resolution rather than a fixed list of path spellings.
//
// eslint-plugin-react-hooks is pinned to an exact 7.1.1 rather than a range. 5.2.0 drops the
// compiler-backed recommended rules, so a floating version would silently change what this
// gate checks rather than what the code does. Pin it, and change it deliberately or not at all.
//
// Lint is pass/fail: scripts/quality-gate.mjs runs ESLint with --max-warnings 0 and fails on
// any finding, and an eslint-disable comment that disables nothing is an error. There is no
// baseline. Never turn a rule off, add a disable comment, reword or rename the flagged code or
// text, or change a test's expected value to pass a new finding: fix what the finding names. A
// disable comment gives its reason. A rule that is off for now comes back on in the PR that fixes its
// findings.

import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'
import jsxA11y from 'eslint-plugin-jsx-a11y'
import SYNONYMS from './crates/vulcan-model-transform/tests/message_rules/synonyms.json' with { type: 'json' }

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

// The UI conventions §7: text an assessor sees has no developer words. The converter's messages have
// their own check (the converter's copy scan) and UI-action words theirs (`fieldMessageCopy.test.ts`); this one reads the editor's and the app's shown text: JSX text and
// expression children, the shown attributes and object keys below, lines pushed to a list of notes, and an element's validation message (`geoIssue`).
// A symbol with short subscripts (ψ_e, h_ve, c_ztu, U_ub) is a method's own notation and may show; a key
// (`u_value`, `min_flow_temp`) may not. A file name may show in a sentence that downloads, opens, saves,
// imports or exports it, and as text in <code>, which is what the user types or finds as it is written.
// Exported so a host lints its code by the same rule.
const DEVELOPER_WORDS = [
  [/\b[A-Za-z]+(?:_[A-Za-z]+){2,}\b|\b[A-Za-z]+_[A-Za-z]{4,}\b/, 'a code key (snake_case)'],
  [/\b[A-Z][a-z]+[A-Z]\w*\.[A-Za-z]/, 'a model path (HeatSourceWet.HeatPump)'],
  [/\b[\w-]+\.(csv|json|md)\b/, 'a file name', /\b(download|open|save|import|export|upload)/i],
  [/\bTBs?\b/, '"TB": write "thermal bridge" or "line"'],
  [/suggester|auto-suggest|\brebind/i, 'a tool word ("suggester", "auto-suggest", "rebind")'],
  [/\b(might|possibly|perhaps|probably|please|be aware)\b|\bmay (be|not|differ|need|have|change)\b/i, 'a hedge ("may be", "might", "please"): state the fact and what the assessor does'],
];
// One name for each thing: the converter's copy scan owns the list (`synonyms.json`, each entry an owner
// decision cited beside it) and reads it the same way: a variant as whole words (a plural too), except
// inside the word to use or a kept phrase ("vent" in "air vent" or "trickle vent").
export const synonymHit = (text) => {
  const words = text.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const at = (phrase) => {
    const p = phrase.toLowerCase().split(' ');
    return words.flatMap((_, i) => p.every((w, k) => words[i + k] === w || (k === p.length - 1 && words[i + k] === `${w}s`)) ? [[i, i + p.length]] : []);
  };
  for (const [variant, { use, keep = [] }] of Object.entries(SYNONYMS)) {
    const kept = [use, ...keep].flatMap(at);
    if (at(variant).some(([a, b]) => !kept.some(([c, d]) => c <= a && b <= d))) return `"${variant}": write "${use}"`;
  }
  return undefined;
};
const SHOWN_ATTRIBUTES = new Set(['title', 'aria-label', 'aria-description', 'placeholder', 'label', 'helperText', 'description',
  'message', 'tooltip', 'alt', 'text', 'reason', 'error', 'hint', 'notice', 'detail']);
const SHOWN_KEYS = new Set(['label', 'title', 'message', 'description', 'note', 'detail', 'hint', 'helperText', 'tooltip',
  'placeholder', 'text', 'reason', 'error', 'name', 'notice']);
const CODE_KEYS = new Set(['reason', 'error', 'name']);
const SHOWN_LISTS = /^(notes|messages|warnings)$/;
const SHOWN_MESSAGE_CALLS = new Set(['geo', 'geoIssue']);
const inCode = (node) => node.parent?.type === 'JSXElement' && node.parent.openingElement.name.name === 'code';
export const plainWords = {
  meta: {
    type: 'suggestion',
    schema: [],
    messages: {
      developer: 'Shown text has {{what}}: say it in the words an assessor uses, with no hedge (UI conventions §7).',
      synonym: 'Shown text calls one thing by two names: {{what}}, the one name the UI uses (UI conventions §7).',
    },
  },
  create: (context) => {
    // A one-token value of a `reason`, `error` or `name` key is a code the host words, not shown text.
    const check = (node, texts, codesAllowed = false) => {
      for (const text of texts) {
        if (codesAllowed && !/\s/.test(text.trim())) continue;
        const hit = DEVELOPER_WORDS.find(([pattern, , allowedIn]) => pattern.test(text) && !allowedIn?.test(text));
        if (hit) { context.report({ node, messageId: 'developer', data: { what: hit[1] } }); return; }
        const synonym = synonymHit(text);
        if (synonym) { context.report({ node, messageId: 'synonym', data: { what: synonym } }); return; }
      }
    };
    return {
      JSXText(node) { if (!inCode(node)) check(node, [node.value]); },
      JSXExpressionContainer(node) {
        if (node.parent?.type !== 'JSXAttribute' && !inCode(node)) check(node, shownStrings(node.expression));
      },
      JSXAttribute(node) { if (SHOWN_ATTRIBUTES.has(node.name.name)) check(node, shownStrings(node.value)); },
      Property(node) {
        const key = node.computed ? undefined : (node.key.name ?? node.key.value);
        if (SHOWN_KEYS.has(key)) check(node, shownStrings(node.value), CODE_KEYS.has(key));
      },
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type === 'MemberExpression' && callee.property.name === 'push' && SHOWN_LISTS.test(callee.object.name ?? '')) {
          for (const argument of node.arguments) check(argument, shownStrings(argument));
        }
        // An element's validation message (`geoIssue`, named `geo` in validateElement.ts): its first argument.
        if (callee.type === 'Identifier' && SHOWN_MESSAGE_CALLS.has(callee.name) && node.arguments[0]) check(node, shownStrings(node.arguments[0]));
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
// - anywhere, `x.message` for an error name read after its own typeof guard (`typeof e.message === 'string' && e.message`,
//   or `… ? e.message : …`).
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
const GUARDED_MESSAGE = `MemberExpression[property.name='message'][object.name=${ERROR_NAME}]`
const NOT_SHOWN = ":not(CallExpression[callee.object.name='console'] *):not(NewExpression[callee.name=/Error$/] *)"
// A stored height or base read as 0 when it is missing (`el.base_height ?? 0`, `typeof el.height === 'number' ? el.height : 0`):
// the element then stands on the ground or has no height, and a rule that reads it acts on a value nobody wrote.
const STORED_HEIGHT = "/^(base_height|_base_height|height)$/";
// The read itself (`el.height`, `(el as T).height`), or a number parsed from it (`readFiniteNumber(el.base_height)`),
// or a reader named for a stored base (`exposedOpaqueCsvBaseHeight(el)`).
const STORED_HEIGHT_READS = [
  `.property.name=${STORED_HEIGHT}`,
  `.expression.property.name=${STORED_HEIGHT}`,
  `.arguments.0.property.name=${STORED_HEIGHT}`,
  `.arguments.0.expression.property.name=${STORED_HEIGHT}`,
  `.callee.name=/BaseHeight$/`,
];
export const STORED_HEIGHT_ZERO_MESSAGE = 'A missing stored height or base is not 0: skip the element, read its storey\'s base (storeyWallFoot), or refuse it (AGENTS "No silent fallbacks").';
export const STORED_HEIGHT_ZERO_SELECTORS = [
  `LogicalExpression[operator=/^(\\?\\?|\\|\\|)$/][right.value=0]:matches(${STORED_HEIGHT_READS.map((read) => `[left${read}]`).join(', ')})`,
  `ConditionalExpression[alternate.value=0]:matches(${STORED_HEIGHT_READS.map((read) => `[consequent${read}]`).join(', ')})`,
];

export const RAW_ERROR_TEXT_SELECTORS = [
  `ConditionalExpression[test.operator='instanceof'][test.right.name='Error'] > MemberExpression.consequent[property.name='message']${NOT_SHOWN}`,
  `MemberExpression[property.name='message'][object.type='TSAsExpression']:matches([object.typeAnnotation.typeName.name=/Error$/], [object.typeAnnotation.type='TSAnyKeyword'])${NOT_SHOWN}`,
  ...IN_FAILURE.flatMap((scope) => ERROR_TEXT.map((text) => `${scope} ${text}${NOT_SHOWN}`)),
  `CallExpression[callee.name=/^(alert|confirm|set[A-Z]\\w*)$/] CallExpression[callee.name='errorMessageFromUnknown']`,
  "JSXExpressionContainer CallExpression[callee.name='errorMessageFromUnknown']",
  // Anywhere: an error's `message` read after its own typeof guard (`typeof e.message === 'string' && e.message`).
  `LogicalExpression[operator='&&']:has(UnaryExpression[operator='typeof'] > ${GUARDED_MESSAGE}) > ${GUARDED_MESSAGE}.right${NOT_SHOWN}`,
  `ConditionalExpression:has(UnaryExpression[operator='typeof'] > ${GUARDED_MESSAGE}) > ${GUARDED_MESSAGE}.consequent${NOT_SHOWN}`,
]

// aria-selected means "chosen" only inside a list, tab list or grid, so it needs that role on its own element:
// jsx-a11y reads a bare <tr> as a row and passes it, even outside a grid. A row or item that only marks the current
// choice uses aria-current.
export const ariaSelectedNeedsRole = {
  meta: { type: 'problem', schema: [], messages: { role: 'aria-selected needs a role that takes it (option, tab, gridcell, or row in a grid); use aria-current to mark the current choice.' } },
  create: (context) => ({
    JSXOpeningElement(node) {
      const names = node.attributes.map((attribute) => attribute.type === 'JSXAttribute' && attribute.name.name)
      if (names.includes('aria-selected') && !names.includes('role')) context.report({ node, messageId: 'role' })
    },
  }),
}

// A control's hover note is the app's hint (`Tooltip tier="hint"`), never `title=`: a native title pop-up reaches no
// keyboard, touch or screen-reader user, and a disabled control's title hides its reason (UI_Conventions §8). A
// control is a button, link, form field or summary, or an element with a control's role, a click or key handler or a
// tabIndex, or a control component (CONTROL_COMPONENTS, or one given a `hint`); an element that holds one is checked too. A native <option> cannot hold a hint, so it is not checked. A component that passes `title` on to its
// element names the prop `hint` instead (StandardInput, StandardDropdown), so the compiler refuses a `title`.
const CONTROL_TAGS = new Set(['button', 'a', 'input', 'select', 'textarea', 'summary'])
const CONTROL_ROLES = new Set(['button', 'link', 'checkbox', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
  'option', 'radio', 'slider', 'spinbutton', 'combobox', 'treeitem'])
const CONTROL_PROPS = new Set(['onClick', 'onKeyDown', 'onKeyUp', 'onMouseDown', 'onDoubleClick', 'tabIndex'])
export const noTitleOnControl = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      title: 'A control\'s note is a hint, not title=: wrap it in <Tooltip tier="hint"> (its aria-label, or text=). A disabled reason goes on an aria-disabled control (UI_Conventions §8).',
    },
  },
  create: (context) => {
    return {
      JSXOpeningElement(node) {
        if (!isIntrinsic(node)) return
        const title = jsxAttributes(node).find((attribute) => attribute.name.name === 'title')
        if (title && (isControl(node) || holdsControl(node.parent))) context.report({ node: title, messageId: 'title' })
      },
    }
  },
}

const isIntrinsic = (opening) => opening.name.type === 'JSXIdentifier' && /^[a-z]/.test(opening.name.name)
const jsxAttributes = (opening) => opening.attributes.filter((attribute) => attribute.type === 'JSXAttribute')
// Components that render a control that takes focus; any component given a `hint` is one too.
const CONTROL_COMPONENTS = new Set(['StandardInput', 'StandardDropdown', 'SpaceRowToggle', 'GhostSelect', 'ResetFieldButton',
  'CompactSwitch', 'DraftSafeNumberInput', 'ActionButton'])
const isControl = (opening) => {
  const attributes = jsxAttributes(opening)
  if (!isIntrinsic(opening)) {
    return (opening.name.type === 'JSXIdentifier' && CONTROL_COMPONENTS.has(opening.name.name))
      || attributes.some((attribute) => attribute.name.name === 'hint')
  }
  const role = attributes.find((attribute) => attribute.name.name === 'role')?.value
  return CONTROL_TAGS.has(opening.name.name)
    || (role?.type === 'Literal' && CONTROL_ROLES.has(role.value))
    || attributes.some((attribute) => CONTROL_PROPS.has(attribute.name.name))
}
// A browser shows an element's title over every descendant, so a title on a row, label or box that holds a control
// is that control's pop-up too. Searches the JSX children, through {expressions} (conditions, maps).
const holdsControl = (element) => {
  const search = (value) => {
    if (!value || typeof value !== 'object') return false
    if (Array.isArray(value)) return value.some(search)
    if (value.type === 'JSXElement' && isControl(value.openingElement)) return true
    return Object.entries(value).some(([key, child]) => key !== 'parent' && key !== 'loc' && key !== 'range' && search(child))
  }
  return search(element.children)
}

// WCAG 2.2 AA name, role and keyboard checks (1.1.1, 1.3.1, 2.1.1, 4.1.2): every control has a name a screen reader
// reads, every input has a label, and every element that acts on a click is a control a keyboard reaches. A clickable
// element is a <button>, or carries a role, tabIndex and an Enter/Space handler. Exported so a host lints its code by
// the same rules.
/**
 * Polygon clipping has one owner, fitRoof.ts (`robustClipping`, `clipOr`): it retries a cut to the micron and turns a
 * failure into a value its caller names. A raw call threw on turned plans and took the editor down (#1954). Types stay
 * importable. Exceptions, each with its reason: fitRoof.ts, the owner; tests, which spy on the library to force a
 * failure and use it as the oracle a cut is checked against.
 */
const POLYGON_CLIPPING_MESSAGE = 'Cut polygons with robustClipping and clipOr (fitRoof.ts), and name a failure to the user.'
export const POLYGON_CLIPPING_RULE = ['error', {
  paths: [{ name: 'polygon-clipping', allowTypeImports: true, message: POLYGON_CLIPPING_MESSAGE }],
  // Its own build files (dist/polygon-clipping.esm.js). A require() is refused by @typescript-eslint/no-require-imports (recommended).
  patterns: [{ group: ['polygon-clipping/*'], allowTypeImports: true, message: POLYGON_CLIPPING_MESSAGE }],
}]
export const POLYGON_CLIPPING_EXCEPTIONS = ['**/__tests__/**', '**/*.test.{ts,tsx}']

export const JSX_A11Y_PLUGIN = jsxA11y
export const JSX_A11Y_RULES = {
  'jsx-a11y/alt-text': 'error',
  'jsx-a11y/control-has-associated-label': ['error', {
    // Elements whose name comes from their content or from a label element the rule cannot see.
    ignoreElements: ['input', 'select', 'textarea', 'option', 'td', 'th', 'tr', 'li', 'a'],
    ignoreRoles: ['row', 'cell', 'gridcell', 'columnheader', 'rowheader', 'listitem', 'option', 'tabpanel', 'presentation', 'none', 'img'],
    depth: 6,
  }],
  'jsx-a11y/click-events-have-key-events': 'error',
  'jsx-a11y/no-static-element-interactions': 'error',
  'vulcan/aria-selected-needs-role': 'error',
  'vulcan/no-title-on-control': 'error',
  'jsx-a11y/label-has-associated-control': ['error', {
    assert: 'either',
    depth: 4,
    // The design-system controls render a labelable control of their own.
    controlComponents: ['StandardDropdown', 'StandardInput', 'SearchableDescribedSelect', 'DraftSafeNumberInput'],
    labelComponents: ['ContainedClickLabel'],
  }],
}

export default tseslint.config(
  {
    files: ['**/*.{ts,tsx}'],
    ignores: ['**/__tests__/**', '**/*.test.{ts,tsx}'],
    plugins: { vulcan: { rules: { 'no-raw-pitch-compare': noRawPitchCompare, 'design-system-controls': designSystemControls, 'plain-words': plainWords, 'aria-selected-needs-role': ariaSelectedNeedsRole, 'no-title-on-control': noTitleOnControl } } },
    rules: { 'vulcan/no-raw-pitch-compare': 'error' },
  },
  {
    files: ['packages/*/src/**/*.{ts,tsx}'],
    ignores: ['**/__tests__/**', '**/*.test.{ts,tsx}', '**/*.fixture.ts'],
    rules: { 'vulcan/plain-words': 'error' },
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
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // The preset has it at warn.
      'react-hooks/exhaustive-deps': 'error',
      // `const { key: _dropped, ...rest } = obj` is how code omits a key.
      '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }],
      // Off: noise or false positive here (owner-approved 2026-12-05).
      // An informational notice that TanStack hooks cannot be memoized, not a defect.
      'react-hooks/incompatible-library': 'off',
      '@typescript-eslint/no-explicit-any': 'error',
      'no-restricted-syntax': [
        'error',
        ...RAW_ERROR_TEXT_SELECTORS.map((selector) => ({
          selector,
          message: "Do not show an error's own text: give a plain reason (shownErrorText, presetFailureReason, or your own sentence) and log the error.",
        })),
        ...STORED_HEIGHT_ZERO_SELECTORS.map((selector) => ({ selector, message: STORED_HEIGHT_ZERO_MESSAGE })),
      ],
    },
  },
  {
    // A Global Settings list that shows a row's message is a SettingsDropdown keyed by its row, so the row is one
    // settingsFieldKind asks from a list and its blank message says "Choose the …" (UI_Conventions §5).
    // Rules of their own, so the no-restricted-syntax rule above still applies to this file.
    files: ['packages/geometry-editor/src/components/GlobalSettingsModal.tsx'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...RAW_ERROR_TEXT_SELECTORS.map((selector) => ({
          selector,
          message: "Do not show an error's own text: give a plain reason (shownErrorText, presetFailureReason, or your own sentence) and log the error.",
        })),
        ...STORED_HEIGHT_ZERO_SELECTORS.map((selector) => ({ selector, message: STORED_HEIGHT_ZERO_MESSAGE })),
        {
          // SettingsDropdown's own list (`error={issues[row]}`) is the one allowed.
          selector: 'JSXOpeningElement[name.name="StandardDropdown"]:has(JSXAttribute[name.name="error"]):not(:has(JSXAttribute[name.name="error"] MemberExpression[object.name="issues"][property.name="row"]))',
          message: 'A Global Settings list with a row message is a SettingsDropdown keyed by its row (ListSettingRow).',
        },
      ],
    },
  },
  {
    // The CSV and model readers. parseFloat reads "2.7m" as 2.7 and drops the rest of the cell unnoticed.
    // Rules of their own, so the no-restricted-syntax rule above still applies to these files.
    files: ['packages/geometry-editor/src/geometry/io/**/*.{ts,tsx}', 'packages/geometry-editor/src/stores/geometryStore/slices/ioSlice.ts'],
    rules: {
      'no-restricted-globals': ['error', { name: 'parseFloat', message: 'Read a number cell with metadataNumber or num(), which refuse unreadable text.' }],
      'no-restricted-properties': ['error', ...['Number', 'globalThis', 'window'].map((object) => (
        { object, property: 'parseFloat', message: 'Read a number cell with metadataNumber or num(), which refuse unreadable text.' }))],
    },
  },

  {
    files: ['packages/**/*.tsx', 'apps/**/*.tsx'],
    ignores: ['**/__tests__/**', '**/*.test.tsx'],
    plugins: { 'jsx-a11y': jsxA11y },
    rules: JSX_A11Y_RULES,
  },

  // The app says and asks in the page (`showNotice`, `ask` in lib/question.ts), never in a browser dialog.
  { files: ['packages/**/*.{ts,tsx}', 'apps/**/*.{ts,tsx}'], rules: { 'no-alert': 'error' } },

  // One owner of polygon clipping (POLYGON_CLIPPING_RULE).
  {
    files: ['**/*.{ts,tsx}'],
    ignores: ['packages/geometry-editor/src/lib/fitRoof.ts', ...POLYGON_CLIPPING_EXCEPTIONS],
    rules: { '@typescript-eslint/no-restricted-imports': POLYGON_CLIPPING_RULE },
  },

  // Tests and dev tooling show nothing to a user.
  { files: ['**/*.test.{ts,tsx}', '**/__tests__/**', 'scripts/**'], rules: { 'no-restricted-syntax': 'off' } },
)
