/**
 * Render geometry regressions: text boxes must stay where the layout put
 * them, in every renderer.
 *
 * FillTextCommand contract: (x, y) is the top-left of a `maxWidth`-wide box
 * and `align` positions the text inside it. The Android (Compose) renderer
 * always worked this way; the web canvas renderer and some emitters treated
 * `x` as the alignment anchor, which cut off chart axis labels on the web and
 * pushed right/center-aligned table cells out of place on Android.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { createPipeline } from '../../src/pipeline';
import type { SpatialPipeline } from '../../src/pipeline';
import { createNodeCanvasMeasurementContext } from '../../src/ssr/index';
import { createCanvasRenderer } from '../../src/renderer/canvas/index';
import { normalizeCodeBlockText } from '../../src/engine/measurement/text-collector';
import type { RenderCommand, FillTextCommand } from '../../src/types/render';
import { px, font, nodeId } from '../../src/types/primitives';

const pipelines: SpatialPipeline[] = [];
afterEach(() => {
  for (const p of pipelines.splice(0)) p.destroy();
});

function renderDoc(markup: string, width = 800): RenderCommand[] {
  const p = createPipeline({ measurementContext: createNodeCanvasMeasurementContext() });
  pipelines.push(p);
  p.resize(width, 600);
  let out: RenderCommand[] = [];
  p.onRender((c) => { out = [...c]; });
  p.feed(markup);
  p.end();
  return out;
}

const isText = (c: RenderCommand): c is FillTextCommand => c.kind === 'fill-text';

describe('canvas renderer: FillTextCommand box contract', () => {
  function recordFillText(cmd: FillTextCommand): { x: number; align: string } {
    const calls: Array<{ x: number; align: string }> = [];
    const state: Record<string, unknown> = {};
    const ctx = new Proxy(state, {
      get(target, prop) {
        if (prop === 'fillText') {
          return (_t: string, x: number) => { calls.push({ x, align: String(target['textAlign']) }); };
        }
        if (prop in target) return target[prop as string];
        return () => undefined; // every other drawing method is a no-op
      },
      set(target, prop, value) { target[prop as string] = value; return true; },
    });
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 300;
    (canvas as unknown as { getContext: () => unknown }).getContext = () => ctx;
    createCanvasRenderer(canvas).render([cmd]);
    expect(calls).toHaveLength(1);
    return calls[0]!;
  }

  const base: FillTextCommand = {
    kind: 'fill-text', nodeId: nodeId(1), text: '376.2', x: px(100), y: px(10),
    font: font('11px sans-serif'), color: '#000', maxWidth: px(40), lineHeight: px(14),
  };

  it('left: anchors at x', () => {
    expect(recordFillText({ ...base, align: 'left' })).toEqual({ x: 100, align: 'left' });
  });
  it('center: anchors at the middle of the box', () => {
    expect(recordFillText({ ...base, align: 'center' })).toEqual({ x: 120, align: 'center' });
  });
  it('right: anchors at the right edge of the box', () => {
    expect(recordFillText({ ...base, align: 'right' })).toEqual({ x: 140, align: 'right' });
  });
});

describe('chart', () => {
  const chart = (rows: string) => `<Slide><Chart type="bar" title="Cost" height={220}>
Month,Cost
${rows}
</Chart></Slide>`;

  for (const [name, rows] of [
    ['3-digit values', 'Jan,342\nFeb,318\nMar,305'],
    ['large values', 'Jan,1250000\nFeb,980000'],
    ['negative values', 'Jan,-342.5\nFeb,120'],
  ] as const) {
    it(`y-axis labels fit inside the chart (${name})`, () => {
      const cmds = renderDoc(chart(rows));
      const clip = cmds.find((c) => c.kind === 'clip-rect' && c.width < 800);
      expect(clip).toBeDefined();
      const plotLeft = Math.min(
        ...cmds.filter((c) => c.kind === 'draw-line').map((c) => (c as { x1: number }).x1),
      );
      const ticks = cmds.filter(isText).filter((c) => c.align === 'right');
      expect(ticks.length).toBe(5);
      for (const t of ticks) {
        // Box starts inside the chart's clip and ends before the plot area
        expect(t.x).toBeGreaterThanOrEqual((clip as { x: number }).x);
        expect(t.x + t.maxWidth).toBeLessThanOrEqual(plotLeft);
        // ...and is wide enough for the label (11px font, ~6.5px per digit)
        expect(t.maxWidth).toBeGreaterThanOrEqual(t.text.length * 6.5);
      }
    });
  }

  it('x-axis labels are boxed by their own segment', () => {
    const cmds = renderDoc(chart('Jan,1\nFeb,2\nMar,3'));
    const labels = cmds.filter(isText).filter((c) => c.align === 'center');
    expect(labels.map((l) => l.text)).toEqual(['Jan', 'Feb', 'Mar']);
    const w = labels[0]!.maxWidth;
    expect(labels[1]!.x - labels[0]!.x).toBeCloseTo(w, 5); // adjacent, non-overlapping boxes
  });
});

describe('data table', () => {
  it('right- and center-aligned cells stay inside their column', () => {
    const cmds = renderDoc(`<Slide><DataTable columns="Name|Mid:center|Revenue:right">
Acme|x|1,250.5
Globex|y|980
</DataTable></Slide>`);
    const clip = cmds.find((c) => c.kind === 'clip-rect' && c.width < 800) as
      { x: number; width: number } | undefined;
    expect(clip).toBeDefined();
    const colW = clip!.width / 3;
    for (const t of cmds.filter(isText)) {
      const col = Math.floor((t.x - clip!.x) / colW);
      const colLeft = clip!.x + col * colW;
      expect(t.x).toBeGreaterThanOrEqual(colLeft);
      expect(t.x + t.maxWidth).toBeLessThanOrEqual(colLeft + colW + 0.001);
    }
  });
});

describe('code block', () => {
  it('normalizeCodeBlockText drops the wrapper lines only', () => {
    expect(normalizeCodeBlockText('\nconst a = 1;\n  b();\n    ')).toBe('const a = 1;\n  b();');
    expect(normalizeCodeBlockText('const a = 1;')).toBe('const a = 1;');
    expect(normalizeCodeBlockText('\n\nkeep blank above\n\n')).toBe('\nkeep blank above\n');
    expect(normalizeCodeBlockText('\n    ')).toBe('');
    expect(normalizeCodeBlockText('streaming\n')).toBe('streaming');
  });

  it('renders without a blank first or last line', () => {
    const cmds = renderDoc(`<Slide>
  <CodeBlock language="ts">
const a = 1;
const b = 2;
  </CodeBlock>
</Slide>`);
    const texts = cmds.filter(isText).map((c) => c.text);
    // line number, code, line number, code
    expect(texts).toEqual(['1', 'const a = 1;', '2', 'const b = 2;']);
  });
});
