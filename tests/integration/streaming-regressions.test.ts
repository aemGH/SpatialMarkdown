/**
 * Regression tests for streaming behaviour: each test pins down a bug that
 * once shipped (text loss, premature closing, hidden partial lines, ...).
 *
 * The core invariant: however the input is chunked, and however many
 * frames run in between, the final document must be the same.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { createPipeline } from '../../src/pipeline';
import { createNodeCanvasMeasurementContext } from '../../src/ssr/index';
import type { EngineConfig } from '../../src/config';
import type { SpatialPipeline } from '../../src/pipeline';
import type { SpatialNode } from '../../src/types/ast';
import type { RenderCommand } from '../../src/types/render';

// ─── Helpers ─────────────────────────────────────────────────────────

/** Compact, stable description of a subtree: kinds + text + key props. */
function describeTree(nodes: ReadonlyArray<SpatialNode>): string {
  return nodes
    .map((n) => {
      let s = n.kind;
      if ('textBuffer' in n) s += JSON.stringify(n.textBuffer.raw);
      if ('children' in n && n.children.length > 0) s += `[${describeTree(n.children)}]`;
      return s;
    })
    .join(',');
}

function allText(commands: ReadonlyArray<RenderCommand>): string {
  return commands
    .filter((c): c is Extract<RenderCommand, { kind: 'fill-text' }> => c.kind === 'fill-text')
    .map((c) => c.text)
    .join(' ');
}

/** Feed `src` in `size`-char chunks, running a layout frame after each. */
function feedChunked(p: SpatialPipeline, src: string, size: number): void {
  for (let i = 0; i < src.length; i += size) {
    p.feed(src.slice(i, i + size));
    p.flush();
  }
  p.end();
}

const DOC = `<Slide
  padding={32}>
  <Heading level={1}>Quarterly Review</Heading>
  <Stack gap={8}>
    <Text>First paragraph.</Text>
    <Text>Second paragraph.</Text>
    <Text>Lead-in</Text> trailing loose text
    that keeps streaming
    across lines.
  </Stack>
  <CodeBlock language="ts">const a = 1 < 2;
const b = "</Code" + "Block>";</CodeBlock>
  <MetricCard label='Revenue, Q1' value="$4.2M" />
</Slide>`;

// ─── Tests ───────────────────────────────────────────────────────────

describe('streaming regressions', () => {
  const pipelines: SpatialPipeline[] = [];
  const make = (config: Partial<EngineConfig> = {}): SpatialPipeline => {
    const p = createPipeline({ measurementContext: createNodeCanvasMeasurementContext(), ...config });
    pipelines.push(p);
    return p;
  };
  afterEach(() => {
    for (const p of pipelines.splice(0)) p.destroy();
  });

  it('produces the same document for any chunking, with frames in between', () => {
    const whole = make();
    whole.feed(DOC);
    whole.end();
    const expected = describeTree(whole.getDocument().children);

    for (const size of [1, 2, 3, 7, 16, 64]) {
      const p = make();
      feedChunked(p, DOC, size);
      expect(describeTree(p.getDocument().children), `chunk size ${size}`).toBe(expected);
    }
  });

  it('never loses text streamed after a closed <Text> (was: silently dropped)', () => {
    const p = make();
    let commands: ReadonlyArray<RenderCommand> = [];
    p.onRender((c) => { commands = c; });

    for (const chunk of ['<Stack><Text>Hello</Text> world\n', 'this is\n', 'not lost\n', '</Stack>']) {
      p.feed(chunk);
      p.flush();
    }
    p.end();

    const text = allText(commands);
    expect(text).toContain('Hello');
    expect(text).toContain('this is');
    expect(text).toContain('not lost');
  });

  it('keeps explicit <Text> elements as separate paragraphs', () => {
    const p = make();
    p.feed('<Stack>\n  <Text>One</Text>\n  <Text>Two</Text>\n</Stack>');
    p.end();
    const stack = p.getDocument().children[0]!;
    expect(describeTree([stack])).toBe('stack[text"One",text"Two"]');
  });

  it('flush() mid-stream does not close open tags (use end() for that)', () => {
    const p = make();
    p.feed('<Slide><Heading level={1}>Ti');
    p.flush();
    p.feed('tle</Heading>more text</Slide>');
    p.end();

    const doc = p.getDocument();
    expect(doc.children).toHaveLength(1);
    expect(describeTree(doc.children)).toBe('slide[heading"Title",text"more text"]');
  });

  it('renders a partial line before its newline arrives', () => {
    const p = make();
    let commands: ReadonlyArray<RenderCommand> = [];
    p.onRender((c) => { commands = c; });
    p.feed('<Slide>Hello wor');
    p.flush();
    expect(allText(commands)).toContain('Hello wor');
  });

  it('end() closes every node', () => {
    const p = make();
    p.feed('<Slide><Stack><Text>unfinished');
    p.end();
    const walk = (nodes: ReadonlyArray<SpatialNode>): boolean =>
      nodes.every((n) => n.status === 'closed' && (!('children' in n) || walk(n.children)));
    expect(walk(p.getDocument().children)).toBe(true);
  });

  it('feedStream ends the document when the stream finishes', async () => {
    const p = make();
    const chunks = ['<Slide><Heading level={2}>Str', 'eamed</Heading>', 'Body text'];
    const stream = new ReadableStream<string>({
      start(controller) {
        for (const c of chunks) controller.enqueue(c);
        controller.close();
      },
    });
    p.feedStream(stream);
    await vi.waitFor(() => {
      expect(p.getDocument().openStack).toHaveLength(0);
      expect(p.getDocument().children.length).toBeGreaterThan(0);
    });
    p.flush();
    expect(describeTree(p.getDocument().children)).toBe('slide[heading"Streamed",text"Body text"]');
  });

  it('an idle flush() during a pause in the stream keeps tags open (QuickJS adapter path)', () => {
    const p = make();
    p.feed('<Slide><Stack><Text>First half');
    p.flush(); // the adapter's 250 ms idle timer
    p.feed(' second half</Text></Stack>after stack</Slide>');
    p.end();
    expect(describeTree(p.getDocument().children)).toBe('slide[stack[text"First half second half"],text"after stack"]');
  });

  describe('image URL policy', () => {
    const imagesFor = (src: string, resolve?: (s: string) => string | null): string[] => {
      const p = resolve !== undefined ? make({ resolveImageSrc: resolve }) : make();
      let commands: ReadonlyArray<RenderCommand> = [];
      p.onRender((c) => { commands = c; });
      p.feed(`<Slide><Image src="${src}" width={200} height={100} /></Slide>`);
      p.end();
      return commands.filter((c) => c.kind === 'draw-image').map((c) => (c as { src: string }).src);
    };

    it('allows https and data:image by default', () => {
      expect(imagesFor('https://example.com/a.png')).toEqual(['https://example.com/a.png']);
      expect(imagesFor('data:image/png;base64,AAAA')).toEqual(['data:image/png;base64,AAAA']);
    });

    it('drops other schemes by default', () => {
      expect(imagesFor('javascript:alert(1)')).toEqual([]);
      expect(imagesFor('file:///etc/passwd')).toEqual([]);
    });

    it('applies a custom resolver', () => {
      const viaProxy = (s: string): string | null =>
        s.startsWith('https://trusted.example/') ? `/img-proxy?u=${encodeURIComponent(s)}` : null;
      expect(imagesFor('https://evil.example/?leak=1', viaProxy)).toEqual([]);
      expect(imagesFor('https://trusted.example/a.png', viaProxy)).toEqual([
        '/img-proxy?u=https%3A%2F%2Ftrusted.example%2Fa.png',
      ]);
    });
  });
});
