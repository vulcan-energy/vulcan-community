// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useState, useSyncExternalStore } from 'react';
import { DeleteConfirmModal } from './DeleteConfirmModal';
import { StandardInput } from './StandardInput';
import { currentPageNotice, dismissPageNotice, subscribeUndoToast } from '../lib/undoToast';
import { answerQuestion, currentQuestion, mountQuestionHost, OTHER_ANSWER, subscribeQuestion, type OpenQuestion } from '../lib/question';
import './UndoToast.css';
import './PageDialogs.css';

// Above every modal (the deepest nested confirm is 12100) and the app's own menus (10050).
const QUESTION_Z = 20000;

/**
 * The app's page notice (`showNotice` at `page`) and its question (`ask`, `askText`), in place of
 * a browser dialog (`choose` adds a second action). Mounted once, beside the app's screens, so it shows over whichever is open. The
 * notice is in a live region that stays mounted, so each new text is read out; it stays until
 * dismissed or replaced. A question is a dialog with focus on Cancel (a text question: its field).
 */
export function PageDialogs() {
  const notice = useSyncExternalStore(subscribeUndoToast, currentPageNotice, currentPageNotice);
  const question = useSyncExternalStore(subscribeQuestion, currentQuestion, currentQuestion);
  useEffect(() => mountQuestionHost(), []);
  return (
    <>
      <output className="page-notice-region" aria-live="polite">
        {notice && (
          // The editor's notice, in the page's corner (UndoToast.css).
          <div key={notice.id} className="undo-toast page-notice" data-notice-toast="">
            <span className={`undo-toast-message${notice.error ? ' undo-toast-message--error' : ''}`}>{notice.message}</span>
            <span className="undo-toast-actions">
              {notice.actions?.map((action) => (
                <button key={action.label} type="button" className="btn btn-ghost btn-sm" onClick={() => action.run()}>{action.label}</button>
              ))}
              <button type="button" className="btn btn-ghost btn-sm" onClick={dismissPageNotice}>Dismiss</button>
            </span>
          </div>
        )}
      </output>
      {/* Keyed on the question, so a second question opens as a new dialog with its own focus. */}
      {question && <QuestionDialog key={question.id} question={question} />}
    </>
  );
}

function QuestionDialog({ question }: { question: OpenQuestion }) {
  const [text, setText] = useState(question.input?.initial ?? '');
  const yes = () => answerQuestion(question.input ? text : '');
  return (
    <DeleteConfirmModal
      isOpen
      onClose={() => answerQuestion(null)}
      onConfirm={yes}
      title={question.title}
      message={question.message}
      actionButtonText={question.answer}
      confirmVariant={question.danger ? 'danger' : 'primary'}
      backdropZIndex={QUESTION_Z}
      hideIrreversibleWarning
      initialFocus={question.input ? 'field' : 'cancel'}
      {...(question.otherAnswer === null ? {} : { otherAction: { label: question.otherAnswer, run: () => answerQuestion(OTHER_ANSWER) } })}
    >
      {question.input ? (
        <StandardInput
          variant="ghost"
          label={question.input.label}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            yes();
          }}
        />
      ) : null}
    </DeleteConfirmModal>
  );
}
