/**
 * MetricCard render commands (value, delta, footer).
 *
 * @module @spatial/renderer/commands/metric-card
 */

import type { LayoutBox } from '../../types/layout';
import type { MetricCardProps } from '../../types/ast';
import type { ThemeConfig } from '../../types/theme';
import type { RenderCommand } from '../../types/render';
import { px } from '../../types/primitives';
import { METRIC_VALUE_FONT, METRIC_DELTA_FONT, METRIC_FOOTER_FONT, METRIC_VALUE_LINE_HEIGHT, METRIC_DELTA_LINE_HEIGHT, METRIC_FOOTER_LINE_HEIGHT, METRIC_VALUE_DELTA_GAP, METRIC_DELTA_FOOTER_GAP } from '../../types/layout-constants';
import { getBorderRadius, emitClipRect, emitRestoreClip } from './shared';

/**
 * Sentinel colors for MetricCard sentiments.
 */
function getSentimentColor(
  sentiment: 'positive' | 'negative' | 'neutral',
  theme: ThemeConfig,
): string {
  switch (sentiment) {
    case 'positive':
      return theme.colors.success;
    case 'negative':
      return theme.colors.error;
    case 'neutral':
      return theme.colors.textSecondary;
  }
}

/**
 * Emits draw commands for MetricCard nodes.
 * Renders structured content: label (caption), value (large bold), delta (colored).
 */
export function emitMetricCardCommands(
  box: LayoutBox,
  props: MetricCardProps,
  theme: ThemeConfig,
  out: RenderCommand[],
): void {
  const borderRadius = getBorderRadius('metric-card', theme);

  // 1. Clip content to card bounds
  out.push(emitClipRect(box, borderRadius));

  let currentY = box.contentY;

  // 2. Label (small, secondary color)
  out.push({
    kind: 'fill-text',
    nodeId: box.nodeId,
    text: props.label.toUpperCase(),
    x: box.contentX,
    y: currentY,
    font: theme.fonts.caption,
    color: theme.colors.textSecondary,
    maxWidth: box.contentWidth,
    lineHeight: theme.lineHeights.caption,
    align: 'left',
  });
  currentY = px(currentY + theme.lineHeights.caption + theme.spacing.sm);

  // 3. Value (large, bold, primary color)
  out.push({
    kind: 'fill-text',
    nodeId: box.nodeId,
    text: props.value,
    x: box.contentX,
    y: currentY,
    font: METRIC_VALUE_FONT,
    color: theme.colors.text,
    maxWidth: box.contentWidth,
    lineHeight: METRIC_VALUE_LINE_HEIGHT,
    align: 'left',
  });
  currentY = px(currentY + METRIC_VALUE_LINE_HEIGHT + METRIC_VALUE_DELTA_GAP);

  // 4. Delta (sentiment-colored, with optional trend arrow) — own line
  if (props.delta !== undefined) {
    const sentimentColor = getSentimentColor(props.sentiment, theme);
    let d = props.delta;
    if (props.trend === 'up') d = `▲ ${d}`;
    else if (props.trend === 'down') d = `▼ ${d}`;
    else if (props.trend === 'flat') d = `— ${d}`;

    out.push({
      kind: 'fill-text',
      nodeId: box.nodeId,
      text: d,
      x: box.contentX,
      y: currentY,
      font: METRIC_DELTA_FONT,
      color: sentimentColor,
      maxWidth: box.contentWidth,
      lineHeight: METRIC_DELTA_LINE_HEIGHT,
      align: 'left',
    });
    currentY = px(currentY + METRIC_DELTA_LINE_HEIGHT + METRIC_DELTA_FOOTER_GAP);
  }

  // 5. Footer (small caption, secondary color) — own line
  if (props.footer !== undefined && props.footer.length > 0) {
    out.push({
      kind: 'fill-text',
      nodeId: box.nodeId,
      text: props.footer,
      x: box.contentX,
      y: currentY,
      font: METRIC_FOOTER_FONT,
      color: theme.colors.textSecondary,
      maxWidth: box.contentWidth,
      lineHeight: METRIC_FOOTER_LINE_HEIGHT,
      align: 'left',
    });
  }

  // 6. Restore clip
  out.push(emitRestoreClip(box));
}
