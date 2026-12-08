/**
 * Divider render commands.
 *
 * @module @spatial/renderer/commands/divider
 */

import type { LayoutBox } from '../../types/layout';
import type { DividerProps } from '../../types/ast';
import type { ThemeConfig } from '../../types/theme';
import type { RenderCommand } from '../../types/render';
import { px } from '../../types/primitives';

/**
 * Emits draw commands for divider nodes.
 * Supports both horizontal and vertical orientations based on box dimensions or props.
 */
export function emitDividerCommands(
  box: LayoutBox,
  props: DividerProps | undefined,
  theme: ThemeConfig,
  out: RenderCommand[],
): void {
  // Determine orientation: props take precedence, fallback to box dimensions
  const isHorizontal = props?.direction === 'vertical' ? false : (props?.direction === 'horizontal' ? true : box.contentWidth >= box.contentHeight);
  const color = props?.color ?? theme.colors.border;
  const thickness = props?.thickness ?? px(2);

  if (isHorizontal) {
    // Center the line in its allocated height.
    // We account for marginTop if available to ensure the line is visually centered.
    const centerY = props
      ? px(box.contentY + props.marginTop + thickness / 2)
      : px(box.contentY + box.contentHeight / 2);

    out.push({
      kind: 'draw-line',
      nodeId: box.nodeId,
      x1: box.contentX,
      y1: centerY,
      x2: px(box.contentX + box.contentWidth),
      y2: centerY,
      color,
      lineWidth: thickness,
    });
  } else {
    // Vertical divider
    const centerX = px(box.contentX + box.contentWidth / 2);
    out.push({
      kind: 'draw-line',
      nodeId: box.nodeId,
      x1: centerX,
      y1: box.contentY,
      x2: centerX,
      y2: px(box.contentY + box.contentHeight),
      color,
      lineWidth: thickness,
    });
  }
}
