// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import limitations from '../../../../../../crates/vulcan-model-transform/src/message_limitations.json';
import { isFixSentence } from '../../../lib/fixSentence';
import { titleCase, titleCaseTexts } from '../../../lib/labelCase';
import { callLiterals, LITERAL, namedFixFindings, withoutComments } from './messageScan';

/**
 * A field message says what to do in plain words (UI_Conventions §5 and §7): a blank field asks for a value ("Enter a
 * width.", "Choose the duct type."), and a number out of range gives the range (`numberProblem`, `positiveMessage`).
 * So no message of the element and zone checks, or of the live field check, says "is required", nor "cannot be 0",
 * which a blank field would show too.
 */
const CHECKS = ['../validateElement.ts', '../validateZone.ts'];
const FILES = [...CHECKS, '../../../components/ElementCreator.tsx'];

const SRC = resolve(__dirname, '../../..');
/** Every non-test .ts and .tsx file under `src/<dir>`, as a path from `src/`. */
const sourceFiles = (dir: string): string[] =>
  readdirSync(resolve(SRC, dir), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$|\.d\.ts$|(^|\/)__tests__\//.test(file))
    .map((file) => relative(SRC, join(SRC, dir, file)));
/** Files whose literals tell the user a canvas gesture, not what to change: "Click" there is the gesture itself. */
const NOT_MESSAGES: Readonly<Record<string, string>> = {
  'lib/drawModeTooltipPill.ts': 'the draw tool hints say where to click on the canvas',
  'lib/hemieBundles.ts': 'its tips say where the next click of the Bay window and Conservatory tools goes',
  'lib/roofPart.ts': 'its tip says where the next click of the Roof tool goes',
};
/** The literals that build messages: the checks and every library file but the gesture hints. */
const MESSAGE_OWNERS = [...sourceFiles('geometry/validation'), ...sourceFiles('lib').filter((file) => !(file in NOT_MESSAGES))];
/** A sentence (a code literal such as `'button'` or a selector has no space) that names a click or a button. */
const namesUiAction = (literal: string): boolean => / /.test(literal) && /click|select this|button/i.test(literal);

/** The file's string literals, without its comments. */
const literals = (code: string): string[] => [...withoutComments(code).matchAll(LITERAL)].map(([literal]) => literal);

describe('field message copy', () => {
  it.each(FILES)('%s asks for a blank value and gives the range of a wrong one, never "is required" or "cannot be 0"', (file) => {
    const found = literals(readFileSync(resolve(__dirname, file), 'utf8')).filter((literal) => /is required|cannot be 0|should not be 0/i.test(literal));
    expect(found).toEqual([]);
  });

  // A message says what to enter or change; where a button fixes it, every surface shows the button beside it (`issueAction`).
  it.each(MESSAGE_OWNERS)('%s names no UI action ("click", "Select this", "button")', (file) => {
    const found = literals(readFileSync(resolve(SRC, file), 'utf8')).filter(namesUiAction);
    expect(found).toEqual([]);
  });

  // A gesture hint says where on the canvas to click ("Click a wall"); a message in the same file names a button's
  // action by its label as the verb ("Refit Roof 1.", as the converter's run message says), never "click Refit".
  it.each(Object.keys(NOT_MESSAGES))('%s says "click" only for a place on the canvas, never for a button', (file) => {
    const found = literals(readFileSync(resolve(SRC, file), 'utf8')).filter((literal) => /\b[Cc]lick (?:on )?[A-Z]/.test(literal));
    expect(found).toEqual([]);
  });

  it('scans every message owner, and each exclusion is still a file', () => {
    expect(MESSAGE_OWNERS).toEqual(expect.arrayContaining(['geometry/validation/validateElement.ts', 'lib/defaultsFiles.ts']));
    expect(Object.keys(NOT_MESSAGES).filter((file) => !sourceFiles('lib').includes(file))).toEqual([]);
  });

  it('reads the literals of the code, not its comments', () => {
    expect(literals("// 'Width cannot be 0'\nconst a = 'Enter a width.';")).toEqual(["'Enter a width.'"]);
  });
});

/** A message's sentences, cut where `shortFix` cuts them. */
const sentencesOf = (text: string): string[] => text.trim().split(/(?<=[.!?])\s+(?=[A-Z'"$])/);

/**
 * The first fix sentence of a message that says a bare "it" or "them" (as the converter's `fix::fix_sentence_problem`): the
 * Elements panel shows a fix beside the element's name, so a sentence that starts with a fix verb names what to change.
 */
const fixSentenceProblem = (text: string): string | null =>
  sentencesOf(text).find((sentence) => isFixSentence(sentence) && /\b(it|them)\b/i.test(sentence.replace(/\$\{[^}]*\}/g, ''))) ?? null;

/**
 * Whether a message (three or more words from a capital, a quote or a placeholder) lacks a fix: no sentence starts with a
 * fix verb, and none is a placeholder alone (`${fix}`), which the code fills with one. The Elements panel shows the fix as
 * the row's (`shortFix`), as the converter's `fix::has_fix` holds its errors. A literal outside an issue is a message only
 * when it ends a sentence; one passed to an issue is a message whole.
 */
const lacksFix = (text: string, whole = false): boolean => text.trim().split(/\s+/).length >= 3 && /^[A-Z'"$]/.test(text)
  && (whole || /\.$/.test(text.trim()))
  && !sentencesOf(text).some((sentence) => isFixSentence(sentence) || !/[A-Za-z]/.test(sentence.replace(/\$\{[^}]*\}/g, '')));

/** The calls that make an issue from their message (`geo`, `warn` and their kin), and a known limitation's message. */
const ISSUE_CALL = /\b(geo|geoIssue|schemaIssue|fhsIssue|fhs|issue|warn|limitation)\(/g;
const MESSAGE_VALUE = new RegExp(String.raw`\bmessage\s*[:=]\s*(${LITERAL.source})`, 'g');

/**
 * The literals that are whole messages: each literal in the arguments of an issue call, and each `message` value. A
 * message of a known limitation (`limitation(code, message)`, `message_limitations.json`, as the converter's rule) has no
 * fix of ours, so it is listed apart with its code.
 */
const issueMessages = (code: string): { messages: string[]; limited: [string, string][] } => {
  const text = withoutComments(code);
  const messages: string[] = [];
  const limited: [string, string][] = [];
  for (const call of text.matchAll(ISSUE_CALL)) {
    const found = callLiterals(text, call.index + call[0].length - 1);
    if (call[1] === 'limitation') limited.push(...found.slice(1).map((literal): [string, string] => [found[0]!.slice(1, -1), literal]));
    else messages.push(...found);
  }
  messages.push(...[...text.matchAll(MESSAGE_VALUE)].map((match) => match[1]!));
  return { messages, limited };
};

describe('fix sentences', () => {
  // The element and zone checks: the Elements panel shows a message's fix beside the element's name.
  it.each(sourceFiles('geometry/validation'))('%s names the object of each fix sentence, and every message has one', (file) => {
    const code = readFileSync(resolve(SRC, file), 'utf8');
    const { messages, limited } = issueMessages(code);
    const excused = new Set(limited.filter(([limit]) => limit in limitations).map(([, literal]) => literal));
    const whole = new Set(messages);
    const found = [...new Set([...literals(code), ...messages])].flatMap((literal) => {
      const text = literal.slice(1, -1);
      const problem = fixSentenceProblem(text);
      if (problem) return [`"${problem}" in: ${literal}`];
      return !excused.has(literal) && lacksFix(text, whole.has(literal)) ? [`no fix sentence in: ${literal}`] : [];
    });
    expect([...found, ...limited.filter(([limit]) => !(limit in limitations)).map(([limit]) => `no limitation ${limit}`)]).toEqual([]);
  });

  it('reads the messages of issue calls whole, and a limitation apart', () => {
    const { messages, limited } = issueMessages("issues.push(geo(ok ? 'Enter the width' : 'Width differs (2 m)', 'width'));\n"
      + "const message = `MVHR needs ${x}`;\nwarn(limitation('E_X', 'HEM has no lighter class'), 'f');");
    expect(messages).toEqual(["'Enter the width'", "'Width differs (2 m)'", "'width'", "'f'", '`MVHR needs ${x}`']);
    expect(limited).toEqual([['E_X', "'HEM has no lighter class'"]]);
    expect(lacksFix('Width differs (2 m)', true)).toBe(true);
    expect(lacksFix('Width differs (2 m)')).toBe(false);
  });

  it('reads each fix sentence', () => {
    expect(fixSentenceProblem('The wall has no width. Enter the width.')).toBeNull();
    expect(fixSentenceProblem('The wall has no width. Enter it.')).toBe('Enter it.');
    expect(fixSentenceProblem('Remove them. The wall has no width.')).toBe('Remove them.');
    expect(fixSentenceProblem('The wall has no width. HEM needs it.')).toBeNull();
    expect(fixSentenceProblem('The wall has no width.')).toBeNull();
    expect(fixSentenceProblem('Choose the wall it sits in.')).toBe('Choose the wall it sits in.');
    expect(fixSentenceProblem('The wall has no width. ${fix}.')).toBeNull();
  });

  it('finds a message with no fix sentence', () => {
    expect(lacksFix('The wall has no width. Enter the width.')).toBe(false);
    expect(lacksFix("Wall '${name}': choose its type.")).toBe(true);
    expect(lacksFix('The wall has no width. There is no default.')).toBe(true);
    expect(lacksFix('The wall has no width. ${fix}')).toBe(false);
    expect(lacksFix('m² total')).toBe(false);
  });
});

describe('fix buttons', () => {
  it.each([...sourceFiles('geometry/validation'), ...sourceFiles('lib')])('%s: each issue that names a fix button carries its fix', (file) => {
    expect(namedFixFindings(readFileSync(resolve(SRC, file), 'utf8'))).toEqual([]);
  });

  // A fix returns why it changed nothing (`IssueRefusal`): only a click (`clickIssueAction`) and a bulk run say it, so no
  // other code runs one. A text scan cannot type `x.run`, so a file is read as running a fix when it holds an issue's
  // `.action` run (`.action?.run`, `.action.run`), takes `run` out of one (`{ run } = x.action`, `{ run } = action`), or names IssueAction and
  // calls any `.run` or takes it out of an object. UndoToast, PageDialogs and DeleteConfirmModal run another type, and name none of these. It reads this package only; web runs no IssueAction.
  const RUNS_FIXES = ['lib/elementIssueActions.ts', 'components/BulkFieldIssues.tsx'];
  const runsAFix = (code: string) => {
    const text = withoutComments(code);
    return /\.action[?!]?\.run\b|\{[^{}]*\brun\b[^{}]*\}\s*=[^=>;][^;\n]*\baction\b/.test(text)
      || (/elementIssueActions'|\bIssueAction\b/.test(text) && /\.run\b|\{[^{}]*\brun\b[^{}]*\}\s*=[^=>]/.test(text));
  };
  const others = [...sourceFiles('components'), ...sourceFiles('lib')].filter((file) => !RUNS_FIXES.includes(file));
  it.each(others)('%s runs a fix button only through clickIssueAction', (file) => {
    expect(runsAFix(readFileSync(resolve(SRC, file), 'utf8'))).toBe(false);
  });

  it('reads each shape of a run of a fix', () => {
    for (const code of ['issue.action?.run();', 'const f = row.action.run;', 'const { run } = issue.action!;', 'const { action } = issue;\nconst { run } = action!;', 'import { IssueAction } from "x";\nconst { run } = act;', 'import { IssueAction } from "x";\nact.run();'])
      expect(runsAFix(code)).toBe(true);
    for (const code of ['onClick={() => action.run()}', 'const go = ({ run }) => run(1);', 'x.run; // issue.action.run()', 'const { run } = place;'])
      expect(runsAFix(code)).toBe(false);
  });

  it('reads the fix an issue message names, and the fix its statement carries', () => {
    expect(namedFixFindings("issues.push(geo('The roof extends past the walls. Refit the roof.', 'coordinates'));\n")).toEqual(["'The roof extends past the walls. Refit the roof.'"]);
    expect(namedFixFindings("issues.push({ ...geo('The roof extends past the walls. Refit the roof.'), fix: 'refit' });\n")).toEqual([]);
    expect(namedFixFindings("return { message: `'${name}' does not fit. Refit the roof.`, refit: true };\n")).toEqual([]);
    expect(namedFixFindings("say(anchor, `'${name}' does not close. Refit the roof.`);\n")).toHaveLength(1);
    expect(namedFixFindings("issues.push(geo(`The ${label} moved. Choose Place again to move the ${label}.`));\n")).toHaveLength(1);
    expect(namedFixFindings("issues.push(geo(`The ${label} moved. Place the ${label} again.`, 'x'));\nissues.push({ ...geo('y'), fix: 'place_again' });\n")).toHaveLength(1);
    // Two steps, the button one of them: not a fix sentence that names it.
    expect(namedFixFindings("issues.push(geo('The walls do not meet. Snap the wall ends, then refit the roof.'));\n")).toEqual([]);
  });
});

describe('label case', () => {
  // The rule lives in `lib/labelCase.ts`; `labelCaseApp.test.ts` of the host app applies it there.
  const PACKAGES = resolve(SRC, '../../..');
  const tsxFiles = readdirSync(PACKAGES, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\/src\/.*\.tsx$/.test(file) && !/\.test\.tsx$|(^|\/)__tests__\/|node_modules/.test(file));
  it('scans the components of every community package', () => {
    expect(tsxFiles).toEqual(expect.arrayContaining(['packages/geometry-editor/src/components/ElementCreator.tsx']));
  });
  it.each([...tsxFiles, 'packages/geometry-editor/src/lib/globalSettingsFormRows.ts'])('%s writes no label in title case', (file) => {
    expect(titleCaseTexts(readFileSync(resolve(PACKAGES, file), 'utf8'))).toEqual([]);
  });

  it('reads "Number of Bedrooms" as title case and a proper name as a name', () => {
    const titled = ['Number of Bedrooms', 'Air Pressure Shower?', 'Part O Active Cooling Required', 'PV Pitch', 'U-value Of Wall', 'Wall U-Value'];
    expect([...titled, 'Open Global Settings', 'Number of bedrooms', 'Part G compliance', 'PV pitch', 'Pulse (4 Pa)', 'From and To must differ.'].filter((text) => titleCase(text)))
      .toEqual(titled);
  });
});
