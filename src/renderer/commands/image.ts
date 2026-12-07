/**
 * Image render commands.
 *
 * @module @spatial/renderer/commands/image
 */

import type { LayoutBox } from '../../types/layout';
import type { ImageProps } from '../../types/ast';
import type { RenderCommand } from '../../types/render';
import { emitDrawImage } from './shared';

/**
 * Emits draw commands for image nodes.
 * Uses the src from the AST node props when available,
 * falling back to an empty placeholder if unavailable.
 */
export function emitImageCommands(
  box: LayoutBox,
  props: ImageProps | undefined,
  out: RenderCommand[],
): void {
  const src = props?.src ?? '';
  if (src.length === 0) {
    // No image source — nothing to draw
    return;
  }
  out.push(emitDrawImage(box, src));
}
