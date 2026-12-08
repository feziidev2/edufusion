type SoldLine = { id: number; qty: number; lineTotal: number };

export function posRefunds(
  lines: SoldLine[],
  saleTotal: number,
  quantities: ReadonlyMap<number, { returned: number; requested: number }>,
) {
  const net = lines.reduce((sum, line) => sum + Math.round(line.lineTotal * 100), 0);
  const paid = Math.round(saleTotal * 100);
  let cumulative = 0;
  let allocated = 0;

  return new Map([...lines].sort((a, b) => a.id - b.id).map((line) => {
    cumulative += Math.round(line.lineTotal * 100);
    const next = net > 0 ? Math.round(cumulative / net * paid) : 0;
    const linePaid = next - allocated;
    allocated = next;
    const { returned, requested } = quantities.get(line.id) ?? { returned: 0, requested: 0 };
    const start = Math.round(returned / line.qty * linePaid);
    const end = Math.round((returned + requested) / line.qty * linePaid);
    return [line.id, (end - start) / 100];
  }));
}
