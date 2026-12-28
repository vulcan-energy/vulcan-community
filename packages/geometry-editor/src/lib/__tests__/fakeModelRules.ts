// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { setFabricRowsRule } from '../fabricRows';
import { setGroundFloorRule } from '../groundFloorRule';
import { setRoomInRoofErrorsRule } from '../roomInRoofRule';
import { setRoomsInRoofRule } from '../roomsInRoof';
import { setSystemFieldDefaultsRule } from '../systemFieldDefaults';
import { setWindowMidHeightRule, setWindowOldRuleRule } from '../windowOpenArea';
import { fakeFabricRows } from './fakeFabricRows';
import { fakeGroundFloor } from './fakeGroundFloor';
import { fakeRoomInRoofErrors } from './fakeRoomInRoofErrors';
import { fakeRoomsInRoof } from './fakeRoomsInRoof';
import { fakeSystemFieldDefaults } from './fakeSystemFieldDefaults';
import { fakeWindowMidHeight } from './fakeWindowMidHeight';
import { fakeWindowOldRule } from './fakeWindowOldRule';

/**
 * Registers the stand-ins for the converter's rules that every test takes: the host's WASM gives the rules, and tests load none. Each setup
 * calls it, and so does a test that takes the rules away (`failModelRules`), to put them back,
 * before the fabric presets: as in `registerModelRules`, the open fixes that wait for the rules run when those arrive.
 */
export function registerFakeModelRules(): void {
  setWindowMidHeightRule(fakeWindowMidHeight);
  setWindowOldRuleRule(fakeWindowOldRule);
  setSystemFieldDefaultsRule(fakeSystemFieldDefaults);
  setRoomsInRoofRule(fakeRoomsInRoof);
  setRoomInRoofErrorsRule(fakeRoomInRoofErrors);
  setFabricRowsRule(fakeFabricRows);
  setGroundFloorRule(fakeGroundFloor);
}
