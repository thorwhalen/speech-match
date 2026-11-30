/** Plain-text rendering of an evaluation report, for the CLI and test logs. */
import type { EvalReport } from '../eval';

/** The report as a few readable lines per group. */
export function formatReport(r: EvalReport): string {
  const pct = (v: number) => (Number.isFinite(v) ? `${Math.round(v * 100)}%` : '-');
  const lines = [`scores at tolerance ${r.tolerance}; pass rates: positive / other word / near miss`];
  for (const [k, g] of Object.entries(r.groups)) {
    const pr = g.passRates.map((p) => `t=${p.tolerance}: ${pct(p.positive)}/${pct(p.otherWord)}/${pct(p.nearMiss)}`).join('  ');
    const loc = g.localisation.trials ? `  wrong unit found ${pct(g.localisation.hit)} (chance ${pct(g.localisation.chance)}, n=${g.localisation.trials})` : '';
    const bnd = g.boundaries.trials ? `  boundary error ${g.boundaries.meanErrorMs} ms (n=${g.boundaries.trials})` : '';
    lines.push(`${k.padEnd(16)} n=${g.attempts}  AUC ${g.auc}  AUC near-miss ${g.aucNearMiss}  EER ${pct(g.eer)}  top-1 ${pct(g.top1)}${loc}${bnd}`);
    lines.push(`${''.padEnd(16)} ${pr}`);
  }
  return lines.join('\n');
}
