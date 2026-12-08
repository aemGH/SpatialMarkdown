/**
 * Quote render commands (accent stripe, citation).
 *
 * @module @spatial/renderer/commands/quote
 */

import type { LayoutBox } from '../../types/layout';
import type { QuoteProps } from '../../types/ast';
import type { ThemeConfig } from '../../types/theme';
import type { RenderCommand } from '../../types/render';
import { px } from '../../types/primitives';
import { QUOTE_FONT, QUOTE_LINE_HEIGHT, QUOTE_CITE_FONT, QUOTE_CITE_LINE_HEIGHT } from '../../types/layout-constants';
import { getBorderRadius, emitTextLines, emitClipRect, emitRestoreClip } from './shared';

/**
 * Emits draw commands for Quote nodes.
 *
 * Renders a prominent left accent stripe, italic serif body text (to
 * clearly distinguish a quote from a callout or card), and an optional
 * attribution line underneath.
 */
export function emitQuoteCommands(
  box: LayoutBox,
  props: QuoteProps,
  theme: ThemeConfig,
  out: RenderCommand[],
): void {
  // Pull-quotes earn a more saturated accent than plain border color.
  const accentColor = props.borderColor
    ?? (props.variant === 'pull' || props.variant === 'highlight'
      ? theme.colors.accent
      : theme.colors.border);
  const stripeWidth = px(3);
  const borderRadius = getBorderRadius('quote', theme);

  // 1. Clip content to card bounds
  out.push(emitClipRect(box, borderRadius));

  // 2. Left accent stripe
  out.push({
    kind: 'fill-rect',
    nodeId: box.nodeId,
    x: box.x,
    y: box.y,
    width: stripeWidth,
    height: box.height,
    color: accentColor,
    borderRadius: px(0),
  });

  let currentY = box.contentY;

  // 3. Body text — italic serif for clear "quote" identity
  if (box.measurement !== null) {
    emitTextLines(
      box,
      box.measurement,
      QUOTE_FONT,
      theme.colors.text,
      QUOTE_LINE_HEIGHT,
      currentY,
      out,
      box.contentX,
      box.contentWidth
    );
    currentY = px(currentY + box.measurement.height);
  }

  // 4. Citation line (if provided)
  if (props.cite !== undefined && props.cite.length > 0) {
    out.push({
      kind: 'fill-text',
      nodeId: box.nodeId,
      text: `— ${props.cite}`,
      x: box.contentX,
      y: px(currentY + theme.spacing.xs),
      font: QUOTE_CITE_FONT,
      color: theme.colors.textSecondary,
      maxWidth: box.contentWidth,
      lineHeight: QUOTE_CITE_LINE_HEIGHT,
      align: 'left',
    });
  }

  // 5. Restore clip
  out.push(emitRestoreClip(box));
}
