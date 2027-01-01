/**
 * A raw WebGL2 full-screen shader stage: one fragment shader drawn with a single
 * full-screen triangle, typed uniforms set by name, optional ping-pong buffers
 * for feedback and simulations, and the kit's sizing and frame loop.
 *
 * A separate entry on purpose, like `kit/three`: NOT re-exported from
 * `@/portfolios/kit`, so portfolios without a shader carry none of it. Import it
 * only from a scene module that is itself loaded with a dynamic `import()`
 * through `useLazyScene`, which waits for the viewport, probes WebGL2 (pass
 * `requires: "webgl2"`: the default "webgl" also accepts WebGL 1, which this
 * stage can't use), remounts after context loss and keeps the shader out of
 * first-load JS. `createShaderStage` throws `ShaderStageError` (no WebGL2, or a
 * compile/link error, logged in dev); `useLazyScene` reports that as
 * `"failed"` / `"mount"`, so the still fallback stays up.
 *
 *   // Stage.tsx ("use client")
 *   const { status } = useLazyScene(
 *     canvasRef,
 *     () => import("./shader-scene"),
 *     (scene, canvas) => scene.mount(canvas, { still: reduced }),
 *     { requires: "webgl2" },
 *   );
 *   … <canvas ref={canvasRef} aria-hidden="true" />{status !== "ready" && <Still />}
 *
 *   // shader-scene.ts (loaded only through the import above)
 *   import { createShaderStage } from "@/portfolios/kit/shader";
 *   import { GLSL_FBM } from "@/portfolios/kit";        // noise chunks live in kit/noise
 *   export function mount(canvas: HTMLCanvasElement, { still }: { still: boolean }) {
 *     const stage = createShaderStage(canvas, { fragment: FRAGMENT, uniforms: { uInk: [0.1, 0.1, 0.12] } });
 *     if (still) stage.renderStill(4.2); else stage.play();
 *     return { dispose: () => stage.dispose() };
 *   }
 *
 * Shaders are GLSL ES 3.00. `#version 300 es` plus `precision highp float/int`
 * are prepended when the source has no `#version` line; declare
 * `out vec4 fragColor;` yourself. `in vec2 vUv;` (0–1, origin bottom-left) is
 * available. Built-in uniforms, set when declared (float or int, your choice
 * where it says "number"):
 *
 *   uTime        number  seconds of play (frozen while paused; `renderStill(t)` sets it)
 *   uDelta       number  seconds since the previous frame (≤ maxDeltaMs)
 *   uFrame       number  frames drawn since creation or `resetBuffers()`
 *   uResolution  vec2    pixel size of the current target (canvas or buffer)
 *   uDpr         float   effective device pixels per CSS px of the canvas
 *   uPointer     vec4    xy: pointer in 0–1 of the canvas, origin bottom-left (same
 *                        space as vUv, so it works in every pass); z: 1 while a
 *                        button or touch is down; w: 1 once the pointer has been
 *                        seen (xy is the centre before that)
 *
 * Every `buffers` entry is a sampler of the same name (see `ShaderBufferOptions`).
 * Nothing here runs at import time; call it from an effect, never during render.
 */
import { createFrameLoop, observeCanvas, type CanvasSize } from "./loop";
import { supportsWebGL } from "./utils";

/* ── Types ───────────────────────────────────────────────────────────── */

/**
 * A uniform value: a number (float, int, uint), a boolean, or a flat list for
 * vectors, matrices (column-major) and arrays (`uniform vec2 uPts[8]` takes 16
 * numbers; a shorter list leaves the rest 0).
 */
export type ShaderUniformValue = number | boolean | ArrayLike<number>;
/** Custom uniforms by GLSL name. */
export type ShaderUniforms = Record<string, ShaderUniformValue>;

/** What `setUniform` accepts for a uniform declared with initial value `T`. */
export type ShaderUniformInput<T> = T extends number ? number : T extends boolean ? boolean : ArrayLike<number>;

/** Texel format of a ping-pong buffer, best first. */
export type ShaderBufferFormat = "rgba32f" | "rgba16f" | "rgba8";

/** A ping-pong buffer: two textures that a step shader reads from and writes to in turn. */
export interface ShaderBufferOptions {
  /**
   * The step shader. Inside it, the sampler named after the buffer holds the
   * previous state (`texture(uState, vUv)`); its output is the next state. In
   * every other shader that sampler holds the latest state.
   */
  fragment: string;
  /**
   * Draws the initial state, at creation, on `resetBuffers()`, after a resize
   * that changes the buffer's size and after a context restore. Without it the
   * buffer starts as transparent black.
   */
  init?: string;
  /** Size as a fraction of the canvas's pixel size. Default 1. Ignored when `size` is set. */
  scale?: number;
  /** Fixed size in texels; the state then survives canvas resizes. */
  size?: readonly [number, number];
  /** Steps run before each played frame. Default 1. 0: only when you call `step(name)`. */
  steps?: number;
  /**
   * Preferred texel format. Default "rgba16f". Falls back down the list
   * (rgba32f → rgba16f → rgba8) to the first format the GPU can render to and,
   * for `filter: "linear"`, filter. "rgba8" clamps to 0–1 in 1/255 steps, so a
   * simulation must encode signed values (`v * 0.5 + 0.5`) or degrade; check
   * `bufferFormat(name)`.
   */
  format?: ShaderBufferFormat;
  /** Sampling filter. Default "linear". */
  filter?: "linear" | "nearest";
  /** Edge behaviour. Default "clamp". */
  wrap?: "clamp" | "repeat" | "mirror";
}

/** A texture set with `setTexture`. */
export type ShaderTextureSource = TexImageSource | { width: number; height: number; data: Uint8Array };

/** Sampling of a `setTexture` texture. */
export interface ShaderTextureOptions {
  /** Default "linear". */
  filter?: "linear" | "nearest";
  /** Default "clamp". */
  wrap?: "clamp" | "repeat" | "mirror";
  /** Flip rows so the image's top is at vUv.y = 1. Default true for images and canvases, false for raw data. */
  flipY?: boolean;
}

/** What `onFrame` receives each played frame. */
export interface ShaderFrame {
  /** uTime, seconds. */
  readonly time: number;
  /** uDelta, seconds. */
  readonly delta: number;
  /** uFrame. */
  readonly frame: number;
}

/** The canvas size: CSS px, effective DPR, and the drawing buffer in device px. */
export interface ShaderStageSize extends CanvasSize {
  readonly pixelWidth: number;
  readonly pixelHeight: number;
}

/** Options of `createShaderStage`. Read once at creation. */
export interface ShaderStageOptions<U extends ShaderUniforms = ShaderUniforms> {
  /** The display shader (GLSL ES 3.00). */
  fragment: string;
  /** Custom uniforms and their initial values. Their names and kinds type `setUniform`. */
  uniforms?: U;
  /** Ping-pong buffers by sampler name, stepped in this order before each frame. */
  buffers?: Record<string, ShaderBufferOptions>;
  /** Upper bound for devicePixelRatio. Default 1.5; 1 for soft fields, 0.5 renders at half CSS resolution. */
  maxDpr?: number;
  /** Upper bound for the drawing buffer's pixel count. Default 16 777 216 (16 MP). */
  maxPixels?: number;
  /** Element whose content box sizes the canvas (see `observeCanvas`). Default the canvas. */
  sizeFrom?: Element;
  /** Transparent canvas. Default false. With true, output premultiplied colour (`rgb * a`). */
  alpha?: boolean;
  /** Keep the drawing buffer after compositing (`toDataURL`, tests). Default false. */
  preserveDrawingBuffer?: boolean;
  /** GPU hint. Default the browser's. */
  powerPreference?: WebGLPowerPreference;
  /** Pause while the tab is hidden. Default true. (Always paused while the canvas is off-screen.) */
  pauseWhenHidden?: boolean;
  /** Upper bound for uDelta, in ms. Default 64. */
  maxDeltaMs?: number;
  /** Track the window's pointer for `uPointer` (only when a shader declares it). Default true. */
  pointer?: boolean;
  /** Pointer easing time constant in seconds (0 = raw). Default 0. Radiant-style lag ≈ 0.15. */
  pointerSmoothing?: number;
  /**
   * Called before each played frame is drawn: set uniforms or step buffers here.
   * Return false to draw this frame and then sleep until `wake()`, `play()` or a
   * pointer event (idle effects). Read changing React state through refs.
   */
  onFrame?: (frame: ShaderFrame) => boolean | void;
  /** After each size or DPR change, including the first observation. */
  onResize?: (size: ShaderStageSize) => void;
  /** The GPU dropped the context: the loop is stopped. Show the still fallback or wait for a restore. */
  onContextLost?: () => void;
  /** The context is back and everything is rebuilt; playback or the still frame resumes. */
  onContextRestored?: () => void;
  /** A rebuild after context restore failed. Default `console.error`. */
  onError?: (error: unknown) => void;
}

/**
 * A running stage (see `createShaderStage`). Every method is safe to call after
 * `dispose()` (a no-op) and while the context is lost (values are kept and
 * applied on restore; draws are skipped).
 */
export interface ShaderStage<U extends ShaderUniforms = ShaderUniforms> {
  readonly canvas: HTMLCanvasElement;
  /** The context, for extra passes of your own. Restore any state you change (blend, framebuffer, VAO). */
  readonly gl: WebGL2RenderingContext;
  /** Current size. Measured synchronously at creation, then kept current. */
  readonly size: ShaderStageSize;
  /** uTime, seconds. */
  readonly time: number;
  readonly playing: boolean;
  readonly contextLost: boolean;
  /** The format a buffer actually got, or null for an unknown name. */
  bufferFormat(name: string): ShaderBufferFormat | null;
  /** Sets a custom uniform in every shader that declares it. Applied at the next draw; while paused, call `render()`. */
  setUniform<K extends keyof U & string>(name: K, value: ShaderUniformInput<U[K]>): void;
  /** Sets several custom uniforms. */
  setUniforms(values: { [K in keyof U]?: ShaderUniformInput<U[K]> }): void;
  /**
   * Binds an image, canvas, video frame or raw RGBA bytes to the sampler `name`
   * (re-uploaded on each call, e.g. after redrawing a text canvas, and after a
   * context restore). `null` removes it.
   */
  setTexture(name: string, source: ShaderTextureSource | null, options?: ShaderTextureOptions): void;
  /** Sets the pointer from CSS px relative to the canvas's top-left (keyboard or custom input). */
  setPointer(x: number, y: number, down?: boolean): void;
  /** Runs the loop: time advances, buffers step, frames draw. Paused off-screen and in hidden tabs. */
  play(): void;
  /** Stops the loop and freezes uTime. The last frame stays on screen (and is redrawn after a resize). */
  pause(): void;
  /** Draws the display shader once now at the current time, without stepping buffers. */
  render(): void;
  /**
   * The reduced-motion frame: pauses, sets uTime to `time` (default: the current
   * time) and draws once. With `steps`, buffers are reset and advanced that many
   * frames first (a settled simulation). The same still is redrawn after a
   * resize or context restore.
   */
  renderStill(time?: number, options?: { steps?: number }): void;
  /** Runs one buffer's step shader `count` times (default 1) at the current time. */
  step(name: string, count?: number): void;
  /** Re-initialises every buffer (init shader or black) and sets uFrame to 0. */
  resetBuffers(): void;
  /** Ends a sleep (after `onFrame` returned false). */
  wake(): void;
  /**
   * Stops the loop, disconnects the observers and listeners and deletes every GL
   * object. Idempotent. The context is force-lost (WEBGL_lose_context) once the
   * canvas has left the page and no newer stage was created on it (checked now
   * and after a microtask), so StrictMode's effect replay can create a new stage
   * on the same mounted canvas.
   */
  dispose(): void;
}

/** WebGL2 is missing, or the context could not be created or is lost. */
export class ShaderStageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ShaderStageError";
  }
}

/** A compile or link failure. `errors` carry line numbers in your source's own numbering. */
export class ShaderCompileError extends Error {
  /** Which shader: "fragment", `buffer "uState"`, `buffer "uState" init`. */
  readonly label: string;
  /** The driver's raw info log. */
  readonly log: string;
  /** Parsed errors; `line` is null when the driver gave none. */
  readonly errors: readonly { line: number | null; message: string }[];
  constructor(label: string, log: string, errors: readonly { line: number | null; message: string }[], message: string) {
    super(message);
    this.name = "ShaderCompileError";
    this.label = label;
    this.log = log;
    this.errors = errors;
  }
}

/* ── Internals ───────────────────────────────────────────────────────── */

const isDev = (): boolean => typeof process !== "undefined" && process.env.NODE_ENV !== "production";

const VERTEX = `#version 300 es
out vec2 vUv;
void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = corner;
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;
const HEADER = "#version 300 es\nprecision highp float;\nprecision highp int;\n";
const HEADER_LINES = 3;

type BuiltinName = "uTime" | "uDelta" | "uFrame" | "uResolution" | "uDpr" | "uPointer";
const BUILTINS = new Set<string>(["uTime", "uDelta", "uFrame", "uResolution", "uDpr", "uPointer"]);

type Slot =
  | { kind: "float"; location: WebGLUniformLocation; components: 1 | 2 | 3 | 4; data: Float32Array; version: number }
  | { kind: "int"; location: WebGLUniformLocation; components: 1 | 2 | 3 | 4; data: Int32Array; version: number }
  | { kind: "uint"; location: WebGLUniformLocation; components: 1 | 2 | 3 | 4; data: Uint32Array; version: number }
  | { kind: "matrix"; location: WebGLUniformLocation; components: 2 | 3 | 4; data: Float32Array; version: number };

interface ProgramInfo {
  program: WebGLProgram;
  custom: Map<string, Slot>;
  builtins: Map<BuiltinName, Slot>;
  samplers: { name: string; unit: number }[];
}

interface Target {
  texture: WebGLTexture;
  framebuffer: WebGLFramebuffer;
}

interface BufferState {
  name: string;
  options: ShaderBufferOptions;
  step: ProgramInfo;
  init: ProgramInfo | null;
  format: ShaderBufferFormat;
  width: number;
  height: number;
  read: Target;
  write: Target;
}

interface TextureState {
  source: ShaderTextureSource;
  options: ShaderTextureOptions;
  texture: WebGLTexture | null;
}

function describe(gl: WebGL2RenderingContext, type: number): Pick<Slot, "kind" | "components"> | "sampler" | null {
  switch (type) {
    case gl.FLOAT: return { kind: "float", components: 1 };
    case gl.FLOAT_VEC2: return { kind: "float", components: 2 };
    case gl.FLOAT_VEC3: return { kind: "float", components: 3 };
    case gl.FLOAT_VEC4: return { kind: "float", components: 4 };
    case gl.INT: case gl.BOOL: return { kind: "int", components: 1 };
    case gl.INT_VEC2: case gl.BOOL_VEC2: return { kind: "int", components: 2 };
    case gl.INT_VEC3: case gl.BOOL_VEC3: return { kind: "int", components: 3 };
    case gl.INT_VEC4: case gl.BOOL_VEC4: return { kind: "int", components: 4 };
    case gl.UNSIGNED_INT: return { kind: "uint", components: 1 };
    case gl.UNSIGNED_INT_VEC2: return { kind: "uint", components: 2 };
    case gl.UNSIGNED_INT_VEC3: return { kind: "uint", components: 3 };
    case gl.UNSIGNED_INT_VEC4: return { kind: "uint", components: 4 };
    case gl.FLOAT_MAT2: return { kind: "matrix", components: 2 };
    case gl.FLOAT_MAT3: return { kind: "matrix", components: 3 };
    case gl.FLOAT_MAT4: return { kind: "matrix", components: 4 };
    case gl.SAMPLER_2D: return "sampler";
    default: return null;
  }
}

function makeSlot(kind: Slot["kind"], components: number, size: number, location: WebGLUniformLocation): Slot {
  if (kind === "matrix") {
    const n = components as 2 | 3 | 4;
    return { kind, components: n, location, data: new Float32Array(n * n * size), version: -1 };
  }
  const c = components as 1 | 2 | 3 | 4;
  if (kind === "int") return { kind, components: c, location, data: new Int32Array(c * size), version: -1 };
  if (kind === "uint") return { kind, components: c, location, data: new Uint32Array(c * size), version: -1 };
  return { kind, components: c, location, data: new Float32Array(c * size), version: -1 };
}

function fillSlot(slot: Slot, values: ArrayLike<number>): void {
  const { data } = slot;
  const n = Math.min(data.length, values.length);
  const integer = slot.kind === "int" || slot.kind === "uint";
  for (let i = 0; i < n; i += 1) data[i] = integer ? Math.round(values[i] ?? 0) : (values[i] ?? 0);
  if (n < data.length) data.fill(0, n);
}

function uploadSlot(gl: WebGL2RenderingContext, slot: Slot): void {
  const { location: l } = slot;
  switch (slot.kind) {
    case "float":
      if (slot.components === 1) gl.uniform1fv(l, slot.data);
      else if (slot.components === 2) gl.uniform2fv(l, slot.data);
      else if (slot.components === 3) gl.uniform3fv(l, slot.data);
      else gl.uniform4fv(l, slot.data);
      return;
    case "int":
      if (slot.components === 1) gl.uniform1iv(l, slot.data);
      else if (slot.components === 2) gl.uniform2iv(l, slot.data);
      else if (slot.components === 3) gl.uniform3iv(l, slot.data);
      else gl.uniform4iv(l, slot.data);
      return;
    case "uint":
      if (slot.components === 1) gl.uniform1uiv(l, slot.data);
      else if (slot.components === 2) gl.uniform2uiv(l, slot.data);
      else if (slot.components === 3) gl.uniform3uiv(l, slot.data);
      else gl.uniform4uiv(l, slot.data);
      return;
    case "matrix":
      if (slot.components === 2) gl.uniformMatrix2fv(l, false, slot.data);
      else if (slot.components === 3) gl.uniformMatrix3fv(l, false, slot.data);
      else gl.uniformMatrix4fv(l, false, slot.data);
  }
}

function toNumbers(value: ShaderUniformValue): number[] {
  if (typeof value === "number") return [value];
  if (typeof value === "boolean") return [value ? 1 : 0];
  return Array.from(value);
}

/** Prepends the header when there is no #version line; `shift` maps driver line numbers back to the source's. */
function prepareSource(source: string): { code: string; shift: number } {
  const trimmed = source.replace(/^\s+/, "");
  if (trimmed.startsWith("#version")) {
    const removed = source.slice(0, source.length - trimmed.length);
    return { code: trimmed, shift: removed.split("\n").length - 1 };
  }
  return { code: HEADER + source, shift: -HEADER_LINES };
}

function compileError(label: string, log: string, source: string, shift: number): ShaderCompileError {
  const errors: { line: number | null; message: string }[] = [];
  for (const raw of log.split("\n")) {
    const text = raw.trim();
    if (!text) continue;
    const match = /^(?:ERROR|WARNING):\s*\d+:(\d+):\s*(.*)$/.exec(text);
    if (match) errors.push({ line: Number(match[1]) + shift, message: match[2] ?? "" });
    else if (/^ERROR/.test(text) || !errors.length) errors.push({ line: null, message: text });
  }
  const lines = source.split("\n");
  const parts = [`Shader compile failed (${label}):`];
  for (const { line, message } of errors) {
    parts.push(line === null ? `  ${message}` : `  line ${line}: ${message}`);
    if (!isDev() || line === null) continue;
    for (let n = Math.max(1, line - 2); n <= Math.min(lines.length, line + 1); n += 1) {
      parts.push(`    ${n === line ? ">" : " "} ${String(n).padStart(4)} | ${lines[n - 1] ?? ""}`);
    }
  }
  return new ShaderCompileError(label, log, errors, parts.join("\n"));
}

const lostError = () => new ShaderStageError("The WebGL2 context is lost.");

/** The latest stage created on each canvas, so an older stage's dispose can't kill its context. */
const canvasOwners = new WeakMap<HTMLCanvasElement, object>();

/**
 * True when a WebGL2 context can be created. Same as `supportsWebGL("webgl2")` from the kit index
 * (one shared probe: a throwaway canvas whose context is released at once; success is cached).
 * Client only.
 */
export function supportsWebGL2(): boolean {
  return supportsWebGL("webgl2");
}

/* ── Stage ───────────────────────────────────────────────────────────── */

/**
 * Creates a WebGL2 full-screen shader stage on `canvas` (see the module comment
 * for the built-in uniforms). Created paused, with its first frame not drawn:
 * call `play()`, or `renderStill(t)` for reduced motion.
 *
 * - Sizing: ResizeObserver + DPR media query via `observeCanvas`, DPR capped at
 *   `maxDpr` (1.5) and the drawing buffer at `maxPixels` and the GPU's limits.
 *   A resize redraws: the next frame while playing, at once while paused.
 * - Loop: `createFrameLoop`, paused while the canvas is off-screen or the tab is
 *   hidden; the first frame after a pause gets a one-frame delta.
 * - Context loss: stops, calls `onContextLost`; on restore rebuilds programs,
 *   buffers (re-initialised) and textures, then resumes play or the still.
 * - Errors: throws `ShaderStageError` without WebGL2 and `ShaderCompileError`
 *   (with your line numbers, plus a source excerpt in dev) when a shader fails.
 *   Nothing is left behind when it throws, so wrap it in try/catch and show the
 *   still fallback.
 * - `dispose()` releases everything; see it for when the context is force-lost.
 *
 * Reduced motion: `renderStill(time, { steps })` instead of `play()`, and redraw
 * on input with `setUniform(…)` + `render()`. Client only: call it from an effect.
 */
export function createShaderStage<U extends ShaderUniforms = ShaderUniforms>(
  canvas: HTMLCanvasElement,
  options: ShaderStageOptions<U>,
): ShaderStage<U> {
  const {
    fragment,
    uniforms,
    buffers: bufferOptions = {},
    maxDpr = 1.5,
    maxPixels = 16_777_216,
    sizeFrom = canvas,
    alpha = false,
    preserveDrawingBuffer = false,
    powerPreference,
    pauseWhenHidden = true,
    maxDeltaMs = 64,
    pointer: trackPointer = true,
    pointerSmoothing = 0,
    onFrame,
    onResize,
    onContextLost,
    onContextRestored,
    onError = (error: unknown) => console.error(error),
  } = options;

  const context = canvas.getContext("webgl2", {
    alpha,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer,
    ...(powerPreference ? { powerPreference } : {}),
  });
  if (!context) throw new ShaderStageError("WebGL2 is not available.");
  if (context.isContextLost()) throw lostError();
  const gl: WebGL2RenderingContext = context;

  const loseExtension = gl.getExtension("WEBGL_lose_context");
  const owner = {};

  /* Uniform values shared by every program, versioned for dirty tracking. */
  let versionCounter = 0;
  const values = new Map<string, { numbers: number[]; version: number }>();
  const storeValue = (name: string, value: ShaderUniformValue) => {
    if (BUILTINS.has(name)) {
      if (isDev()) console.warn(`[shader] "${name}" is a built-in uniform; setUniform ignores it.`);
      return;
    }
    versionCounter += 1;
    values.set(name, { numbers: toNumbers(value), version: versionCounter });
  };
  if (uniforms) for (const [name, value] of Object.entries(uniforms)) storeValue(name, value);

  const textures = new Map<string, TextureState>();

  /* GL objects; rebuilt from scratch after a context restore. */
  let vertexShader: WebGLShader | null = null;
  let vao: WebGLVertexArrayObject | null = null;
  let display: ProgramInfo | null = null;
  let buffers: BufferState[] = [];
  const programs: ProgramInfo[] = [];
  const formatCache = new Map<string, boolean>();
  let maxSide = 4096;

  const warned = new Set<string>();
  const warnOnce = (key: string, message: string) => {
    if (!isDev() || warned.has(key)) return;
    warned.add(key);
    console.warn(`[shader] ${message}`);
  };

  const compile = (type: number, source: string, label: string): WebGLShader => {
    const { code, shift } = prepareSource(source);
    const shader = gl.createShader(type);
    if (!shader) throw gl.isContextLost() ? lostError() : new ShaderStageError(`Could not create the ${label} shader.`);
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    if (gl.getShaderParameter(shader, gl.COMPILE_STATUS) === true) return shader;
    const log = gl.getShaderInfoLog(shader) ?? "";
    gl.deleteShader(shader);
    if (gl.isContextLost()) throw lostError();
    const error = compileError(label, log, source, shift);
    if (isDev()) console.error(error.message);
    throw error;
  };

  const link = (source: string, label: string): ProgramInfo => {
    if (!vertexShader) vertexShader = compile(gl.VERTEX_SHADER, VERTEX, "vertex");
    const fragmentShader = compile(gl.FRAGMENT_SHADER, source, label);
    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(fragmentShader);
      throw gl.isContextLost() ? lostError() : new ShaderStageError(`Could not create the ${label} program.`);
    }
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);
    gl.detachShader(program, vertexShader);
    gl.detachShader(program, fragmentShader);
    gl.deleteShader(fragmentShader);
    if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) {
      const log = gl.getProgramInfoLog(program) ?? "";
      gl.deleteProgram(program);
      if (gl.isContextLost()) throw lostError();
      const error = compileError(`${label} link`, log, source, 0);
      if (isDev()) console.error(error.message);
      throw error;
    }

    const info: ProgramInfo = { program, custom: new Map(), builtins: new Map(), samplers: [] };
    gl.useProgram(program);
    const count = Number(gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS)) || 0;
    for (let index = 0; index < count; index += 1) {
      const active = gl.getActiveUniform(program, index);
      if (!active || active.name.startsWith("gl_")) continue;
      const name = active.name.endsWith("[0]") ? active.name.slice(0, -3) : active.name;
      const location = gl.getUniformLocation(program, active.name);
      if (!location) continue;
      const kind = describe(gl, active.type);
      if (kind === "sampler") {
        const unit = info.samplers.length;
        gl.uniform1i(location, unit);
        info.samplers.push({ name, unit });
      } else if (kind === null) {
        warnOnce(`type:${name}`, `uniform "${name}" has a type the stage does not set (only float/int/uint/bool vectors, square matrices and sampler2D).`);
      } else {
        const slot = makeSlot(kind.kind, kind.components, active.size, location);
        if (BUILTINS.has(name)) info.builtins.set(name as BuiltinName, slot);
        else info.custom.set(name, slot);
      }
    }
    programs.push(info);
    return info;
  };

  /** Can this format be rendered to (and linearly filtered, if asked)? Cached per context. */
  const formatWorks = (format: ShaderBufferFormat, linear: boolean): boolean => {
    if (format === "rgba8") return true;
    const key = `${format}:${linear}`;
    const cached = formatCache.get(key);
    if (cached !== undefined) return cached;
    let ok = false;
    const floatBuffer = gl.getExtension("EXT_color_buffer_float");
    if (format === "rgba32f") ok = Boolean(floatBuffer) && (!linear || Boolean(gl.getExtension("OES_texture_float_linear")));
    else ok = Boolean(floatBuffer ?? gl.getExtension("EXT_color_buffer_half_float"));
    if (ok) {
      const target = createTarget(format, 4, 4, linear ? gl.LINEAR : gl.NEAREST, gl.CLAMP_TO_EDGE);
      ok = target !== null && gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (target) deleteTarget(target);
    }
    formatCache.set(key, ok);
    return ok;
  };

  const pickFormat = (preferred: ShaderBufferFormat, linear: boolean): ShaderBufferFormat => {
    const order: ShaderBufferFormat[] = ["rgba32f", "rgba16f", "rgba8"];
    for (const format of order.slice(order.indexOf(preferred))) if (formatWorks(format, linear)) return format;
    return "rgba8";
  };

  /** Creates a texture + framebuffer; leaves the framebuffer bound. */
  function createTarget(format: ShaderBufferFormat, width: number, height: number, filter: number, wrap: number): Target | null {
    const texture = gl.createTexture();
    const framebuffer = gl.createFramebuffer();
    if (!texture || !framebuffer) return null;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    if (format === "rgba32f") gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, null);
    else if (format === "rgba16f") gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return { texture, framebuffer };
  }

  function deleteTarget(target: Target): void {
    gl.deleteFramebuffer(target.framebuffer);
    gl.deleteTexture(target.texture);
  }

  const wrapMode = (wrap: ShaderBufferOptions["wrap"]) =>
    wrap === "repeat" ? gl.REPEAT : wrap === "mirror" ? gl.MIRRORED_REPEAT : gl.CLAMP_TO_EDGE;

  /* ── Sizing ── */

  const capPixels = (cssWidth: number, cssHeight: number, dpr: number): ShaderStageSize => {
    let pixelWidth = Math.max(1, Math.round(cssWidth * dpr));
    let pixelHeight = Math.max(1, Math.round(cssHeight * dpr));
    const limit = Math.max(1, maxPixels);
    const scale = Math.min(1, Math.sqrt(limit / (pixelWidth * pixelHeight)), maxSide / pixelWidth, maxSide / pixelHeight);
    if (scale < 1) {
      pixelWidth = Math.max(1, Math.floor(pixelWidth * scale));
      pixelHeight = Math.max(1, Math.floor(pixelHeight * scale));
    }
    return { width: cssWidth, height: cssHeight, dpr: cssWidth > 0 ? pixelWidth / cssWidth : dpr, pixelWidth, pixelHeight };
  };

  const initialDpr = () => {
    const dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
    return dpr > 0 ? dpr : 1;
  };

  const bufferSize = (options: ShaderBufferOptions): [number, number] => {
    const clampSide = (value: number) => Math.min(maxSide, Math.max(1, Math.round(value)));
    if (options.size) return [clampSide(options.size[0]), clampSide(options.size[1])];
    const scale = options.scale !== undefined && options.scale > 0 ? options.scale : 1;
    return [clampSide(size.pixelWidth * scale), clampSide(size.pixelHeight * scale)];
  };

  /* ── Drawing ── */

  let time = 0;
  let delta = 0;
  let frameCount = 0;
  const pointerState = { x: 0.5, y: 0.5, targetX: 0.5, targetY: 0.5, down: 0, seen: 0 };
  let pointerClient: { x: number; y: number } | null = null;

  const builtinValue = (name: BuiltinName, width: number, height: number): number[] => {
    switch (name) {
      case "uTime": return [time];
      case "uDelta": return [delta];
      case "uFrame": return [frameCount];
      case "uResolution": return [width, height];
      case "uDpr": return [size.dpr];
      case "uPointer": return [pointerState.x, pointerState.y, pointerState.down, pointerState.seen];
    }
  };

  const textureFor = (name: string): WebGLTexture | null => {
    for (const buffer of buffers) if (buffer.name === name) return buffer.read.texture;
    return textures.get(name)?.texture ?? null;
  };

  const draw = (info: ProgramInfo, target: Target | null, width: number, height: number) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.framebuffer : null);
    gl.viewport(0, 0, width, height);
    gl.useProgram(info.program);
    gl.bindVertexArray(vao);
    for (const [name, slot] of info.custom) {
      const value = values.get(name);
      if (!value || value.version === slot.version) continue;
      fillSlot(slot, value.numbers);
      uploadSlot(gl, slot);
      slot.version = value.version;
    }
    for (const [name, slot] of info.builtins) {
      fillSlot(slot, builtinValue(name, width, height));
      uploadSlot(gl, slot);
    }
    for (const { name, unit } of info.samplers) {
      const texture = textureFor(name);
      if (!texture) warnOnce(`sampler:${name}`, `sampler "${name}" has no buffer or texture; it reads black.`);
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  const unbindSamplers = (info: ProgramInfo) => {
    for (const { unit } of info.samplers) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
  };

  const runStep = (buffer: BufferState) => {
    draw(buffer.step, buffer.write, buffer.width, buffer.height);
    // Unbind before the swap, so the next pass never samples the texture it renders into.
    unbindSamplers(buffer.step);
    const read = buffer.read;
    buffer.read = buffer.write;
    buffer.write = read;
  };

  const initBuffer = (buffer: BufferState) => {
    for (const target of [buffer.read, buffer.write]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
      gl.viewport(0, 0, buffer.width, buffer.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    if (buffer.init) {
      draw(buffer.init, buffer.write, buffer.width, buffer.height);
      unbindSamplers(buffer.init);
      const read = buffer.read;
      buffer.read = buffer.write;
      buffer.write = read;
    }
  };

  /** Two render targets at the buffer's current size. Throws (leaving nothing behind) when allocation fails. */
  const allocateTargets = (name: string, options: ShaderBufferOptions, format: ShaderBufferFormat) => {
    const [width, height] = bufferSize(options);
    const filter = options.filter === "nearest" ? gl.NEAREST : gl.LINEAR;
    const wrap = wrapMode(options.wrap);
    const read = createTarget(format, width, height, filter, wrap);
    const write = createTarget(format, width, height, filter, wrap);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!read || !write) {
      if (read) deleteTarget(read);
      if (write) deleteTarget(write);
      throw gl.isContextLost() ? lostError() : new ShaderStageError(`Could not allocate buffer "${name}".`);
    }
    return { width, height, read, write };
  };

  /** Reallocates a canvas-relative buffer whose size no longer matches, and re-initialises it. */
  const resizeBuffer = (buffer: BufferState) => {
    if (buffer.options.size) return;
    const [width, height] = bufferSize(buffer.options);
    if (width === buffer.width && height === buffer.height) return;
    const next = allocateTargets(buffer.name, buffer.options, buffer.format);
    deleteTarget(buffer.read);
    deleteTarget(buffer.write);
    Object.assign(buffer, next);
    initBuffer(buffer);
  };

  const uploadTexture = (state: TextureState) => {
    const texture = state.texture ?? gl.createTexture();
    if (!texture) return;
    state.texture = texture;
    const { source, options: textureOptions } = state;
    const raw = "data" in source && source.data instanceof Uint8Array;
    const filter = textureOptions.filter === "nearest" ? gl.NEAREST : gl.LINEAR;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, textureOptions.flipY ?? !raw);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if ("data" in source && source.data instanceof Uint8Array) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, source.width, source.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, source.data);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source as TexImageSource);
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapMode(textureOptions.wrap));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrapMode(textureOptions.wrap));
    gl.bindTexture(gl.TEXTURE_2D, null);
  };

  /** Deletes every GL object (skipped by the driver when the context is lost). */
  const releaseAll = () => {
    for (const info of programs) gl.deleteProgram(info.program);
    programs.length = 0;
    for (const buffer of buffers) {
      deleteTarget(buffer.read);
      deleteTarget(buffer.write);
    }
    buffers = [];
    display = null;
    for (const state of textures.values()) {
      if (state.texture) gl.deleteTexture(state.texture);
      state.texture = null;
    }
    if (vertexShader) gl.deleteShader(vertexShader);
    vertexShader = null;
    if (vao) gl.deleteVertexArray(vao);
    vao = null;
  };

  /** The largest side the GPU can render (texture, renderbuffer and viewport limits). */
  const readLimits = () => {
    const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array | null;
    maxSide = Math.max(
      1,
      Math.min(
        Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 4096,
        Number(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)) || 4096,
        viewport?.[0] ?? 4096,
        viewport?.[1] ?? 4096,
      ),
    );
  };

  /**
   * Builds everything from the options; on failure releases what it made and rethrows.
   * Buffers are allocated (and initialised) in declaration order, so an init shader
   * may sample the buffers declared before it.
   */
  const build = () => {
    try {
      readLimits();
      formatCache.clear();
      vao = gl.createVertexArray();
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      display = link(fragment, "fragment");
      for (const [name, options] of Object.entries(bufferOptions)) {
        const step = link(options.fragment, `buffer "${name}"`);
        const init = options.init ? link(options.init, `buffer "${name}" init`) : null;
        const preferred = options.format ?? "rgba16f";
        const format = pickFormat(preferred, options.filter !== "nearest");
        if (format !== preferred) warnOnce(`format:${name}`, `buffer "${name}" fell back from ${preferred} to ${format}.`);
        const buffer: BufferState = { name, options, step, init, format, ...allocateTargets(name, options, format) };
        buffers.push(buffer);
        initBuffer(buffer);
      }
      for (const state of textures.values()) uploadTexture(state);
      frameCount = 0;
    } catch (error) {
      releaseAll();
      throw error;
    }
  };

  /* Initial size, measured synchronously so a still can be drawn right away. */
  readLimits();
  let size: ShaderStageSize = capPixels(Math.max(1, sizeFrom.clientWidth), Math.max(1, sizeFrom.clientHeight), initialDpr());

  // Compiles and allocates; throws with nothing left behind.
  build();
  canvasOwners.set(canvas, owner);
  if (canvas.width !== size.pixelWidth) canvas.width = size.pixelWidth;
  if (canvas.height !== size.pixelHeight) canvas.height = size.pixelHeight;
  if (sizeFrom !== canvas) {
    canvas.style.width = `${size.width}px`;
    canvas.style.height = `${size.height}px`;
  }

  let playing = false;
  let lost = false;
  let disposed = false;
  let stillSteps = 0;
  /** Something has been drawn (or asked for) since creation, so a resize must redraw it. */
  let shown = false;

  const stepAll = () => {
    for (const buffer of buffers) {
      const count = buffer.options.steps ?? 1;
      for (let i = 0; i < count; i += 1) runStep(buffer);
    }
  };

  const drawDisplay = () => {
    if (!display) return;
    draw(display, null, size.pixelWidth, size.pixelHeight);
    unbindSamplers(display);
  };

  const snapPointer = () => {
    pointerState.x = pointerState.targetX;
    pointerState.y = pointerState.targetY;
  };

  const readPointer = () => {
    if (!pointerClient) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    pointerState.targetX = (pointerClient.x - rect.left) / rect.width;
    pointerState.targetY = 1 - (pointerClient.y - rect.top) / rect.height;
  };

  const usesPointer = () => programs.some((info) => info.builtins.has("uPointer"));

  /** Redraws the current still (paused state) after a resize or restore. */
  const redrawStill = () => {
    if (lost || disposed || !shown) return;
    readPointer();
    snapPointer();
    if (stillSteps > 0) {
      resetBuffersNow();
      for (let i = 0; i < stillSteps; i += 1) {
        delta = 1 / 60;
        stepAll();
        frameCount += 1;
      }
    }
    drawDisplay();
  };

  function resetBuffersNow() {
    for (const buffer of buffers) initBuffer(buffer);
    frameCount = 0;
  }

  const loop = createFrameLoop(
    (_now, deltaMs) => {
      if (lost || disposed) return false;
      delta = deltaMs / 1000;
      time += delta;
      readPointer();
      if (pointerSmoothing > 0) {
        const k = 1 - Math.exp(-delta / pointerSmoothing);
        pointerState.x += (pointerState.targetX - pointerState.x) * k;
        pointerState.y += (pointerState.targetY - pointerState.y) * k;
      } else snapPointer();
      const result = onFrame?.({ time, delta, frame: frameCount });
      stepAll();
      drawDisplay();
      frameCount += 1;
      return result === false ? false : undefined;
    },
    { target: canvas, pauseWhenHidden, maxDeltaMs },
  );

  const stopObserving = observeCanvas(
    canvas,
    (next) => {
      if (disposed) return;
      const capped = capPixels(next.width, next.height, next.dpr);
      const changed = capped.pixelWidth !== size.pixelWidth || capped.pixelHeight !== size.pixelHeight;
      size = capped;
      if (canvas.width !== size.pixelWidth) canvas.width = size.pixelWidth;
      if (canvas.height !== size.pixelHeight) canvas.height = size.pixelHeight;
      if (sizeFrom !== canvas) {
        canvas.style.width = `${size.width}px`;
        canvas.style.height = `${size.height}px`;
      }
      if (!lost && changed) {
        for (const buffer of buffers) {
          try {
            resizeBuffer(buffer);
          } catch (error) {
            onError(error); // keeps the old (wrong-sized) targets; sampling by vUv still works
          }
        }
      }
      onResize?.(size);
      if (playing) loop.wake();
      else redrawStill();
    },
    { maxDpr, sizeFrom, resizeCanvas: false },
  );

  /* Pointer tracking: window-level, so a canvas under content (pointer-events: none) still follows. */
  const onPointer = (event: PointerEvent) => {
    pointerClient = { x: event.clientX, y: event.clientY };
    pointerState.seen = 1;
    if (event.type === "pointerdown") pointerState.down = 1;
    else if (event.type === "pointerup" || event.type === "pointercancel") pointerState.down = 0;
    if (playing && !lost) loop.wake();
  };
  const pointerEvents = ["pointermove", "pointerdown", "pointerup", "pointercancel"] as const;
  const listenPointer = trackPointer && usesPointer();
  if (listenPointer) for (const type of pointerEvents) window.addEventListener(type, onPointer, { passive: true });

  const handleLost = (event: Event) => {
    event.preventDefault(); // lets the browser restore the context
    lost = true;
    loop.stop();
    // Every handle is dead now; drop them without deleting.
    programs.length = 0;
    buffers = [];
    display = null;
    vertexShader = null;
    vao = null;
    for (const state of textures.values()) state.texture = null;
    onContextLost?.();
  };
  const handleRestored = () => {
    if (disposed) return;
    try {
      build();
    } catch (error) {
      onError(error);
      return;
    }
    lost = false;
    if (playing) loop.start();
    else redrawStill();
    onContextRestored?.();
  };
  canvas.addEventListener("webglcontextlost", handleLost);
  canvas.addEventListener("webglcontextrestored", handleRestored);

  const stage: ShaderStage<U> = {
    canvas,
    gl,
    get size() {
      return size;
    },
    get time() {
      return time;
    },
    get playing() {
      return playing;
    },
    get contextLost() {
      return lost;
    },
    bufferFormat(name) {
      return buffers.find((buffer) => buffer.name === name)?.format ?? null;
    },
    setUniform(name, value) {
      if (!disposed) storeValue(name, value);
    },
    setUniforms(next) {
      if (disposed) return;
      for (const [name, value] of Object.entries(next)) {
        if (value !== undefined) storeValue(name, value as ShaderUniformValue);
      }
    },
    setTexture(name, source, textureOptions = {}) {
      if (disposed) return;
      const existing = textures.get(name);
      if (source === null) {
        if (existing?.texture && !lost) gl.deleteTexture(existing.texture);
        textures.delete(name);
        return;
      }
      const state: TextureState = { source, options: textureOptions, texture: existing?.texture ?? null };
      textures.set(name, state);
      if (!lost) uploadTexture(state);
    },
    setPointer(x, y, down) {
      if (disposed) return;
      pointerClient = null;
      const width = size.width || 1;
      const height = size.height || 1;
      pointerState.targetX = x / width;
      pointerState.targetY = 1 - y / height;
      pointerState.seen = 1;
      if (down !== undefined) pointerState.down = down ? 1 : 0;
      if (playing && !lost) loop.wake();
    },
    play() {
      if (disposed) return;
      playing = true;
      shown = true;
      stillSteps = 0;
      if (!lost) loop.start();
    },
    pause() {
      playing = false;
      stillSteps = 0;
      loop.stop();
    },
    render() {
      if (disposed) return;
      shown = true;
      if (lost) return;
      readPointer();
      snapPointer();
      drawDisplay();
    },
    renderStill(at = time, stillOptions = {}) {
      if (disposed) return;
      playing = false;
      loop.stop();
      time = Number.isFinite(at) ? at : time;
      delta = 0;
      stillSteps = Math.max(0, Math.round(stillOptions.steps ?? 0));
      shown = true;
      redrawStill();
    },
    step(name, count = 1) {
      if (disposed || lost) return;
      const buffer = buffers.find((candidate) => candidate.name === name);
      if (!buffer) {
        warnOnce(`step:${name}`, `step("${name}"): no such buffer.`);
        return;
      }
      for (let i = 0; i < count; i += 1) runStep(buffer);
    },
    resetBuffers() {
      if (disposed || lost) return;
      resetBuffersNow();
    },
    wake() {
      if (!disposed && playing && !lost) loop.wake();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      playing = false;
      loop.destroy();
      stopObserving();
      if (listenPointer) for (const type of pointerEvents) window.removeEventListener(type, onPointer);
      canvas.removeEventListener("webglcontextlost", handleLost);
      canvas.removeEventListener("webglcontextrestored", handleRestored);
      if (!lost) releaseAll();
      textures.clear();
      values.clear();
      const loseContext = () => {
        if (canvasOwners.get(canvas) !== owner || canvas.isConnected) return;
        canvasOwners.delete(canvas);
        if (!gl.isContextLost()) loseExtension?.loseContext();
      };
      if (canvas.isConnected) queueMicrotask(loseContext);
      else loseContext();
    },
  };
  return stage;
}
