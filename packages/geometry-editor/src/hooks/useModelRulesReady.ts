// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useSyncExternalStore } from 'react';
import { modelRulesReady, subscribeWindowRules } from '../lib/windowOpenArea';

/** True once the converter's window rules are registered (`modelRulesReady`); a render that reads them waits until then. */
export function useModelRulesReady(): boolean {
  return useSyncExternalStore(subscribeWindowRules, modelRulesReady, modelRulesReady);
}
