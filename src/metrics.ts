// Only switch to a chart when the whole table is a small comparison.
// Keep identifiers, mixed units and rich cells in the original table.
export function metrics([header, ...rows]: Array<Array<string>>) {
  if (
    !header ||
    header.length < 2 ||
    header.length > 5 ||
    rows.length < 2 ||
    rows.length > 8 ||
    header.some((x) => !x || x.length > 24) ||
    new Set(header).size !== header.length
  ) {
    return;
  }
  const labels = rows.map((row) => row[0]);
  if (
    new Set(labels).size !== rows.length ||
    rows.some((row) => row.length !== header.length || !row[0] || row[0].length > 32)
  ) {
    return;
  }
  const columns = [];
  for (const [i, name] of header.entries()) {
    if (!i) {
      continue;
    }
    if (/\b(id|code|year|version|port|rank|sha)\b/i.test(name)) {
      return;
    }
    const cells = rows.map((row) => row[i]);
    let unit;
    const values = [];
    for (const cell of cells) {
      const match =
        /^(\d+(?:\.\d+)?)\s*(%|ms|µs|ns|s|min|h|cm|mm|m|km|km\/h|MB|GB|KB|MiB|GiB|KiB|B|fps|x|×)?$/u.exec(
          cell,
        );
      if (
        !match ||
        !Number.isFinite(Number(match[1])) ||
        (unit !== undefined && unit !== (match[2] ?? ''))
      ) {
        return;
      }
      unit = match[2] ?? '';
      values.push(Number(match[1]));
    }
    const max = Math.max(...values);
    if (!max) {
      return;
    }
    columns.push({ cells, max, name, values });
  }
  return { columns, labels };
}
