/**
 * DataTable render commands (header, rows, dividers).
 *
 * @module @spatial/renderer/commands/data-table
 */

import type { LayoutBox } from '../../types/layout';
import type { DataTableProps } from '../../types/ast';
import type { ThemeConfig } from '../../types/theme';
import type { RenderCommand } from '../../types/render';
import { px } from '../../types/primitives';
import { TABLE_HEADER_FONT, TABLE_BODY_FONT, TABLE_HEADER_HEIGHT, TABLE_ROW_HEIGHT, TABLE_ROW_HEIGHT_COMPACT, TABLE_CELL_PADDING_X } from '../../types/layout-constants';
import { emitClipRect, emitRestoreClip } from './shared';
import { splitDelimited } from './parse';

// ─── DataTable Rendering ─────────────────────────────────────────────

interface TableColumnSpec {
  readonly label: string;
  readonly align: 'left' | 'center' | 'right';
}

/**
 * Parse the `columns` attribute. Supports "Label" and "Label:right" syntax.
 * Only a trailing `:left`, `:center` or `:right` is an alignment, so labels
 * may contain colons ("Time: Q1").
 */
export function parseTableColumns(spec: string): TableColumnSpec[] {
  const cols: TableColumnSpec[] = [];
  for (const trimmed of splitDelimited(spec, '|')) {
    if (trimmed.length === 0) continue;
    const m = /^(.*):(left|center|right)$/.exec(trimmed);
    const label = m !== null ? m[1]!.trim() : trimmed;
    const align = m !== null ? (m[2] as 'left' | 'center' | 'right') : 'left';
    cols.push({ label, align });
  }
  return cols;
}

/**
 * X-offset (from cell left) where text should start, given the column
 * alignment and a text width.
 */
function textXForAlign(
  cellX: number,
  cellWidth: number,
  align: 'left' | 'center' | 'right',
  padding: number,
): number {
  if (align === 'right') return cellX + cellWidth - padding;
  if (align === 'center') return cellX + cellWidth / 2;
  return cellX + padding;
}

/**
 * Emits DataTable commands: header row (tinted background + bold labels),
 * body rows (alternating stripes when `striped`), row dividers, and cells
 * with per-column alignment. Column widths are proportional (equal by
 * default) — a good enough approximation without full auto-sizing.
 */
export function emitDataTableCommands(
  box: LayoutBox,
  props: DataTableProps,
  body: string,
  theme: ThemeConfig,
  out: RenderCommand[],
): void {
  const cols = parseTableColumns(props.columns);
  if (cols.length === 0) return;

  const rows: string[][] = [];
  for (const line of body.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const cells = splitDelimited(line, '|');
    // Pad or truncate to column count
    while (cells.length < cols.length) cells.push('');
    rows.push(cells.slice(0, cols.length));
  }

  const rowH = props.compact ? TABLE_ROW_HEIGHT_COMPACT : TABLE_ROW_HEIGHT;
  const tableWidth = box.width;
  const colWidth = tableWidth / cols.length;
  const borderRadius = theme.spacing.sm;
  const borderColor = theme.colors.border;

  // 1. Clip + outer card
  out.push(emitClipRect(box, borderRadius));
  out.push({
    kind: 'fill-rect',
    nodeId: box.nodeId,
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    color: theme.colors.surface,
    borderRadius,
  });

  // 2. Header row — tinted strip
  out.push({
    kind: 'fill-rect',
    nodeId: box.nodeId,
    x: box.x,
    y: box.y,
    width: box.width,
    height: TABLE_HEADER_HEIGHT,
    color: theme.colors.background,
    borderRadius: px(0),
  });

  // 3. Header divider line (under header)
  out.push({
    kind: 'draw-line',
    nodeId: box.nodeId,
    x1: box.x,
    y1: px(box.y + TABLE_HEADER_HEIGHT),
    x2: px(box.x + box.width),
    y2: px(box.y + TABLE_HEADER_HEIGHT),
    color: borderColor,
    lineWidth: px(1),
  });

  // 4. Header cell text
  const headerTextY = px(box.y + (TABLE_HEADER_HEIGHT - 12) / 2);
  for (let i = 0; i < cols.length; i++) {
    const col = cols[i]!;
    const cellX = box.x + i * colWidth;
    const textX = textXForAlign(cellX, colWidth, col.align, TABLE_CELL_PADDING_X);
    out.push({
      kind: 'fill-text',
      nodeId: box.nodeId,
      text: col.label.toUpperCase(),
      x: px(textX),
      y: headerTextY,
      font: TABLE_HEADER_FONT,
      color: theme.colors.textSecondary,
      maxWidth: px(colWidth - TABLE_CELL_PADDING_X * 2),
      lineHeight: px(14),
    });
  }

  // 5. Body rows — striping, dividers, cell text
  let rowY = box.y + TABLE_HEADER_HEIGHT;
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;

    // Striping (skip on first row for clean contrast with header)
    if (props.striped && r % 2 === 1) {
      out.push({
        kind: 'fill-rect',
        nodeId: box.nodeId,
        x: box.x,
        y: px(rowY),
        width: box.width,
        height: rowH,
        color: theme.colors.background,
        borderRadius: px(0),
      });
    }

    // Cell text
    const cellTextY = px(rowY + (rowH - 14) / 2);
    for (let i = 0; i < cols.length; i++) {
      const col = cols[i]!;
      const cellX = box.x + i * colWidth;
      const textX = textXForAlign(cellX, colWidth, col.align, TABLE_CELL_PADDING_X);
      const cellValue = row[i] ?? '';
      out.push({
        kind: 'fill-text',
        nodeId: box.nodeId,
        text: cellValue,
        x: px(textX),
        y: cellTextY,
        font: TABLE_BODY_FONT,
        color: theme.colors.text,
        maxWidth: px(colWidth - TABLE_CELL_PADDING_X * 2),
        lineHeight: px(16),
      });
    }

    rowY += rowH;

    // Row divider (except after last row — the outer clip rounds the corner)
    if (r < rows.length - 1) {
      out.push({
        kind: 'draw-line',
        nodeId: box.nodeId,
        x1: px(box.x + TABLE_CELL_PADDING_X),
        y1: px(rowY),
        x2: px(box.x + box.width - TABLE_CELL_PADDING_X),
        y2: px(rowY),
        color: borderColor,
        lineWidth: px(1),
      });
    }
  }

  // 6. Outer border
  out.push({
    kind: 'stroke-rect',
    nodeId: box.nodeId,
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    color: borderColor,
    lineWidth: px(1),
    borderRadius,
  });

  // 7. Restore clip
  out.push(emitRestoreClip(box));
}
