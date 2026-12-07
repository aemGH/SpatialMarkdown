/**
 * Command Builder — Converts LayoutBox tree → flat RenderCommand[].
 *
 * Walks the LayoutBox tree depth-first, emitting renderer-agnostic draw
 * commands that can be consumed by any backend (Canvas, SVG, React).
 *
 * @module @spatial/renderer/command-builder
 */

import type { LayoutBox } from '../types/layout';
import type { SpatialNode } from '../types/ast';
import type { ThemeConfig } from '../types/theme';
import type { RenderCommand } from '../types/render';
import type { NodeId } from '../types/primitives';
import { px } from '../types/primitives';
import { getNodeBackground, getBackgroundColor, isTextBearing, getFontForKind, getLineHeightForKind, getTextColor, getBorderRadius, emitTextLines, emitFillRect, emitClipRect, emitRestoreClip, getRenderTextMaxWidth, isEmptyContentComponent } from './commands/shared';
import { emitDividerCommands } from './commands/divider';
import { emitQuoteCommands } from './commands/quote';
import { emitImageCommands } from './commands/image';
import { emitMetricCardCommands } from './commands/metric-card';
import { emitCalloutCommands } from './commands/callout';
import { emitCodeBlockCommands } from './commands/code-block';
import { emitDataTableCommands } from './commands/data-table';
import { emitChartCommands } from './commands/chart';

/**
 * Recursively walks a single LayoutBox, appending RenderCommands to the output array.
 */
function walkBox(
  box: LayoutBox,
  theme: ThemeConfig,
  nodeIndex: ReadonlyMap<NodeId, SpatialNode>,
  out: RenderCommand[],
): void {
  const { kind } = box;
  const astNode = nodeIndex.get(box.nodeId);

  // Skip ghost/empty content components — an LLM-emitted <Callout /> or
  // <Quote></Quote> would otherwise render as a confusing outlined box.
  const isEmpty = isEmptyContentComponent(astNode);

  // 1. Background fill & Border
  let bgColor: string | null = getBackgroundColor(kind, theme);

  // Override with AST props background if provided
  if (astNode !== undefined) {
    const propsBg = getNodeBackground(astNode);
    if (propsBg !== undefined && propsBg !== 'transparent') {
      bgColor = propsBg;
    }
  }

  if (!isEmpty && bgColor !== null && bgColor !== 'transparent') {
    const borderRadius = getBorderRadius(kind, theme);
    out.push(emitFillRect(box, bgColor, borderRadius));

    if (kind === 'metric-card' || kind === 'callout' || kind === 'code-block' || kind === 'quote') {
      out.push({
        kind: 'stroke-rect',
        nodeId: box.nodeId,
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        color: theme.colors.border,
        lineWidth: px(1),
        borderRadius,
      });
    }
  }

  // 2. Clipping
  if (box.clipChildren) {
    const borderRadius = getBorderRadius(kind, theme);
    out.push(emitClipRect(box, borderRadius));
  }

  // 3. Divider (before children, since divider is a leaf)
  if (kind === 'divider') {
    if (astNode !== undefined && astNode.kind === 'divider') {
      emitDividerCommands(box, astNode.props, theme, out);
    } else {
      emitDividerCommands(box, undefined, theme, out);
    }
  }

  // 4. Image
  if (kind === 'image') {
    if (astNode !== undefined && astNode.kind === 'image') {
      emitImageCommands(box, astNode.props, out);
    } else {
      emitImageCommands(box, undefined, out);
    }
  }

  // 5. MetricCard — dedicated structured rendering
  if (kind === 'metric-card') {
    if (astNode !== undefined && astNode.kind === 'metric-card') {
      emitMetricCardCommands(box, astNode.props, theme, out);
    }
  }

  // 6. Callout — dedicated rendering (title + accent stripe)
  if (kind === 'callout' && !isEmpty) {
    if (astNode !== undefined && astNode.kind === 'callout') {
      emitCalloutCommands(box, astNode.props, theme, out);
    }
  }

  // 6b. Quote — dedicated rendering (accent stripe)
  if (kind === 'quote' && !isEmpty) {
    if (astNode !== undefined && astNode.kind === 'quote') {
      emitQuoteCommands(box, astNode.props, theme, out);
    }
  }

  // 6c. CodeBlock — dedicated rendering (title, line numbers)
  if (kind === 'code-block' && !isEmpty) {
    if (astNode !== undefined && astNode.kind === 'code-block') {
      emitCodeBlockCommands(box, astNode.props, theme, out);
    }
  }

  // 6d. DataTable — dedicated rendering (header row + body rows + dividers)
  if (kind === 'data-table' && !isEmpty) {
    if (astNode !== undefined && astNode.kind === 'data-table') {
      emitDataTableCommands(box, astNode.props, astNode.textBuffer.raw, theme, out);
    }
  }

  // 6e. Chart — dedicated rendering (title, plot area, legend)
  if (kind === 'chart' && !isEmpty) {
    if (astNode !== undefined && astNode.kind === 'chart') {
      emitChartCommands(box, astNode.props, astNode.textBuffer.raw, theme, out);
    }
  }

  // 7. Text-bearing nodes with measurement data
  if (isTextBearing(kind) && box.measurement !== null) {
    const fontDescriptor = getFontForKind(kind, theme, astNode);
    const color = getTextColor(kind, theme, astNode);
    const lineHeight = getLineHeightForKind(kind, theme, astNode);
    const renderMaxWidth = getRenderTextMaxWidth(box, kind, theme, astNode);
    emitTextLines(box, box.measurement, fontDescriptor, color, lineHeight, box.contentY, out, box.contentX, renderMaxWidth);
  }

  // 8. Recurse into children
  for (const child of box.children) {
    walkBox(child, theme, nodeIndex, out);
  }

  // 9. Restore clip (after children)
  if (box.clipChildren) {
    out.push(emitRestoreClip(box));
  }
}


// ─── Public API ──────────────────────────────────────────────────────

/**
 * Converts a tree of LayoutBox nodes into a flat array of renderer-agnostic
 * draw commands. The commands are emitted in painter's order (back-to-front)
 * via depth-first traversal.
 *
 * @param boxes     - Top-level LayoutBox array (typically one per slide).
 * @param theme     - Theme configuration for colors, fonts, and spacing.
 * @param nodeIndex - Map from NodeId → SpatialNode for accessing AST props
 *                    (needed for structured components like MetricCard, Callout).
 * @returns Flat array of RenderCommands in draw order.
 */
export function buildRenderCommands(
  boxes: ReadonlyArray<LayoutBox>,
  theme: ThemeConfig,
  nodeIndex?: ReadonlyMap<NodeId, SpatialNode>,
): RenderCommand[] {
  const commands: RenderCommand[] = [];
  const index = nodeIndex ?? new Map<NodeId, SpatialNode>();
  for (const box of boxes) {
    walkBox(box, theme, index, commands);
  }
  return commands;
}
