// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useSyncExternalStore, type ReactNode } from 'react';
import { useModelRulesReady } from '../hooks/useModelRulesReady';
import './ModelRulesGate.css';
import { MODEL_RULES_PENDING_TEXT, modelRulesFailure, subscribeWindowRules } from '../lib/windowOpenArea';

/** What the canvas says when the converter's rules could not load. */
const MODEL_RULES_FAILED_TEXT = 'Vulcan could not load. Reload the page.';

/**
 * Shows its children only once the converter's window rules are registered (`modelRulesReady`). Everything the
 * editor canvas draws, edits or shows (a window's mid height, its open area, an old-rule check) reads those rules, so
 * no drawing tool or form can run before they arrive. While they load it says that Vulcan is loading. If the host
 * could not load them (`failModelRules`), it says so, with the reason, Reload and the host's `failureAction` (Vulcan's
 * send to support): the File bar and its Run control are inside the canvas, so this is the only place to offer it.
 */
export function ModelRulesGate({ children, failureAction }: Readonly<{ children: ReactNode; failureAction?: ReactNode }>) {
  const ready = useModelRulesReady();
  const failure = useSyncExternalStore(subscribeWindowRules, modelRulesFailure, modelRulesFailure);
  if (ready) return <>{children}</>;
  if (failure === null) return <output className="element-editor-note">{MODEL_RULES_PENDING_TEXT}</output>;
  return (
    <div className="element-editor-note model-rules-gate">
      {/* Only the two lines are the alert: a send's confirm beside Reload is not read out as part of it. */}
      <div role="alert">
        <p>{MODEL_RULES_FAILED_TEXT}</p>
        <p>{failure}</p>
      </div>
      <div className="model-rules-gate__actions">
        <button type="button" className="btn btn-ghost btn-small" onClick={() => window.location.reload()}>Reload</button>
        {failureAction}
      </div>
    </div>
  );
}
