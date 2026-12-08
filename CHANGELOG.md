# Changelog

All notable changes to `@spatial-markdown/engine` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- Tokenizer could hang forever when a chunk ended with `/` inside a tag or
  partway through `</CodeBlock>`.
- Text streamed after a closed `<Text>` element was silently dropped.
- Tags whose attributes span multiple lines were rendered as literal text.
- `flush()` ended the input, so a pause in a stream (including the QuickJS
  adapter's 250 ms idle flush) closed every open tag mid-response.
- A partial line of text was not rendered until its newline arrived.
- Consecutive `<Text>` elements were merged into one paragraph.
- Attributes: single quotes, nested braces, bare/boolean attributes, and `>`
  or `/>` inside a quoted value.
- DataTable/Chart cells can contain the delimiter when quoted; column labels
  may contain colons.
- Text is re-measured after web fonts finish loading.
- Canvas renderer retried broken image URLs every frame and drew images from
  an async callback outside the active clip.
- The `./streams` package export was never built.
- Right/center-aligned text was positioned differently by the web canvas and
  Android renderers. `FillTextCommand` now documents one contract (`x` is
  the left edge of a `maxWidth` box, `align` positions text inside it) and
  every renderer and emitter follows it. Visible effects: chart y-axis labels
  were cut off on the web; right/center-aligned table cells and chart x-axis
  labels were misplaced on Android.
- Chart y-axis gutter widens to fit long tick labels (e.g. `1.3M`, `-342.5`).
- Code blocks no longer show a blank first line (the break after
  `<CodeBlock>`) or a blank last line (the indentation before `</CodeBlock>`).

### Added

- `pipeline.end()` to mark the input as complete.
- `resolveImageSrc` image URL policy (defaults to http(s), relative and
  `data:image/` URLs).

### Changed

- `pipeline.flush()` only runs the pending layout; it no longer ends the input.
  (`app.flush()` keeps its "input complete" meaning.)
- `fromGemini` is opt-in: import it from `@spatial-markdown/engine/streams/gemini`.
- The command builder is split into per-component modules under
  `src/renderer/commands/`.

### Removed

- Public third-party CORS proxies from theme extraction (`proxyUrl` for your
  own proxy remains).
- The Gemini demo, its Vite config, npm script and `.env.example`.
- Unused WebView-era Android assets (`assets/index.js`, `assets/spatial_engine.html`);
  the app loads only `assets/quickjs-engine.js`.

## [0.1.0] - 2026-04-23

Initial public release of the Spatial Markdown layout engine.

### Added

#### Core Pipeline

- Full layout pipeline: Tokenizer → AST Builder → Transforms → Constraint Solver → Measurement → Geometry → Render Commands.
- Streaming tokenizer (finite state machine) with incremental AST builder — handles partial tags across chunk boundaries.
- Constraint solver with incremental dirty-tracking (see [ADR-007](specs/ADR-007.md)).
- DOM-less text measurement via `@chenglou/pretext`.
- Synchronous `render()` one-liner for static document rendering.
- `onError` subscriber for pipeline error handling.
- Frame scheduler with `requestAnimationFrame` batching and Node.js `setTimeout` fallback.

#### Spatial Markdown Tags

- 16 built-in tags: `<Slide>`, `<AutoGrid>`, `<Stack>`, `<Columns>`, `<Canvas>`, `<MetricCard>`, `<CodeBlock>`, `<DataTable>`, `<Chart>`, `<Quote>`, `<Callout>`, `<Text>`, `<Heading>`, `<Spacer>`, `<Divider>`, `<Image>`.

#### Renderers

- Canvas 2D renderer with HiDPI / device-pixel-ratio support.
- SVG renderer (DOM mode + string serialization for SSR and export).
- React renderer: `<SpatialView>` component and `useSpatialPipeline` hook.

#### Theming

- Theme system with four presets: `defaultTheme`, `darkTheme`, `highContrastTheme`, `warmTheme`.
- `createTheme()` deep-merge utility for building custom themes.
- `extractThemeFromURL()` for extracting theme tokens from a URL or HTML source.

#### Bridge Layer

- WebSocket and SSE streaming adapters (lazy-loaded).
- Ring buffer with backpressure controller for high-throughput streams.
- Python SDK type contract for cross-language integration.

#### Build & Quality

- Full ESM + CJS + `.d.ts` builds via Vite library mode.
- Strict TypeScript throughout — no `any`, branded types, discriminated unions.
- 173 unit and integration tests.
- Benchmark suite for layout performance regression tracking.

[0.1.0]: https://github.com/spatial-markdown/engine/releases/tag/v0.1.0
