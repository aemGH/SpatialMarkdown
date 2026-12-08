/**
 * Chart render commands (title, plot area, axes, legend).
 *
 * @module @spatial/renderer/commands/chart
 */

import type { LayoutBox } from '../../types/layout';
import type { ChartProps } from '../../types/ast';
import type { ThemeConfig } from '../../types/theme';
import type { RenderCommand } from '../../types/render';
import { px } from '../../types/primitives';
import { CHART_TITLE_FONT, CHART_TITLE_LINE_HEIGHT, CHART_LABEL_FONT, CHART_LABEL_LINE_HEIGHT, CHART_LEGEND_HEIGHT, CHART_AXIS_LABEL_HEIGHT } from '../../types/layout-constants';
import { emitClipRect, emitRestoreClip } from './shared';
import { splitDelimited } from './parse';

// ─── Chart Rendering ─────────────────────────────────────────────────

interface ChartSeries {
  readonly name: string;
  readonly values: ReadonlyArray<number>;
}

interface ChartData {
  readonly labels: ReadonlyArray<string>;
  readonly series: ReadonlyArray<ChartSeries>;
}

/**
 * Parse CSV-like chart body.
 *   First line = header: `Label,Col1,Col2,...`
 *     - The first cell becomes a prefix label we ignore.
 *     - Remaining cells become the X-axis labels.
 *   Subsequent lines = `SeriesName,v1,v2,...`.
 *
 * Also supports the `Region,Growth\nEMEA,24\nAPAC,12` shape (single series,
 * with row labels as X-axis categories). We detect this when there is only
 * one column of numbers and the rows' first cell is non-numeric.
 */
export function parseChartData(body: string): ChartData {
  const lines = body.split('\n').map(l => l.trim()).filter(l => l.length > 0);
  if (lines.length < 2) return { labels: [], series: [] };

  const headerCells = splitDelimited(lines[0]!, ',');
  const bodyRows = lines.slice(1).map(l => splitDelimited(l, ','));

  // Detect single-series "Category,Value" shape.
  const allRowsBinary = bodyRows.every(r => r.length === 2 && !Number.isNaN(Number(r[1])));
  if (allRowsBinary && headerCells.length === 2) {
    const values = bodyRows.map(r => Number(r[1]));
    const labels = bodyRows.map(r => r[0] ?? '');
    return {
      labels,
      series: [{ name: headerCells[1] ?? 'Value', values }],
    };
  }

  // Generic multi-series shape: header's first cell is the "row name" column,
  // remaining header cells are X-axis labels.
  const labels = headerCells.slice(1);
  const series: ChartSeries[] = bodyRows.map(r => ({
    name: r[0] ?? '',
    values: r.slice(1).map(v => {
      const n = Number(v);
      return Number.isNaN(n) ? 0 : n;
    }),
  }));
  return { labels, series };
}

/** Parse comma-separated color list with a sensible fallback palette. */
function parseChartColors(spec: string): string[] {
  const fallback = ['#4C6EF5', '#F76707', '#37B24D', '#F03E3E', '#AE3EC9'];
  const colors = spec.split(',').map(c => c.trim()).filter(c => c.length > 0);
  return colors.length > 0 ? colors : fallback;
}

/** Y tick labels: gap to the plot, minimum box width, and a safe per-character
 *  width for CHART_LABEL_FONT (11px; digits are ~6.5px wide). */
const Y_TICK_GAP = 6;
const Y_TICK_MIN_WIDTH = 28;
const Y_TICK_CHAR_WIDTH = 7;

function formatTick(v: number): string {
  if (!Number.isFinite(v)) return '';
  if (Math.abs(v) >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (Math.abs(v) >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
  if (Number.isInteger(v)) return String(v);
  return v.toFixed(1);
}

/**
 * Emit Chart commands. Supports bar, line, and area types with multi-series
 * data. Pie and scatter render as a graceful bar fallback for now — the
 * whole system is more useful with a working renderer for the common cases
 * than a partial one that crashes on edge cases.
 */
export function emitChartCommands(
  box: LayoutBox,
  props: ChartProps,
  body: string,
  theme: ThemeConfig,
  out: RenderCommand[],
): void {
  const data = parseChartData(body);
  if (data.series.length === 0 || data.labels.length === 0) return;

  const colors = parseChartColors(props.colors);
  const borderColor = theme.colors.border;
  const gridColor = `${theme.colors.border}80`; // 50% alpha grid lines
  const borderRadius = theme.spacing.sm;

  // 1. Clip + outer surface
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

  let currentY = box.y + props.padding;

  // 2. Title
  if (props.title !== undefined && props.title.length > 0) {
    out.push({
      kind: 'fill-text',
      nodeId: box.nodeId,
      text: props.title,
      x: px(box.x + props.padding),
      y: px(currentY),
      font: CHART_TITLE_FONT,
      color: theme.colors.text,
      maxWidth: px(box.width - props.padding * 2),
      lineHeight: CHART_TITLE_LINE_HEIGHT,
      align: 'left',
    });
    currentY += CHART_TITLE_LINE_HEIGHT + theme.spacing.xs;
  }

  // 3. Y-axis range
  let maxVal = 0;
  let minVal = 0;
  for (const s of data.series) {
    for (const v of s.values) {
      if (v > maxVal) maxVal = v;
      if (v < minVal) minVal = v;
    }
  }
  if (maxVal === minVal) {
    maxVal = minVal + 1;
  }
  // Pad top by 10% for headroom.
  const yMax = maxVal + (maxVal - minVal) * 0.1;
  const yMin = minVal < 0 ? minVal : 0;
  const yRange = yMax - yMin;

  // 4. Plot rectangle. The y-axis gutter fits the widest tick label
  //    (never narrower than the original 40px, so short labels keep the
  //    same layout).
  const tickCount = 4;
  const tickLabels: string[] = [];
  for (let t = 0; t <= tickCount; t++) {
    tickLabels.push(formatTick(yMin + (t / tickCount) * yRange));
  }
  const tickLabelW = props.showGrid
    ? Math.max(Y_TICK_MIN_WIDTH, Math.ceil(Math.max(...tickLabels.map((l) => l.length)) * Y_TICK_CHAR_WIDTH))
    : 0;
  const yAxisW = Math.max(40, tickLabelW + Y_TICK_GAP + 6);
  const legendH = props.showLegend && data.series.length > 1 ? CHART_LEGEND_HEIGHT : 0;
  const xAxisH = CHART_AXIS_LABEL_HEIGHT;
  const plotX = box.x + props.padding + yAxisW;
  const plotY = currentY;
  const plotW = box.width - props.padding * 2 - yAxisW;
  const plotH = (box.y + box.height - props.padding) - plotY - xAxisH - legendH;

  if (plotW <= 0 || plotH <= 0) {
    out.push(emitRestoreClip(box));
    return;
  }

  // 5. Gridlines + Y tick labels (4 ticks)
  if (props.showGrid) {
    for (let t = 0; t <= tickCount; t++) {
      const frac = t / tickCount;
      const tickY = plotY + plotH - frac * plotH;

      out.push({
        kind: 'draw-line',
        nodeId: box.nodeId,
        x1: px(plotX),
        y1: px(tickY),
        x2: px(plotX + plotW),
        y2: px(tickY),
        color: gridColor,
        lineWidth: px(1),
      });

      out.push({
        kind: 'fill-text',
        nodeId: box.nodeId,
        text: tickLabels[t] ?? '',
        // Box ends Y_TICK_GAP px left of the plot; text is right-aligned in it.
        x: px(plotX - Y_TICK_GAP - tickLabelW),
        y: px(tickY - 6),
        font: CHART_LABEL_FONT,
        color: theme.colors.textSecondary,
        maxWidth: px(tickLabelW),
        lineHeight: CHART_LABEL_LINE_HEIGHT,
        align: 'right',
      });
    }
  }

  // 6. Plot data
  const type = props.type;
  const renderAsBars = type === 'bar' || type === 'scatter' || type === 'pie';
  const renderAsLine = type === 'line';
  const renderAsArea = type === 'area';

  if (renderAsBars) {
    // Grouped bars: each X-label gets `data.series.length` bars side-by-side.
    const groupCount = data.labels.length;
    if (groupCount > 0) {
      const groupWidth = plotW / groupCount;
      const barPadding = Math.max(4, groupWidth * 0.15);
      const innerGroupWidth = groupWidth - barPadding * 2;
      const barWidth = innerGroupWidth / data.series.length;

      for (let g = 0; g < groupCount; g++) {
        for (let s = 0; s < data.series.length; s++) {
          const value = data.series[s]!.values[g] ?? 0;
          const barH = ((value - yMin) / yRange) * plotH;
          const barX = plotX + g * groupWidth + barPadding + s * barWidth;
          const barY = plotY + plotH - barH;
          const color = colors[s % colors.length]!;
          out.push({
            kind: 'fill-rect',
            nodeId: box.nodeId,
            x: px(barX + 1),
            y: px(barY),
            width: px(Math.max(1, barWidth - 2)),
            height: px(Math.max(1, barH)),
            color,
            borderRadius: px(2),
          });
        }
      }
    }
  }

  if (renderAsLine || renderAsArea) {
    // One polyline per series. We approximate a polyline by emitting
    // adjacent line segments, which keeps us inside the existing
    // RenderCommand union (no polyline primitive).
    const groupCount = data.labels.length;
    if (groupCount > 1) {
      const stepX = plotW / (groupCount - 1);
      for (let s = 0; s < data.series.length; s++) {
        const series = data.series[s]!;
        const color = colors[s % colors.length]!;
        // Area: emit vertical shaded bars underneath first so lines sit on top.
        if (renderAsArea) {
          const shade = `${color}33`;
          for (let g = 0; g < groupCount - 1; g++) {
            const v1 = series.values[g] ?? 0;
            const v2 = series.values[g + 1] ?? 0;
            const x1 = plotX + g * stepX;
            const x2 = plotX + (g + 1) * stepX;
            const y1 = plotY + plotH - ((v1 - yMin) / yRange) * plotH;
            const y2 = plotY + plotH - ((v2 - yMin) / yRange) * plotH;
            // Approximate trapezoid with a rectangle under the midpoint.
            const midY = (y1 + y2) / 2;
            out.push({
              kind: 'fill-rect',
              nodeId: box.nodeId,
              x: px(x1),
              y: px(midY),
              width: px(x2 - x1),
              height: px(plotY + plotH - midY),
              color: shade,
              borderRadius: px(0),
            });
          }
        }

        for (let g = 0; g < groupCount - 1; g++) {
          const v1 = series.values[g] ?? 0;
          const v2 = series.values[g + 1] ?? 0;
          const x1 = plotX + g * stepX;
          const x2 = plotX + (g + 1) * stepX;
          const y1 = plotY + plotH - ((v1 - yMin) / yRange) * plotH;
          const y2 = plotY + plotH - ((v2 - yMin) / yRange) * plotH;
          out.push({
            kind: 'draw-line',
            nodeId: box.nodeId,
            x1: px(x1),
            y1: px(y1),
            x2: px(x2),
            y2: px(y2),
            color,
            lineWidth: px(2),
          });
        }
      }
    }
  }

  // 7. X-axis baseline
  out.push({
    kind: 'draw-line',
    nodeId: box.nodeId,
    x1: px(plotX),
    y1: px(plotY + plotH),
    x2: px(plotX + plotW),
    y2: px(plotY + plotH),
    color: borderColor,
    lineWidth: px(1),
  });

  // 8. X labels
  const labelY = px(plotY + plotH + 4);
  const segmentW = plotW / data.labels.length;
  for (let i = 0; i < data.labels.length; i++) {
    out.push({
      kind: 'fill-text',
      nodeId: box.nodeId,
      text: data.labels[i] ?? '',
      x: px(plotX + i * segmentW), // box = this label's segment; centered in it
      y: labelY,
      font: CHART_LABEL_FONT,
      color: theme.colors.textSecondary,
      maxWidth: px(segmentW),
      lineHeight: CHART_LABEL_LINE_HEIGHT,
      align: 'center',
    });
  }

  // 9. Legend (multi-series only)
  if (props.showLegend && data.series.length > 1) {
    const legendY = px(box.y + box.height - props.padding - CHART_LEGEND_HEIGHT / 2 - 6);
    let legendX = box.x + props.padding;
    for (let s = 0; s < data.series.length; s++) {
      const color = colors[s % colors.length]!;
      out.push({
        kind: 'fill-rect',
        nodeId: box.nodeId,
        x: px(legendX),
        y: legendY,
        width: px(10),
        height: px(10),
        color,
        borderRadius: px(2),
      });
      out.push({
        kind: 'fill-text',
        nodeId: box.nodeId,
        text: data.series[s]!.name,
        x: px(legendX + 16),
        y: px(legendY - 2),
        font: CHART_LABEL_FONT,
        color: theme.colors.textSecondary,
        maxWidth: px(120),
        lineHeight: CHART_LABEL_LINE_HEIGHT,
        align: 'left',
      });
      legendX += 16 + (data.series[s]!.name.length * 7) + 16;
    }
  }

  // 10. Outer border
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

  // 11. Restore clip
  out.push(emitRestoreClip(box));
}
