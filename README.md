# @spatial-markdown/engine

**A high-performance layout engine for LLM streaming output.**
Render structured, pixel-perfect documents in real time at 60fps — as
tokens arrive, one character at a time, with no DOM reflow.

```
LLM stream → Spatial Markdown → Pretext-measured geometry → Canvas / SVG / React
```

Built on [`@chenglou/pretext`](https://github.com/chenglou/pretext) for
DOM-less text measurement. Written in strict TypeScript. Zero `any`.

---

## Why this exists

Every current "LLM writes UI" tool (Claude Artifacts, v0, Gemini Canvas, Gamma,
Tome) streams tokens into a DOM and eats reflows. When the LLM says
`# Hello` the browser computes layout, then when it says `World` the browser
computes layout *again*, and everything jumps. On canvas, in real time, at
60fps, that's unacceptable.

This engine reads LLM tokens, measures every glyph *off-DOM* via pretext,
calculates absolute geometry in pure TypeScript, and emits renderer-agnostic
draw commands. The browser never computes layout because the browser was
never asked to. Result: **incremental LLM output without reflow.** In a
vertical flow, content already on screen stays put as new content streams
in below it. Rows that are still filling (grids, columns, tables, charts)
do re-flow as their children arrive.

## Quickstart

```bash
npm install @spatial-markdown/engine @chenglou/pretext
```

```ts
import { createPipeline } from '@spatial-markdown/engine';
import { createCanvasRenderer } from '@spatial-markdown/engine/canvas';

const canvas = document.querySelector('canvas')!;
const renderer = createCanvasRenderer(canvas);
const pipeline = createPipeline();

pipeline.onRender((commands) => renderer.render(commands));

pipeline.feed(`
  <Slide>
    <Heading level={1}>Hello, Spatial Markdown!</Heading>
    The engine measures text via pretext — zero reflow.
    <AutoGrid minChildWidth={180} gap={16}>
      <MetricCard label="Reflows" value="0" sentiment="positive" />
      <MetricCard label="FPS" value="60" sentiment="positive" />
    </AutoGrid>
  </Slide>
`);
pipeline.end(); // input complete: close open tags, lay out now
```

### Streaming from an LLM

```ts
const response = await fetch('/api/chat', { method: 'POST', body, signal });
await pipeline.feedStream(response.body!, { signal }); // bytes or strings
// feedStream calls end() for you when the stream finishes
```

Or push chunks yourself: call `pipeline.feed(chunk)` per chunk and
`pipeline.end()` once the response is done.

| Method | Use it for |
|---|---|
| `feed(text)` | Append a chunk. Layout runs on the next animation frame. |
| `flush()` | Run the pending layout pass synchronously (tests, SSR). Does **not** end the input. |
| `end()` | The input is complete: emit any partial tag as text, close every open element, lay out. |
| `feedStream(stream, { signal })` | Consume a `ReadableStream` of strings or UTF-8 bytes; resolves when done, then calls `end()`. |
| `resize(w, h)` | Re-lay out the existing document at a new viewport size. Never re-feed the text. |

## Live demo

```bash
# Preset gallery (pick from 5 canned documents; see streaming simulation)
npm run demo
```

## Architecture (30-second version)

| Layer | Owner | What it does |
|---|---|---|
| **A. Engine** (`src/engine`) | Layout math | Pretext measurement, constraint solver, geometry calculator. Pure TS, no DOM. |
| **B. Parser** (`src/parser`) | DSL | Streaming tokenizer (FSM) → incremental AST builder → transform passes. |
| **C. Renderer** (`src/renderer`) | Pixels | Canvas 2D, SVG, React — all consume the same `RenderCommand[]`. |
| **D. Bridge** (`src/bridge`) | I/O | WebSocket + SSE adapters, ring buffer, backpressure, Python SDK types. |

Full details in [`specs/architecture.md`](./specs/architecture.md) and
[`specs/spatial-spec.md`](./specs/spatial-spec.md).

## Renderers

- **Canvas 2D** (`@spatial-markdown/engine/canvas`) — highest perf, best for
  streaming artifacts. Ships with DPR-aware HiDPI rendering.
- **SVG** (`@spatial-markdown/engine/svg`) — DOM mode for live apps,
  string mode for SSR / export / clipboard.
- **React** (`@spatial-markdown/engine/react`) — `<SpatialView>` component
  + `useSpatialPipeline` hook. Emits SVG-in-React for composability and
  text selection.

```tsx
import { SpatialView, useSpatialPipeline } from '@spatial-markdown/engine/react';

function Demo() {
  const { commands, pipeline } = useSpatialPipeline();
  useEffect(() => {
    pipeline?.feed('<Slide><Heading level={1}>Hi</Heading></Slide>');
    pipeline?.end();
  }, [pipeline]);
  return <SpatialView commands={commands} width={800} height={600} />;
}
```

## Tag vocabulary (short list — full spec in `specs/spatial-spec.md`)

**Layout containers:** `<Slide>`, `<Stack>`, `<Columns>`, `<AutoGrid>`, `<Canvas>`
**Content components:** `<MetricCard>`, `<DataTable>`, `<Chart>`, `<CodeBlock>`, `<Quote>`, `<Callout>`
**Primitives:** `<Heading>`, `<Text>`, `<Divider>`, `<Spacer>`, `<Image>`

Attributes may be written `key="v"`, `key='v'`, `key={expr}` (braces may
nest), `key=bare`, or just `key` (boolean true), and may span lines.

Closed taxonomy — no custom tags, no extensibility by design. The narrow
vocabulary is what lets LLMs produce structurally-valid output and lets
the engine guarantee zero layout shift.

## Performance

| Stage | Budget | Measured (mean, 10-slide doc) |
|---|---|---|
| Tokenize + AST build | < 1 ms | ~0.05 ms |
| Constraint solve | < 0.5 ms | ~0.12 ms |
| Pretext measurement (cache hit) | < 0.5 ms | ~0.02 ms |
| Geometry | < 1 ms | ~0.14 ms |
| **Full pipeline** | **< 16 ms** | **~0.15 ms** |

Run `npm run test:bench` to reproduce on your machine.

## Security

The engine renders model output, so treat it as untrusted input:

- **Images.** `<Image src>` URLs come from the model. A prompt-injected
  image URL can make the viewer's browser leak data to another server.
  By default only `https:`, `http:`, relative and `data:image/` URLs are
  loaded. Restrict further with `createPipeline({ resolveImageSrc })`:
  return a (possibly rewritten) URL, or `null` to drop the image.
- **Theme extraction.** `extractThemeFromURL()` fetches the site directly
  from the browser, so it only works for sites that allow cross-origin
  requests. For other sites, pass `proxyUrl` pointing at a CORS proxy you
  run yourself, or use `extractThemeFromHTML()` with the page source.
  No third-party service is ever contacted.
- **SVG string mode** escapes all text and attribute values.

## Status & scope

**v0.1 — ready for internal tools and demos.** Typecheck clean in strict
mode; lint clean; the test suite includes chunk-invariance tests (the same
document must result however the input is split). Canvas and SVG renderers ship; React renderer ships.
Build produces ESM + CJS + `.d.ts` for all subpaths.

**Not yet production-ready for public clients:**
- Accessibility tree (canvas rendering has no a11y by default — on roadmap
  as a parallel hidden DOM renderer)
- SSR story exists for SVG, not yet documented end-to-end
- Visual regression testing harness not yet wired into CI
- `@chenglou/pretext` is pre-1.0 — one transitive dependency risk

**Not in scope:**
- A general Markdown/MDX alternative. This is a canvas-first streaming engine.
- A full CSS engine. We implement block, flex, grid, absolute, inline — no floats,
  no transforms, no cascading.
- A general-purpose UI framework. No events, no focus management, no routing.

## Scripts

```
npm run dev           # library dev mode (Vite)
npm run demo          # preset gallery demo
npm run build         # ESM + CJS + .d.ts to dist/
npm test              # unit + integration tests
npm run test:bench    # performance benchmarks
npm run test:coverage # v8 coverage (80% thresholds)
npm run typecheck     # strict tsc --noEmit
```

## License

MIT (see `LICENSE`).

## Credits

Core text measurement by [@chenglou/pretext](https://www.npmjs.com/package/@chenglou/pretext).
DSL + engine + renderers: this repository.
