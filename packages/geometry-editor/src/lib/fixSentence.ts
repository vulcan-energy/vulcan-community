// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type limitations from '../../../../crates/vulcan-model-transform/src/message_limitations.json';

/**
 * The verbs a fix sentence starts with ("Choose the floor type."). The Elements panel shows a message's fix
 * (`shortFix`), and the copy test holds each fix sentence to the rule (`fieldMessageCopy.test.ts`; the converter's
 * twin is `message_rules/fix.rs`).
 */
export const FIX_VERBS: ReadonlySet<string> = new Set(['Add', 'Align', 'Apply', 'Assign', 'Change', 'Check', 'Choose', 'Clear', 'Combine', 'Connect', 'Convert',
  'Correct', 'Delete', 'Describe', 'Draw', 'End', 'Enter', 'Extend', 'Give', 'Increase', 'Join', 'Keep', 'Label', 'Leave', 'Link', 'Lower', 'Make',
  'Mark', 'Measure', 'Model', 'Move', 'Name', 'Open', 'Pick', 'Place', 'Put', 'Raise', 'Redraw', 'Reduce', 'Refit', 'Refresh', 'Remove', 'Rename',
  'Replace', 'Run', 'Save', 'Select', 'Set', 'Shorten', 'Snap', 'Split', 'Start', 'State', 'Switch', 'Treat', 'Turn', 'Update', 'Use', 'Widen', 'Write']);

/** Whether a sentence is a fix: its first word is a fix verb. */
export const isFixSentence = (sentence: string): boolean => FIX_VERBS.has(sentence.trim().split(/[ ,:]/)[0] ?? '');

/**
 * A message that states a known limitation of the engine or the method (`message_limitations.json`, AGENTS.md
 * "Limitations"): it has no fix of ours, and the list names the question that tracks it. The copy tests excuse such a
 * message from the fix-sentence rule by its code.
 */
export const limitation = (code: keyof typeof limitations, message: string): string => message;
