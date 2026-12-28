// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The named roofs of the roof design (valid and not), each as the faces a fit drew: main's fit, or the fit of the
// branch that reads eaves along each edge (`45-degree branch`). Faces are [x, y, z] in m, rounded to 0.1 mm, so the
// table does not move when the fit changes. `faults` is what `validateRoof` finds: empty, the roof is valid.

import type { FitRoofInput, RoofFitFace } from '../fitRoof';
import type { RoofCheckFaultKind } from '../roofValid';

type Corner = [number, number, number];
export interface NamedRoof { name: string; fit: string; why: string; input: FitRoofInput; faces: RoofFitFace[]; faults: RoofCheckFaultKind[]; /** The crack read finds a crack (cracks are not yet faults). */ cracked?: true }
const face = (edge: number, pitch: number, ring: Corner[], upper = false): RoofFitFace => ({ edge, upper, pitch, ring: ring.map(([x, y, z]) => ({ x, y, z })) });

export const NAMED_ROOFS: NamedRoof[] = [
  {
    name: 'lower arm on gable end', fit: 'main', faults: [],
    why: "valid: a lower part against a gable wall, a step on the gable line",
    input: {ring: [{x: 0, y: 0}, {x: 10, y: 0}, {x: 10, y: 2}, {x: 13, y: 2}, {x: 13, y: 4}, {x: 10, y: 4}, {x: 10, y: 6}, {x: 0, y: 6}], edges: ['eaves', 'gable', 'eaves', 'gable', 'eaves', 'gable', 'eaves', 'gable'], pitch: 35},
    faces: [
      face(6, 35, [[10, 6, 0], [0, 6, 0], [0, 3, 2.1006], [10, 3, 2.1006]]),
      face(0, 35, [[0, 0, 0], [10, 0, 0], [10, 3, 2.1006], [0, 3, 2.1006]]),
      face(2, 35, [[10, 2, 0], [13, 2, 0], [13, 3, 0.7002], [10, 3, 0.7002]]),
      face(4, 35, [[13, 4, 0], [10, 4, 0], [10, 3, 0.7002], [13, 3, 0.7002]]),
    ],
  },
  {
    name: 'lean-to on gable end', fit: 'main', faults: [],
    why: "valid: a lean-to against a gable wall",
    input: {ring: [{x: 0, y: 0}, {x: 10, y: 0}, {x: 10, y: 2}, {x: 12, y: 2}, {x: 12, y: 4}, {x: 10, y: 4}, {x: 10, y: 6}, {x: 0, y: 6}], edges: ['eaves', 'gable', 'gable', 'eaves', 'gable', 'gable', 'eaves', 'gable'], pitch: 35},
    faces: [
      face(6, 35, [[10, 6, 0], [0, 6, 0], [0, 3, 2.1006], [10, 3, 2.1006]]),
      face(0, 35, [[0, 0, 0], [10, 0, 0], [10, 3, 2.1006], [0, 3, 2.1006]]),
      face(3, 35, [[12, 2, 0], [12, 4, 0], [10, 4, 1.4004], [10, 2, 1.4004]]),
    ],
  },
  {
    name: 'step in a long house', fit: 'main', faults: [],
    why: "valid: two parts side by side, each with its own ridge",
    input: {ring: [{x: 0, y: 0}, {x: 14, y: 0}, {x: 14, y: 4}, {x: 10, y: 4}, {x: 10, y: 6}, {x: 0, y: 6}], edges: ['eaves', 'gable', 'eaves', 'gable', 'eaves', 'gable'], pitch: 35},
    faces: [
      face(4, 35, [[10, 6, 0], [0, 6, 0], [0, 3, 2.1006], [10, 3, 2.1006]]),
      face(0, 35, [[0, 0, 0], [14, 0, 0], [14, 2, 1.4004], [10, 2, 1.4004], [10, 3, 2.1006], [0, 3, 2.1006]]),
      face(2, 35, [[14, 4, 0], [10, 4, 0], [10, 2, 1.4004], [14, 2, 1.4004]]),
    ],
  },
  {
    name: 'rear jog, two ridges (deeper part beside)', fit: 'main', faults: [],
    why: "valid: a rear jog with two ridges",
    input: {ring: [{x: 0, y: 0}, {x: 10, y: 0}, {x: 10, y: 6.7}, {x: 5, y: 6.7}, {x: 5, y: 6}, {x: 0, y: 6}], edges: ['eaves', 'gable', 'eaves', 'gable', 'eaves', 'gable'], pitch: 35},
    faces: [
      face(0, 35, [[0, 0, 0], [10, 0, 0], [10, 3.35, 2.3457], [5, 3.35, 2.3457], [5, 3, 2.1006], [0, 3, 2.1006]]),
      face(2, 35, [[10, 6.7, 0], [5, 6.7, 0], [5, 3.35, 2.3457], [10, 3.35, 2.3457]]),
      face(4, 35, [[5, 6, 0], [0, 6, 0], [0, 3, 2.1006], [5, 3, 2.1006]]),
    ],
  },
  {
    name: 'fixture lower_slope (pastparts)', fit: '45-degree branch', faults: [],
    why: "valid: a stepped lean-to, a cheek wall between the two slopes",
    input: {ring: [{x: 0, y: 6}, {x: 4, y: 6}, {x: 4, y: 9}, {x: 2, y: 9}, {x: 2, y: 8.5}, {x: 0, y: 8.5}], edges: ['abuts', 'gable', 'eaves', 'gable', 'eaves', 'gable'], pitch: 35.75388725443675},
    faces: [
      face(2, 35.75388725443675, [[4, 9, 0], [2, 9, 0], [2, 6, 2.16], [4, 6, 2.16]]),
      face(4, 35.75388725443675, [[2, 8.5, 0], [0, 8.5, 0], [0, 6, 1.8], [2, 6, 1.8]]),
    ],
  },
  {
    name: 'review bay1 (bay at 35, step 2.24)', fit: '45-degree branch', faults: [],
    why: "valid: the roof follows the wall types it was given (the check does not judge the types)",
    input: {ring: [{x: 0, y: 0}, {x: 1.21, y: 0.51}, {x: 1.83, y: -0.02}, {x: 4.46, y: 1.1}, {x: 4.52, y: 1.92}, {x: 10.42, y: 4.42}, {x: 7.89, y: 10.38}, {x: -2.53, y: 5.96}], edges: ['eaves', 'gable', 'gable', 'eaves', 'eaves', 'eaves', 'gable', 'gable'], pitch: 35},
    faces: [
      face(3, 35, [[4.46, 1.1, -0.0003], [4.5201, 1.9174, 0], [-1.6455, 6.3354, 4.5338], [-2.53, 5.96, 5.1321], [-1.0285, 2.4226, 3.9007], [1.83, -0.02, 1.7784]]),
      face(0, 35, [[0, 0, 0], [1.2074, 0.5121, 0], [-1.0285, 2.4226, 1.8428]]),
      face(4, 35, [[4.5201, 1.9174, 0], [10.42, 4.42, 0], [4.8714, 6.6626, 2.9628], [1.929, 7.8517, 4.5338], [-1.6455, 6.3354, 4.5338]]),
      face(5, 35, [[10.42, 4.42, 0.0002], [7.89, 10.38, 0], [1.929, 7.8517, 4.5338], [4.8714, 6.6626, 2.9628]]),
    ],
  },
  {
    name: 'gable semi (6 x 8, party wall gable, far end gable)', fit: 'main', faults: [],
    why: "valid: a common roof",
    input: {ring: [{x: 0, y: 0}, {x: 6, y: 0}, {x: 6, y: 8}, {x: 0, y: 8}], edges: ['eaves', 'gable', 'eaves', 'gable'], pitch: 35},
    faces: [
      face(0, 35, [[0, 0, 0], [6, 0, 0], [6, 4, 2.8008], [0, 4, 2.8008]]),
      face(2, 35, [[6, 8, 0], [0, 8, 0], [0, 4, 2.8008], [6, 4, 2.8008]]),
    ],
  },
  {
    name: 'hipped detached (9 x 7, every wall eaves)', fit: 'main', faults: [],
    why: "valid: a common roof",
    input: {ring: [{x: 0, y: 0}, {x: 9, y: 0}, {x: 9, y: 7}, {x: 0, y: 7}], edges: ['eaves', 'eaves', 'eaves', 'eaves'], pitch: 35},
    faces: [
      face(0, 35, [[0, 0, 0], [9, 0, 0], [5.5, 3.5, 2.4507], [3.5, 3.5, 2.4507]]),
      face(1, 35, [[9, 0, 0], [9, 7, 0], [5.5, 3.5, 2.4507]]),
      face(2, 35, [[9, 7, 0], [0, 7, 0], [3.5, 3.5, 2.4507], [5.5, 3.5, 2.4507]]),
      face(3, 35, [[0, 7, 0], [0, 0, 0], [3.5, 3.5, 2.4507]]),
    ],
  },
  {
    name: 'L, every wall eaves (hipped)', fit: 'main', faults: [],
    why: "valid: a common roof",
    input: {ring: [{x: 0, y: 0}, {x: 10, y: 0}, {x: 10, y: 6}, {x: 4, y: 6}, {x: 4, y: 10}, {x: 0, y: 10}], edges: ['eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves'], pitch: 35},
    faces: [
      face(5, 35, [[0, 10, 0], [0, 0, 0], [3, 3, 2.1006], [2, 4, 1.4004], [2, 8, 1.4004]]),
      face(0, 35, [[0, 0, 0], [10, 0, 0], [7, 3, 2.1006], [3, 3, 2.1006]]),
      face(1, 35, [[10, 0, 0], [10, 6, 0], [7, 3, 2.1006]]),
      face(2, 35, [[10, 6, 0], [3.9999, 6, 0], [2, 4.0001, 1.4003], [3, 3, 2.1006], [7, 3, 2.1006]]),
      face(3, 35, [[3.9999, 6, 0], [4, 10, 0], [2, 8, 1.4004], [2, 4.0001, 1.4004]]),
      face(4, 35, [[4, 10, 0], [0, 10, 0], [2, 8, 1.4004]]),
    ],
  },
  {
    name: 'L, gable ends', fit: 'main', faults: [],
    why: "valid: a common roof",
    input: {ring: [{x: 0, y: 0}, {x: 10, y: 0}, {x: 10, y: 6}, {x: 4, y: 6}, {x: 4, y: 10}, {x: 0, y: 10}], edges: ['eaves', 'gable', 'eaves', 'eaves', 'gable', 'eaves'], pitch: 35},
    faces: [
      face(5, 35, [[0, 10, 0], [0, 0, 0], [3, 3, 2.1006], [2, 4, 1.4004], [2, 10, 1.4004]]),
      face(0, 35, [[0, 0, 0], [10, 0, 0], [10, 3, 2.1006], [3, 3, 2.1006]]),
      face(2, 35, [[10, 6, 0], [3.9999, 6, 0], [2, 4.0001, 1.4003], [3, 3, 2.1006], [10, 3, 2.1006]]),
      face(3, 35, [[3.9999, 6, 0], [4, 10, 0], [2, 10, 1.4004], [2, 4.0001, 1.4004]]),
    ],
  },
  {
    name: 'rear lean-to extension, its own roof (4 x 3, rear wall eaves, house wall abuts)', fit: 'main', faults: [],
    why: "valid: a common roof",
    input: {ring: [{x: 0, y: 0}, {x: 4, y: 0}, {x: 4, y: 3}, {x: 0, y: 3}], edges: ['eaves', 'gable', 'abuts', 'gable'], pitch: 15},
    faces: [
      face(0, 15, [[0, 0, 0], [4, 0, 0], [4, 3, 0.8038], [0, 3, 0.8038]]),
    ],
  },
  {
    name: 'house and rear extension in one outline, extension end gable (cross gable)', fit: 'main', faults: [],
    why: "valid: a common roof",
    input: {ring: [{x: 0, y: 0}, {x: 8, y: 0}, {x: 8, y: 6}, {x: 6, y: 6}, {x: 6, y: 9}, {x: 2, y: 9}, {x: 2, y: 6}, {x: 0, y: 6}], edges: ['eaves', 'gable', 'eaves', 'eaves', 'gable', 'eaves', 'eaves', 'gable'], pitch: 35},
    faces: [
      face(0, 35, [[0, 0, 0], [8, 0, 0], [8, 3, 2.1006], [0, 3, 2.1006]]),
      face(6, 35, [[2.0001, 6, 0], [0, 6, 0], [0, 3, 2.1006], [8, 3, 2.1006], [8, 6, 0], [5.9999, 6, 0], [4, 4.0001, 1.4003]]),
      face(3, 35, [[5.9999, 6, 0], [6, 9, 0], [4, 9, 1.4004], [4, 4.0001, 1.4004]]),
      face(5, 35, [[2, 9, 0], [2, 6, 0], [4, 4.0001, 1.4004], [4, 9, 1.4004]]),
    ],
  },
  {
    name: 'gable end start 0 10,6.6 3,4 0 half-hip loft 35', fit: 'main', faults: [],
    why: "valid: half-hip walls with their height (V2 half-hip slope)",
    input: {ring: [{x: 0, y: 0}, {x: 13, y: 0}, {x: 13, y: 4}, {x: 10, y: 4}, {x: 10, y: 6.6}, {x: 0, y: 6.6}], edges: ['eaves', 'half-hip', 'eaves', 'half-hip', 'eaves', 'half-hip'], pitch: 35, halfHipHeight: 1.2},
    faces: [
      face(4, 35, [[10, 6.6, 0], [0, 6.6, 0], [0, 4.8862, 1.2], [1.5862, 3.3, 2.3107], [8.4138, 3.3, 2.3107], [10, 4.8862, 1.2]]),
      face(5, 35, [[0, 4.8862, 1.2], [0, 1.7138, 1.2], [1.5862, 3.3, 2.3107]]),
      face(0, 35, [[0, 0, 0], [13, 0, 0], [13, 1.7138, 1.2], [12.7138, 2, 1.4004], [9.7138, 2, 1.4004], [8.4138, 3.3, 2.3107], [1.5862, 3.3, 2.3107], [0, 1.7138, 1.2]]),
      face(3, 35, [[10, 2.2861, 1.2], [10, 4.8862, 1.2], [8.4138, 3.3, 2.3107], [9.7139, 2, 1.4003]]),
      face(1, 35, [[13, 1.7138, 1.2], [13, 2.2862, 1.2], [12.7138, 2, 1.4004]]),
      face(2, 35, [[13, 4, 0], [10, 4, 0], [10, 2.2861, 1.2001], [9.7139, 2, 1.4004], [12.7138, 2, 1.4004], [13, 2.2862, 1.2]]),
    ],
  },
  {
    name: 'gable end start 0 10,6.6 3,4 0 lean-to WHOLE', fit: 'main', faults: [],
    why: "valid: a lean-to main roof over a lower part",
    input: {ring: [{x: 0, y: 0}, {x: 13, y: 0}, {x: 13, y: 4}, {x: 10, y: 4}, {x: 10, y: 6.6}, {x: 0, y: 6.6}], edges: ['eaves', 'gable', 'gable', 'gable', 'gable', 'gable'], pitch: 15.524110996754256},
    faces: [
      face(0, 15.524110996754256, [[0, 0, 0], [13, 0, 0], [13, 4, 1.1111], [10, 4, 1.1111], [10, 6.6, 1.8333], [0, 6.6, 1.8333]]),
    ],
  },
  {
    name: 'mansard 70/20', fit: 'main', faults: [],
    why: "valid: a mansard, lower and upper slopes (V2 upper slope)",
    input: {ring: [{x: 0, y: 0}, {x: 9, y: 0}, {x: 9, y: 7}, {x: 0, y: 7}], edges: ['eaves', 'eaves', 'eaves', 'eaves'], pitch: 70, mansard: {breakHeight: 2.2, upperPitch: 20}},
    faces: [
      face(0, 70, [[0, 0, 0], [9, 0, 0], [8.1993, 0.8007, 2.2], [0.8007, 0.8007, 2.2]]),
      face(0, 20, [[0.8007, 0.8007, 2.2], [8.1993, 0.8007, 2.2], [5.5, 3.5, 3.1825], [3.5, 3.5, 3.1825]], true),
      face(1, 70, [[9, 0, 0], [9, 7, 0], [8.1993, 6.1993, 2.2], [8.1993, 0.8007, 2.2]]),
      face(1, 20, [[8.1993, 0.8007, 2.2], [8.1993, 6.1993, 2.2], [5.5, 3.5, 3.1825]], true),
      face(2, 70, [[9, 7, 0], [0, 7, 0], [0.8007, 6.1993, 2.2], [8.1993, 6.1993, 2.2]]),
      face(2, 20, [[8.1993, 6.1993, 2.2], [0.8007, 6.1993, 2.2], [3.5, 3.5, 3.1825], [5.5, 3.5, 3.1825]], true),
      face(3, 70, [[0, 7, 0], [0, 0, 0], [0.8007, 0.8007, 2.2], [0.8007, 6.1993, 2.2]]),
      face(3, 20, [[0.8007, 6.1993, 2.2], [0.8007, 0.8007, 2.2], [3.5, 3.5, 3.1825]], true),
    ],
  },
  {
    name: 'mansard 70/20', fit: 'main', faults: ['plane'],
    why: "V2: the upper faces 0.15 m above their slope",
    input: {ring: [{x: 0, y: 0}, {x: 9, y: 0}, {x: 9, y: 7}, {x: 0, y: 7}], edges: ['eaves', 'eaves', 'eaves', 'eaves'], pitch: 70, mansard: {breakHeight: 2.2, upperPitch: 20}},
    faces: [
      face(0, 70, [[0, 0, 0], [9, 0, 0], [8.1993, 0.8007, 2.2], [0.8007, 0.8007, 2.2]]),
      face(0, 20, [[0.8007, 0.8007, 2.35], [8.1993, 0.8007, 2.35], [5.5, 3.5, 3.3325], [3.5, 3.5, 3.3325]], true),
      face(1, 70, [[9, 0, 0], [9, 7, 0], [8.1993, 6.1993, 2.2], [8.1993, 0.8007, 2.2]]),
      face(1, 20, [[8.1993, 0.8007, 2.35], [8.1993, 6.1993, 2.35], [5.5, 3.5, 3.3325]], true),
      face(2, 70, [[9, 7, 0], [0, 7, 0], [0.8007, 6.1993, 2.2], [8.1993, 6.1993, 2.2]]),
      face(2, 20, [[8.1993, 6.1993, 2.35], [0.8007, 6.1993, 2.35], [3.5, 3.5, 3.3325], [5.5, 3.5, 3.3325]], true),
      face(3, 70, [[0, 7, 0], [0, 0, 0], [0.8007, 0.8007, 2.2], [0.8007, 6.1993, 2.2]]),
      face(3, 20, [[0.8007, 6.1993, 2.35], [0.8007, 0.8007, 2.35], [3.5, 3.5, 3.3325]], true),
    ],
  },
  {
    name: 'front 60, rear 20 (edgePitch), gable ends', fit: 'main', faults: [],
    why: "valid: a wall with its own pitch (edgePitch)",
    input: {ring: [{x: 0, y: 0}, {x: 9, y: 0}, {x: 9, y: 7}, {x: 0, y: 7}], edges: ['eaves', 'gable', 'eaves', 'gable'], pitch: 20, edgePitch: [60, undefined, undefined, undefined]},
    faces: [
      face(0, 60, [[0, 0, 0], [9, 0, 0], [9, 1.2155, 2.1054], [0, 1.2155, 2.1054]]),
      face(2, 20, [[9, 7, 0], [0, 7, 0], [0, 1.2155, 2.1054], [9, 1.2155, 2.1054]]),
    ],
  },
  {
    name: 'front 60, rear 20 (edgePitch), gable ends', fit: 'main', faults: ['plane'],
    why: "V2: the 20 degree rear face 0.15 m above its slope",
    input: {ring: [{x: 0, y: 0}, {x: 9, y: 0}, {x: 9, y: 7}, {x: 0, y: 7}], edges: ['eaves', 'gable', 'eaves', 'gable'], pitch: 20, edgePitch: [60, undefined, undefined, undefined]},
    faces: [
      face(0, 60, [[0, 0, 0], [9, 0, 0], [9, 1.2155, 2.1054], [0, 1.2155, 2.1054]]),
      face(2, 20, [[9, 7, 0.15], [0, 7, 0.15], [0, 1.2155, 2.2554], [9, 1.2155, 2.2554]]),
    ],
  },
  {
    name: 'flat box', fit: 'main', faults: [],
    why: "valid: a flat roof is read for its cover only",
    input: {ring: [{x: 0, y: 0}, {x: 9, y: 0}, {x: 9, y: 7}, {x: 0, y: 7}], edges: ['eaves', 'eaves', 'eaves', 'eaves'], pitch: 0, flat: true},
    faces: [
      face(0, 0, [[0, 0, 0], [9, 0, 0], [9, 7, 0], [0, 7, 0]]),
    ],
  },
  {
    name: 'flat box', fit: 'main', faults: ['gap'],
    why: "V1: a flat roof with half its cover gone",
    input: {ring: [{x: 0, y: 0}, {x: 9, y: 0}, {x: 9, y: 7}, {x: 0, y: 7}], edges: ['eaves', 'eaves', 'eaves', 'eaves'], pitch: 0, flat: true},
    faces: [
      face(0, 0, [[0, 0, 0], [4.5, 0, 0], [4.5, 7, 0], [0, 7, 0]]),
    ],
  },
  {
    name: 'PAST', fit: 'main', faults: ['past'],
    why: "V5 (i): a slope carried past the ridge",
    input: {ring: [{x: 3.3, y: 1.1}, {x: 6.55, y: -6.21}, {x: 13.68, y: -3.04}, {x: 12.38, y: -0.11}, {x: 12.93, y: 0.13}, {x: 10.97, y: 4.52}], edges: ['eaves', 'eaves', 'eaves', 'gable', 'gable', 'gable'], pitch: 35},
    faces: [
      face(0, 35, [[3.3, 1.1, 0], [5.2246, -3.2294, 0], [6.55, -6.21, 0], [8.1933, -1.9353, 2.2675], [12.93, 0.13, 5.8855], [10.97, 4.52, 5.8803]]),
      face(1, 35, [[6.55, -6.21, 0], [13.68, -3.04, 0], [9.4202, -1.4004, 2.2607], [8.1933, -1.9353, 2.2675]]),
      face(2, 35, [[13.68, -3.04, 0], [12.38, -0.11, 0], [9.4202, -1.4004, 2.2607]]),
    ],
  },
  {
    name: 'PAST C gable', fit: 'main', faults: ['past'],
    why: "V5 (i): a slope carried past the ridge",
    input: {ring: [{x: 3.3, y: 1.1}, {x: 6.55, y: -6.21}, {x: 13.68, y: -3.04}, {x: 12.38, y: -0.11}, {x: 12.93, y: 0.13}, {x: 10.97, y: 4.52}], edges: ['eaves', 'eaves', 'gable', 'gable', 'gable', 'gable'], pitch: 35},
    faces: [
      face(0, 35, [[3.3, 1.1, 0], [6.55, -6.21, 0], [8.1933, -1.9353, 2.2675], [12.93, 0.13, 5.8855], [10.97, 4.52, 5.8803]]),
      face(1, 35, [[6.55, -6.21, 0], [13.68, -3.04, 0], [12.38, -0.11, 2.2442], [8.1934, -1.9352, 2.2675]]),
    ],
  },
  {
    name: 'PAST F eaves', fit: 'main', faults: ['past','step'],
    why: "V5 (i): today's named fix for PAST is not sound",
    input: {ring: [{x: 3.3, y: 1.1}, {x: 6.55, y: -6.21}, {x: 13.68, y: -3.04}, {x: 12.38, y: -0.11}, {x: 12.93, y: 0.13}, {x: 10.97, y: 4.52}], edges: ['eaves', 'eaves', 'eaves', 'gable', 'gable', 'eaves'], pitch: 35},
    faces: [
      face(5, 35, [[10.97, 4.52, 0], [3.3, 1.1, 0], [9.6044, -1.3201, 3.3454], [12.93, 0.13, 3.3666]]),
      face(0, 35, [[3.3, 1.1, 0], [5.2246, -3.2294, 0], [6.55, -6.21, 0], [8.1933, -1.9353, 2.2675], [9.6044, -1.3201, 3.3454]]),
      face(1, 35, [[6.55, -6.21, 0], [13.68, -3.04, 0], [9.4202, -1.4004, 2.2607], [8.1933, -1.9353, 2.2675]]),
      face(2, 35, [[13.68, -3.04, 0], [12.38, -0.11, 0], [9.6044, -1.3201, 2.12], [9.4202, -1.4004, 2.2607]]),
    ],
  },
  {
    name: 'Z B gable', fit: 'main', faults: ['step'],
    why: "V6: a slope rises to a line that is no wall and stops",
    input: {ring: [{x: 0, y: 0}, {x: 8, y: 0}, {x: 8, y: 5}, {x: 14, y: 5}, {x: 14, y: 11}, {x: 6, y: 11}, {x: 6, y: 6}, {x: 0, y: 6}], edges: ['eaves', 'gable', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves'], pitch: 45},
    faces: [
      face(7, 45, [[0, 6, 0], [0, 0, 0], [3, 3, 3]]),
      face(0, 45, [[0, 0, 0], [8, 0, 0], [8, 3, 3], [3, 3, 3]]),
      face(6, 45, [[6.0001, 6, 0], [0, 6, 0], [3, 3, 3], [8, 3, 3], [8, 4.0001, 1.9999]]),
      face(2, 45, [[8, 5, 0], [14, 5, 0], [11, 8, 3], [8, 8, 3]]),
      face(3, 45, [[14, 5, 0], [14, 11, 0], [11, 8, 3]]),
      face(4, 45, [[14, 11, 0], [6, 11, 0], [8, 9, 2], [8, 8, 3], [11, 8, 3]]),
      face(5, 45, [[6, 11, 0], [6, 6, 0], [8, 4.0001, 2], [8, 9, 2]]),
    ],
  },
  {
    name: 'Z all eaves', fit: 'main', faults: ['inside','past','step'],
    why: "V4, V5, V6: eaves inside the house under a step on no gable line",
    input: {ring: [{x: 0, y: 0}, {x: 8, y: 0}, {x: 8, y: 5}, {x: 14, y: 5}, {x: 14, y: 11}, {x: 6, y: 11}, {x: 6, y: 6}, {x: 0, y: 6}], edges: ['eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves'], pitch: 45},
    faces: [
      face(7, 45, [[0, 6, 0], [0, 0, 0], [3, 3, 3]]),
      face(0, 45, [[0, 0, 0], [8, 0, 0], [5, 3, 3], [3, 3, 3]]),
      face(1, 45, [[8, 0, 0], [8, 11, 0], [7, 10, 1], [7, 5, 1], [5, 3, 3]]),
      face(6, 45, [[6.0001, 6, 0], [0, 6, 0], [3, 3, 3], [5, 3, 3], [7, 5.0001, 0.9999]]),
      face(2, 45, [[8, 5, 0], [14, 5, 0], [11, 8, 3], [8, 8, 3]]),
      face(3, 45, [[14, 5, 0], [14, 11, 0], [11, 8, 3]]),
      face(4, 45, [[8, 11, 0], [6, 11, 0], [7, 10, 1]]),
      face(4, 45, [[14, 11, 0], [8, 11, 0], [8, 8, 3], [11, 8, 3]]),
      face(5, 45, [[6, 11, 0], [6, 6, 0], [7, 5.0001, 1], [7, 10, 1]]),
    ],
  },
  {
    name: 'T arm gable sides, eaves end', fit: 'main', faults: ['inside','step'],
    why: "V4, V6: eaves inside the house under an upstand",
    input: {ring: [{x: 0, y: 0}, {x: 3, y: 0}, {x: 3, y: -3}, {x: 6, y: -3}, {x: 6, y: 0}, {x: 10, y: 0}, {x: 10, y: 6}, {x: 0, y: 6}], edges: ['eaves', 'gable', 'eaves', 'gable', 'eaves', 'gable', 'eaves', 'gable'], pitch: 30},
    faces: [
      face(6, 30, [[10, 6, 0], [0, 6, 0], [0, 3, 1.7321], [10, 3, 1.7321]]),
      face(4, 30, [[0, 0, 0], [10, 0, 0], [10, 3, 1.7321], [0, 3, 1.7321]]),
      face(2, 30, [[3, -3, 0], [6, -3, 0], [6, 0, 1.7321], [3, 0, 1.7321]]),
    ],
  },
  {
    name: 'body with a wing each side (fitRoof.test 771)', fit: 'main', faults: ['gable','inside','past','plane'],
    why: "V3 gable, V4, V5: a hip on a gable wall and a slope past the ridge; one face bent",
    input: {ring: [{x: 0, y: 0}, {x: 0, y: 6}, {x: 2, y: 6}, {x: 1.99, y: 9.01}, {x: -0.01, y: 9}, {x: 0, y: 11.39}, {x: -7.51, y: 11.39}, {x: -7.51, y: 9.3}, {x: -10.5, y: 9.3}, {x: -10.51, y: 5.4}, {x: -7.5, y: 5.39}, {x: -7.5, y: 0}], edges: ['gable', 'eaves', 'gable', 'gable', 'eaves', 'gable', 'eaves', 'eaves', 'gable', 'gable', 'gable', 'gable'], pitch: 35},
    faces: [
      face(4, 35, [[0, 0, 0], [0, 6, 0], [-0.0224, 6, 0], [-2.995, 8.9851, 2.0901], [-0.01, 9, 0], [0, 11.39, 0], [-3.755, 11.39, 2.6293], [-3.7672, 5.5572, 2.6207], [-3.947, 5.3782, 2.7461], [-3.7676, 5.3776, 2.6205], [-3.7788, 0, 2.6126]]),
      face(6, 35, [[-7.5, 5.39, 0.007], [-7.5, 0, 0.007], [-3.7788, 0, 2.6126], [-3.7677, 5.3776, 2.6204], [-3.947, 5.3782, 2.4948]]),
      face(6, 35, [[-7.51, 11.39, 0], [-7.51, 9.2999, 0], [-7.1743, 8.9642, 0.235], [-4.5328, 8.9774, 2.0847], [-5.8601, 7.65, 1.1552], [-3.7673, 5.5571, 2.6207], [-3.755, 11.39, 2.6293]]),
      face(7, 35, [[-5.8601, 7.6501, 1.1553], [-10.5042, 7.6501, 1.1553], [-10.51, 5.4, 2.7308], [-3.947, 5.3782, 2.7461], [-3.7673, 5.5571, 2.6208]]),
      face(7, 35, [[-7.51, 9.3, 0], [-10.5, 9.3, 0], [-10.5009, 8.9475, 0.2468], [-7.1742, 8.9642, 0.2351]]),
      face(1, 35, [[-10.5042, 7.6501, 1.1554], [-5.8601, 7.6501, 1.1554], [-4.5328, 8.9774, 2.0848], [-10.5009, 8.9475, 2.0639]]),
      face(1, 35, [[-0.0224, 6, 0], [2, 6, 0], [1.99, 9.01, 2.1076], [-2.995, 8.9851, 2.0902], [-1.6656, 7.6501, 1.1554]]),
    ],
  },
  {
    name: 'rear jog as gable (mono beside ridge)', fit: 'main', faults: ['past'],
    why: "V5 (iii): one slope beside a ridge roof on the same wall line",
    input: {ring: [{x: 0, y: 0}, {x: 10, y: 0}, {x: 10, y: 6.7}, {x: 5, y: 6.7}, {x: 5, y: 6}, {x: 0, y: 6}], edges: ['eaves', 'gable', 'gable', 'gable', 'eaves', 'gable'], pitch: 35},
    faces: [
      face(0, 35, [[0, 0, 0], [10, 0, 0], [10, 6.7, 4.6914], [5, 6.7, 4.6914], [5, 3, 2.1006], [0, 3, 2.1006]]),
      face(4, 35, [[5, 6, 0], [0, 6, 0], [0, 3, 2.1006], [5, 3, 2.1006]]),
    ],
  },
  {
    name: 'L junction 1', fit: 'main', faults: ['inside','step'],
    why: "V4, V6: eaves that drop inside the house, under an upstand",
    input: {ring: [{x: 0, y: 0}, {x: 8, y: 0}, {x: 8, y: 8}, {x: 5, y: 8}, {x: 5, y: 5}, {x: 0, y: 5}], edges: ['eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves'], pitch: 45, junction: 1},
    faces: [
      face(4, 45, [[5, 5, 0], [0, 5, 0], [2.5, 2.5, 2.5], [5, 2.5, 2.5]]),
      face(5, 45, [[0, 5, 0], [0, 0, 0], [2.5, 2.5, 2.5]]),
      face(0, 45, [[0, 0, 0], [5, 0, 0], [5, 2.5, 2.5], [2.5, 2.5, 2.5]]),
      face(0, 45, [[5, 0, 0], [8, 0, 0], [6.5, 1.5, 1.5]]),
      face(1, 45, [[8, 0, 0], [8, 8, 0], [6.5, 6.5, 1.5], [6.5, 1.5, 1.5]]),
      face(2, 45, [[8, 8, 0], [5, 8, 0], [6.5, 6.5, 1.5]]),
      face(3, 45, [[5, 8, 0], [5, 0, 0], [6.5, 1.5, 1.5], [6.5, 6.5, 1.5]]),
    ],
  },
  {
    name: 'BAY all eaves', fit: 'main', faults: ['inside','step'],
    why: "V4, V6: eaves that drop inside the house, under an upstand",
    input: {ring: [{x: 0, y: 0}, {x: 8, y: 0}, {x: 9.73, y: 1}, {x: 8, y: 3.999}, {x: 8, y: 6.6}, {x: 0, y: 6.6}], edges: ['eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves'], pitch: 45},
    faces: [
      face(4, 45, [[6.4996, 6.6, 0], [0, 6.6, 0], [3.3, 3.3, 3.3], [4.5935, 3.3, 3.3]]),
      face(4, 45, [[8, 6.6, 0], [6.4996, 6.6, 0], [7.0485, 5.6485, 0.9515]]),
      face(5, 45, [[0, 6.6, 0], [0, 0, 0], [3.3, 3.3, 3.3]]),
      face(0, 45, [[0, 0, 0], [8, 0, 0], [7.5771, 1.5767, 1.5767], [4.5935, 3.3, 3.3], [3.3, 3.3, 3.3]]),
      face(1, 45, [[8, 0, 0], [9.73, 1, 0], [7.5771, 1.5767, 1.5767]]),
      face(2, 45, [[9.73, 1, 0], [7.9999, 3.9992, 0], [7.5772, 4.7319, 0], [7.0485, 5.6485, 0], [6.4996, 6.6, 0], [4.5935, 3.3, 3.3], [7.5771, 1.5767, 1.5767]]),
      face(3, 45, [[7.9999, 3.9992, 0], [8, 6.6, 0], [7.0485, 5.6485, 0.9515]]),
    ],
  },
  {
    name: 'fixture lower_slope (pastparts)', fit: 'main', faults: ['inside','step'],
    why: "V4, V6: eaves inside under a 0.36 m upstand",
    input: {ring: [{x: 0, y: 6}, {x: 4, y: 6}, {x: 4, y: 9}, {x: 2, y: 9}, {x: 2, y: 8.5}, {x: 0, y: 8.5}], edges: ['abuts', 'gable', 'eaves', 'gable', 'eaves', 'gable'], pitch: 35.75388725443675},
    faces: [
      face(4, 35.75388725443675, [[4, 8.5, 0], [0, 8.5, 0], [0, 6, 1.8], [4, 6, 1.8]]),
      face(2, 35.75388725443675, [[4, 9, 0], [2, 9, 0], [2, 8.5, 0.36], [4, 8.5, 0.36]]),
    ],
  },
  {
    name: 'review t1 (T at 45, step 3.8)', fit: 'main', faults: ['inside','step'],
    why: "V4, V6: eaves inside the house under a step",
    input: {ring: [{x: 0, y: 0}, {x: 8.89, y: 3.77}, {x: 6.22, y: 10.06}, {x: 1.02, y: 7.85}, {x: -0.46, y: 11.35}, {x: -2.33, y: 10.56}, {x: -0.85, y: 7.06}, {x: -2.67, y: 6.29}], edges: ['gable', 'eaves', 'eaves', 'gable', 'eaves', 'gable', 'eaves', 'gable'], pitch: 45},
    faces: [
      face(2, 45, [[6.22, 10.06, 0], [1.02, 7.85, 0], [-0.85, 7.06, 0], [-2.67, 6.29, 0], [0, 0, 6.8262], [2.6034, 1.104, 6.8282]]),
      face(1, 45, [[8.89, 3.77, 0], [6.22, 10.06, 0], [2.6034, 1.104, 6.8282]]),
      face(4, 45, [[-0.46, 11.35, 0], [-2.33, 10.56, 0], [-0.85, 7.06, 3.8], [1.02, 7.85, 3.8]]),
    ],
  },
  {
    name: 'review bay1 (bay at 35, step 2.24)', fit: 'main', faults: ['inside','step'],
    why: "V4, V6: as main draws it, eaves inside the house under the step of the bay",
    input: {ring: [{x: 0, y: 0}, {x: 1.21, y: 0.51}, {x: 1.83, y: -0.02}, {x: 4.46, y: 1.1}, {x: 4.52, y: 1.92}, {x: 10.42, y: 4.42}, {x: 7.89, y: 10.38}, {x: -2.53, y: 5.96}], edges: ['eaves', 'gable', 'gable', 'eaves', 'eaves', 'eaves', 'gable', 'gable'], pitch: 35},
    faces: [
      face(4, 35, [[4.52, 1.92, 0], [10.42, 4.42, 0], [1.9309, 7.8525, 4.5324], [-2.53, 5.96, 4.5314], [0, 0, 0], [1.21, 0.51, 0]]),
      face(5, 35, [[10.42, 4.42, 0], [7.89, 10.38, 0], [1.9309, 7.8525, 4.5324]]),
      face(3, 35, [[4.46, 1.1, 0], [4.52, 1.92, 0], [1.21, 0.51, 2.2388], [1.83, -0.02, 1.7783]]),
    ],
  },
  {
    name: 'RAISED', fit: 'main', faults: ['past','plane','raised','step'],
    why: "V3 eaves: a roof drawn above an eaves wall",
    input: {ring: [{x: 4.8, y: -1.6}, {x: 14.7, y: -1.6}, {x: 14.7, y: -0.1}, {x: 15.8, y: 0}, {x: 15.46, y: 3.78}, {x: 14.53, y: 3.7}, {x: 4.8, y: 3.7}], edges: ['eaves', 'eaves', 'gable', 'gable', 'eaves', 'eaves', 'eaves'], pitch: 35},
    faces: [
      face(4, 35, [[14.53, 3.7, 0], [4.8, 3.7, 0], [4.8, 2.863, 0], [7.1273, 0.7273, 1.6296], [8.6301, -0.6518, 2.6819], [15.8, 0, 2.6574], [15.46, 3.78, 0], [14.5317, 3.7001, 0]]),
      face(6, 35, [[4.8, 2.863, 0], [4.8, -1.6, 0], [5.46, -0.94, 0.4621], [8.6301, -0.6518, 2.6819], [7.1273, 0.7273, 1.6296]]),
      face(0, 35, [[4.8, -1.6, 0], [14.7, -1.6, 0], [13.325, -0.225, 0.9628], [8.6301, -0.6518, 0.6639], [5.4602, -0.94, 0.4621]]),
      face(1, 35, [[14.7, -1.6, 0], [14.7, -0.1, 0], [13.325, -0.225, 0.9628]]),
    ],
  },
  {
    name: 'RAISED G gable', fit: 'main', faults: ['past','plane','raised'],
    why: "V3 eaves: today's named fix for RAISED is not sound",
    input: {ring: [{x: 4.8, y: -1.6}, {x: 14.7, y: -1.6}, {x: 14.7, y: -0.1}, {x: 15.8, y: 0}, {x: 15.46, y: 3.78}, {x: 14.53, y: 3.7}, {x: 4.8, y: 3.7}], edges: ['eaves', 'eaves', 'gable', 'gable', 'eaves', 'eaves', 'gable'], pitch: 35},
    faces: [
      face(4, 35, [[14.53, 3.7, 0], [4.8, 3.7, 0], [4.8, -1, 2.695], [15.8, 0, 2.6574], [15.46, 3.78, 0], [14.5317, 3.7001, 0]]),
      face(0, 35, [[4.8, -1.6, 0], [14.7, -1.6, 0], [13.325, -0.225, 0.9628], [4.8, -1, 0.4201]]),
      face(1, 35, [[14.7, -1.6, 0], [14.7, -0.1, 0], [13.325, -0.225, 0.9628]]),
    ],
  },
  {
    name: 'review t1 (T at 45, step 3.8)', fit: '45-degree branch', faults: ['past'],
    why: "V5 (ii): a strip from a part's end wall carried across the house",
    input: {ring: [{x: 0, y: 0}, {x: 8.89, y: 3.77}, {x: 6.22, y: 10.06}, {x: 1.02, y: 7.85}, {x: -0.46, y: 11.35}, {x: -2.33, y: 10.56}, {x: -0.85, y: 7.06}, {x: -2.67, y: 6.29}], edges: ['gable', 'eaves', 'eaves', 'gable', 'eaves', 'gable', 'eaves', 'gable'], pitch: 45},
    faces: [
      face(1, 45, [[8.89, 3.77, -0.0003], [6.22, 10.06, 0], [3.2219, 2.643, 5.6576], [3.6796, 1.5604, 5.6592]]),
      face(6, 45, [[-0.8504, 7.0614, 0], [-2.67, 6.29, -0.0002], [0, 0, 6.833], [1.8107, 0.7679, 6.833]]),
      face(2, 45, [[6.22, 10.06, -0.0002], [1.0185, 7.854, 0], [3.2219, 2.643, 5.6576]]),
      face(4, 45, [[-0.46, 11.35, 0.0002], [-2.33, 10.56, 0.0004], [1.8107, 0.7679, 10.632], [3.6796, 1.5604, 10.629]]),
    ],
  },
  {
    name: 'eaves wall end 3 8,6.6 2,3 0 gabled common full', fit: 'main', faults: ['gable','plane'],
    why: "V3 gable: a hip on a wall the assessor made a gable",
    input: {ring: [{x: -0.1, y: 8.44}, {x: 0, y: 6.52}, {x: 0, y: 0}, {x: 8, y: 0}, {x: 8, y: 6.6}, {x: 3, y: 6.6}, {x: 2.9, y: 8.6}], edges: ['eaves', 'gable', 'eaves', 'gable', 'eaves', 'eaves', 'gable'], pitch: 24.44395478041654},
    faces: [
      face(0, 24.44395478041654, [[0, 6.52, 0], [0, 0, 0], [0.3396, 0, 0], [3.4722, 3.3, 1.5], [1.5745, 5.1014, 0.6812], [1.4, 8.52, 0.6828], [-0.1, 8.44, 0], [-0.0042, 6.6, 0]]),
      face(2, 24.44395478041654, [[0.3396, 0, 0], [8, 0, 0], [8, 3.3, 1.5], [3.4722, 3.3, 1.5]]),
      face(4, 24.44395478041654, [[8, 6.6, 0], [2.9998, 6.6, 0], [1.5745, 5.1016, 0.6811], [3.4722, 3.3, 1.5], [8, 3.3, 1.5]]),
      face(5, 24.44395478041654, [[2.9998, 6.6, 0], [2.9, 8.6, 0], [1.4, 8.52, 0.6828], [1.5745, 5.1016, 0.6812]]),
    ],
  },
  {
    name: 'gable end centre 45 10,6.6 3,4 0 gabled common full', fit: 'main', faults: ['step'],
    why: "V6: a one-slope triangle, a part turned 45 degrees with a gabled end",
    input: {ring: [{x: 0, y: 0}, {x: 10, y: 0}, {x: 10, y: 1.3}, {x: 12.12, y: 3.42}, {x: 10, y: 5.54}, {x: 10, y: 6.6}, {x: 0, y: 6.6}], edges: ['eaves', 'gable', 'eaves', 'gable', 'gable', 'eaves', 'gable'], pitch: 24.44395478041654},
    faces: [
      face(5, 24.44395478041654, [[10, 6.6, 0], [0, 6.6, 0], [0, 3.3, 1.5], [10, 3.3, 1.5]]),
      face(0, 24.44395478041654, [[0, 0, 0], [10, 0, 0], [10, 3.3, 1.5], [0, 3.3, 1.5]]),
      face(2, 24.44395478041654, [[10, 1.3, 0], [12.12, 3.42, 0], [10, 5.54, 1.3628]]),
    ],
  },
  {
    name: 'gable end end 5 10,6.6 3,4 0 gabled loft 45', fit: 'main', faults: ['plane','raised'],
    why: "V3 eaves: two walls 5 degrees off one line share one plane",
    input: {ring: [{x: 0, y: 0}, {x: 10, y: 0}, {x: 10, y: 2.6}, {x: 12.99, y: 2.86}, {x: 12.64, y: 6.85}, {x: 9.83, y: 6.6}, {x: 0, y: 6.6}], edges: ['eaves', 'gable', 'eaves', 'gable', 'eaves', 'eaves', 'gable'], pitch: 45},
    faces: [
      face(4, 45, [[9.83, 6.6, 0], [0, 6.6, 0], [0, 2.8571, 2.8571], [9.9765, 3.3, 3.3]]),
      face(4, 45, [[12.64, 6.85, 0], [9.8311, 6.6001, 0], [9.9199, 4.6003, 1.9998], [12.815, 4.855, 2.0027]]),
      face(5, 45, [[9.8311, 6.6001, 0], [9.83, 6.6, 0], [9.9765, 3.3, 3.3], [10, 3.3, 3.3], [10, 4.6038, 1.9962], [9.9199, 4.6003, 1.9997]]),
      face(0, 45, [[0, 0, 0], [10, 0, 0], [10, 3.3, 3.3], [9.9765, 3.3, 3.3], [0, 2.8571, 2.8571]]),
      face(2, 45, [[10, 2.6, 0], [12.99, 2.86, 0], [12.815, 4.855, 2.0027], [9.9199, 4.6003, 1.9998], [10, 4.6038, 1.9963]]),
    ],
  },
  {
    name: 'gable end start -20 10,6.6 3,4 23 half-hip WHOLE', fit: 'main', faults: [],
    why: "watertight: a ridge corner 5 cm high, a crack in line with the half-hip's step, read as a crack", cracked: true,
    input: {ring: [{x: -2.58, y: 6.08}, {x: 0, y: 0}, {x: 9.21, y: 3.91}, {x: 12.2, y: 4.06}, {x: 11.99, y: 8.06}, {x: 7.54, y: 7.83}, {x: 6.63, y: 9.98}], edges: ['half-hip', 'eaves', 'eaves', 'half-hip', 'eaves', 'half-hip', 'eaves'], pitch: 29.054604099077146, halfHipHeight: 1.2},
    faces: [
      face(5, 29.054604099077146, [[8.3659, 5.8918, 1.2468], [7.54, 7.83, 1.2], [7.4717, 7.991, 1.2], [6.8669, 6.4985, 1.8325]]),
      face(6, 29.054604099077146, [[6.63, 9.98, 0], [-2.58, 6.08, 0], [-1.7362, 4.0916, 1.2], [-0.2385, 3.4857, 1.8344], [6.8669, 6.4985, 1.8325], [7.4717, 7.991, 1.2]]),
      face(0, 29.054604099077146, [[-1.7362, 4.0916, 1.2], [-0.8436, 1.9882, 1.2], [-0.2385, 3.4857, 1.8344]]),
      face(1, 29.054604099077146, [[0, 0, 0], [9.21, 3.91, 0], [8.3659, 5.8918, 1.1968], [6.8669, 6.4985, 1.8325], [-0.2385, 3.4857, 1.8344], [-0.8436, 1.9882, 1.2]]),
      face(2, 29.054604099077146, [[9.21, 3.91, 0], [12.2, 4.06, 0], [12.0947, 6.06, 1.1127], [8.375, 5.8704, 1.1111]]),
      face(4, 29.054604099077146, [[11.99, 8.06, 0], [7.54, 7.83, 0], [8.3659, 5.8918, 1.0989], [8.375, 5.8704, 1.1111], [12.0947, 6.06, 1.1127]]),
    ],
  },
  {
    name: 'eaves wall end 30 8,6.6 2,3 23 hipped common full', fit: 'main', faults: ['inside'],
    why: "V4: a level eaves line inside the house, read whole across the corners that lie in line on it",
    input: {ring: [{x: -3.22, y: 6.06}, {x: -2.26, y: 5.34}, {x: 0, y: 0}, {x: 7.36, y: 3.13}, {x: 4.79, y: 9.2}, {x: 0.18, y: 7.25}, {x: -1.41, y: 8.45}], edges: ['eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves'], pitch: 24.42371400982195},
    faces: [
      face(1, 24.42371400982195, [[-2.5745, 6.0839, 0], [0, 0, 0], [1.7512, 4.3308, 1.4987], [-1.7412, 5.7462, 0.2887], [-1.0392, 6.2956, 0.6795], [-1.126, 6.4069, 0.6629], [-2.7994, 6.6154, 0], [-2.6662, 6.3006, 0], [-2.6012, 6.147, 0]]),
      face(2, 24.42371400982195, [[0, 0, 0], [7.36, 3.13, 0], [3.0378, 4.8766, 1.4981], [1.7512, 4.3308, 1.4987]]),
      face(3, 24.42371400982195, [[7.36, 3.13, 0], [4.79, 9.2, 0], [3.0378, 4.8766, 1.4981]]),
      face(4, 24.42371400982195, [[4.79, 9.2, 0], [0.1804, 7.2496, 0], [-0.0314, 5.5377, 0.6785], [-1.7411, 5.7463, 0.2887], [1.7512, 4.3308, 1.4987], [3.0378, 4.8766, 1.4981]]),
      face(5, 24.42371400982195, [[0.1804, 7.2496, 0], [-1.41, 8.45, 0], [-1.126, 6.4069, 0.6629], [-1.0392, 6.2956, 0.6795], [-0.0314, 5.5377, 0.6786]]),
      face(6, 24.42371400982195, [[-2.7994, 6.6154, 0], [-3.22, 6.06, 0], [-2.6012, 6.147, 0.2002]]),
      face(6, 24.42371400982195, [[-1.41, 8.45, 0], [-2.7994, 6.6154, 0], [-1.126, 6.4069, 0.6629]]),
      face(0, 24.42371400982195, [[-3.22, 6.06, 0], [-2.26, 5.34, 0], [-2.6012, 6.147, 0.2002]]),
      face(0, 24.42371400982195, [[-1.7411, 5.7463, 0.2888], [-0.0314, 5.5377, 0.6786], [-1.0392, 6.2956, 0.6795]]),
    ],
  },
];
