// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The message scans the copy tests share: the editor's (`fieldMessageCopy.test.ts`) and the host's.

/** A string literal; a template's placeholder may hold a template of its own (`a${b ? ` c` : ''}`). */
export const LITERAL = /'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\$]|\\.|\$(?!\{)|\$\{(?:[^{}`]|`(?:[^`\\]|\\.)*`|\{[^{}]*\})*\})*`/g;
/** The code without its comments. */
export const withoutComments = (code: string): string => code.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
/**
 * The literals of the call whose "(" is at `open`, outside its inner calls: a literal passed to another function
 * (`positiveMessage('Frame area fraction', v)`) is that function's.
 */
export const callLiterals = (code: string, open: number): string[] => {
  const literal = new RegExp(LITERAL.source, 'y');
  const found: string[] = [];
  let depth = 0;
  for (let at = open; at < code.length; at += 1) {
    literal.lastIndex = at;
    const quoted = literal.exec(code);
    if (quoted) {
      if (depth === 1) found.push(quoted[0]);
      at += quoted[0].length - 1;
    } else if (code[at] === '(') depth += 1;
    else if (code[at] === ')' && (depth -= 1) === 0) break;
  }
  return found;
};
/**
 * A fix sentence that names a fix button ("Refit the roof.", "Place the bay again.", "Choose Place again"): the issue
 * carries that fix (`IssueFix`), so every surface that shows the message shows the button beside it (`issueAction`).
 * Read on each issue message (`issueMessages`, and the issue texts of `drawnRoofFaults`, `say`): its statement names
 * the fix (`fix: 'refit'`, `refit: true`, a host problem's `placeAgain: true`).
 */
// A sentence starts the literal, follows a full stop or colon, or starts a literal inside a placeholder (`${a ? 'Refit…`).
const NAMED_FIXES: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/(?:^|[.:] |['"`])Refit\b|\bChoose Refit\b/, /'refit'|\brefit: true\b/],
  [/(?:^|[.:] |['"`])Place\b[^.]*\bagain\b|\bChoose Place again\b/, /'place_again'|\bplaceAgain: true\b/],
];
const NAMED_FIX_CALL = new RegExp(String.raw`\b(?:geo|geoIssue|schemaIssue|fhsIssue|fhs|issue|warn|say)\(|\bmessage\s*[:=]\s*(?=${LITERAL.source})`, 'g');
/** Each issue message whose fix sentence names a fix button its statement does not carry. */
export const namedFixFindings = (code: string): string[] => {
  const text = withoutComments(code);
  return [...text.matchAll(NAMED_FIX_CALL)].flatMap(({ 0: call, index }) => {
    const start = Math.max(text.lastIndexOf(';\n', index), text.lastIndexOf('{\n', index), text.lastIndexOf('}\n', index)) + 1;
    const end = text.indexOf(';\n', index);
    const statement = text.slice(start, end < 0 ? text.length : end);
    const messages = call.endsWith('(') ? callLiterals(text, index + call.length - 1) : [new RegExp(LITERAL.source, 'y').exec(text.slice(index + call.length))![0]];
    return messages.filter((literal) => NAMED_FIXES.some(([names, carries]) => names.test(literal.slice(1, -1)) && !carries.test(statement)));
  });
};
