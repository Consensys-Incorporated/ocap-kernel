/**
 * A cell as it may reach a terminal: control characters, which a vat or a
 * peer could put in a method name, replaced.
 *
 * @param cell - The cell.
 * @returns The cell with each control character replaced.
 */
const plain = (cell: string): string =>
  // oxlint-disable-next-line no-control-regex -- the point is to find them
  cell.replace(/[\u0000-\u001f\u007f-\u009f]/gu, '�');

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
  const cells = rows.map((row) => row.map(plain));
  const widths = columns.map((column, index) =>
    cells.reduce(
      (width, row) => Math.max(width, row[index]?.length ?? 0),
      column.length,
    ),
  );
  const line = (row: readonly string[]): string =>
    `${row
      .map((cell, index) => cell.padEnd(widths[index] ?? 0))
      .join('  ')
      .trimEnd()}\n`;
  return [...(header ? [line(columns)] : []), ...cells.map(line)].join('');
}
