export type SalaryAllocationLine = { lineId: number; runId: number; net: string; individualPaid: string; runPaid: string };

export function bulkSalaryShares(lines: SalaryAllocationLine[]) {
  const shares = new Map<number, number>();
  const runs = new Map<number, SalaryAllocationLine[]>();
  for (const line of lines) {
    if (Number(line.runPaid) <= 0) continue;
    const run = runs.get(line.runId);
    if (run) run.push(line);
    else runs.set(line.runId, [line]);
  }
  for (const run of runs.values()) {
    const weights = run.sort((a, b) => a.lineId - b.lineId).map((line) => ({
      lineId: line.lineId,
      remaining: BigInt(Math.max(0, Math.round(Number(line.net) * 100) - Math.round(Number(line.individualPaid) * 100))),
    }));
    const remaining = weights.reduce((sum, entry) => sum + entry.remaining, BigInt(0));
    if (remaining === BigInt(0)) continue;
    const received = BigInt(Math.round(Number(run[0].runPaid) * 100));
    const payment = received > remaining ? remaining : received;
    let cumulative = BigInt(0);
    let allocated = BigInt(0);
    // The cumulative split preserves the full payment to the cent across all employees in the run.
    for (const entry of weights) {
      cumulative += entry.remaining;
      const next = (payment * cumulative + remaining / BigInt(2)) / remaining;
      shares.set(entry.lineId, Number(next - allocated) / 100);
      allocated = next;
    }
  }
  return shares;
}

