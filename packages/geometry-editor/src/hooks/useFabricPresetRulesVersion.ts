// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useSyncExternalStore } from 'react';
import { fabricPresetRulesVersion, subscribeFabricPresetRules } from '../lib/fabricPreset';

/** The fabric preset rules' version, for a component: it renders again when the host registers them. */
export const useFabricPresetRulesVersion = (): number =>
  useSyncExternalStore(subscribeFabricPresetRules, fabricPresetRulesVersion);
