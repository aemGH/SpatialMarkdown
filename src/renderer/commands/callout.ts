/**
 * Callout render commands (accent, icon badge, title).
 *
 * @module @spatial/renderer/commands/callout
 */

import type { LayoutBox } from '../../types/layout';
import type { CalloutProps } from '../../types/ast';
import type { ThemeConfig } from '../../types/theme';
import type { RenderCommand } from '../../types/render';
import type { Pixels, FontDescriptor } from '../../types/primitives';
import { px } from '../../types/primitives';
import { CALLOUT_TITLE_FONT, CALLOUT_TITLE_LINE_HEIGHT } from '../../types/layout-constants';
import { getBorderRadius, emitTextLines, emitClipRect, emitRestoreClip } from './shared';

// ─── Callout Fonts ───────────────────────────────────────────────────

/**
 * Sentinel colors for Callout types.
 */
function getCalloutAccentColor(
  type: 'info' | 'warning' | 'error' | 'success' | 'tip' | 'note',
  theme: ThemeConfig,
): string {
  switch (type) {
    case 'info':
      return theme.colors.info;
    case 'warning':
      return theme.colors.warning;
    case 'error':
      return theme.colors.error;
    case 'success':
      return theme.colors.success;
    case 'tip':
      return theme.colors.accent;
    case 'note':
      return theme.colors.textSecondary;
  }
}

/**
 * Callout type icons.
 *
 * We avoid emoji and rare Unicode (which render inconsistently on
 * Canvas across OSes) in favor of a single ASCII-safe glyph that we
 * paint inside a colored circular badge — see `emitCalloutIconBadge`.
 * This gives every Callout a crisp, brand-consistent marker regardless
 * of available system fonts.
 */
function getCalloutGlyph(
  type: 'info' | 'warning' | 'error' | 'success' | 'tip' | 'note',
): string {
  switch (type) {
    case 'info':
      return 'i';
    case 'warning':
      return '!';
    case 'error':
      return '×';
    case 'success':
      return '✓';
    case 'tip':
      return '★';
    case 'note':
      return '§';
  }
}

/** Pre-computed per-glyph x-offset inside the badge (manual optical centering). */
function glyphCenterOffset(glyph: string): number {
  switch (glyph) {
    case 'i':  return 7;   // thin vertical letter
    case '!':  return 7;
    case '×':  return 5;
    case '✓':  return 4;
    case '★':  return 4;
    case '§':  return 5;
    default:   return 5;
  }
}

/**
 * Paints a circular icon badge at (cx, cy) with the given glyph centered.
 * Returns the width consumed (diameter + right gap) so the caller can
 * advance its text cursor.
 */
function emitCalloutIconBadge(
  box: LayoutBox,
  accent: string,
  glyph: string,
  cx: Pixels,
  cy: Pixels,
  out: RenderCommand[],
): Pixels {
  const diameter = 18;
  // Vertically align badge center with title cap-line center.
  const badgeY = px(cy + (CALLOUT_TITLE_LINE_HEIGHT - diameter) / 2);

  // Filled circle (fully rounded rect)
  out.push({
    kind: 'fill-rect',
    nodeId: box.nodeId,
    x: cx,
    y: badgeY,
    width: px(diameter),
    height: px(diameter),
    color: accent,
    borderRadius: px(diameter / 2),
  });

  // Glyph: manually positioned to be optically centered inside the badge.
  out.push({
    kind: 'fill-text',
    nodeId: box.nodeId,
    text: glyph,
    x: px(cx + glyphCenterOffset(glyph)),
    y: px(badgeY + 2),
    font: 'bold 12px Inter, system-ui, sans-serif' as unknown as FontDescriptor,
    color: '#ffffff',
    maxWidth: px(diameter),
    lineHeight: px(diameter),
    align: 'left',
  });

  return px(diameter + 8); // badge width + gap
}

/**
 * Emits draw commands for Callout nodes.
 * Renders a left accent stripe, icon badge, title, and the callout's
 * own textBuffer body text (below the title, above any child nodes).
 */
export function emitCalloutCommands(
  box: LayoutBox,
  props: CalloutProps,
  theme: ThemeConfig,
  out: RenderCommand[],
): void {
  const accentColor = getCalloutAccentColor(props.type, theme);
  const stripeWidth = px(4);
  const borderRadius = getBorderRadius('callout', theme);

  // 1. Clip content to card bounds
  out.push(emitClipRect(box, borderRadius));

  // 2. Left accent stripe (full height)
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
  let titleX = box.contentX;

  // 3. Icon badge (before title, when requested)
  if (props.icon && props.title.length > 0) {
    const glyph = getCalloutGlyph(props.type);
    const consumed = emitCalloutIconBadge(box, accentColor, glyph, box.contentX, currentY, out);
    titleX = px(box.contentX + consumed);
  }

  // 4. Title line
  if (props.title.length > 0) {
    out.push({
      kind: 'fill-text',
      nodeId: box.nodeId,
      text: props.title,
      x: titleX,
      y: currentY,
      font: CALLOUT_TITLE_FONT,
      color: accentColor,
      maxWidth: px(box.contentWidth - (titleX - box.contentX)),
      lineHeight: CALLOUT_TITLE_LINE_HEIGHT,
      align: 'left',
    });
    currentY = px(currentY + CALLOUT_TITLE_LINE_HEIGHT + theme.spacing.sm);
  }

  // 5. Body text from the callout's own textBuffer measurement
  if (box.measurement !== null) {
    emitTextLines(
      box,
      box.measurement,
      theme.fonts.body,
      theme.colors.text,
      theme.lineHeights.body,
      currentY,
      out,
      box.contentX,
      box.contentWidth
    );
  }

  // 6. Restore clip
  out.push(emitRestoreClip(box));
}
