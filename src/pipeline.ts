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
import { px } from './types/primitives';
import type { SpatialDocument, SpatialNode } from './types/ast';
import type { LayoutConstraint } from './types/layout';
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
import { createConstraintSolver } from './engine/constraints/index';
import type { ConstraintSolver } from './engine/constraints/index';
import { createGeometryCalculator } from './engine/geometry/index';
import type { GeometryCalculator } from './engine/geometry/index';

// Renderer layer
import { buildRenderCommands } from './renderer/command-builder';

import { createFontLoader } from './engine/measurement/index';
import type { FontLoader } from './engine/measurement/index';
import type { FontDescriptor } from './types/primitives';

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
   * Consume a ReadableStream of text (e.g., an LLM response). Chunks may be
   * strings or UTF-8 bytes (a `fetch()` body works directly). Each chunk is
   * passed to `feed()`, and `end()` is called when the stream finishes.
   *
   * Reading is pull-based: the next chunk is requested only after the
   * previous one has been tokenized, so a fast producer is naturally
   * throttled by the stream's own backpressure.
   *
   * @returns A promise that resolves when the stream is fully consumed
   *          (or the pipeline is destroyed) and rejects if the stream errors.
   *          Pass an AbortSignal to stop reading early.
   */
  readonly feedStream: (
    stream: ReadableStream<string | Uint8Array>,
    options?: { readonly signal?: AbortSignal },
  ) => Promise<void>;

  /**
   * Mark the input as complete: any partial tag still buffered is emitted
   * as text, every open element is closed, and a final layout pass runs
   * synchronously. Call once, when the LLM response has finished.
   * Further `feed()` calls start new top-level content.
   */
  readonly end: () => void;

  /**
   * Subscribe to render command output. The callback fires once per
   * frame with the full set of draw commands for the current state.
   *
   * @returns An unsubscribe function. Call it to remove this callback.
   */
  readonly onRender: (callback: (commands: ReadonlyArray<RenderCommand>) => void) => () => void;

  /**
   * Update the viewport dimensions. Triggers a full re-layout on the
   * next animation frame.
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
   * Safe to call mid-stream: it does NOT end the input. Use `end()` for that.
   */
  readonly flush: () => void;

  /**
   * Tear down the pipeline. Cancels any pending animation frame,
   * clears all subscribers, and releases references. After calling
   * destroy(), the pipeline must not be used.
   */
  readonly destroy: () => void;
}

// ─── Factory ─────────────────────────────────────────────────────────

export function createPipeline(partialConfig?: Partial<EngineConfig>): SpatialPipeline {
  const config: EngineConfig = partialConfig !== undefined
    ? mergeConfig(partialConfig)
    : mergeConfig({});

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
  const renderSubscribers: Set<(commands: ReadonlyArray<RenderCommand>) => void> = new Set();

  /** Whether the pipeline has been destroyed */
  let destroyed = false;

  /**
   * Whether we have a previous constraint map from a prior layout pass.
   * When true, we can use solveDirty() for incremental updates instead
   * of a full solve().
   */
  let previousConstraints: Map<NodeId, LayoutConstraint> | null = null;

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
        notifySubscribers([]);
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

      // 9. Clear dirty flags after successful layout pass
      clearDirtyFlags(roots);

      // 10. Fire subscriber callbacks
      notifySubscribers(commands);
    } catch (error: unknown) {
      // Log but don't crash the pipeline — the next feed() will
      // schedule another layout pass that may succeed.
      console.error('[SpatialPipeline] Layout pass error:', error);
    }
  }

  /**
   * Start loading any font that is not loaded yet. When one finishes, the
   * measurement caches are invalidated and layout re-runs, so text first
   * measured with fallback metrics is corrected.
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
  function notifySubscribers(commands: ReadonlyArray<RenderCommand>): void {
    renderSubscribers.forEach((callback) => {
      callback(commands);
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

  async function feedStream(
    stream: ReadableStream<string | Uint8Array>,
    options?: { readonly signal?: AbortSignal },
  ): Promise<void> {
    if (destroyed) return;

    const reader = stream.getReader();
    const decoder = new TextDecoder();
    const signal = options?.signal;
    const onAbort = (): void => {
      reader.cancel().catch(() => { /* already closed */ });
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      for (;;) {
        if (destroyed || signal?.aborted === true) {
          await reader.cancel().catch(() => { /* already closed */ });
          break;
        }
        const result = await reader.read();
        if (result.done) break;
        const chunk = typeof result.value === 'string'
          ? result.value
          : decoder.decode(result.value, { stream: true });
        feed(chunk);
      }
      const tail = decoder.decode();
      if (tail.length > 0) feed(tail);
    } finally {
      signal?.removeEventListener('abort', onAbort);
      reader.releaseLock();
      // Whatever happened (done, aborted, errored), close what we have.
      end();
    }
  }

  function onRender(
    callback: (commands: ReadonlyArray<RenderCommand>) => void,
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

    // A viewport change invalidates all constraints — schedule re-layout
    scheduleLayout();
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
    scheduler.destroy();
    renderSubscribers.clear();
  }

  return {
    feed,
    feedStream,
    end,
    onRender,
    resize,
    getDocument,
    flush,
    destroy,
  };
}
