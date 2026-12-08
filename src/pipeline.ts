/**
 * SpatialPipeline — Top-level orchestrator.
 *
 * Wires together the full layout pipeline:
 *   Tokenizer → AST Builder → [Transforms] → Text Collector →
 *   Measurer → Constraint Solver → Geometry Calculator →
 *   Render Command Builder → Subscriber callbacks.
 *
 * The pipeline is the PUBLIC API surface of the Spatial Markdown Engine.
 * It accepts raw streaming text (via `feed()` or `feedStream()`), drives
 * the layout engine on each animation frame, and delivers render commands
 * to subscribers.
 *
 * Key architectural decisions:
 *   1. **Frame batching** — Multiple `feed()` calls within a single frame
 *      are coalesced into one layout pass via the FrameScheduler.
 *   2. **Streaming-safe** — The tokenizer and AST builder support
 *      incremental input. Partial tags and mid-token boundaries are
 *      handled transparently.
 *   3. **Zero reflow** — All text measurement happens via `pretext`
 *      before geometry calculation. No speculative rendering.
 *
 * @module @spatial-markdown/engine
 */

import type { Pixels, NodeId } from './types/primitives';
import { px, timestamp } from './types/primitives';
import type { SpatialDocument, SpatialNode } from './types/ast';
import type { LayoutConstraint, LayoutInfo } from './types/layout';
import type { RenderCommand } from './types/render';
import type { EngineConfig } from './config';
import { mergeConfig } from './config';

// Parser layer
import { createTokenizer } from './parser/tokenizer/index';
import type { Tokenizer } from './parser/tokenizer/index';
import { createASTBuilder } from './parser/ast/index';
import type { ASTBuilder } from './parser/ast/index';
import { runTransforms } from './parser/transforms/index';

// Engine layer
import { createMeasurementCache } from './engine/measurement/index';
import type { MeasurementCache } from './engine/measurement/index';
import { createMeasurer } from './engine/measurement/index';
import type { Measurer } from './engine/measurement/index';
import { collectTextRequests } from './engine/measurement/index';
import type { TextMeasurementRequest } from './engine/measurement/index';
import { createFontLoader } from './engine/measurement/index';
import type { FontLoader } from './engine/measurement/index';
import type { FontDescriptor } from './types/primitives';
import { createConstraintSolver } from './engine/constraints/index';
import type { ConstraintSolver } from './engine/constraints/index';
import { createGeometryCalculator } from './engine/geometry/index';
import type { GeometryCalculator } from './engine/geometry/index';

// Measurement context injection (forked pretext)
import { setMeasureContext } from './engine/measurement/pretext-fork/measurement.js';
import { autoDetectMeasurementContext } from './engine/measurement/auto-detect';

// Renderer layer
import { buildRenderCommands } from './renderer/command-builder';

import { getNodePadding } from './engine/geometry/box-model';

// Bridge layer (backpressure) — lazy-loaded to avoid bundling for static usage
import type { RingBuffer } from './bridge/buffer/ring-buffer';
import type { BackpressureController } from './bridge/buffer/backpressure';
import type { StreamToken } from './types/stream';

// Scheduler
import { createFrameScheduler } from './scheduler';
import type { FrameScheduler } from './scheduler';

// ─── Viewport ────────────────────────────────────────────────────────

interface Viewport {
  width: Pixels;
  height: Pixels;
}

const DEFAULT_VIEWPORT_WIDTH = 800;
const DEFAULT_VIEWPORT_HEIGHT = 600;

// ─── Public Interface ────────────────────────────────────────────────

export interface SpatialPipeline {
  /**
   * Feed a chunk of raw Spatial Markdown text into the pipeline.
   * Tokens are extracted immediately; layout and rendering are
   * deferred to the next animation frame.
   */
  readonly feed: (text: string) => void;

  /**
   * Connect to a ReadableStream of text chunks (e.g., from an LLM).
   * Each chunk is fed through `feed()` as it arrives, and the input is
   * ended (as with `end()`) when the stream finishes or errors.
   */
  readonly feedStream: (
    stream: ReadableStream<string | StreamToken>,
    options?: FeedStreamOptions,
  ) => void;

  /**
   * Subscribe to render command output. The callback fires once per
   * frame with the full set of draw commands for the current state.
   *
   * The optional second argument provides layout metadata (content
   * dimensions, node count) that higher-level wrappers use for
   * auto-sizing canvases.
   *
   * @returns An unsubscribe function. Call it to remove this callback.
   */
  readonly onRender: (callback: (commands: ReadonlyArray<RenderCommand>, info: LayoutInfo) => void) => () => void;

  /**
   * Subscribe to pipeline errors. The callback fires when a layout
   * pass throws an exception. Without this, errors are logged to
   * console.error and silently recovered from.
   *
   * @returns An unsubscribe function. Call it to remove this callback.
   */
  readonly onError: (callback: (error: unknown) => void) => () => void;

  /**
   * Update the viewport dimensions. If the pipeline already has
   * content, the layout pass runs synchronously and subscribers
   * receive updated render commands before this call returns.
   *
   * No `flush()` or `feed()` required after resize — it just works.
   *
   * ```ts
   * renderer.resize(newWidth, newHeight);
   * pipeline.resize(newWidth, newHeight);
   * // onRender has already fired with the re-laid-out commands
   * ```
   */
  readonly resize: (width: number, height: number) => void;

  /**
   * Returns the current SpatialDocument (the live AST). This is a
   * snapshot of the document at the time of the call — it may be
   * mid-stream and contain open (streaming) nodes.
   */
  readonly getDocument: () => SpatialDocument;

  /**
   * Synchronously execute any pending layout pass. Useful for tests,
   * demos, and SSR where you need the render output immediately
   * without waiting for requestAnimationFrame.
   *
   * Safe to call mid-stream: it does NOT end the input (open tags stay
   * open, a partial tag stays buffered). Use `end()` for that.
   */
  readonly flush: () => void;

  /**
   * Mark the input as complete: any partial tag still buffered is emitted
   * as text, every open element is closed, and a final layout pass runs
   * synchronously. Call once, when the LLM response has finished.
   * (`feedStream()` does this automatically when its stream ends.)
   */
  readonly end: () => void;

  /**
   * Tear down the pipeline. Cancels any pending animation frame,
   * clears all subscribers, and releases references. After calling
   * destroy(), the pipeline must not be used.
   */
  readonly destroy: () => void;
}

/** Optional hooks for observing stream flow-control transitions. */
export interface FeedStreamOptions {
  /** Called when the internal stream buffer crosses the high watermark. */
  readonly onPause?: (utilization: number) => void;
  /** Called when the internal stream buffer drops below the low watermark. */
  readonly onResume?: (utilization: number) => void;
}

// ─── Factory ─────────────────────────────────────────────────────────

export function createPipeline(partialConfig?: Partial<EngineConfig>): SpatialPipeline {
  const config: EngineConfig = partialConfig !== undefined
    ? mergeConfig(partialConfig)
    : mergeConfig({});

  // ── Inject measurement context into forked pretext ─────────────
  //    Must happen before any measurement call.
  const measureCtx = autoDetectMeasurementContext(config.measurementContext);
  setMeasureContext(measureCtx);

  // ── Instantiate pipeline stages ────────────────────────────────

  const tokenizer: Tokenizer = createTokenizer();
  const astBuilder: ASTBuilder = createASTBuilder();
  const cache: MeasurementCache = createMeasurementCache(config.measurementCacheSize);
  const measurer: Measurer = createMeasurer(cache);
  const constraintSolver: ConstraintSolver = createConstraintSolver();
  const geometryCalc: GeometryCalculator = createGeometryCalculator();
  const scheduler: FrameScheduler = createFrameScheduler();
  const fontLoader: FontLoader = createFontLoader();

  /** Set when a web font finished loading since the last layout pass. */
  let fontsChanged = false;

  // ── Mutable pipeline state ─────────────────────────────────────

  const viewport: Viewport = {
    width: px(DEFAULT_VIEWPORT_WIDTH),
    height: px(DEFAULT_VIEWPORT_HEIGHT),
  };

  /** Subscribers for render output */
  const renderSubscribers: Set<(commands: ReadonlyArray<RenderCommand>, info: LayoutInfo) => void> = new Set();

  /** Subscribers for error events */
  const errorSubscribers: Set<(error: unknown) => void> = new Set();

  /** Whether the pipeline has been destroyed */
  let destroyed = false;

  /**
   * Whether we have a previous constraint map from a prior layout pass.
   * When true, we can use solveDirty() for incremental updates instead
   * of a full solve().
   */
  let previousConstraints: Map<NodeId, LayoutConstraint> | null = null;

  // ── Backpressure (lazy-initialized on first feedStream call) ──

  /**
   * Stream token buffer with hysteresis-based backpressure.
   * Lazy-initialized to avoid bundling bridge code for static usage.
   */
  let streamBuffer: RingBuffer<StreamToken> | null = null;
  let backpressure: BackpressureController | null = null;
  let activeStreamReader: ReadableStreamDefaultReader<string | StreamToken> | null = null;
  let activeStreamId = 0;

  async function createStreamInfra(options?: FeedStreamOptions): Promise<{
    buffer: RingBuffer<StreamToken>;
    bp: BackpressureController;
  }> {
    const { createRingBuffer } = await import('./bridge/buffer/ring-buffer');
    const { createBackpressureController } = await import('./bridge/buffer/backpressure');

    streamBuffer = createRingBuffer<StreamToken>(config.streamBufferCapacity);
    backpressure = createBackpressureController({
      highWatermark: config.backpressureHighWatermark,
      lowWatermark: config.backpressureLowWatermark,
      onPause: () => { options?.onPause?.(streamBuffer?.utilization() ?? 1); },
      onResume: () => { options?.onResume?.(streamBuffer?.utilization() ?? 0); },
    });

    return { buffer: streamBuffer, bp: backpressure };
  }

  function notifyErrors(error: unknown): void {
    if (errorSubscribers.size > 0) {
      errorSubscribers.forEach((callback) => {
        callback(error);
      });
    } else {
      console.error('[SpatialPipeline] Error:', error);
    }
  }

  function isStreamToken(value: string | StreamToken): value is StreamToken {
    return typeof value !== 'string' && value.kind === 'stream-token';
  }

  function toStreamToken(
    value: string | StreamToken,
    offset: number,
  ): { token: StreamToken; nextOffset: number } {
    if (isStreamToken(value)) {
      return {
        token: value,
        nextOffset: Math.max(offset, value.offset + value.text.length),
      };
    }

    return {
      token: {
        kind: 'stream-token',
        text: value,
        offset,
        timestamp: timestamp(Date.now()),
        isFinal: false,
      },
      nextOffset: offset + value.length,
    };
  }

  function flushTokenizerTail(): void {
    const finalTokens = tokenizer.flush();
    if (finalTokens.length > 0) {
      astBuilder.push(finalTokens);
      scheduleLayout();
    }
  }

  function drainStreamBuffer(buffer: RingBuffer<StreamToken>, bp: BackpressureController): void {
    while (!destroyed && !buffer.isEmpty()) {
      const token = buffer.read();
      if (token === undefined) break;

      if (token.text.length > 0) {
        feed(token.text);
      }

      if (token.isFinal) {
        flushTokenizerTail();
      }
    }

    bp.check(buffer.utilization());
  }

  function cancelActiveStream(): void {
    activeStreamId++;
    if (activeStreamReader !== null) {
      activeStreamReader.cancel().catch(() => {
        // Swallow cancellation errors during stream replacement/destroy.
      });
      activeStreamReader = null;
    }
    if (streamBuffer !== null) {
      streamBuffer.clear();
    }
    backpressure?.reset();
  }

  // ── Core layout-and-render pass ────────────────────────────────

  /**
   * The frame callback. Runs the full layout pipeline:
   *   1. Get the current AST document
   *   2. Run AST transforms (auto-paragraph, font resolution, etc.)
   *   3. Collect dirty node IDs from the AST (ADR-007)
   *   4. Solve constraints (incremental if previous state exists)
   *   5. Collect text measurement requests (using resolved widths)
   *   6. Measure text via pretext
   *   7. Calculate geometry (bottom-up size, top-down position)
   *   8. Build render commands
   *   9. Notify subscribers
   */
  function executeLayoutPass(): void {
    if (destroyed) return;

    try {
      // 1. Snapshot the document
      const doc: SpatialDocument = astBuilder.getDocument();
      const roots = doc.children;

      if (roots.length === 0) {
        // Nothing to render — notify subscribers with empty commands
        const emptyInfo: LayoutInfo = {
          contentHeight: px(0),
          contentWidth: px(0),
          rootCount: 0,
          nodeCount: doc.nodeIndex.size,
        };
        notifySubscribers([], emptyInfo);
        return;
      }

      // A web font finished loading: everything measured so far used
      // fallback metrics. Drop cached measurements and re-measure.
      if (fontsChanged) {
        fontsChanged = false;
        measurer.invalidateAll();
      }

      // 2. Run AST transform pipeline (font resolution, etc.)
      runTransforms(doc, config.theme);

      // 3. Collect dirty node IDs for incremental constraint solving (ADR-007)
      const dirtyNodes: Set<NodeId> = new Set();
      collectDirtyNodes(roots, dirtyNodes);

      // 4. Solve constraints — use incremental path when possible
      let constraints: Map<NodeId, LayoutConstraint>;

      if (previousConstraints !== null && dirtyNodes.size > 0) {
        // Incremental: only re-solve dirty subtrees and their descendants
        constraints = constraintSolver.solveDirty(roots, viewport, dirtyNodes, previousConstraints);
      } else {
        // Full solve: first frame, viewport change, or all nodes dirty
        constraints = constraintSolver.solve(roots, viewport);
      }

      // Cache the constraint map for incremental use next frame
      previousConstraints = constraints;

      // 5. Collect text measurement requests from ALL nodes
      const measurementRequests: TextMeasurementRequest[] = [];
      for (let i = 0; i < roots.length; i++) {
        const root = roots[i];
        if (root === undefined) continue;
        const nodeRequests = collectTextRequests(root, constraints, config.theme);
        for (let j = 0; j < nodeRequests.length; j++) {
          const req = nodeRequests[j];
          if (req !== undefined) {
            measurementRequests.push(req);
          }
        }
      }

      // 6. Measure text (cache-backed, pretext-powered) using real widths
      const measurements = measurer.measureNodes(measurementRequests);
      watchFonts(measurementRequests);

      // 7. Calculate geometry (size + position)
      const boxes = geometryCalc.calculate(roots, constraints, measurements, config.theme);

      // 8. Build renderer-agnostic draw commands
      //    Pass nodeIndex so the command-builder can access AST props
      //    for structured components (MetricCard, Callout, etc.)
      const commands = applyImagePolicy(
        buildRenderCommands(boxes, config.theme, doc.nodeIndex),
      );

      // 8b. Compute LayoutInfo from geometry output
      // We must calculate the actual occupied height, NOT the expanded height.
      // A <Slide> stretches to fill availableHeight, so box.height could be
      // artificially large. True height = contentHeight + padding.
      let maxBottom = 0;
      let maxRight = 0;
      for (let i = 0; i < boxes.length; i++) {
        const box = boxes[i];
        if (box === undefined) continue;

        const node = doc.nodeIndex.get(box.nodeId);
        const padding = node ? getNodePadding(node) : { top: 0, bottom: 0, left: 0, right: 0 };
        
        const actualHeight = box.contentHeight + padding.top + padding.bottom;
        const actualWidth = box.contentWidth + padding.left + padding.right;

        const bottom = box.y + actualHeight;
        const right = box.x + actualWidth;

        if (bottom > maxBottom) maxBottom = bottom;
        if (right > maxRight) maxRight = right;
      }
      const layoutInfo: LayoutInfo = {
        contentHeight: px(maxBottom),
        contentWidth: px(maxRight),
        rootCount: roots.length,
        nodeCount: doc.nodeIndex.size,
      };

      // 9. Clear dirty flags after successful layout pass
      clearDirtyFlags(roots);

      // 10. Fire subscriber callbacks
      notifySubscribers(commands, layoutInfo);
    } catch (error: unknown) {
      // Notify error subscribers; fall back to console.error if none.
      notifyErrors(error);
    }
  }

  /**
   * Start loading any font that is not loaded yet. When one finishes, the
   * measurement caches are invalidated and layout re-runs, so text first
   * measured with fallback metrics is corrected. No-op outside browsers.
   */
  function watchFonts(requests: ReadonlyArray<TextMeasurementRequest>): void {
    let pending: Set<FontDescriptor> | null = null;
    for (const req of requests) {
      if (!fontLoader.isLoaded(req.font)) {
        (pending ??= new Set()).add(req.font);
      }
    }
    if (pending === null) return;
    for (const f of pending) {
      void fontLoader.ensureLoaded(f).then(() => {
        if (destroyed) return;
        fontsChanged = true;
        markAllDirty();
        scheduleLayout();
      });
    }
  }

  /** Drop or rewrite image URLs according to config.resolveImageSrc. */
  function applyImagePolicy(commands: RenderCommand[]): RenderCommand[] {
    let out: RenderCommand[] | null = null;
    for (let i = 0; i < commands.length; i++) {
      const cmd = commands[i]!;
      if (cmd.kind !== 'draw-image') {
        if (out !== null) out.push(cmd);
        continue;
      }
      const src = config.resolveImageSrc(cmd.src);
      if (src === cmd.src) {
        if (out !== null) out.push(cmd);
        continue;
      }
      out ??= commands.slice(0, i);
      if (src !== null) out.push({ ...cmd, src });
    }
    return out ?? commands;
  }

  /** Force a full constraint solve on the next layout pass. */
  function markAllDirty(): void {
    previousConstraints = null;
    const doc = astBuilder.getDocument();
    for (const root of doc.children) {
      root.dirty.constraintDirty = true;
    }
  }

  /**
   * Fire all registered render callbacks with the given commands.
   * Iteration is safe against mid-callback unsubscription because
   * we snapshot the subscriber set via forEach.
   */
  function notifySubscribers(commands: ReadonlyArray<RenderCommand>, info: LayoutInfo): void {
    renderSubscribers.forEach((callback) => {
      callback(commands, info);
    });
  }

  // ── Dirty flag helpers (ADR-007) ──────────────────────────────

  /**
   * Walk the AST and collect all NodeIds whose dirty flags indicate
   * they need recomputation. A node is dirty if any of its dirty
   * flags are true, OR if it's a new/streaming node (status === 'streaming').
   */
  function collectDirtyNodes(roots: ReadonlyArray<SpatialNode>, result: Set<NodeId>): void {
    for (let i = 0; i < roots.length; i++) {
      const node = roots[i];
      if (node === undefined) continue;
      collectDirtyNodesRecursive(node, result);
    }
  }

  function collectDirtyNodesRecursive(node: SpatialNode, result: Set<NodeId>): void {
    const { textDirty, constraintDirty, geometryDirty, renderDirty } = node.dirty;

    // A node is dirty if any flag is set, or if it's still streaming
    if (textDirty || constraintDirty || geometryDirty || renderDirty || node.status === 'streaming') {
      result.add(node.id);
    }

    // Recurse into children for containers
    switch (node.kind) {
      case 'slide':
      case 'auto-grid':
      case 'stack':
      case 'columns':
      case 'canvas':
      case 'quote':
      case 'callout':
        for (let i = 0; i < node.children.length; i++) {
          const child = node.children[i];
          if (child !== undefined) {
            collectDirtyNodesRecursive(child, result);
          }
        }
        break;
      default:
        // Leaf nodes — no children
        break;
    }
  }

  /**
   * Clear all dirty flags after a successful layout pass.
   * This prevents unnecessary re-computation in subsequent frames
   * unless new changes arrive.
   */
  function clearDirtyFlags(roots: ReadonlyArray<SpatialNode>): void {
    for (let i = 0; i < roots.length; i++) {
      const node = roots[i];
      if (node === undefined) continue;
      clearDirtyFlagsRecursive(node);
    }
  }

  function clearDirtyFlagsRecursive(node: SpatialNode): void {
    node.dirty.textDirty = false;
    node.dirty.constraintDirty = false;
    node.dirty.geometryDirty = false;
    node.dirty.renderDirty = false;

    switch (node.kind) {
      case 'slide':
      case 'auto-grid':
      case 'stack':
      case 'columns':
      case 'canvas':
      case 'quote':
      case 'callout':
        for (let i = 0; i < node.children.length; i++) {
          const child = node.children[i];
          if (child !== undefined) {
            clearDirtyFlagsRecursive(child);
          }
        }
        break;
      default:
        break;
    }
  }

  /**
   * Mark the pipeline as needing a layout pass and schedule it
   * on the next animation frame (if not already scheduled).
   */
  function scheduleLayout(): void {
    if (destroyed) return;
    scheduler.scheduleUpdate(executeLayoutPass);
  }

  // ── Public API ─────────────────────────────────────────────────

  function feed(text: string): void {
    if (destroyed) return;
    if (text.length === 0) return;

    // a. Tokenize
    const tokens = tokenizer.feed(text);

    // b. Build AST — the builder creates nodes and sets dirty flags
    //    (geometryDirty is set on new nodes; textDirty on text appends)
    if (tokens.length > 0) {
      astBuilder.push(tokens);
    }

    // c. Schedule layout on next frame
    scheduleLayout();
  }

  function feedStream(
    stream: ReadableStream<string | StreamToken>,
    options?: FeedStreamOptions,
  ): void {
    if (destroyed) return;

    cancelActiveStream();
    const streamId = activeStreamId;

    createStreamInfra(options).then(({ buffer, bp }) => {
      if (destroyed || streamId !== activeStreamId) return;

      const reader = stream.getReader();
      activeStreamReader = reader;
      let accumulatedOffset = 0;

      async function pump(): Promise<void> {
        try {
          while (!destroyed && streamId === activeStreamId) {
            const result = await reader.read();

            if (result.done) {
              drainStreamBuffer(buffer, bp);
              flushTokenizerTail();
              break;
            }

            const normalized = toStreamToken(result.value, accumulatedOffset);
            accumulatedOffset = normalized.nextOffset;

            if (!buffer.write(normalized.token)) {
              bp.check(buffer.utilization());
              drainStreamBuffer(buffer, bp);

              if (!buffer.write(normalized.token)) {
                notifyErrors(new Error('SpatialPipeline stream buffer is full after drain'));
                break;
              }
            }

            bp.check(buffer.utilization());

            if (bp.isPaused()) {
              // Stop reading from the upstream while buffered tokens drain.
              // For pull-based streams, withholding the next read is backpressure.
              drainStreamBuffer(buffer, bp);
            }
          }
        } catch (error: unknown) {
          notifyErrors(error);
          drainStreamBuffer(buffer, bp);
          flushTokenizerTail();
        } finally {
          if (streamId === activeStreamId) {
            drainStreamBuffer(buffer, bp);
            activeStreamReader = null;
          }
        }
      }

      void pump();
    }).catch((error: unknown) => {
      notifyErrors(error);
    });
  }

  function onRender(
    callback: (commands: ReadonlyArray<RenderCommand>, info: LayoutInfo) => void,
  ): () => void {
    if (destroyed) {
      // Return a no-op unsubscribe
      return () => { /* destroyed */ };
    }

    renderSubscribers.add(callback);

    // If there's already content, schedule a layout pass so the new
    // subscriber gets an initial render
    const doc = astBuilder.getDocument();
    if (doc.children.length > 0) {
      scheduleLayout();
    }

    // Return unsubscribe function
    return () => {
      renderSubscribers.delete(callback);
    };
  }

  function onError(
    callback: (error: unknown) => void,
  ): () => void {
    if (destroyed) {
      return () => { /* destroyed */ };
    }

    errorSubscribers.add(callback);

    return () => {
      errorSubscribers.delete(callback);
    };
  }

  function resize(width: number, height: number): void {
    if (destroyed) return;

    const newWidth = px(Math.max(0, width));
    const newHeight = px(Math.max(0, height));

    // Skip if dimensions haven't actually changed
    if (viewport.width === newWidth && viewport.height === newHeight) {
      return;
    }

    viewport.width = newWidth;
    viewport.height = newHeight;

    // Viewport change invalidates all constraints: force a full solve
    markAllDirty();
    const doc = astBuilder.getDocument();

    // If the AST already has content, execute the layout pass
    // synchronously so the subscriber sees the result immediately.
    // This makes drag-resize and animation feel instant and prevents
    // flicker. However, to avoid 1000hz mouse events locking the UI,
    // consumers should throttle their inputs or rely on the scheduler.
    if (doc.children.length > 0) {
      executeLayoutPass();
    } else {
      scheduleLayout();
    }
  }

  function getDocument(): SpatialDocument {
    return astBuilder.getDocument();
  }

  function flush(): void {
    if (destroyed) return;
    scheduler.flush();
  }

  function end(): void {
    if (destroyed) return;
    // Emit any partial tag as text, then EOF (which closes all open nodes).
    const finalTokens = tokenizer.flush();
    if (finalTokens.length > 0) {
      astBuilder.push(finalTokens);
    }
    scheduleLayout();
    scheduler.flush();
  }

  function destroy(): void {
    if (destroyed) return;

    destroyed = true;
    cancelActiveStream();
    scheduler.destroy();
    renderSubscribers.clear();
    errorSubscribers.clear();

    // Clear lazy stream infrastructure if it was initialized
    if (streamBuffer !== null) {
      streamBuffer.clear();
    }
  }

  return {
    feed,
    feedStream,
    onRender,
    onError,
    resize,
    getDocument,
    flush,
    end,
    destroy,
  };
}

// ─── Convenience: Synchronous one-shot render ────────────────────────

/**
 * Options for the synchronous `render()` convenience function.
 */
export interface RenderOptions {
  /** Viewport width in pixels. Default: 800. */
  readonly width?: number;
  /** Viewport height in pixels. Default: 600. */
  readonly height?: number;
  /** Theme configuration. Default: built-in light theme. */
  readonly theme?: EngineConfig['theme'];
  /** Host-provided text measurement context for SSR/Node/QuickJS. */
  readonly measurementContext?: EngineConfig['measurementContext'];
}

/**
 * Render Spatial Markdown to draw commands in a single synchronous call.
 *
 * This is the simplest way to use the engine — no pipeline lifecycle,
 * no subscriptions, no cleanup. Feed markup in, get render commands out.
 *
 * For streaming or incremental usage, use `createPipeline()` instead.
 *
 * @param markup  - Spatial Markdown string (e.g., `<Slide><Heading level={1}>Hello</Heading></Slide>`)
 * @param options - Optional viewport dimensions and theme.
 * @returns A flat array of renderer-agnostic RenderCommands.
 *
 * @example
 * ```ts
 * import { render } from '@spatial-markdown/engine';
 *
 * const commands = render('<Slide><Heading level={1}>Hello</Heading></Slide>', {
 *   width: 800,
 *   height: 600,
 * });
 *
 * // Pass commands to any renderer:
 * // createCanvasRenderer(canvas).render(commands);
 * // createSVGRenderer().renderToString(commands, px(800), px(600));
 * ```
 */
export function render(
  markup: string,
  options?: RenderOptions,
): RenderCommand[] {
  const { width = 800, height = 600, theme, measurementContext } = options ?? {};

  const pipelineConfig: Partial<EngineConfig> = {
    ...(theme !== undefined ? { theme } : {}),
    ...(measurementContext !== undefined ? { measurementContext } : {}),
  };

  const pipeline = createPipeline(pipelineConfig);
  pipeline.resize(width, height);

  let result: RenderCommand[] = [];

  pipeline.onRender((commands) => {
    // Copy the commands since we'll destroy the pipeline
    result = commands.slice() as RenderCommand[];
  });

  pipeline.feed(markup);
  pipeline.end();
  pipeline.destroy();

  return result;
}
