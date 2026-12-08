/**
 * Shared helpers for render-command emission: theme lookups, text
 * emission and primitive command constructors.
 *
 * @module @spatial/renderer/commands/shared
 */

import type { LayoutBox, MeasurementResult, LineDetailMeasurement } from '../../types/layout';
import type { NodeKind, SpatialNode } from '../../types/ast';
import type { ThemeConfig } from '../../types/theme';
import type { RenderCommand, FillRectCommand, DrawImageCommand, ClipRectCommand, RestoreClipCommand } from '../../types/render';
import type { Pixels, FontDescriptor } from '../../types/primitives';
import { px } from '../../types/primitives';
import { resolveHeadingWidth, resolveProseWidth } from '../../engine/readable-width';

// ─── Theme-based Background Color Mapping ────────────────────────────

/**
 * Extracts the background color from a SpatialNode's props, if the node
 * kind has a background property. Returns undefined for nodes without
 * a background prop.
 */
export function getNodeBackground(node: SpatialNode): string | undefined {
  switch (node.kind) {
    case 'slide':
      return node.props.background;
    case 'canvas':
      return node.props.background;
    case 'metric-card':
      return node.props.background;
    case 'code-block':
      return node.props.background;
    case 'callout':
      // Callout doesn't have a background prop — its background comes from the theme
      return undefined;
    case 'quote':
      // Quote doesn't have a background prop — uses theme surface
      return undefined;
    default:
      return undefined;
  }
}


/**
 * Returns the background color for a given node kind, or null if no
 * background should be painted.
 */
export function getBackgroundColor(
  kind: NodeKind,
  theme: ThemeConfig,
): string | null {
  switch (kind) {
    case 'slide':
      return theme.colors.background;
    case 'metric-card':
    case 'code-block':
      return theme.colors.surface;
    case 'callout':
      // Callout gets a more subtle tinted background
      return `${theme.colors.info}0D`;
    case 'quote':
      return theme.colors.surface;
    case 'canvas':
      return theme.colors.background;
    // DataTable and Chart paint their own backgrounds inside dedicated
    // emitters (header row tint, alternating stripes, plot frame, etc.).
    case 'data-table':
    case 'chart':
    // Layout containers without explicit backgrounds
    case 'auto-grid':
    case 'stack':
    case 'columns':
    // Primitives without backgrounds
    case 'text':
    case 'heading':
    case 'spacer':
    case 'divider':
    case 'image':
      return null;
  }
}

/**
 * Determines whether a node kind carries text content that should
 * be rendered via a generic FillTextCommand from measurement data.
 *
 * MetricCard and Callout are excluded here — they have dedicated
 * rendering functions that handle their structured content.
 */
export function isTextBearing(kind: NodeKind): boolean {
  switch (kind) {
    case 'text':
    case 'heading':
      return true;
    // MetricCard, Callout, Quote, and CodeBlock are rendered by dedicated emitters
    case 'code-block':
    case 'quote':
    case 'callout':
    case 'metric-card':
    case 'slide':
    case 'auto-grid':
    case 'stack':
    case 'columns':
    case 'canvas':
    case 'data-table':
    case 'chart':
    case 'spacer':
    case 'divider':
    case 'image':
      return false;
  }
}

/**
 * Returns the font descriptor for a given node kind from the theme.
 */
export function getFontForKind(
  kind: NodeKind,
  theme: ThemeConfig,
  node?: SpatialNode
): FontDescriptor {
  switch (kind) {
    case 'heading': {
      if (node && node.kind === 'heading') {
        const level = node.props.level;
        if (level === 1) return theme.fonts.h1;
        if (level === 2) return theme.fonts.h2;
        if (level === 3) return theme.fonts.h3;
      }
      return theme.fonts.heading;
    }
    case 'code-block':
      return theme.fonts.mono;
    case 'text':
    case 'quote':
    case 'callout':
    case 'metric-card':
      return theme.fonts.body;
    default:
      return theme.fonts.body;
  }
}

/**
 * Returns the line height for a given node kind from the theme.
 */
export function getLineHeightForKind(
  kind: NodeKind,
  theme: ThemeConfig,
  node?: SpatialNode
): Pixels {
  switch (kind) {
    case 'heading': {
      if (node && node.kind === 'heading') {
        const level = node.props.level;
        if (level === 1) return theme.lineHeights.display;
      }
      return theme.lineHeights.heading;
    }
    case 'code-block':
      return theme.lineHeights.mono;
    case 'text':
    case 'quote':
    case 'callout':
    case 'metric-card':
      return theme.lineHeights.body;
    default:
      return theme.lineHeights.body;
  }
}

/**
 * Returns the text color for a given node kind from the theme.
 */
export function getTextColor(
  kind: NodeKind,
  theme: ThemeConfig,
  node?: SpatialNode
): string {
  switch (kind) {
    case 'heading': {
      if (node && node.kind === 'heading') {
        if (node.props.level === 1) return theme.colors.accent;
      }
      return theme.colors.text;
    }
    case 'code-block':
      return theme.colors.text;
    case 'text':
    case 'quote':
    case 'callout':
    case 'metric-card':
      return theme.colors.text;
    default:
      return theme.colors.text;
  }
}

/**
 * Returns the default border radius for a given node kind.
 */
export function getBorderRadius(kind: NodeKind, theme: ThemeConfig): Pixels {
  switch (kind) {
    case 'metric-card':
    case 'callout':
    case 'code-block':
      return theme.spacing.sm;
    case 'slide':
    case 'canvas':
      return px(0);
    default:
      return px(0);
  }
}

// ─── Measurement Helpers ─────────────────────────────────────────────

export function isLineDetail(m: MeasurementResult): m is LineDetailMeasurement {
  return m.kind === 'line-detail';
}

// ─── Text Emission ──────────────────────────────────────────────────

/**
 * Emits one FillTextCommand per line of text in the measurement.
 */
export function emitTextLines(
  box: LayoutBox,
  measurement: MeasurementResult,
  font: FontDescriptor,
  color: string,
  lineHeight: Pixels,
  startY: Pixels,
  out: RenderCommand[],
  x: Pixels,
  maxWidth: Pixels,
): void {
  if (isLineDetail(measurement)) {
    measurement.lines.forEach((line, index) => {
      out.push({
        kind: 'fill-text',
        nodeId: box.nodeId,
        text: line.text,
        x: x,
        y: px(startY + index * lineHeight),
        font,
        color,
        maxWidth,
        lineHeight,
        align: 'left',
      });
    });
  }
}

// ─── Command Emitters ────────────────────────────────────────────────

export function emitFillRect(
  box: LayoutBox,
  color: string,
  borderRadius: Pixels,
): FillRectCommand {
  return {
    kind: 'fill-rect',
    nodeId: box.nodeId,
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    color,
    borderRadius,
  };
}

export function emitClipRect(box: LayoutBox, borderRadius: Pixels): ClipRectCommand {
  return {
    kind: 'clip-rect',
    nodeId: box.nodeId,
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    borderRadius,
  };
}

export function emitRestoreClip(box: LayoutBox): RestoreClipCommand {
  return {
    kind: 'restore-clip',
    nodeId: box.nodeId,
  };
}

// removed emitFillText and emitDrawLine

export function emitDrawImage(box: LayoutBox, src: string): DrawImageCommand {
  return {
    kind: 'draw-image',
    nodeId: box.nodeId,
    src,
    x: box.contentX,
    y: box.contentY,
    width: box.contentWidth,
    height: box.contentHeight,
  };
}

// ─── Core Tree Walker ────────────────────────────────────────────────

export function getRenderTextMaxWidth(
  box: LayoutBox,
  kind: NodeKind,
  theme: ThemeConfig,
  node?: SpatialNode,
): Pixels {
  if (kind === 'text') {
    return resolveProseWidth(box.contentWidth, theme);
  }

  if (kind === 'heading' && node?.kind === 'heading') {
    return resolveHeadingWidth(box.contentWidth, theme);
  }

  return box.contentWidth;
}

/**
 * True when a node (recursively) contains no actual visible content.
 * A subtree counts as empty when every descendant is either a whitespace
 * text node, an empty primitive (Spacer/Divider aside), or another empty
 * container. Used to detect LLM-emitted ghost components.
 */
function hasAnyRenderableContent(node: SpatialNode): boolean {
  // Anything with a non-whitespace textBuffer is real content.
  if ('textBuffer' in node && node.textBuffer.raw.trim().length > 0) {
    return true;
  }

  // Primitives that always paint something regardless of text.
  if (node.kind === 'divider' || node.kind === 'image' || node.kind === 'metric-card' || node.kind === 'chart' || node.kind === 'data-table' || node.kind === 'spacer') {
    // MetricCard/Chart/DataTable always have attribute-driven visuals.
    // Divider/Image are always renderable. Spacer is invisible but is a
    // deliberate layout tool — counts as "intentional content".
    return true;
  }

  // Recurse into children.
  if ('children' in node) {
    for (const child of node.children) {
      if (hasAnyRenderableContent(child)) return true;
    }
  }

  return false;
}

/**
 * Determine whether a content component is "empty" — produced by the LLM
 * without any actual content. We skip background + border rendering for
 * these nodes so they don't manifest as ghost boxes on the canvas.
 *
 * A component is considered empty when:
 *   - Callout:    no title AND no body text AND no renderable descendants
 *   - Quote:      no body text AND no cite AND no renderable descendants
 *   - CodeBlock:  no body text AND no title
 *   - DataTable:  no body rows (the header alone isn't enough to be useful)
 *   - Chart:      no body data lines
 *   - MetricCard: always populated via required attributes (never empty)
 */
export function isEmptyContentComponent(node: SpatialNode | undefined): boolean {
  if (node === undefined) return false;
  switch (node.kind) {
    case 'callout': {
      const hasTitle = node.props.title.length > 0;
      const hasBody = node.textBuffer.raw.trim().length > 0;
      if (hasTitle || hasBody) return false;
      return !node.children.some(hasAnyRenderableContent);
    }
    case 'quote': {
      const hasBody = node.textBuffer.raw.trim().length > 0;
      const hasCite = node.props.cite !== undefined && node.props.cite.length > 0;
      if (hasBody || hasCite) return false;
      return !node.children.some(hasAnyRenderableContent);
    }
    case 'code-block': {
      const hasBody = node.textBuffer.raw.trim().length > 0;
      const hasTitle = node.props.title !== undefined && node.props.title.length > 0;
      return !hasBody && !hasTitle;
    }
    case 'data-table': {
      // Skip when there are no data rows (header alone = not a useful table).
      const raw = node.textBuffer.raw;
      if (raw.trim().length === 0) return true;
      for (const line of raw.split('\n')) {
        if (line.trim().length > 0) return false;
      }
      return true;
    }
    case 'chart': {
      // Need at least a header line + one data line to draw anything.
      const raw = node.textBuffer.raw;
      const lines = raw.split('\n').filter(l => l.trim().length > 0);
      return lines.length < 2;
    }
    default:
      return false;
  }
}
