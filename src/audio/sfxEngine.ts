import type { TimelineClip } from "../schemas/timeline.ts";
import {
  type ExportSfxCue,
  type NormalizedSfxPlaybackParams,
  clampPan,
  computeFadeEnvelope,
  computePolyphonyGainScale,
  dbToLinearGain,
  normalizeSfxParams,
} from "../core/sfxAudioMath.ts";

export interface PlaySfxOptions {
  onEnded?: () => void;
  onLocalFallback?: () => void;
}

class SfxAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private masterLimiter: DynamicsCompressorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private activeStops = new Set<() => void>();
  private activeLocalAudios = new Set<HTMLAudioElement>();
  private liveLocalUrls = new Set<string>();
  // Monotonic token incremented on every stopAll() so in-flight async unlocks
  // or audio.play() calls cannot start zombie audio after pause/scrub.
  private playbackEpoch = 0;

  constructor() {
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
          this.stopAll();
        }
      });
    }
  }

  private getAudioContextCtor(): typeof AudioContext | null {
    if (typeof window === "undefined") return null;
    const win = window as Window & { webkitAudioContext?: typeof AudioContext };
    return window.AudioContext ?? win.webkitAudioContext ?? null;
  }

  private buildLimiterBus(
    ctx: AudioContext,
    destination: AudioNode
  ): { gain: GainNode; limiter: DynamicsCompressorNode | null } {
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.85, ctx.currentTime);

    if (typeof ctx.createDynamicsCompressor === "function") {
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.setValueAtTime(-6, ctx.currentTime);
      limiter.knee.setValueAtTime(6, ctx.currentTime);
      limiter.ratio.setValueAtTime(16, ctx.currentTime);
      limiter.attack.setValueAtTime(0.002, ctx.currentTime);
      limiter.release.setValueAtTime(0.12, ctx.currentTime);
      gain.connect(limiter);
      limiter.connect(destination);
      return { gain, limiter };
    }

    gain.connect(destination);
    return { gain, limiter: null };
  }

  private ensureMasterBus(ctx: AudioContext): AudioNode {
    if (this.masterGain && this.masterGain.context === ctx) {
      return this.masterGain;
    }

    const bus = this.buildLimiterBus(ctx, ctx.destination);
    this.masterGain = bus.gain;
    this.masterLimiter = bus.limiter;
    return bus.gain;
  }

  public async unlockAudioContext(): Promise<AudioContext | null> {
    const Ctor = this.getAudioContextCtor();
    if (!Ctor) return null;
    if (!this.ctx || this.ctx.state === "closed") {
      this.ctx = new Ctor();
      this.noiseBuffer = null;
      this.masterGain = null;
      this.masterLimiter = null;
    }
    this.ensureMasterBus(this.ctx);
    if (this.ctx.state === "suspended") {
      try {
        await this.ctx.resume();
      } catch {
        // Ignore autoplay rejection; next user gesture will retry
      }
    }
    return this.ctx;
  }

  public getContextState(): AudioContextState | "uninitialized" {
    return this.ctx ? this.ctx.state : "uninitialized";
  }

  public registerLocalUrl(url: string): void {
    if (url.startsWith("blob:")) {
      this.liveLocalUrls.add(url);
    }
  }

  public revokeLocalUrl(url: string | null | undefined): void {
    if (!url || !url.startsWith("blob:")) return;
    this.liveLocalUrls.delete(url);
    if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Safe no-op if already revoked
      }
    }
  }

  public hasLiveLocalUrl(url: string | null | undefined): boolean {
    if (!url) return false;
    if (!url.startsWith("blob:")) return true;
    return this.liveLocalUrls.has(url);
  }

  public isPlaying(): boolean {
    return this.activeStops.size > 0;
  }

  public getActiveVoiceCount(): number {
    return this.activeStops.size;
  }

  public stopAll(): void {
    this.playbackEpoch += 1;
    const stops = Array.from(this.activeStops);
    this.activeStops.clear();
    for (const stop of stops) {
      try {
        stop();
      } catch {
        // Ignore already-stopped nodes
      }
    }
    this.activeLocalAudios.clear();
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.max(1, Math.floor(ctx.sampleRate * 2));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    // Slightly smoothed white noise for softer texture
    let prev = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      prev = prev * 0.15 + white * 0.85;
      data[i] = prev;
    }
    return buffer;
  }

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noiseBuffer && this.noiseBuffer.sampleRate === ctx.sampleRate) {
      return this.noiseBuffer;
    }
    const buffer = this.createNoiseBuffer(ctx);
    this.noiseBuffer = buffer;
    return buffer;
  }

  public async playSfxClip(
    clip: TimelineClip,
    options?: PlaySfxOptions
  ): Promise<"local" | "synth" | "silent"> {
    const startEpoch = this.playbackEpoch;
    const params = normalizeSfxParams(clip);
    if (params.muted || params.category === "silence") {
      options?.onEnded?.();
      return "silent";
    }

    const linearGain = dbToLinearGain(params.volumeDb, params.intensity);
    if (linearGain <= 0.0005) {
      options?.onEnded?.();
      return "silent";
    }

    const localUrl = clip.resolvedAsset?.previewUrl;
    if (clip.resolvedAsset?.provider === "local" && localUrl && this.hasLiveLocalUrl(localUrl)) {
      const playedLocal = await this.playLocalAudio(
        localUrl,
        params.durationMs,
        linearGain,
        startEpoch,
        options
      );
      if (startEpoch !== this.playbackEpoch) {
        return "silent";
      }
      if (playedLocal) return "local";
      options?.onLocalFallback?.();
    } else if (clip.resolvedAsset?.provider === "local" && localUrl && !this.hasLiveLocalUrl(localUrl)) {
      options?.onLocalFallback?.();
    }

    const ctx = await this.unlockAudioContext();
    if (!ctx || startEpoch !== this.playbackEpoch) {
      options?.onEnded?.();
      return "silent";
    }

    this.playSynth(ctx, params, linearGain, options);
    return "synth";
  }

  private async playLocalAudio(
    url: string,
    durationMs: number,
    linearGain: number,
    startEpoch: number,
    options?: PlaySfxOptions
  ): Promise<boolean> {
    if (typeof Audio === "undefined") return false;
    const audio = new Audio(url);
    audio.preload = "auto";
    audio.loop = false;

    const polyScale = computePolyphonyGainScale(this.activeLocalAudios.size + 1);
    audio.volume = Math.max(0, Math.min(0.72, linearGain * 1.45 * polyScale));

    let finished = false;
    let timerId: number | null = null;

    const cleanup = () => {
      if (finished) return;
      finished = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
      this.activeStops.delete(cleanup);
      this.activeLocalAudios.delete(audio);
      audio.onended = null;
      audio.onerror = null;
      try {
        audio.pause();
        audio.currentTime = 0;
        audio.removeAttribute("src");
        audio.load();
      } catch {
        // Ignore media reset errors
      }
    };

    const finishAndNotify = () => {
      cleanup();
      options?.onEnded?.();
    };

    audio.onended = finishAndNotify;
    audio.onerror = finishAndNotify;
    this.activeLocalAudios.add(audio);
    this.activeStops.add(cleanup);

    try {
      await audio.play();
      if (startEpoch !== this.playbackEpoch) {
        cleanup();
        return true; // Cancelled intentionally; do not trigger synth fallback
      }
      const maxMs = Math.max(120, Math.min(15_000, durationMs));
      timerId = window.setTimeout(finishAndNotify, maxMs);
      return true;
    } catch {
      cleanup();
      return false;
    }
  }

  private scheduleSynthVoice(
    ctx: AudioContext,
    destination: AudioNode,
    noiseBuffer: AudioBuffer,
    startTimeSec: number,
    params: NormalizedSfxPlaybackParams,
    targetGain: number
  ): {
    totalSec: number;
    voiceGain: GainNode;
    panner: StereoPannerNode | null;
    stoppableNodes: AudioScheduledSourceNode[];
    extraNodes: AudioNode[];
    disconnectNodes: () => void;
  } {
    const startT = Math.max(ctx.currentTime, startTimeSec);
    const env = computeFadeEnvelope(params.durationMs, params.fadeInMs, params.fadeOutMs);
    const totalSec = env.durationSec;

    const voiceGain = ctx.createGain();
    voiceGain.gain.setValueAtTime(0.0001, startT);
    const peakTime = Math.min(startT + totalSec * 0.92, startT + env.fadeInSec);
    const releaseStart = Math.max(peakTime, startT + totalSec - env.fadeOutSec);
    voiceGain.gain.linearRampToValueAtTime(targetGain, peakTime);
    voiceGain.gain.setValueAtTime(targetGain, releaseStart);
    voiceGain.gain.exponentialRampToValueAtTime(0.0001, startT + totalSec);

    let outputNode: AudioNode = voiceGain;
    let panner: StereoPannerNode | null = null;
    if (typeof ctx.createStereoPanner === "function") {
      panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(clampPan(params.pan), startT);
      voiceGain.connect(panner);
      outputNode = panner;
    }

    outputNode.connect(destination);

    const stoppableNodes: Array<AudioScheduledSourceNode> = [];
    const extraNodes: AudioNode[] = [];
    const registerSource = <T extends AudioScheduledSourceNode>(node: T): T => {
      stoppableNodes.push(node);
      return node;
    };

    const intensity = Math.max(0.15, Math.min(1, params.intensity));

    switch (params.category) {
      case "whoosh": {
        const src = registerSource(ctx.createBufferSource());
        src.buffer = noiseBuffer;
        src.loop = true;
        const filter = ctx.createBiquadFilter();
        filter.type = "bandpass";
        filter.Q.setValueAtTime(2.2, startT);
        filter.frequency.setValueAtTime(260, startT);
        filter.frequency.exponentialRampToValueAtTime(1200 + intensity * 1200, startT + totalSec * 0.45);
        filter.frequency.exponentialRampToValueAtTime(340, startT + totalSec);
        src.connect(filter);
        filter.connect(voiceGain);
        extraNodes.push(filter);
        src.start(startT);
        src.stop(startT + totalSec + 0.02);
        break;
      }

      case "riser": {
        const noise = registerSource(ctx.createBufferSource());
        noise.buffer = noiseBuffer;
        noise.loop = true;
        const filter = ctx.createBiquadFilter();
        filter.type = "bandpass";
        filter.Q.setValueAtTime(3.0, startT);
        filter.frequency.setValueAtTime(220, startT);
        filter.frequency.exponentialRampToValueAtTime(2200 + intensity * 1400, startT + totalSec);
        const noiseGain = ctx.createGain();
        noiseGain.gain.setValueAtTime(0.65, startT);
        noise.connect(filter);
        filter.connect(noiseGain);
        noiseGain.connect(voiceGain);
        extraNodes.push(filter, noiseGain);
        noise.start(startT);
        noise.stop(startT + totalSec + 0.02);

        const osc = registerSource(ctx.createOscillator());
        osc.type = "triangle";
        osc.frequency.setValueAtTime(110, startT);
        osc.frequency.exponentialRampToValueAtTime(420 + intensity * 260, startT + totalSec);
        const oscGain = ctx.createGain();
        oscGain.gain.setValueAtTime(0.28, startT);
        osc.connect(oscGain);
        oscGain.connect(voiceGain);
        extraNodes.push(oscGain);
        osc.start(startT);
        osc.stop(startT + totalSec + 0.02);
        break;
      }

      case "impact": {
        const sub = registerSource(ctx.createOscillator());
        sub.type = "sine";
        sub.frequency.setValueAtTime(118 + intensity * 28, startT);
        sub.frequency.exponentialRampToValueAtTime(34, startT + Math.min(totalSec, 0.42));
        const subGain = ctx.createGain();
        subGain.gain.setValueAtTime(1.0, startT);
        sub.connect(subGain);
        subGain.connect(voiceGain);
        extraNodes.push(subGain);
        sub.start(startT);
        sub.stop(startT + totalSec + 0.02);

        const punch = registerSource(ctx.createBufferSource());
        punch.buffer = noiseBuffer;
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.setValueAtTime(900 + intensity * 700, startT);
        lp.frequency.exponentialRampToValueAtTime(140, startT + Math.min(totalSec, 0.16));
        const punchGain = ctx.createGain();
        punchGain.gain.setValueAtTime(0.45, startT);
        punchGain.gain.exponentialRampToValueAtTime(0.001, startT + Math.min(totalSec, 0.18));
        punch.connect(lp);
        lp.connect(punchGain);
        punchGain.connect(voiceGain);
        extraNodes.push(lp, punchGain);
        punch.start(startT);
        punch.stop(startT + Math.min(totalSec, 0.2) + 0.02);
        break;
      }

      case "chime": {
        const baseFreq = 587.33; // D5 warm subtle bell
        const partials = [
          { ratio: 1, amp: 0.72, decay: totalSec },
          { ratio: 2, amp: 0.32, decay: totalSec * 0.75 },
          { ratio: 3, amp: 0.14, decay: totalSec * 0.5 },
        ];
        for (const p of partials) {
          const osc = registerSource(ctx.createOscillator());
          osc.type = "sine";
          osc.frequency.setValueAtTime(baseFreq * p.ratio, startT);
          const g = ctx.createGain();
          g.gain.setValueAtTime(p.amp, startT);
          g.gain.exponentialRampToValueAtTime(0.0001, startT + Math.max(0.08, p.decay));
          osc.connect(g);
          g.connect(voiceGain);
          extraNodes.push(g);
          osc.start(startT);
          osc.stop(startT + totalSec + 0.02);
        }
        break;
      }

      case "click": {
        const clickDur = Math.min(totalSec, 0.085);
        const burst = registerSource(ctx.createBufferSource());
        burst.buffer = noiseBuffer;
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.setValueAtTime(2200, startT);
        const bg = ctx.createGain();
        bg.gain.setValueAtTime(0.7, startT);
        bg.gain.exponentialRampToValueAtTime(0.001, startT + Math.min(clickDur, 0.04));
        burst.connect(hp);
        hp.connect(bg);
        bg.connect(voiceGain);
        extraNodes.push(hp, bg);
        burst.start(startT);
        burst.stop(startT + clickDur + 0.01);

        const tick = registerSource(ctx.createOscillator());
        tick.type = "sine";
        tick.frequency.setValueAtTime(1950, startT);
        tick.frequency.exponentialRampToValueAtTime(820, startT + Math.min(clickDur, 0.035));
        const tg = ctx.createGain();
        tg.gain.setValueAtTime(0.55, startT);
        tg.gain.exponentialRampToValueAtTime(0.001, startT + Math.min(clickDur, 0.045));
        tick.connect(tg);
        tg.connect(voiceGain);
        extraNodes.push(tg);
        tick.start(startT);
        tick.stop(startT + clickDur + 0.01);
        break;
      }

      case "glitch": {
        const osc = registerSource(ctx.createOscillator());
        osc.type = "square";
        const steps = 4;
        const stepDur = Math.max(0.025, Math.min(totalSec / steps, 0.08));
        const freqs = [240, 760, 180, 1120];
        for (let i = 0; i < steps; i++) {
          osc.frequency.setValueAtTime(freqs[i % freqs.length], startT + i * stepDur);
        }
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.setValueAtTime(1100, startT);
        bp.Q.setValueAtTime(1.8, startT);
        const gg = ctx.createGain();
        gg.gain.setValueAtTime(0.28, startT);
        osc.connect(bp);
        bp.connect(gg);
        gg.connect(voiceGain);
        extraNodes.push(bp, gg);
        osc.start(startT);
        osc.stop(startT + totalSec + 0.02);
        break;
      }

      case "foley":
      default: {
        const tex = registerSource(ctx.createBufferSource());
        tex.buffer = noiseBuffer;
        tex.loop = true;
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.Q.setValueAtTime(1.6, startT);
        bp.frequency.setValueAtTime(850 + intensity * 450, startT);
        bp.frequency.linearRampToValueAtTime(520, startT + totalSec);
        const fg = ctx.createGain();
        fg.gain.setValueAtTime(0.7, startT);
        tex.connect(bp);
        bp.connect(fg);
        fg.connect(voiceGain);
        extraNodes.push(bp, fg);
        tex.start(startT);
        tex.stop(startT + totalSec + 0.02);
        break;
      }
    }

    const disconnectNodes = () => {
      for (const node of stoppableNodes) {
        try {
          node.disconnect();
        } catch {
          // Safe no-op
        }
      }
      for (const node of extraNodes) {
        try {
          node.disconnect();
        } catch {
          // Safe no-op
        }
      }
      try {
        voiceGain.disconnect();
        panner?.disconnect();
      } catch {
        // Safe no-op
      }
    };

    return {
      totalSec,
      voiceGain,
      panner,
      stoppableNodes,
      extraNodes,
      disconnectNodes,
    };
  }

  private playSynth(
    ctx: AudioContext,
    params: NormalizedSfxPlaybackParams,
    targetGain: number,
    options?: PlaySfxOptions
  ): void {
    const masterBus = this.ensureMasterBus(ctx);
    const voice = this.scheduleSynthVoice(
      ctx,
      masterBus,
      this.getNoiseBuffer(ctx),
      ctx.currentTime,
      params,
      targetGain
    );

    let cleaned = false;
    let endTimerId: number | null = null;
    let disconnectTimerId: number | null = null;

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (endTimerId !== null) {
        window.clearTimeout(endTimerId);
        endTimerId = null;
      }
      this.activeStops.delete(cleanup);

      const t = ctx.currentTime;
      const isRunning = ctx.state === "running";
      try {
        voice.voiceGain.gain.cancelScheduledValues(t);
        voice.voiceGain.gain.setValueAtTime(Math.max(0.0001, voice.voiceGain.gain.value), t);
        if (isRunning) {
          voice.voiceGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.015);
        } else {
          voice.voiceGain.gain.setValueAtTime(0.0001, t);
        }
      } catch {
        // Ignore ramp error on closing context
      }

      for (const node of voice.stoppableNodes) {
        try {
          node.stop(isRunning ? t + 0.02 : 0);
        } catch {
          // Node may already have stopped
        }
      }

      if (disconnectTimerId === null) {
        disconnectTimerId = window.setTimeout(voice.disconnectNodes, isRunning ? 50 : 0);
      }
    };

    this.activeStops.add(cleanup);
    endTimerId = window.setTimeout(() => {
      cleanup();
      options?.onEnded?.();
    }, Math.ceil((voice.totalSec + 0.04) * 1000));
  }

  /**
   * Schedules export-range procedural SFX cues onto an isolated AudioContext destination
   * (with the exact same 0.85 gain + soft limiter chain as live playback) and returns
   * a cleanup callback that stops and disconnects every scheduled node on finish/cancel.
   */
  public scheduleExportSfxToDestination(
    ctx: AudioContext,
    destination: AudioNode,
    cues: ExportSfxCue[]
  ): () => void {
    if (cues.length === 0) return () => {};
    const bus = this.buildLimiterBus(ctx, destination);
    const noiseBuffer = this.createNoiseBuffer(ctx);
    const baseTimeSec = ctx.currentTime + 0.012;
    const scheduledVoices = cues.map((cue) =>
      this.scheduleSynthVoice(
        ctx,
        bus.gain,
        noiseBuffer,
        baseTimeSec + cue.delaySec,
        cue.params,
        cue.linearGain
      )
    );

    let cleaned = false;
    return () => {
      if (cleaned) return;
      cleaned = true;
      for (const voice of scheduledVoices) {
        for (const node of voice.stoppableNodes) {
          try {
            node.stop(0);
          } catch {
            // Node may not have started or already stopped
          }
        }
        voice.disconnectNodes();
      }
      try {
        bus.gain.disconnect();
        bus.limiter?.disconnect();
      } catch {
        // Safe no-op
      }
    };
  }
}

export const sfxEngine = new SfxAudioEngine();
