// Keep legacy iteration keys intact because existing Story and Task records refer to them.
export function iterationNumbers(goals) {
  const numbers = new Map(),
    used = new Set();
  const existing = goals
    .filter((g) => g.iteration)
    .sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
  for (const g of existing) {
    const match = /^(?:ITER(?:ATION)?|SPRINT|迭代)?[ _-]*(\d+)$/i.exec(
      String(g.iteration),
    );
    const n = g.number ?? (match ? Number(match[1]) : null);
    if (!Number.isSafeInteger(n) || n < 1) continue;

    used.add(n);
    numbers.set(g.id, n);
  }
  let cursor = 1;
  for (const g of existing) {
    if (numbers.has(g.id)) continue;
    while (used.has(cursor)) cursor++;
    numbers.set(g.id, cursor);
    used.add(cursor++);
  }
  return { numbers, next: Math.max(0, ...used) + 1 };
}
