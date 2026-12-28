// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFiniteNumber } from '../lib/jsonTypes';
import React, { useEffect, useMemo, useState } from 'react';
import ReactDOM from 'react-dom';
import { ModalHeader } from './ModalHeader';
import { DraftSafeNumberInput } from './DraftSafeNumberInput';
import {
  AIR_HEAT_CAPACITY_WH_PER_M3K,
  computeGroundUValueFromElementModel,
  DEFAULT_BASEMENT_VENTILATION_RATE_ACH,
  DEFAULT_WIND_SPEED_MPS_GROUND_U,
  GROUND_FLOOR_TYPE_LABELS,
  groundUWholeBasement,
  parseWindShieldLocation,
} from '../lib/groundFloor';
import { useKeyedState } from '../hooks/useKeyedState';
import { useTargetRules } from '../hooks/useTargetRules';
import { fieldLabel } from '../lib/fieldPresentation';
import { closeOnBackdropClick, notePressOnBackdrop } from '../lib/keyActivation';

interface GroundUValueCalculatorApplyPatch {
  u_value: number;
  /** BS EN ISO 13370 §7.2 ventilation term — stored in extra_json for suspended floors (default 5 m/s, the UK average BR 443 §9.2 gives). */
  wind_speed_mps?: number;
  /** Optional; this modal does not write R_g — edit `thermal_resist_insul` in Advanced Fields (kept for callers that merge patches manually). */
  thermal_resist_insul?: number;
}

interface GroundUValueCalculatorModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** The element's row fields, read by name. */
  currentData: object;
  advancedFieldsData: Record<string, unknown>;
  subtype?: string;
  /** The whole storey's ground floor the U-value takes (`groundUValueBasis`). */
  basis: { totalArea: number | null; perimeter: number | null };
  onApply: (patch: GroundUValueCalculatorApplyPatch) => void;
  /** Under Layers the floor's U-value is this calculation's: nothing to apply but a suspended floor's wind speed. */
  followsCalculation?: boolean;
}

export const GroundUValueCalculatorModal: React.FC<GroundUValueCalculatorModalProps> = ({
  isOpen,
  onClose,
  currentData,
  advancedFieldsData,
  subtype,
  basis,
  onApply,
  followsCalculation = false,
}) => {
  const initialWindInput = String(
    readFiniteNumber(advancedFieldsData?.wind_speed_mps) ?? DEFAULT_WIND_SPEED_MPS_GROUND_U,
  );
  const wholeBasement = groundUWholeBasement(useTargetRules());
  const [windInput, setWindInput] = useKeyedState(
    `${isOpen ? 'open' : 'closed'}\0${initialWindInput}`,
    initialWindInput,
  );
  // The wind speed's text is not a number: no U-value is shown or applied until it is.
  const [windUnreadable, setWindUnreadable] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const model = useMemo(() => {
    const cur = currentData as Readonly<Record<string, unknown>>;
    const totalArea = basis.totalArea ?? readFiniteNumber(cur.total_area);
    const perimeter = basis.perimeter ?? readFiniteNumber(cur.perimeter);
    const thicknessWalls = readFiniteNumber(cur.thickness_walls);
    const rFloor = readFiniteNumber(advancedFieldsData?.thermal_resistance_floor_construction);
    const depthBasementFloorM = readFiniteNumber(cur.depth_basement_floor);
    const readGroundField = (key: string): number | null =>
      readFiniteNumber(advancedFieldsData?.[key]) ?? readFiniteNumber(cur[key]);
    const thermalTransmittanceFloorAboveBasement = readGroundField('thermal_transm_envi_base');
    const thermalTransmBasementWalls = readGroundField('thermal_transm_walls');
    const heightBasementWalls = readGroundField('height_basement_walls');
    const thermalResistanceBasementWalls = readGroundField('thermal_resist_walls_base');
    const floorType = (cur.floor_type ?? subtype ?? 'Slab_no_edge_insulation') as
      | 'Heated_basement'
      | 'Slab_no_edge_insulation'
      | 'Slab_edge_insulation'
      | 'Suspended_floor'
      | 'Unheated_basement';
    const windParsed = readFiniteNumber(windInput);
    const rgParsed = Math.max(0, readFiniteNumber(advancedFieldsData?.thermal_resist_insul) ?? 0);

    const suspendedInputs =
      floorType === 'Suspended_floor'
        ? {
            heightUpperSurface: readFiniteNumber(advancedFieldsData?.height_upper_surface) ?? 0,
            thermalTransmWalls: readFiniteNumber(advancedFieldsData?.thermal_transm_walls) ?? 0,
            areaPerPerimeterVent: readFiniteNumber(advancedFieldsData?.area_per_perimeter_vent) ?? 0,
            shieldFactLocation: parseWindShieldLocation(advancedFieldsData?.shield_fact_location),
            thermalResistanceGroundInsulation: Math.max(0, rgParsed),
            windSpeedMps: windParsed ?? DEFAULT_WIND_SPEED_MPS_GROUND_U,
          }
        : undefined;

    const edgeEntries = advancedFieldsData?.edge_insulation ?? cur.edge_insulation;
    // Each entry's thickness: stated, or 'from conductivity' when a conductivity gives it; null when the calculation cannot read the entry.
    const edgeThicknesses = (Array.isArray(edgeEntries) ? edgeEntries : []).map((entry: unknown): string | null => {
      const e = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
      // As the floor calculation reads it: a resistance with a thickness or conductivity, or a
      // thickness with a conductivity.
      const positive = (key: string) => { const n = readFiniteNumber(e[key]); return n != null && n > 0 ? n : null; };
      const [r, thickness, conductivity] = [positive('edge_thermal_resistance'), positive('thickness'), positive('thermal_conductivity')];
      if (thickness != null && (r != null || conductivity != null)) return `${thickness.toFixed(3)} m`;
      return r != null && conductivity != null ? 'from conductivity' : null;
    });
    const isBasementFloor =
      floorType === 'Heated_basement' || floorType === 'Unheated_basement';
    const isUnheatedBasementFloor = floorType === 'Unheated_basement';
    const basementAirVolume =
      isUnheatedBasementFloor
      && totalArea != null
      && depthBasementFloorM != null
      && heightBasementWalls != null
        ? totalArea * (depthBasementFloorM + heightBasementWalls)
        : null;

    const required = [
      { key: 'thermal_resistance_floor_construction', label: 'Floor construction thermal resistance', ok: rFloor != null && rFloor >= 0 },
      { key: 'total_area', label: 'Total area of the whole ground floor', ok: totalArea != null && totalArea > 0 },
      { key: 'perimeter', label: 'Exposed perimeter of the whole ground floor', ok: perimeter != null && perimeter > 0 },
      { key: 'thickness_walls', label: 'Wall thickness', ok: thicknessWalls != null && thicknessWalls > 0 },
      ...(isBasementFloor
        ? [
            {
              key: 'depth_basement_floor',
              label: 'Basement floor depth below ground',
              ok: depthBasementFloorM != null && depthBasementFloorM > 0,
            },
            // The heated basement's walls below ground count only where the target weights them in.
            ...(isUnheatedBasementFloor || wholeBasement
              ? [{
                  key: 'thermal_resist_walls_base',
                  label: 'Basement wall R below ground',
                  ok: thermalResistanceBasementWalls != null && thermalResistanceBasementWalls >= 0,
                }]
              : []),
          ]
        : []),
      // Annex D takes off the ground each edge insulation replaces, so it needs its thickness
      // (or its conductivity, which gives the thickness from the resistance).
      ...(floorType === 'Slab_edge_insulation'
        ? [{ key: 'edge_insulation_thickness', label: 'Edge insulation thickness', ok: edgeThicknesses.every((t) => t != null) }]
        : []),
      ...(isUnheatedBasementFloor
        ? [
            {
              key: 'thermal_transm_envi_base',
              label: 'Floor above basement U',
              ok: thermalTransmittanceFloorAboveBasement != null && thermalTransmittanceFloorAboveBasement > 0,
            },
            {
              key: 'thermal_transm_walls',
              label: 'Basement wall U above ground',
              ok: thermalTransmBasementWalls != null && thermalTransmBasementWalls > 0,
            },
            {
              key: 'height_basement_walls',
              label: 'Basement wall height above ground',
              ok: heightBasementWalls != null && heightBasementWalls > 0,
            },
          ]
        : []),
      ...(floorType === 'Suspended_floor'
        ? [
            { key: 'height_upper_surface', label: fieldLabel('height_upper_surface'), ok: (suspendedInputs?.heightUpperSurface ?? 0) > 0 },
            { key: 'thermal_transm_walls', label: fieldLabel('thermal_transm_walls'), ok: (suspendedInputs?.thermalTransmWalls ?? 0) > 0 },
            {
              key: 'area_per_perimeter_vent',
              label: fieldLabel('area_per_perimeter_vent'),
              ok: (readFiniteNumber(advancedFieldsData?.area_per_perimeter_vent) ?? -1) >= 0,
            },
            {
              key: 'thermal_resist_insul',
              label: fieldLabel('thermal_resist_insul'),
              ok: (readFiniteNumber(advancedFieldsData?.thermal_resist_insul) ?? -1) >= 0,
            },
            {
              key: 'wind_speed_mps',
              label: 'Wind speed (m/s)',
              ok: windParsed != null && windParsed >= 0,
            },
          ]
        : []),
    ];

    const canCalculate = required.every((item) => item.ok);
    const computedU = windUnreadable ? null : computeGroundUValueFromElementModel(currentData, advancedFieldsData, subtype, {
      windInput,
      wholeBasement,
      totalArea: basis.totalArea,
      perimeter: basis.perimeter,
    });

    const fmt = (n: number | null | undefined, decimals: number, suffix: string): string =>
      n != null && Number.isFinite(n) ? `${n.toFixed(decimals)}${suffix}` : '—';

    const floorTypeDisplay = GROUND_FLOOR_TYPE_LABELS[floorType];

    const detailRows: Array<{ key: string; label: string; ok: boolean; value: string }> = [
      { key: 'floor_type', label: 'Floor type', ok: true, value: floorTypeDisplay },
    ];

    for (const r of required) {
      let value = '—';
      switch (r.key) {
        case 'thermal_resistance_floor_construction':
          value = fmt(rFloor, 3, ' m²·K/W');
          break;
        case 'total_area':
          value = fmt(totalArea, 2, ' m²');
          break;
        case 'perimeter':
          value = fmt(perimeter, 2, ' m');
          break;
        case 'thickness_walls':
          value = fmt(thicknessWalls, 3, ' m');
          break;
        case 'depth_basement_floor':
          value = fmt(depthBasementFloorM, 3, ' m');
          break;
        case 'thermal_transm_envi_base':
          value = fmt(thermalTransmittanceFloorAboveBasement, 4, ' W/m²·K');
          break;
        case 'height_basement_walls':
          value = fmt(heightBasementWalls, 3, ' m');
          break;
        case 'thermal_resist_walls_base':
          value = fmt(thermalResistanceBasementWalls, 3, ' m²·K/W');
          break;
        case 'edge_insulation_thickness':
          value = edgeThicknesses.length ? edgeThicknesses.map((t) => t ?? '—').join(', ') : '—';
          break;
        case 'height_upper_surface':
          value = fmt(suspendedInputs?.heightUpperSurface, 3, ' m');
          break;
        case 'thermal_transm_walls':
          value =
            floorType === 'Unheated_basement'
              ? fmt(thermalTransmBasementWalls, 4, ' W/m²·K')
              : fmt(suspendedInputs?.thermalTransmWalls, 4, ' W/m²·K');
          break;
        case 'area_per_perimeter_vent':
          if (
            suspendedInputs &&
            typeof suspendedInputs.areaPerPerimeterVent === 'number' &&
            Number.isFinite(suspendedInputs.areaPerPerimeterVent) &&
            suspendedInputs.areaPerPerimeterVent >= 0
          ) {
            value = `${suspendedInputs.areaPerPerimeterVent.toFixed(4)} m²/m`;
          }
          break;
        case 'thermal_resist_insul':
          value = fmt(readFiniteNumber(advancedFieldsData?.thermal_resist_insul), 3, ' m²·K/W');
          break;
        case 'wind_speed_mps':
          value = fmt(windParsed, 2, ' m/s');
          break;
        default:
          break;
      }
      detailRows.push({ key: r.key, label: r.label, ok: r.ok, value });
    }


    if (floorType === 'Unheated_basement') {
      detailRows.push(
        {
          key: 'basement_ventilation_rate',
          label: 'Basement ventilation rate n',
          ok: true,
          value: `${DEFAULT_BASEMENT_VENTILATION_RATE_ACH.toFixed(3)} ach`,
        },
        {
          key: 'basement_air_volume',
          label: 'Basement air volume V (auto)',
          ok: basementAirVolume != null && basementAirVolume > 0,
          value: fmt(basementAirVolume, 2, ' m³'),
        },
        {
          key: 'air_heat_capacity',
          label: 'Air heat capacity cρ',
          ok: true,
          value: `${AIR_HEAT_CAPACITY_WH_PER_M3K.toFixed(2)} Wh/m³K`,
        },
      );
    }

    detailRows.push({
      key: 'computed_u',
      label: 'Calculated U-value',
      ok: !!(canCalculate && computedU != null && computedU > 0),
      value: computedU != null && computedU > 0 ? `${computedU.toFixed(2)} W/m²·K` : '—',
    });

    return {
      totalArea,
      perimeter,
      thicknessWalls,
      rFloor,
      depthBasementFloorM,
      floorType,
      suspendedInputs,
      basementAirVolume,
      required,
      detailRows,
      canCalculate,
      computedU,
      windParsed,
      rgParsed,
    };
  }, [currentData, advancedFieldsData, subtype, windInput, windUnreadable, wholeBasement, basis]);

  if (!isOpen || typeof document === 'undefined') return null;

  const missing = model.required.filter((item) => !item.ok);

  return ReactDOM.createPortal(
    <div className="modal-backdrop" role="presentation" onMouseDown={notePressOnBackdrop} onClick={(event) => closeOnBackdropClick(event, onClose)}>
      <div
        className="modal-container"
        style={{ maxWidth: 560, width: '92vw', maxHeight: '85vh', display: 'flex', flexDirection: 'column' }}
      >
        <ModalHeader title="Ground floor U-value calculator" onClose={onClose} />
        <div style={{ overflow: 'auto', padding: '0 16px 16px', flex: 1, minHeight: 0 }}>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 10 }}>
            {followsCalculation ? 'The floor U-value follows this calculation.' : 'Fill the fields, then apply the calculated U-value'}
            {model.floorType === 'Suspended_floor' && !followsCalculation ? (
              <>
                {'. Also fill the wind speed below. '}
                {`Vulcan reads the ${fieldLabel('thermal_resist_insul').toLowerCase()} from the floor's fields.`}
              </>
            ) : model.floorType === 'Heated_basement' && wholeBasement ? (
              <>
                {' '}
                The basement floor (BS EN ISO 13370 §7.3.2) and the basement walls below ground (§7.3.3), weighted by
                their areas. The walls below ground are part of this U-value.
              </>
            ) : model.floorType === 'Heated_basement' ? (
              <>
                {' '}
                The basement floor (BS EN ISO 13370 §7.3.2). The basement walls are entered as walls.
              </>
            ) : model.floorType === 'Unheated_basement' ? (
              <>
                {' '}
                Unheated basements use BS EN ISO 13370 §7.4 overall <code style={{ fontSize: 11 }}>U_ub</code>;
                ventilation defaults to {DEFAULT_BASEMENT_VENTILATION_RATE_ACH} ach where no specific value is available.
              </>
            ) : null}
          </div>

          {model.floorType === 'Suspended_floor' && (
            <div
              style={{
                display: 'grid',
                gap: 10,
                marginBottom: 12,
                padding: '10px 12px',
                borderRadius: 8,
                border: '1px solid var(--border-subtle)',
                background: 'var(--bg-secondary, rgba(255,255,255,0.04))',
              }}
            >
              <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                Wind speed v (m/s) for the ISO 13370 ventilation term — {DEFAULT_WIND_SPEED_MPS_GROUND_U} m/s, the UK
                average (BR 443 §9.2), when none is stated
                <DraftSafeNumberInput
                  messageBelow
                  min={0}
                  step={0.1}
                  value={windInput}
                  onChange={(e) => setWindInput(e.target.value)}
                  onUnreadableChange={setWindUnreadable}
                  style={{
                    display: 'block',
                    marginTop: 6,
                    padding: '6px 8px',
                    height: 'var(--form-input-height)',
                    borderRadius: 'var(--form-input-radius)',
                    width: '100%',
                    maxWidth: 200,
                    background: 'var(--bg-primary)',
                    color: 'inherit',
                    border: '1px solid var(--border-subtle)',
                  }}
                />
              </label>
            </div>
          )}

          <div style={{ display: 'grid', gap: 6, marginBottom: 12 }}>
            {model.detailRows.map((row) => (
              <div
                key={row.key}
                style={{
                  display: 'flex',
                  alignItems: 'baseline',
                  gap: 8,
                  fontSize: 12,
                  color: row.ok ? 'var(--text-primary)' : 'var(--text-secondary)',
                  lineHeight: 1.45,
                }}
              >
                <span style={{ flexShrink: 0, width: 14, textAlign: 'center' }}>{row.ok ? '✓' : '○'}</span>
                <span style={{ flex: '1 1 auto', minWidth: 0 }}>{row.label}</span>
                <span style={{ flexShrink: 0, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{row.value}</span>
              </div>
            ))}
          </div>

          {missing.length > 0 && (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 10 }}>
              Still needed: {missing.map((item) => item.label).join(', ')}
            </div>
          )}

          {(!followsCalculation || model.floorType === 'Suspended_floor') && <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-nav btn-small"
              disabled={!(model.canCalculate && model.computedU && model.computedU > 0)}
              onClick={() => {
                if (!model.computedU || !(model.computedU > 0)) return;
                const uVal = Number(model.computedU.toFixed(4));
                if (model.floorType === 'Suspended_floor') {
                  const w = model.windParsed ?? DEFAULT_WIND_SPEED_MPS_GROUND_U;
                  onApply({
                    u_value: uVal,
                    wind_speed_mps: Number(w.toFixed(3)),
                  });
                } else {
                  onApply({ u_value: uVal });
                }
                onClose();
              }}
            >
              {followsCalculation ? 'Apply wind speed' : 'Calculate and apply'}
            </button>
          </div>}
        </div>
      </div>
    </div>,
    document.body,
  );
};
