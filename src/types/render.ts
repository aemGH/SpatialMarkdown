/**
 * Renderer-agnostic draw commands.
 *
 * @module @spatial/types/render
 */

import type { Pixels, NodeId, FontDescriptor } from './primitives';

/** Renderer-agnostic draw command — consumed by Canvas and Android backends. */
export type RenderCommand =
  | FillRectCommand
  | StrokeRectCommand
  | FillTextCommand
  | DrawImageCommand
  | ClipRectCommand
  | RestoreClipCommand
  | DrawLineCommand;

/** Fills a rounded rectangle with a solid color. */
export interface FillRectCommand {
  readonly kind: 'fill-rect';
  readonly nodeId: NodeId;
  readonly x: Pixels;
  readonly y: Pixels;
  readonly width: Pixels;
  readonly height: Pixels;
  readonly color: string;
  readonly borderRadius: Pixels;
}

/** Strokes the outline of a rounded rectangle. */
export interface StrokeRectCommand {
  readonly kind: 'stroke-rect';
  readonly nodeId: NodeId;
  readonly x: Pixels;
  readonly y: Pixels;
  readonly width: Pixels;
  readonly height: Pixels;
  readonly color: string;
  readonly lineWidth: Pixels;
  readonly borderRadius: Pixels;
}

/** Draws a text string at a given position with font, color, and max-width constraints. */
/**
 * Draws text inside a box.
 *
 * Positioning contract (every renderer must follow it):
 *   - `x`, `y` are the TOP-LEFT corner of a box `maxWidth` pixels wide.
 *   - `align` places the text inside that box: 'left' at `x`, 'center'
 *     at `x + maxWidth / 2`, 'right' at `x + maxWidth`.
 *   - `x` is never the alignment anchor itself.
 */
export interface FillTextCommand {
  readonly kind: 'fill-text';
  readonly nodeId: NodeId;
  readonly text: string;
  /** Left edge of the text box (not the alignment anchor). */
  readonly x: Pixels;
  /** Top edge of the first line. */
  readonly y: Pixels;
  readonly font: FontDescriptor;
  readonly color: string;
  /** Width of the text box; text wider than this is squeezed or clipped. */
  readonly maxWidth: Pixels;
  readonly lineHeight: Pixels;
  /** Horizontal alignment inside the box. Defaults to 'left' if undefined. */
  readonly align?: 'left' | 'center' | 'right';
}

/** Draws a raster image into the specified rectangle. */
export interface DrawImageCommand {
  readonly kind: 'draw-image';
  readonly nodeId: NodeId;
  readonly src: string;
  readonly x: Pixels;
  readonly y: Pixels;
  readonly width: Pixels;
  readonly height: Pixels;
}

/** Pushes a rectangular clip region onto the rendering context. */
export interface ClipRectCommand {
  readonly kind: 'clip-rect';
  readonly nodeId: NodeId;
  readonly x: Pixels;
  readonly y: Pixels;
  readonly width: Pixels;
  readonly height: Pixels;
  readonly borderRadius: Pixels;
}

/** Pops the most recent clip region, restoring the previous clipping state. */
export interface RestoreClipCommand {
  readonly kind: 'restore-clip';
  readonly nodeId: NodeId;
}

/** Draws a straight line between two points with a given color and width. */
export interface DrawLineCommand {
  readonly kind: 'draw-line';
  readonly nodeId: NodeId;
  readonly x1: Pixels;
  readonly y1: Pixels;
  readonly x2: Pixels;
  readonly y2: Pixels;
  readonly color: string;
  readonly lineWidth: Pixels;
}
