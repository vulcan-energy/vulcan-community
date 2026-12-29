// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The one way the app asks a question, in place of a browser dialog (the lint rule `no-alert`): one
 * question at a time, shown by `PageDialogs`. A later question answers an open one with No, and so
 * does the host leaving the page. With no host mounted, the answer is an error: a question nobody can see never
 * waits forever. What the app says without a question is a notice: `showNotice` (lib/undoToast.ts).
 */
export type Question = Readonly<{
  title: string;
  message: string;
  /** The button that says yes: the action, such as "Delete" or "Replace". */
  answer: string;
  /** Marks a change that removes something. */
  danger?: boolean;
}>;

/** A question that takes a line of text, such as a new name. */
export type TextQuestion = Question & Readonly<{ label: string; initial?: string }>;

/** A question with two actions, such as "Replace" and "Open": `otherAnswer` is the second. */
export type ChoiceQuestion = Question & Readonly<{ otherAnswer: string }>;

/** The reply for a choice question's second action. */
export const OTHER_ANSWER: unique symbol = Symbol('other answer');
type Reply = string | null | typeof OTHER_ANSWER;

export type OpenQuestion = Readonly<{
  id: number;
  title: string;
  message: string;
  answer: string;
  danger: boolean;
  input: { label: string; initial: string } | null;
  otherAnswer: string | null;
  /** The typed line for a text question ('' for yes otherwise), `OTHER_ANSWER` for the second action, null on No. */
  answered: (reply: Reply) => void;
}>;

let current: OpenQuestion | null = null;
let asked = 0;
let hosts = 0;
const listeners = new Set<() => void>();
const publish = (next: OpenQuestion | null) => {
  const previous = current;
  current = next;
  if (previous && previous !== next) previous.answered(null);
  for (const listener of listeners) listener();
};

export const subscribeQuestion = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export const currentQuestion = (): OpenQuestion | null => current;

const open = (question: Question, input: OpenQuestion['input'], answered: OpenQuestion['answered'], otherAnswer: string | null = null) => {
  if (hosts === 0) throw new Error(`No PageDialogs host is mounted to ask "${question.title}".`);
  publish({ id: ++asked, title: question.title, message: question.message, answer: question.answer, danger: question.danger ?? false, input, otherAnswer, answered });
};

/** Asks before a change; true when the person chooses `answer`. Cancel, Escape and a later question give false. */
export const ask = (question: Question): Promise<boolean> =>
  new Promise((resolve) => open(question, null, (text) => resolve(text !== null)));

/** Asks for a line of text; the text as typed, or null on Cancel. */
export const askText = (question: TextQuestion): Promise<string | null> =>
  new Promise((resolve) => open(question, { label: question.label, initial: question.initial ?? '' }, (reply) => resolve(typeof reply === 'string' ? reply : null)));

/** Asks for a line of text, or for a second action: the text, `OTHER_ANSWER`, or null on Cancel. */
export const askTextOr = (question: TextQuestion & Partial<ChoiceQuestion>): Promise<Reply> =>
  new Promise((resolve) => open(question, { label: question.label, initial: question.initial ?? '' }, resolve, question.otherAnswer ?? null));

/** Asks for one of two actions: 'answer', 'other' (`otherAnswer`), or null on Cancel. */
export const choose = (question: ChoiceQuestion): Promise<'answer' | 'other' | null> =>
  new Promise((resolve) => open(question, null, (reply) => resolve(reply === null ? null : reply === OTHER_ANSWER ? 'other' : 'answer'), question.otherAnswer));

/** Answers the open question: the typed text (or '' for a plain question) for yes, `OTHER_ANSWER` for the second action, null for No. */
export const answerQuestion = (reply: Reply): void => {
  const question = current;
  if (!question) return;
  current = null;
  question.answered(reply);
  for (const listener of listeners) listener();
};

/** A host mounts: questions can be asked. The last host leaving answers an open question No. */
export const mountQuestionHost = (): (() => void) => {
  hosts += 1;
  return () => {
    hosts -= 1;
    if (hosts === 0) publish(null);
  };
};
