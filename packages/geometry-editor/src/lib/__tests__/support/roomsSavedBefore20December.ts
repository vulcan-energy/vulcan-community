// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Rooms in the roof as the last release before 19 December 2026 12:34 (commit 2b3574d7, writer 19) drew them, for the open-fix tests in roofPart.test.ts.
// Each state is today's draw of the same plan (the test draws it) with that release's elements in place of today's:
// `rows`, each element as it drew it, by the table it is in, in today's save text; `gone`, today's elements it did not draw.
// That release ended a room square at a junction, under another wing's roof over its lines, and short of a strip
// for a piece of a turned wing beside it.
import { parseCsvToGeometry } from '../../../geometry/io/parseCsvToGeometry';
import type { createGeometryStore } from '../../../stores/geometryStore';

type Saved = { rows: Partial<Record<'Exposed Elements' | 'Non-Exposed Elements', readonly string[]>>; gone: readonly string[] };

export const ROOMS_SAVED_BEFORE_20_DECEMBER: Record<'stepped' | 'slantLoftWalls' | 'slantPastJunction' | 'turned45' | 'turned10', Saved> = {
  stepped: {
    rows: {
      'Exposed Elements': [
        "Roof 1 Rear E slope,Zone 1,BuildingElementOpaque,4.94,24.44,1.5,3.3,0,3.35,FALSE,FALSE,,\"5.000,6.000,1.000|2.000,3.000,1.000|5.000,3.000,1.000\",\"{\"\"_slope_pitch_axis\"\":\"\"orientation\"\",\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"slope:Rear E\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
      ],
    },
    gone: [],
  },
  slantLoftWalls: {
    rows: {
      'Exposed Elements': [
        "Front,Zone 1,BuildingElementOpaque,24.53,90,9,2.72,0,0,,FALSE,,\"0.000,0.000,0.000|8.285,3.517,0.000\",\"{\"\"geometry_face\"\":{\"\"kind\"\":\"\"profiled-line-face\"\",\"\"top_profile\"\":[{\"\"t\"\":0,\"\"h\"\":2.75},{\"\"t\"\":0.899939,\"\"h\"\":2.75},{\"\"t\"\":0.89994,\"\"h\"\":2.5},{\"\"t\"\":1,\"\"h\"\":2.5}],\"\"bottom_profile\"\":[{\"\"t\"\":0,\"\"h\"\":0},{\"\"t\"\":1,\"\"h\"\":0}],\"\"set_by\"\":\"\"floor-zone\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Rear,Zone 1,BuildingElementOpaque,24.53,90,9,2.72,0,0,,FALSE,,\"5.706,9.592,0.000|-2.579,6.075,0.000\",\"{\"\"geometry_face\"\":{\"\"kind\"\":\"\"profiled-line-face\"\",\"\"top_profile\"\":[{\"\"t\"\":0,\"\"h\"\":2.5},{\"\"t\"\":0.10005,\"\"h\"\":2.5},{\"\"t\"\":0.100051,\"\"h\"\":2.75},{\"\"t\"\":1,\"\"h\"\":2.75}],\"\"bottom_profile\"\":[{\"\"t\"\":0,\"\"h\"\":0},{\"\"t\"\":1,\"\"h\"\":0}],\"\"set_by\"\":\"\"floor-zone\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Front void slope,Zone 1,BuildingElementOpaque,2.43,29.54,8.1,0.34,157,3.18,TRUE,FALSE,,\"0.000,0.000,1.000|7.456,3.165,1.000|7.339,3.441,1.000|-0.117,0.276,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"void:Front\"\",\"\"shape\"\":\"\"gable\"\",\"\"parameters\"\":{\"\"level\"\":0,\"\"at\"\":{\"\"x\"\":2.51,\"\"y\"\":4.324},\"\"use\"\":\"\"room\"\",\"\"maxCeilingHeight\"\":2.3,\"\"kneeWallHeight\"\":0.6,\"\"edges\"\":{\"\"East\"\":\"\"gable\"\",\"\"Ext A E\"\":\"\"gable\"\",\"\"Ext B E\"\":\"\"gable\"\"},\"\"roomWing\"\":\"\"Party\"\",\"\"roomWalls\"\":\"\"set-in\"\",\"\"roomWidth\"\":6,\"\"outline\"\":[{\"\"x\"\":-2.579,\"\"y\"\":6.075},{\"\"x\"\":0,\"\"y\"\":0},{\"\"x\"\":8.285,\"\"y\"\":3.517},{\"\"x\"\":7.698,\"\"y\"\":4.897},{\"\"x\"\":6.849,\"\"y\"\":4.537},{\"\"x\"\":5.595,\"\"y\"\":7.372},{\"\"x\"\":6.487,\"\"y\"\":7.751},{\"\"x\"\":5.706,\"\"y\"\":9.592}],\"\"eaves\"\":2.75},\"\"bundle_name\"\":\"\"Roof 1\"\",\"\"room_slopes\"\":\"\"dual\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Front slope,Zone 1,BuildingElementOpaque,27.84,29.54,8.07,3.45,157,3.35,FALSE,FALSE,,\"-0.117,0.276,1.000|7.339,3.441,1.000|7.163,3.855,1.000|7.153,3.851,1.000|6.121,6.183,1.000|-1.289,3.037,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"slope:Front\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Front slope over the loft,Zone 1,BuildingElementOpaque,0.68,29.54,0.9,0.86,157,3.18,TRUE,FALSE,,\"7.456,3.165,1.000|8.285,3.517,1.000|7.992,4.207,1.000|7.163,3.855,1.000\",\"{\"\"_slope_pitch_axis\"\":\"\"orientation\"\",\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"loft:Front\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Ext A N slope over the loft,Zone 1,BuildingElementOpaque,0.68,29.54,0.9,0.86,337,3.18,TRUE,FALSE,,\"7.698,4.897,1.000|6.870,4.546,1.000|7.163,3.855,1.000|7.992,4.207,1.000\",\"{\"\"_slope_pitch_axis\"\":\"\"orientation\"\",\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"loft:Ext A N\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Ext B S void slope,Zone 1,BuildingElementOpaque,0.02,29.54,0.07,0.34,157,3.18,TRUE,FALSE,,\"5.595,7.372,1.000|5.659,7.399,1.000|5.542,7.675,1.000|5.473,7.646,1.000\",\"{\"\"_slope_pitch_axis\"\":\"\"orientation\"\",\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"void:Ext B S\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Ext B S slope,Zone 1,BuildingElementOpaque,0.06,29.54,0.08,0.81,157,3.35,FALSE,FALSE,,\"5.473,7.646,1.000|5.542,7.675,1.000|5.268,8.320,1.000|5.190,8.286,1.000\",\"{\"\"_slope_pitch_axis\"\":\"\"orientation\"\",\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"slope:Ext B S\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Ext B S slope over the loft,Zone 1,BuildingElementOpaque,0.9,29.54,0.9,1.15,157,3.18,TRUE,FALSE,,\"5.659,7.399,1.000|6.487,7.751,1.000|6.096,8.671,1.000|5.268,8.320,1.000\",\"{\"\"_slope_pitch_axis\"\":\"\"orientation\"\",\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"loft:Ext B S\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Rear void slope,Zone 1,BuildingElementOpaque,2.43,29.54,8.1,0.34,337,3.18,TRUE,FALSE,,\"4.877,9.240,1.000|-2.579,6.075,1.000|-2.462,5.799,1.000|4.995,8.964,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"void:Rear\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Rear slope,Zone 1,BuildingElementOpaque,27.76,29.54,8.05,3.45,337,3.35,FALSE,FALSE,,\"4.995,8.964,1.000|-2.462,5.799,1.000|-1.289,3.037,1.000|6.121,6.183,1.000|5.190,8.286,1.000|5.268,8.320,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"slope:Rear\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Rear slope over the loft,Zone 1,BuildingElementOpaque,0.9,29.54,0.9,1.15,337,3.18,TRUE,FALSE,,\"5.706,9.592,1.000|4.877,9.240,1.000|5.268,8.320,1.000|6.096,8.671,1.000\",\"{\"\"_slope_pitch_axis\"\":\"\"orientation\"\",\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"loft:Rear\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 East wall,Zone 1,BuildingElementOpaque,0.28,90,0.7,0.4,66.11,3.35,,FALSE,,\"5.473,7.646,1.000|5.190,8.286,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"cheek:Rear:step\"\",\"\"shape\"\":\"\"gable\"\"},\"\"geometry_face\"\":{\"\"kind\"\":\"\"profiled-line-face\"\",\"\"top_profile\"\":[{\"\"t\"\":0,\"\"h\"\":0.79},{\"\"t\"\":1,\"\"h\"\":0.4}],\"\"bottom_profile\"\":[{\"\"t\"\":0,\"\"h\"\":0},{\"\"t\"\":1,\"\"h\"\":0.4}]},\"\"_name_auto_sync\"\":false}\"",
      ],
      'Non-Exposed Elements': [
        "Roof 1 Front knee wall,Zone 1,BuildingElementAdjacentUnconditionedSpace_Simple,4.86,90,8.1,0.6,2.75,,\"-0.117,0.276,1.000|7.339,3.441,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"knee:Front:set-in\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Ext B S knee wall,Zone 1,BuildingElementAdjacentUnconditionedSpace_Simple,0.04,90,0.07,0.6,2.75,,\"5.473,7.646,1.000|5.542,7.675,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"knee:Ext B S:set-in\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Rear knee wall,Zone 1,BuildingElementAdjacentUnconditionedSpace_Simple,4.86,90,8.1,0.6,2.75,,\"4.995,8.964,1.000|-2.462,5.799,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"knee:Rear:set-in\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 wall to the loft 2,Zone 1,BuildingElementAdjacentUnconditionedSpace_Simple,1.12,90,1.4,0.8,2.75,,\"5.542,7.675,1.000|4.995,8.964,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"gable:loft:2\"\",\"\"shape\"\":\"\"gable\"\"},\"\"geometry_face\"\":{\"\"kind\"\":\"\"profiled-line-face\"\",\"\"top_profile\"\":[{\"\"t\"\":0,\"\"h\"\":0.6},{\"\"t\"\":0.5,\"\"h\"\":1},{\"\"t\"\":1,\"\"h\"\":0.6}],\"\"bottom_profile\"\":[{\"\"t\"\":0,\"\"h\"\":0},{\"\"t\"\":1,\"\"h\"\":0}]},\"\"_name_auto_sync\"\":false}\"",
      ],
    },
    gone: ["Roof 1 wall to the loft"],
  },
  slantPastJunction: {
    rows: {
      'Exposed Elements': [
        "Ext S,Zone 1,BuildingElementOpaque,2.55,90,1,2.55,0,0,,FALSE,,\"5.567,7.360,0.000|6.487,7.751,0.000\",\"{\"\"geometry_face\"\":{\"\"kind\"\":\"\"profiled-line-face\"\",\"\"top_profile\"\":[{\"\"t\"\":0,\"\"h\"\":2.75},{\"\"t\"\":0.199932,\"\"h\"\":2.75},{\"\"t\"\":0.199933,\"\"h\"\":2.5},{\"\"t\"\":1,\"\"h\"\":2.5}],\"\"bottom_profile\"\":[{\"\"t\"\":0,\"\"h\"\":0},{\"\"t\"\":1,\"\"h\"\":0}],\"\"set_by\"\":\"\"floor-zone\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Rear,Zone 1,BuildingElementOpaque,24.55,90,9,2.73,0,0,,FALSE,,\"5.706,9.592,0.000|-2.579,6.075,0.000\",\"{\"\"geometry_face\"\":{\"\"kind\"\":\"\"profiled-line-face\"\",\"\"top_profile\"\":[{\"\"t\"\":0,\"\"h\"\":2.5},{\"\"t\"\":0.088961,\"\"h\"\":2.5},{\"\"t\"\":0.088962,\"\"h\"\":2.75},{\"\"t\"\":1,\"\"h\"\":2.75}],\"\"bottom_profile\"\":[{\"\"t\"\":0,\"\"h\"\":0},{\"\"t\"\":1,\"\"h\"\":0}],\"\"set_by\"\":\"\"floor-zone\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Ext S void slope,Zone 1,BuildingElementOpaque,0.06,29.54,0.21,0.35,157,3.18,TRUE,FALSE,,\"5.567,7.360,1.000|5.751,7.438,1.000|5.633,7.714,1.000|5.438,7.631,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"void:Ext S\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Ext S slope,Zone 1,BuildingElementOpaque,0.18,29.54,0.23,0.81,157,3.35,FALSE,FALSE,,\"5.438,7.631,1.000|5.633,7.714,1.000|5.360,8.358,1.000|5.136,8.264,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"slope:Ext S\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Ext S slope over the loft,Zone 1,BuildingElementOpaque,0.8,29.54,0.8,1.15,157,3.18,TRUE,FALSE,,\"5.751,7.438,1.000|6.487,7.751,1.000|6.097,8.671,1.000|5.360,8.358,1.000\",\"{\"\"_slope_pitch_axis\"\":\"\"orientation\"\",\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"loft:Ext S\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Rear void slope,Zone 1,BuildingElementOpaque,2.46,29.54,8.2,0.34,337,3.18,TRUE,FALSE,,\"4.969,9.279,1.000|-2.579,6.075,1.000|-2.462,5.799,1.000|5.086,9.003,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"void:Rear\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Rear slope,Zone 1,BuildingElementOpaque,27.77,29.54,8.05,3.45,337,3.35,FALSE,FALSE,,\"5.086,9.003,1.000|-2.462,5.799,1.000|-1.289,3.037,1.000|6.127,6.185,1.000|5.136,8.264,1.000|5.360,8.358,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"slope:Rear\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Rear slope over the loft,Zone 1,BuildingElementOpaque,0.8,29.54,0.8,1.15,337,3.18,TRUE,FALSE,,\"5.706,9.592,1.000|4.969,9.279,1.000|5.360,8.358,1.000|6.097,8.671,1.000\",\"{\"\"_slope_pitch_axis\"\":\"\"orientation\"\",\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"loft:Rear\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 East wall,Zone 1,BuildingElementOpaque,0.28,90,0.7,0.4,64.51,3.35,,FALSE,,\"5.438,7.631,1.000|5.136,8.264,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"cheek:Rear:step\"\",\"\"shape\"\":\"\"gable\"\"},\"\"geometry_face\"\":{\"\"kind\"\":\"\"profiled-line-face\"\",\"\"top_profile\"\":[{\"\"t\"\":0,\"\"h\"\":0.79},{\"\"t\"\":1,\"\"h\"\":0.4}],\"\"bottom_profile\"\":[{\"\"t\"\":0,\"\"h\"\":0},{\"\"t\"\":1,\"\"h\"\":0.4}]},\"\"_name_auto_sync\"\":false}\"",
      ],
      'Non-Exposed Elements': [
        "Roof 1 Ext S knee wall,Zone 1,BuildingElementAdjacentUnconditionedSpace_Simple,0.13,90,0.21,0.6,2.75,,\"5.438,7.631,1.000|5.633,7.714,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"knee:Ext S:set-in\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Rear knee wall,Zone 1,BuildingElementAdjacentUnconditionedSpace_Simple,4.92,90,8.2,0.6,2.75,,\"5.086,9.003,1.000|-2.462,5.799,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"knee:Rear:set-in\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 wall to the loft,Zone 1,BuildingElementAdjacentUnconditionedSpace_Simple,1.12,90,1.4,0.8,2.75,,\"5.633,7.714,1.000|5.086,9.003,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"gable:loft\"\",\"\"shape\"\":\"\"gable\"\"},\"\"geometry_face\"\":{\"\"kind\"\":\"\"profiled-line-face\"\",\"\"top_profile\"\":[{\"\"t\"\":0,\"\"h\"\":0.6},{\"\"t\"\":0.5,\"\"h\"\":1},{\"\"t\"\":1,\"\"h\"\":0.6}],\"\"bottom_profile\"\":[{\"\"t\"\":0,\"\"h\"\":0},{\"\"t\"\":1,\"\"h\"\":0}]},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 wall to the loft 2,Zone 1,BuildingElementAdjacentUnconditionedSpace_Simple,0.44,90,0.3,1.48,2.75,,\"5.567,7.360,1.000|5.438,7.631,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"gable:loft:2\"\",\"\"shape\"\":\"\"gable\"\"},\"\"geometry_face\"\":{\"\"kind\"\":\"\"profiled-line-face\"\",\"\"top_profile\"\":[{\"\"t\"\":0,\"\"h\"\":1.56},{\"\"t\"\":1,\"\"h\"\":1.39}],\"\"bottom_profile\"\":[{\"\"t\"\":0,\"\"h\"\":0},{\"\"t\"\":1,\"\"h\"\":0}]},\"\"_name_auto_sync\"\":false}\"",
      ],
    },
    gone: [],
  },
  turned45: {
    rows: {
      'Exposed Elements': [
        "Front,Zone 1,BuildingElementOpaque,21.57,90,8,2.7,0,0,,FALSE,,\"0.000,0.000,0.000|7.360,3.130,0.000\",\"{\"\"geometry_face\"\":{\"\"kind\"\":\"\"profiled-line-face\"\",\"\"top_profile\"\":[{\"\"t\"\":0,\"\"h\"\":2.75},{\"\"t\"\":0.790204,\"\"h\"\":2.75},{\"\"t\"\":0.790205,\"\"h\"\":2.5},{\"\"t\"\":1,\"\"h\"\":2.5}],\"\"bottom_profile\"\":[{\"\"t\"\":0,\"\"h\"\":0},{\"\"t\"\":1,\"\"h\"\":0}],\"\"set_by\"\":\"\"floor-zone\"\"},\"\"_name_auto_sync\"\":false}\"",
        "East,Zone 1,BuildingElementOpaque,11.48,90,4.59,2.5,0,0,,FALSE,,\"7.360,3.130,0.000|5.570,7.360,0.000\",\"{\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Front void slope,Zone 1,BuildingElementOpaque,1.9,29.54,6.32,0.34,156.96,3.18,TRUE,FALSE,,\"0.000,0.000,1.000|5.814,2.472,1.000|5.709,2.753,1.000|-0.117,0.276,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"void:Front\"\",\"\"shape\"\":\"\"gable\"\",\"\"parameters\"\":{\"\"level\"\":0,\"\"at\"\":{\"\"x\"\":2.51,\"\"y\"\":4.32},\"\"use\"\":\"\"room\"\",\"\"maxCeilingHeight\"\":2.3,\"\"kneeWallHeight\"\":0.6,\"\"edges\"\":{\"\"East\"\":\"\"gable\"\",\"\"Ext E\"\":\"\"gable\"\"},\"\"roomWing\"\":\"\"Party\"\",\"\"roomWalls\"\":\"\"set-in\"\",\"\"roomWidth\"\":6,\"\"outline\"\":[{\"\"x\"\":-2.58,\"\"y\"\":6.08},{\"\"x\"\":0,\"\"y\"\":0},{\"\"x\"\":7.36,\"\"y\"\":3.13},{\"\"x\"\":5.57,\"\"y\"\":7.36},{\"\"x\"\":5.94,\"\"y\"\":8.29},{\"\"x\"\":4.09,\"\"y\"\":9.04},{\"\"x\"\":3.71,\"\"y\"\":8.11}],\"\"eaves\"\":2.75},\"\"bundle_name\"\":\"\"Roof 1\"\",\"\"room_slopes\"\":\"\"dual\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Front slope,Zone 1,BuildingElementOpaque,20.95,29.54,6.08,3.44,156.96,3.35,FALSE,FALSE,,\"-0.117,0.276,1.000|5.709,2.753,1.000|4.762,5.291,1.000|-1.287,3.034,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"slope:Front\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Front slope over the loft,Zone 1,BuildingElementOpaque,4.8,29.54,1.6,3.45,156.96,3.18,TRUE,FALSE,,\"5.814,2.472,1.000|7.360,3.130,1.000|6.215,5.834,1.000|4.762,5.291,1.000\",\"{\"\"_slope_pitch_axis\"\":\"\"orientation\"\",\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"loft:Front\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Ext S slope over the loft,Zone 1,BuildingElementOpaque,0.84,29.54,0.84,1.16,111.72,3.18,TRUE,FALSE,,\"5.570,7.360,1.000|5.940,8.290,1.000|5.018,8.664,1.000|5.015,8.665,1.000|4.463,7.297,1.000|5.275,8.057,1.000|5.331,7.923,1.000\",\"{\"\"_slope_pitch_axis\"\":\"\"orientation\"\",\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"loft:Ext S\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Ext N slope over the loft,Zone 1,BuildingElementOpaque,1.24,29.54,1.23,1.16,292.24,3.18,TRUE,FALSE,,\"4.090,9.040,1.000|3.710,8.110,1.000|4.463,7.297,1.000|5.015,8.665,1.000\",\"{\"\"_slope_pitch_axis\"\":\"\"orientation\"\",\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"loft:Ext N\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Rear void slope,Zone 1,BuildingElementOpaque,1.98,29.54,6.59,0.34,342.11,3.18,TRUE,FALSE,,\"3.710,8.110,1.000|-2.580,6.080,1.000|-2.463,5.803,1.000|3.815,7.830,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"void:Rear\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Rear slope,Zone 1,BuildingElementOpaque,21.42,29.54,6.22,3.44,342.11,3.35,FALSE,FALSE,,\"3.815,7.830,1.000|-2.463,5.803,1.000|-1.287,3.034,1.000|4.762,5.291,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"slope:Rear\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Rear slope over the loft,Zone 1,BuildingElementOpaque,3.43,29.54,1.14,3.45,342.11,3.18,TRUE,FALSE,,\"4.762,5.291,1.000|6.215,5.834,1.000|5.275,8.057,1.000|4.463,7.297,1.000|3.710,8.110,1.000\",\"{\"\"_slope_pitch_axis\"\":\"\"orientation\"\",\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"loft:Rear\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
      ],
      'Non-Exposed Elements': [
        "Roof 1 Front knee wall,Zone 1,BuildingElementAdjacentUnconditionedSpace_Simple,3.8,90,6.33,0.6,2.75,,\"-0.117,0.276,1.000|5.709,2.753,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"knee:Front:set-in\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Rear knee wall,Zone 1,BuildingElementAdjacentUnconditionedSpace_Simple,3.96,90,6.6,0.6,2.75,,\"3.815,7.830,1.000|-2.463,5.803,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"knee:Rear:set-in\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 wall to the loft,Zone 1,BuildingElementAdjacentUnconditionedSpace_Simple,7.4,90,5.42,1.37,2.75,,\"5.709,2.753,1.000|3.815,7.830,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"gable:loft\"\",\"\"shape\"\":\"\"gable\"\"},\"\"geometry_face\"\":{\"\"kind\"\":\"\"profiled-line-face\"\",\"\"top_profile\"\":[{\"\"t\"\":0,\"\"h\"\":0.6},{\"\"t\"\":0.5,\"\"h\"\":2.13},{\"\"t\"\":1,\"\"h\"\":0.6}],\"\"bottom_profile\"\":[{\"\"t\"\":0,\"\"h\"\":0},{\"\"t\"\":1,\"\"h\"\":0}]},\"\"_name_auto_sync\"\":false}\"",
      ],
    },
    gone: ["Roof 1 East gable"],
  },
  turned10: {
    rows: {
      'Exposed Elements': [
        "Ext N,Zone 1,BuildingElementOpaque,2.58,90,1,2.59,0,0,,FALSE,,\"5.320,9.580,0.000|4.480,9.040,0.000\",\"{\"\"geometry_face\"\":{\"\"kind\"\":\"\"profiled-line-face\"\",\"\"top_profile\"\":[{\"\"t\"\":0,\"\"h\"\":2.5},{\"\"t\"\":0.648327,\"\"h\"\":2.5},{\"\"t\"\":0.648328,\"\"h\"\":2.75},{\"\"t\"\":1,\"\"h\"\":2.75}],\"\"bottom_profile\"\":[{\"\"t\"\":0,\"\"h\"\":0},{\"\"t\"\":1,\"\"h\"\":0}],\"\"set_by\"\":\"\"floor-zone\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Ext S slope over the loft,Zone 1,BuildingElementOpaque,0.91,29.54,0.91,1.15,147.28,3.18,TRUE,FALSE,,\"5.573,7.362,1.000|6.410,7.900,1.000|5.865,8.740,1.000|5.178,8.298,1.000\",\"{\"\"_slope_pitch_axis\"\":\"\"orientation\"\",\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"loft:Ext S\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Ext N void slope,Zone 1,BuildingElementOpaque,0.1,29.54,0.33,0.35,327.27,3.18,TRUE,FALSE,,\"4.576,9.102,1.000|4.480,9.040,1.000|4.621,8.772,1.000|4.902,8.952,1.000|4.799,9.196,1.000\",\"{\"\"_slope_pitch_axis\"\":\"\"orientation\"\",\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"void:Ext N\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Ext N slope,Zone 1,BuildingElementOpaque,0.25,29.54,0.16,1.61,327.27,3.35,FALSE,FALSE,,\"4.902,8.952,1.000|4.621,8.772,1.000|4.948,8.151,1.000|5.183,8.274,1.000|5.450,7.642,1.000|5.454,7.644,1.000|5.178,8.298,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"slope:Ext N\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 Ext N slope over the loft,Zone 1,BuildingElementOpaque,0.73,29.54,0.73,1.15,327.27,3.18,TRUE,FALSE,,\"5.320,9.580,1.000|4.782,9.234,1.000|5.178,8.298,1.000|5.865,8.740,1.000\",\"{\"\"_slope_pitch_axis\"\":\"\"orientation\"\",\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"loft:Ext N\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
      ],
      'Non-Exposed Elements': [
        "Roof 1 Ext N knee wall,Zone 1,BuildingElementAdjacentUnconditionedSpace_Simple,0.2,90,0.33,0.6,2.75,,\"4.902,8.952,1.000|4.621,8.772,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"knee:Ext N:set-in\"\",\"\"shape\"\":\"\"gable\"\"},\"\"_name_auto_sync\"\":false}\"",
        "Roof 1 wall to the loft,Zone 1,BuildingElementAdjacentUnconditionedSpace_Simple,1.84,90,1.73,1.07,2.75,,\"5.570,7.360,1.000|4.902,8.952,1.000\",\"{\"\"hemie_bundle\"\":{\"\"kind\"\":\"\"roof\"\",\"\"bundle_id\"\":\"\"roof-0-1\"\",\"\"role\"\":\"\"gable:loft\"\",\"\"shape\"\":\"\"gable\"\"},\"\"geometry_face\"\":{\"\"kind\"\":\"\"profiled-line-face\"\",\"\"top_profile\"\":[{\"\"t\"\":0,\"\"h\"\":1.55},{\"\"t\"\":0.178,\"\"h\"\":1.37},{\"\"t\"\":0.17801,\"\"h\"\":1.37},{\"\"t\"\":0.57497,\"\"h\"\":0.98},{\"\"t\"\":0.57498,\"\"h\"\":1},{\"\"t\"\":1,\"\"h\"\":0.6}],\"\"bottom_profile\"\":[{\"\"t\"\":0,\"\"h\"\":0},{\"\"t\"\":1,\"\"h\"\":0}]},\"\"_name_auto_sync\"\":false}\"",
      ],
    },
    gone: [],
  },
};

/**
 * `store`, holding today's draw, made the model the release saved (`ROOMS_SAVED_BEFORE_20_DECEMBER`), with its writer
 * stamp: every element taken out and put back as that model holds it (a roof's members go with its anchor), so no
 * open fix runs on it. A row or name that today's draw has no place for is an error.
 */
export function asSavedBefore20December(state: keyof typeof ROOMS_SAVED_BEFORE_20_DECEMBER, store: ReturnType<typeof createGeometryStore>) {
  const { rows, gone } = ROOMS_SAVED_BEFORE_20_DECEMBER[state];
  const name = (line: string) => line.split(',')[0]!;
  const unused = new Set([...Object.entries(rows).flatMap(([table, saved]) => saved!.map((row) => `${table}|${name(row)}`)), ...gone]);
  const savedRow = (table: string, line: string) => rows[table as keyof Saved['rows']]?.find((row) => name(row) === name(line));
  let table = '';
  const lines = store.getState().generateCSV().split('\n').flatMap((line, i, all) => {
    // A section's title line: its first cell, the rest blank.
    if (/^[^,]+,*$/.test(line)) table = /^(Exposed|Non-Exposed) Elements$/.test(name(line)) ? name(line) : '';
    if (table && gone.includes(name(line))) return unused.delete(name(line)) ? [] : [line];
    const row = table && savedRow(table, line);
    if (row) unused.delete(`${table}|${name(line)}`);
    // Under a table's column names, the rows today's draw has no element for.
    const added = /^Name,/.test(line) && i > 0 && table ? (rows[table as keyof Saved['rows']] ?? []).filter((r) => !all.some((l) => name(l) === name(r))) : [];
    added.forEach((r) => unused.delete(`${table}|${name(r)}`));
    return [row || line, ...added];
  });
  if (unused.size) throw new Error(`${state}: today's draw has no place for ${[...unused].join(', ')}`);
  if (store.getState().zones.length !== 1) throw new Error(`${state}: the saved rows are for a model with one zone`);
  const { elements } = parseCsvToGeometry(lines.join('\n'));
  const zoneId = store.getState().zones[0]!.id;
  Object.keys(store.getState().elementsById).forEach((id) => store.getState().elementsById[id] && store.getState().removeElement(id));
  store.getState().addElements(elements.map((e) => ({ ...e, id: undefined, zoneId })) as never);
  store.setState({ openFixesWriter: 19 });
  return store;
}
