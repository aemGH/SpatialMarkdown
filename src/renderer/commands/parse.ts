/**
 * Small parsers for the line-oriented bodies of DataTable and Chart.
 *
 * @module @spatial/renderer/commands/parse
 */

/**
 * Split one line on `delimiter`, honouring double-quoted fields so a cell
 * can contain the delimiter: `"Revenue, Q1",12` → [`Revenue, Q1`, `12`].
 * Inside quotes, `""` is a literal quote. Outside quotes, a backslash
 * escapes the delimiter (`a\|b` → `a|b`). Cells are trimmed.
 */
export function splitDelimited(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let inQuotes = false;
  let quotedCell = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;

    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '\\' && line[i + 1] === delimiter) {
      cell += delimiter;
      i++;
    } else if (ch === delimiter) {
      cells.push(quotedCell ? cell : cell.trim());
      cell = '';
      quotedCell = false;
    } else if (ch === '"' && cell.trim().length === 0) {
      // Opening quote (leading whitespace before it is dropped)
      inQuotes = true;
      quotedCell = true;
      cell = '';
    } else {
      cell += ch;
    }
  }

  cells.push(quotedCell ? cell : cell.trim());
  return cells;
}
