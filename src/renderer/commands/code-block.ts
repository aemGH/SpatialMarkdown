/**
 * CodeBlock render commands (title, line numbers).
 *
 * @module @spatial/renderer/commands/code-block
 */

import type { LayoutBox } from '../../types/layout';
import type { CodeBlockProps } from '../../types/ast';
import type { ThemeConfig } from '../../types/theme';
import type { RenderCommand } from '../../types/render';
import { px } from '../../types/primitives';
import { CALLOUT_TITLE_FONT, CALLOUT_TITLE_LINE_HEIGHT } from '../../types/layout-constants';
import { isLineDetail } from './shared';

/**
 * Emits draw commands for CodeBlock nodes.
 * Renders the optional title bar, code lines, and optional line numbers.
 */
export function emitCodeBlockCommands(
  box: LayoutBox,
  props: CodeBlockProps,
  theme: ThemeConfig,
  out: RenderCommand[],
): void {
  // Note: walkBox already applies clip-rect for code-block (clipChildren = true),
  // so we don't add another clip here to avoid stack mismatches.

  let currentY = box.contentY;

  // 1. Title line
  if (props.title !== undefined && props.title.length > 0) {
    out.push({
      kind: 'fill-text',
      nodeId: box.nodeId,
      text: props.title,
      x: box.contentX,
      y: currentY,
      font: CALLOUT_TITLE_FONT,
      color: theme.colors.textSecondary,
      maxWidth: box.contentWidth,
      lineHeight: CALLOUT_TITLE_LINE_HEIGHT,
      align: 'left',
    });
    currentY = px(currentY + CALLOUT_TITLE_LINE_HEIGHT + theme.spacing.xs);
  }

  // 2. Body text (with or without line numbers)
  if (box.measurement !== null && isLineDetail(box.measurement)) {
    const lines = box.measurement.lines;
    const lineNumberWidth = props.showLineNumbers ? px(32) : px(0);
    const codeX = px(box.contentX + lineNumberWidth);
    const codeMaxWidth = px(box.contentWidth - lineNumberWidth);

    lines.forEach((line, index) => {
      const lineY = px(currentY + index * props.lineHeight);
      
      // Render line number
      if (props.showLineNumbers) {
        out.push({
          kind: 'fill-text',
          nodeId: box.nodeId,
          text: String(props.startLine + index),
          x: box.contentX,
          y: lineY,
          font: props.font,
          color: theme.colors.textSecondary,
          maxWidth: lineNumberWidth,
          lineHeight: props.lineHeight,
          align: 'left',
        });
      }

      // Render code line — maxWidth prevents overflow past container
      out.push({
        kind: 'fill-text',
        nodeId: box.nodeId,
        text: line.text,
        x: codeX,
        y: lineY,
        font: props.font,
        color: theme.colors.text,
        maxWidth: codeMaxWidth,
        lineHeight: props.lineHeight,
        align: 'left',
      });
    });
  }
}
