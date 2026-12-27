// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The one owner of the label-case rule (UI_Conventions §7): labels are in sentence case. Two tests apply it:
 * one over the community packages and one over the host app (`fieldMessageCopy.test.ts`, `labelCaseApp.test.ts`).
 * The host app adds the names of its own features through `extraNames`.
 *
 * A proper name keeps its capitals, but only where a lower-case word, a mark or the end follows it: "Part O Active
 * Cooling Required" is still title case. Each entry is a name the UI shows as written:
 * - "Global Settings", "Advanced Fields", "Vulcan Workspace", "SAP Calculator", "Space Labeller", "Add from library…"
 *   (a menu quoted in a sentence): panel, tool and product names.
 * - "Part [A-Z]", "Table ...": regulation part and table names.
 * - "SAP", "HEM", "Vulcan", "ECaaS", "Python": product and tool names.
 * - "Results", "Help", "Geometry", "Fabric", "Files menu", "Trash", "Elements panel": names of a section, tab, menu or
 *   panel ("Fabric tab", UI_Conventions §7).
 * - "Wet Emitters", "Ground Elements", "Ventilation Systems", "Water Pipework": schema section names (`rowDefaults`).
 * Key names ("Shift, Ctrl or Cmd") are no names: a list of them is no title case (`KEY_LIST`).
 */
const PROPER_NAMES = [
  'Global Settings', 'Advanced Fields', 'Vulcan Workspace', 'SAP Calculator', 'Space Labeller', 'Add from library…',
  'Part [A-Z]', 'Table [A-Z0-9]\\S*', 'SAP', 'HEM', 'Vulcan', 'ECaaS', 'Python',
  'Results', 'Help', 'Geometry', 'Fabric', 'Files menu', 'Trash', 'Elements panel',
  'Wet Emitters', 'Ground Elements', 'Ventilation Systems', 'Water Pipework',
];
/** "Shift, Ctrl or Cmd": the keys of a shortcut. */
const KEY_LIST = /^(?:(?:Shift|Ctrl|Cmd|Alt)(?:, | or |$))+$/;
/** A name is kept only where a lower-case word, a mark or the end follows it. */
const properNames = (extraNames: readonly string[]) => new RegExp(`\\b(${[...PROPER_NAMES, ...extraNames].join('|')})(?= [a-z]|[^\\w ]|$)`, 'g');

// A leading "+ " marks an add button ("+ Add chart"); the label follows it.
const titleCasePart = (part: string, proper: RegExp) => {
  const text = part.replace(/^\+ /, '');
  return !KEY_LIST.test(text) && !/[^.]\.$/.test(text) && /^[A-Z]/.test(text)
    && text.replace(proper, 'x').replace(/\([^)]*\)/g, '').split(' ').slice(1).some((word) => /^[A-Z][a-z]|^U-Value/.test(word));
};

/**
 * A label (each sentence of it starts with a capital, an acronym such as "PV" or a hyphenated word such as "U-value" included) with
 * a capitalised word after the first ("Number of Bedrooms", "PV Pitch"), proper names aside (`extraNames`: more names, as regular
 * expression text). A sentence (ending in a full stop, not an ellipsis) may name a column ("From and To must differ."), and a unit in
 * brackets keeps its case ("(50 Pa)"). Items joined by " / ", " + ", " · ", " → ", " › ", " — " or "; " ("Space + Drag",
 * "Start from → Saved junction") are labels of their own.
 */
export const titleCase = (text: string, extraNames: readonly string[] = []): boolean => {
  const proper = properNames(extraNames);
  return text.split(/(?<=[.?!]) | \/ | \+ | · | → | › | — |; /).some((part) => titleCasePart(part, proper));
};

/** The source's string literals, without its comments. */
export const sourceLiterals = (code: string): string[] =>
  [...code.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').matchAll(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g)]
    .map(([literal]) => literal);

/**
 * Text that only looks like a label: a CSS font list, a TS type (`A | B`), a key chord ("Control+Z"), code (`=`, `&&`, `a.b`, `f(`), a template cut
 * short by its own quotes (`${`), and an example value in a placeholder ("e.g. Peak Saver"), which is data, not a label.
 */
const NOT_WORDS = /sans-serif|monospace| \| |\w\+\w|\w\.\w|\w\(|=|&&|\$\{|^e\.g\. /;

/** The words a file shows the user: its string literals and its JSX text, without comments. */
export const labelTexts = (source: string): string[] => {
  const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  // A `${...}` of a template is code, not words.
  return [...sourceLiterals(code).map((literal) => literal.slice(1, -1).replace(/\$\{[^}]*\}/g, 'x')), ...[...code.matchAll(/>([^<>{}]+)(?=[<{])/g)].map(([, text]) => text!.trim().replace(/\s+/g, ' ')).filter(Boolean)];
};

/** The title-case texts of a file. */
export const titleCaseTexts = (source: string, extraNames: readonly string[] = []): string[] =>
  labelTexts(source).filter((text) => !NOT_WORDS.test(text) && titleCase(text, extraNames));
