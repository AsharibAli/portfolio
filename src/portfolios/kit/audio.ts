"use client";

/**
 * Procedural Web Audio for the portfolios: one lazily created AudioContext, a
 * master gain, enveloped tones and seeded noise bursts. No files.
 *
 *   const { engine, enabled, supported, toggle } = useAudioEngine({ volume: 0.3 });
 *   <button type="button" aria-pressed={enabled} onClick={toggle} hidden={!supported}>Sound</button>
 *   engine.tone({ freq: 660, to: 990, duration: 0.12, type: "triangle" }); // no-op while off
 *
 * Sound is off until the visitor turns it on: the context is created or resumed
 * only inside `enable()`, which must run in a click or key handler. Nothing here
 * touches `window` at import time or during render.
 *
 * Units: frequencies in Hz, times in seconds, gains linear (0–1).
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { clamp, seededRandom } from "./utils";

/* ── Types ───────────────────────────────────────────────────────────── */

export interface AudioEngineOptions {
  /** Master volume, linear gain clamped to 0–0.8. Default 0.3. */
  volume?: number;
  /** Route the master gain through a gentle DynamicsCompressor (glues chords, tames peaks). Default false. */
  compressor?: boolean;
  /** Seed of the shared noise buffer, so noise is identical on every visit. Default 1. */
  noiseSeed?: number;
  /** Most `tone()`/`noise()` sources alive at once; extra calls are dropped. Default 32. */
  maxVoices?: number;
}

/** One enveloped oscillator note. */
export interface ToneOptions {
  /** Start frequency in Hz (clamped to 1 Hz … Nyquist). */
  freq: number;
  /** Glide target in Hz, reached exponentially at the end of `duration`. */
  to?: number;
  /** Seconds from now (`context.currentTime`) until the note starts. Default 0. Not an absolute time. */
  delay?: number;
  /** Total length in seconds, attack included (minimum 0.01). */
  duration: number;
  /** Oscillator waveform. Default "sine". */
  type?: OscillatorType;
  /** Peak gain before the master gain, 0–1. Default 0.5. */
  gain?: number;
  /** Rise time in seconds. Default 0.005, capped at half the duration. */
  attack?: number;
  /** Seconds to sustain at peak after the attack before decaying. Default 0. */
  hold?: number;
}

/** One enveloped burst from the shared seeded noise buffer. */
export interface NoiseOptions {
  /** Seconds from now (`context.currentTime`) until the burst starts. Default 0. Not an absolute time. */
  delay?: number;
  /** Total length in seconds (minimum 0.01). Longer than 1 s loops the buffer. */
  duration: number;
  /** Peak gain before the master gain, 0–1. Default 0.5. */
  gain?: number;
  /** Rise time in seconds. Default 0.002, capped at half the duration. */
  attack?: number;
  /** Optional BiquadFilter applied to the noise (e.g. "bandpass", "lowpass"). Default: unfiltered. */
  filter?: BiquadFilterType;
  /** Filter frequency in Hz. Default 1000. Ignored without `filter`. */
  frequency?: number;
  /** Filter frequency to sweep to (exponentially) by the end of the burst. Ignored without `filter`. */
  to?: number;
  /** Filter Q. Default 1. Ignored without `filter`. */
  q?: number;
}

/**
 * A procedural sound engine. Every method is safe to call at any time: before
 * `enable()`, while disabled, without Web Audio, during SSR or after `dispose()`
 * sounds are silently dropped and nothing throws.
 */
export interface AudioEngine {
  /** True between a successful `enable()` and the next `disable()`/`release()`/`dispose()`. */
  readonly enabled: boolean;
  /** The context, created by `enable()`; null before that and after `release()`/`dispose()`. */
  readonly context: AudioContext | null;
  /** Master gain (the engine's output node). Connect custom graphs here; null until enabled once. */
  readonly output: GainNode | null;
  /**
   * Call from a click or key handler. Creates the context on first use, resumes it
   * and turns sound on. Returns false without Web Audio, during SSR or after `dispose()`.
   */
  enable(): boolean;
  /** Turns sound off, stops queued sources and suspends the context (kept for a cheap re-enable). */
  disable(): void;
  /**
   * Turns sound off, stops every source and closes the context, but keeps the engine usable: the
   * next `enable()` starts a fresh context, and subscribers stay subscribed. Use it in the effect
   * cleanup of an engine that outlives the effect (held in state, a ref or module scope), so
   * StrictMode's replay and client-side navigation can't leave it dead. No-op after `dispose()`.
   */
  release(): void;
  /**
   * Stops every source and closes the context. Terminal: later calls are no-ops and `enable()`
   * returns false. Only for an engine created in the same effect run that disposes it.
   */
  dispose(): void;
  /** Sets the master volume (clamped 0–0.8) with a ~15 ms glide, so there is no click. */
  setVolume(volume: number): void;
  /** Schedules one note relative to `context.currentTime`. Returns false when it was dropped. */
  tone(note: ToneOptions): boolean;
  /** Schedules one noise burst relative to `context.currentTime`. Returns false when it was dropped. */
  noise(burst: NoiseOptions): boolean;
  /** Notifies on every `enabled` change (shape fits `useSyncExternalStore`). Returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
}

/* ── Support ─────────────────────────────────────────────────────────── */

type AudioContextCtor = typeof AudioContext;

function audioContextCtor(): AudioContextCtor | null {
  if (typeof window === "undefined") return null;
  const legacy = (window as Window & { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
  return window.AudioContext ?? legacy ?? null;
}

/** True when the browser has Web Audio (with the `webkitAudioContext` fallback). False during SSR. */
export function isAudioSupported(): boolean {
  return audioContextCtor() !== null;
}

/* ── Engine ──────────────────────────────────────────────────────────── */

/** Exponential ramps need a positive target: envelopes start and end here, never at 0. */
const FLOOR = 0.0001;
const MAX_VOLUME = 0.8;
const NOISE_SECONDS = 1;
const MIN_DURATION = 0.01;
/** Sources stop a little after their envelope reaches FLOOR, so the tail never clicks. */
const TAIL = 0.02;

const finite = (value: number | undefined, fallback: number) =>
  value !== undefined && Number.isFinite(value) ? value : fallback;

/** Writes FLOOR → peak → (hold) → FLOOR on `param`, starting at `t`. Times are strictly increasing. */
function envelope(param: AudioParam, t: number, peak: number, duration: number, attackIn: number, holdIn: number) {
  const attack = clamp(attackIn, 0.001, duration / 2);
  const hold = clamp(holdIn, 0, duration - attack - 0.002);
  param.setValueAtTime(FLOOR, t);
  param.exponentialRampToValueAtTime(peak, t + attack);
  if (hold > 0) param.setValueAtTime(peak, t + attack + hold);
  param.exponentialRampToValueAtTime(FLOOR, t + duration);
}

/**
 * Creates a procedural sound engine. Cheap and side-effect free: no AudioContext
 * exists until `enable()` runs inside a click or key handler. In React prefer
 * `useAudioEngine`. Otherwise either create the engine inside the effect that
 * tears it down and call `dispose()` there (one engine per effect run), or keep
 * it longer (state, ref, module scope) and call `release()` in the cleanup;
 * `dispose()` on a kept engine leaves it dead after StrictMode's effect replay
 * or a client-side hop away and back.
 */
export function createAudioEngine(options: AudioEngineOptions = {}): AudioEngine {
  let volume = clamp(finite(options.volume, 0.3), 0, MAX_VOLUME);
  const useCompressor = options.compressor ?? false;
  const noiseSeed = finite(options.noiseSeed, 1);
  const maxVoices = Math.max(1, Math.floor(finite(options.maxVoices, 32)));

  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  let compressor: DynamicsCompressorNode | null = null;
  let noiseBuffer: AudioBuffer | null = null;
  let enabled = false;
  let disposed = false;
  /** Live sources and the nodes to disconnect when each ends. */
  const voices = new Map<AudioScheduledSourceNode, AudioNode[]>();
  const listeners = new Set<() => void>();

  const setEnabled = (next: boolean) => {
    if (enabled === next) return;
    enabled = next;
    for (const listener of [...listeners]) listener();
  };

  /** The context and output when a new sound may be scheduled, else null. */
  const live = (): { ctx: AudioContext; out: GainNode } | null => {
    if (!enabled || !ctx || !master || ctx.state === "closed") return null;
    if (voices.size >= maxVoices) return null;
    return { ctx, out: master };
  };

  const track = (source: AudioScheduledSourceNode, nodes: AudioNode[]) => {
    voices.set(source, nodes);
    source.onended = () => {
      voices.delete(source);
      source.disconnect();
      for (const node of nodes) node.disconnect();
    };
  };

  /** Stops and disconnects every live source, so nothing queued plays on a later resume. */
  const stopVoices = () => {
    for (const [source, nodes] of voices) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Already stopped (older Safari throws on a second stop()).
      }
      source.disconnect();
      for (const node of nodes) node.disconnect();
    }
    voices.clear();
  };

  const closeContext = () => {
    setEnabled(false);
    stopVoices();
    const closing = ctx;
    master?.disconnect();
    compressor?.disconnect();
    ctx = null;
    master = null;
    compressor = null;
    noiseBuffer = null;
    if (closing && closing.state !== "closed") closing.close().catch(() => {});
  };

  const engine: AudioEngine = {
    get enabled() {
      return enabled;
    },
    get context() {
      return ctx;
    },
    get output() {
      return master;
    },

    enable() {
      if (disposed) return false;
      if (!ctx || ctx.state === "closed") {
        const Ctor = audioContextCtor();
        if (!Ctor) return false;
        let created: AudioContext;
        try {
          created = new Ctor();
        } catch {
          // Too many live contexts, or audio blocked by policy.
          return false;
        }
        const gain = created.createGain();
        gain.gain.value = volume;
        if (useCompressor) {
          const comp = created.createDynamicsCompressor();
          comp.threshold.value = -18;
          comp.knee.value = 12;
          comp.ratio.value = 4;
          comp.attack.value = 0.003;
          comp.release.value = 0.2;
          gain.connect(comp);
          comp.connect(created.destination);
          compressor = comp;
        } else {
          gain.connect(created.destination);
        }
        ctx = created;
        master = gain;
        noiseBuffer = null;
      }
      // resume() rejects outside a user gesture; the context then stays suspended
      // and scheduled sounds simply wait for the next gesture-driven enable().
      ctx.resume().catch(() => {});
      setEnabled(true);
      return true;
    },

    disable() {
      if (disposed) return;
      setEnabled(false);
      stopVoices();
      // Also while a resume() is still pending, so the context cannot wake up muted-but-running.
      if (ctx && ctx.state !== "closed") ctx.suspend().catch(() => {});
    },

    release() {
      if (!disposed) closeContext();
    },

    dispose() {
      if (disposed) return;
      closeContext();
      disposed = true;
      listeners.clear();
    },

    setVolume(next) {
      if (disposed || !Number.isFinite(next)) return;
      volume = clamp(next, 0, MAX_VOLUME);
      if (ctx && master) {
        master.gain.cancelScheduledValues(ctx.currentTime);
        master.gain.setTargetAtTime(volume, ctx.currentTime, 0.015);
      }
    },

    tone(note) {
      const io = live();
      if (!io || !Number.isFinite(note.freq) || !Number.isFinite(note.duration)) return false;
      const peak = clamp(finite(note.gain, 0.5), 0, 1);
      if (peak <= FLOOR) return false;
      const { ctx: c, out } = io;
      const nyquist = c.sampleRate / 2;
      const duration = Math.max(MIN_DURATION, note.duration);
      const t = c.currentTime + Math.max(0, finite(note.delay, 0));
      const from = clamp(note.freq, 1, nyquist);

      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = note.type ?? "sine";
      osc.frequency.setValueAtTime(from, t);
      if (note.to !== undefined && Number.isFinite(note.to)) {
        const to = clamp(note.to, 1, nyquist);
        if (to !== from) osc.frequency.exponentialRampToValueAtTime(to, t + duration);
      }
      envelope(gain.gain, t, peak, duration, finite(note.attack, 0.005), finite(note.hold, 0));
      osc.connect(gain);
      gain.connect(out);
      track(osc, [gain]);
      osc.start(t);
      osc.stop(t + duration + TAIL);
      return true;
    },

    noise(burst) {
      const io = live();
      if (!io || !Number.isFinite(burst.duration)) return false;
      const peak = clamp(finite(burst.gain, 0.5), 0, 1);
      if (peak <= FLOOR) return false;
      const { ctx: c, out } = io;
      const duration = Math.max(MIN_DURATION, burst.duration);
      const t = c.currentTime + Math.max(0, finite(burst.delay, 0));

      if (!noiseBuffer) {
        const length = Math.floor(c.sampleRate * NOISE_SECONDS);
        noiseBuffer = c.createBuffer(1, length, c.sampleRate);
        const data = noiseBuffer.getChannelData(0);
        const rand = seededRandom(noiseSeed);
        for (let i = 0; i < length; i += 1) data[i] = rand() * 2 - 1;
      }

      const source = c.createBufferSource();
      source.buffer = noiseBuffer;
      source.loop = duration + TAIL > NOISE_SECONDS;
      const gain = c.createGain();
      envelope(gain.gain, t, peak, duration, finite(burst.attack, 0.002), 0);
      const nodes: AudioNode[] = [gain];

      if (burst.filter) {
        const nyquist = c.sampleRate / 2;
        const filter = c.createBiquadFilter();
        const from = clamp(finite(burst.frequency, 1000), 10, nyquist);
        filter.type = burst.filter;
        filter.frequency.setValueAtTime(from, t);
        if (burst.to !== undefined && Number.isFinite(burst.to)) {
          const to = clamp(burst.to, 10, nyquist);
          if (to !== from) filter.frequency.exponentialRampToValueAtTime(to, t + duration);
        }
        filter.Q.value = clamp(finite(burst.q, 1), 0.0001, 1000);
        source.connect(filter);
        filter.connect(gain);
        nodes.push(filter);
      } else {
        source.connect(gain);
      }
      gain.connect(out);
      track(source, nodes);
      source.start(t);
      source.stop(t + duration + TAIL);
      return true;
    },

    subscribe(listener) {
      if (disposed) return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  return engine;
}

/* ── Hook ────────────────────────────────────────────────────────────── */

export interface AudioEngineState {
  /** The mount's engine; stable for the component's lifetime. */
  engine: AudioEngine;
  /** Live `engine.enabled`; false during SSR and hydration. Bind to `aria-pressed`. */
  enabled: boolean;
  /** Whether Web Audio exists. True during SSR and hydration, so the toggle renders; hide it when false. */
  supported: boolean;
  /** Click/key handler for the sound toggle: enables or disables. Returns the new state. */
  toggle: () => boolean;
}

const noopSubscribe = () => () => {};

/**
 * One engine per mount, with state for a visible `aria-pressed` sound toggle.
 * Sound stays off until the visitor presses it. On unmount (and on StrictMode's
 * simulated unmount) the engine is `release()`d: sources stopped, context
 * closed, and a later `enable()` starts a fresh context, so StrictMode in dev is
 * safe. `options` are read once, on mount. Hydration safe: no Web Audio access during render.
 */
export function useAudioEngine(options?: AudioEngineOptions): AudioEngineState {
  const [engine] = useState(() => createAudioEngine(options));

  useEffect(() => () => engine.release(), [engine]);

  const enabled = useSyncExternalStore(
    engine.subscribe,
    () => engine.enabled,
    () => false,
  );
  const supported = useSyncExternalStore(noopSubscribe, isAudioSupported, () => true);

  const toggle = useCallback((): boolean => {
    if (engine.enabled) {
      engine.disable();
      return false;
    }
    return engine.enable();
  }, [engine]);

  return { engine, enabled, supported, toggle };
}
