/**
 * Lay rows out as a text table, each column as wide as its widest cell.
 *
 * @param columns - The column names.
 * @param rows - The rows, each a cell per column.
 * @param options - Options.
 * @param options.header - Whether to start with the column names.
 * @returns The table, one line per row, each ending in a newline.
 */
export function formatTable(
  columns: readonly string[],
  rows: readonly (readonly string[])[],
  { header = true }: { header?: boolean } = {},
): string {
  const widths = columns.map((column, index) =>
    Math.max(column.length, ...rows.map((row) => row[index]?.length ?? 0)),
  );
  const line = (cells: readonly string[]): string =>
    `${cells
      .map((cell, index) => cell.padEnd(widths[index] ?? 0))
      .join('  ')
      .trimEnd()}\n`;
  return [...(header ? [line(columns)] : []), ...rows.map(line)].join('');
}
