// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { RoomInRoofErrorsRule } from '../roomInRoofRule';

/**
 * A stand-in for the host's Rust `room_in_roof_errors` (`hemie.rs` `room_in_roof_errors_json`) that refuses no room. The
 * rule is the whole HEM:EPC conversion of the model, so no stand-in can give its answers: the tests that judge a room by
 * it load the real WASM (`apps/cli` `roomRuleFixes.test.ts`, in the WASM test lane).
 */
export const fakeRoomInRoofErrors: RoomInRoofErrorsRule = () => '[]';
