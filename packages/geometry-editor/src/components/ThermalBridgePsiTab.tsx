// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useMemo, useState } from 'react';
import './ThermalBridgePsiTab.css';
import type { GeometryDetailedJunctionSolverContribution } from '../../../geometry-editor-host/src/inspectorContributions';
import type { Element } from '../geometry/types';
import { thermalBridgeSourceHostIds } from '../geometry/thermalBridge/tbLinkage';
import { fixed, psiRows, psiTotalText, type PsiRow } from '../geometry/thermalBridge/psiRows';
import { useTargetRules } from '../hooks/useTargetRules';
import { useGeometryStore, useGeometryStoreApi } from '../stores/geometryStore';
import { goToTarget } from './canvas/elementsZonesPanelModel';

/** The elements that the lines of a row are at: those that a line is linked to, else its parent. */
function placesOf(bridges: readonly Element[], elementsById: Record<string, Element>): string[] {
  return [...new Set(bridges.flatMap((bridge) => {
    const linked = thermalBridgeSourceHostIds(bridge).flatMap((id) => elementsById[id]?.name ?? []);
    return linked.length > 0 ? linked : bridge.parent_element ? [bridge.parent_element] : [];
  }))];
}

/** Each distinct junction of the model with what it loses, and the way to the junction calculator. */
export const ThermalBridgePsiTab: React.FC<{
  solver: GeometryDetailedJunctionSolverContribution | null;
  onClose: () => void;
}> = ({ solver, onClose }) => {
  const storeApi = useGeometryStoreApi();
  const elementsById = useGeometryStore((s) => s.elementsById);
  const floors = useGeometryStore((s) => s.floors);
  const zones = useGeometryStore((s) => s.zones);
  const { constructionBands: bridgingFromAgeBand } = useTargetRules();
  const globalOrientationOffset = useGeometryStore((s) => s.globalOrientationOffset);
  const junctionPsiDefaultsMap = useGeometryStore((s) => s.junctionPsiDefaultsMap);
  const byHeatLoss = useMemo(
    () => psiRows({ elementsById, floors, globalOrientationOffset, junctionPsiDefaultsMap }, solver),
    [elementsById, floors, globalOrientationOffset, junctionPsiDefaultsMap, solver],
  );
  // Each line keeps the place that it had when the tab opened, so a new ψ moves no row under the pointer.
  const [places] = useState(() => new Map(byHeatLoss.flatMap((row, place) => row.bridges.map(({ id }) => [id, place]))));
  const placeOf = ({ bridges }: PsiRow) => Math.min(...bridges.map(({ id }) => places.get(id) ?? places.size));
  const rows = [...byHeatLoss].sort((a, b) => placeOf(a) - placeOf(b));
  // The line in the calculator stands for the row that it is in now: Adopt can move it to another row, and its window stays open.
  const [calculatedId, setCalculatedId] = useState<string | null>(null);

  if (rows.length === 0) return <p className="tb-psi-empty">No thermal bridges in the model.</p>;

  const biggest = Math.max(...rows.map((row) => row.heatLoss ?? 0));
  return (
    <>
      <p className="tb-psi-total">{psiTotalText(rows.flatMap(({ bridges }) => bridges), zones, bridgingFromAgeBand)}</p>
      {solver && <solver.LockNotice />}
      <div className="tb-psi-scroll">
        <table className="tb-psi-table">
          <thead>
            <tr>
              <th>Junction</th>
              <th className="is-number">Lines</th>
              <th className="is-number">Length</th>
              <th className="is-number">ψ, W/m·K</th>
              <th>Source</th>
              <th colSpan={2}>Heat loss</th>
              {solver && <th aria-label="Calculator" />}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ bridges, name, code, length, psi, source, heatLoss }) => {
              const all = placesOf(bridges, elementsById);
              const first = all.slice(0, 2).join(', ');
              const more = all.length > 2 ? ` and ${all.length - 2} more` : '';
              const at = first + more;
              const id = bridges.find((bridge) => bridge.id === calculatedId)?.id ?? bridges[0]!.id;
              return (
                <tr key={id}>
                  <th scope="row" title={`${bridges.map((bridge) => bridge.name).join(', ')}${at && `, at ${all.join(', ')}`}`}>
                    {name} <span className="tb-psi-quiet">{code}</span>{at && <div className="tb-psi-quiet tb-psi-place"><span>{first}</span>{more}</div>}
                  </th>
                  <td className="is-number">{bridges.length}</td>
                  <td className="is-number">{fixed(length, 1, ' m')}</td>
                  <td className="is-number">{fixed(psi, 3)}</td>
                  <td className="tb-psi-quiet">{source}</td>
                  <td className="is-number">{fixed(heatLoss, 1, ' W/K')}</td>
                  <td className="tb-psi-bar">
                    {heatLoss !== undefined && heatLoss > 0 && <div style={{ width: `${(heatLoss / biggest) * 100}%` }} />}
                  </td>
                  {solver && (
                    <td className="tb-psi-action">
                      <solver.Control
                        elementId={id}
                        row={{
                          name: `${name} ${code}${at && `, ${at}`}`,
                          onOpen: () => setCalculatedId(id),
                        }}
                        onHostReadinessAction={({ elementId, kind }) => {
                          onClose();
                          goToTarget(storeApi.getState(), { elementId, fieldKey: kind === 'assembly_calculator' ? 'vulcan_assembly_v1' : 'u_value' });
                        }}
                      >
                        {source.startsWith('Calculated') ? 'Open' : 'Calculate'}
                      </solver.Control>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
};
