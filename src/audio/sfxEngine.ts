import type { TimelineClip } from "../schemas/timeline.ts";
import {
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

  private ensureMasterBus(ctx: AudioContext): AudioNode {
    if (this.masterGain && this.masterLimiter && this.masterGain.context === ctx) {
      return this.masterGain;
    }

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
      limiter.connect(ctx.destination);
      this.masterLimiter = limiter;
    } else {
      gain.connect(ctx.destination);
      this.masterLimiter = null;
    }

    this.masterGain = gain;
    return gain;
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

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noiseBuffer && this.noiseBuffer.sampleRate === ctx.sampleRate) {
      return this.noiseBuffer;
    }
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

  private playSynth(
    ctx: AudioContext,
    params: ReturnType<typeof normalizeSfxParams>,
    targetGain: number,
    options?: PlaySfxOptions
  ): void {
    const now = ctx.currentTime;
    const env = computeFadeEnvelope(params.durationMs, params.fadeInMs, params.fadeOutMs);
    const totalSec = env.durationSec;

    const voiceGain = ctx.createGain();
    voiceGain.gain.setValueAtTime(0.0001, now);
    const peakTime = Math.min(now + totalSec * 0.92, now + env.fadeInSec);
    const releaseStart = Math.max(peakTime, now + totalSec - env.fadeOutSec);
    voiceGain.gain.linearRampToValueAtTime(targetGain, peakTime);
    voiceGain.gain.setValueAtTime(targetGain, releaseStart);
    voiceGain.gain.exponentialRampToValueAtTime(0.0001, now + totalSec);

    let outputNode: AudioNode = voiceGain;
    let panner: StereoPannerNode | null = null;
    if (typeof ctx.createStereoPanner === "function") {
      panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(clampPan(params.pan), now);
      voiceGain.connect(panner);
      outputNode = panner;
    }

    // Route all synth voices through the shared master gain + soft limiter bus
    const masterBus = this.ensureMasterBus(ctx);
    outputNode.connect(masterBus);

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
        src.buffer = this.getNoiseBuffer(ctx);
        src.loop = true;
        const filter = ctx.createBiquadFilter();
        filter.type = "bandpass";
        filter.Q.setValueAtTime(2.2, now);
        filter.frequency.setValueAtTime(260, now);
        filter.frequency.exponentialRampToValueAtTime(1200 + intensity * 1200, now + totalSec * 0.45);
        filter.frequency.exponentialRampToValueAtTime(340, now + totalSec);
        src.connect(filter);
        filter.connect(voiceGain);
        extraNodes.push(filter);
        src.start(now);
        src.stop(now + totalSec + 0.02);
        break;
      }

      case "riser": {
        const noise = registerSource(ctx.createBufferSource());
        noise.buffer = this.getNoiseBuffer(ctx);
        noise.loop = true;
        const filter = ctx.createBiquadFilter();
        filter.type = "bandpass";
        filter.Q.setValueAtTime(3.0, now);
        filter.frequency.setValueAtTime(220, now);
        filter.frequency.exponentialRampToValueAtTime(2200 + intensity * 1400, now + totalSec);
        const noiseGain = ctx.createGain();
        noiseGain.gain.setValueAtTime(0.65, now);
        noise.connect(filter);
        filter.connect(noiseGain);
        noiseGain.connect(voiceGain);
        extraNodes.push(filter, noiseGain);
        noise.start(now);
        noise.stop(now + totalSec + 0.02);

        const osc = registerSource(ctx.createOscillator());
        osc.type = "triangle";
        osc.frequency.setValueAtTime(110, now);
        osc.frequency.exponentialRampToValueAtTime(420 + intensity * 260, now + totalSec);
        const oscGain = ctx.createGain();
        oscGain.gain.setValueAtTime(0.28, now);
        osc.connect(oscGain);
        oscGain.connect(voiceGain);
        extraNodes.push(oscGain);
        osc.start(now);
        osc.stop(now + totalSec + 0.02);
        break;
      }

      case "impact": {
        const sub = registerSource(ctx.createOscillator());
        sub.type = "sine";
        sub.frequency.setValueAtTime(118 + intensity * 28, now);
        sub.frequency.exponentialRampToValueAtTime(34, now + Math.min(totalSec, 0.42));
        const subGain = ctx.createGain();
        subGain.gain.setValueAtTime(1.0, now);
        sub.connect(subGain);
        subGain.connect(voiceGain);
        extraNodes.push(subGain);
        sub.start(now);
        sub.stop(now + totalSec + 0.02);

        const punch = registerSource(ctx.createBufferSource());
        punch.buffer = this.getNoiseBuffer(ctx);
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.setValueAtTime(900 + intensity * 700, now);
        lp.frequency.exponentialRampToValueAtTime(140, now + Math.min(totalSec, 0.16));
        const punchGain = ctx.createGain();
        punchGain.gain.setValueAtTime(0.45, now);
        punchGain.gain.exponentialRampToValueAtTime(0.001, now + Math.min(totalSec, 0.18));
        punch.connect(lp);
        lp.connect(punchGain);
        punchGain.connect(voiceGain);
        extraNodes.push(lp, punchGain);
        punch.start(now);
        punch.stop(now + Math.min(totalSec, 0.2) + 0.02);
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
          osc.frequency.setValueAtTime(baseFreq * p.ratio, now);
          const g = ctx.createGain();
          g.gain.setValueAtTime(p.amp, now);
          g.gain.exponentialRampToValueAtTime(0.0001, now + Math.max(0.08, p.decay));
          osc.connect(g);
          g.connect(voiceGain);
          extraNodes.push(g);
          osc.start(now);
          osc.stop(now + totalSec + 0.02);
        }
        break;
      }

      case "click": {
        const clickDur = Math.min(totalSec, 0.085);
        const burst = registerSource(ctx.createBufferSource());
        burst.buffer = this.getNoiseBuffer(ctx);
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.setValueAtTime(2200, now);
        const bg = ctx.createGain();
        bg.gain.setValueAtTime(0.7, now);
        bg.gain.exponentialRampToValueAtTime(0.001, now + Math.min(clickDur, 0.04));
        burst.connect(hp);
        hp.connect(bg);
        bg.connect(voiceGain);
        extraNodes.push(hp, bg);
        burst.start(now);
        burst.stop(now + clickDur + 0.01);

        const tick = registerSource(ctx.createOscillator());
        tick.type = "sine";
        tick.frequency.setValueAtTime(1950, now);
        tick.frequency.exponentialRampToValueAtTime(820, now + Math.min(clickDur, 0.035));
        const tg = ctx.createGain();
        tg.gain.setValueAtTime(0.55, now);
        tg.gain.exponentialRampToValueAtTime(0.001, now + Math.min(clickDur, 0.045));
        tick.connect(tg);
        tg.connect(voiceGain);
        extraNodes.push(tg);
        tick.start(now);
        tick.stop(now + clickDur + 0.01);
        break;
      }

      case "glitch": {
        const osc = registerSource(ctx.createOscillator());
        osc.type = "square";
        const steps = 4;
        const stepDur = Math.max(0.025, Math.min(totalSec / steps, 0.08));
        const freqs = [240, 760, 180, 1120];
        for (let i = 0; i < steps; i++) {
          osc.frequency.setValueAtTime(freqs[i % freqs.length], now + i * stepDur);
        }
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.setValueAtTime(1100, now);
        bp.Q.setValueAtTime(1.8, now);
        const gg = ctx.createGain();
        gg.gain.setValueAtTime(0.28, now);
        osc.connect(bp);
        bp.connect(gg);
        gg.connect(voiceGain);
        extraNodes.push(bp, gg);
        osc.start(now);
        osc.stop(now + totalSec + 0.02);
        break;
      }

      case "foley":
      default: {
        const tex = registerSource(ctx.createBufferSource());
        tex.buffer = this.getNoiseBuffer(ctx);
        tex.loop = true;
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.Q.setValueAtTime(1.6, now);
        bp.frequency.setValueAtTime(850 + intensity * 450, now);
        bp.frequency.linearRampToValueAtTime(520, now + totalSec);
        const fg = ctx.createGain();
        fg.gain.setValueAtTime(0.7, now);
        tex.connect(bp);
        bp.connect(fg);
        fg.connect(voiceGain);
        extraNodes.push(bp, fg);
        tex.start(now);
        tex.stop(now + totalSec + 0.02);
        break;
      }
    }

    let cleaned = false;
    let endTimerId: number | null = null;
    let disconnectTimerId: number | null = null;

    const disconnectAll = () => {
      disconnectTimerId = null;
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
        voiceGain.gain.cancelScheduledValues(t);
        voiceGain.gain.setValueAtTime(Math.max(0.0001, voiceGain.gain.value), t);
        if (isRunning) {
          voiceGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.015);
        } else {
          voiceGain.gain.setValueAtTime(0.0001, t);
        }
      } catch {
        // Ignore ramp error on closing context
      }

      for (const node of stoppableNodes) {
        try {
          node.stop(isRunning ? t + 0.02 : 0);
        } catch {
          // Node may already have stopped
        }
      }

      if (disconnectTimerId === null) {
        disconnectTimerId = window.setTimeout(disconnectAll, isRunning ? 50 : 0);
      }
    };

    this.activeStops.add(cleanup);
    endTimerId = window.setTimeout(() => {
      cleanup();
      options?.onEnded?.();
    }, Math.ceil((totalSec + 0.04) * 1000));
  }
}

export const sfxEngine = new SfxAudioEngine();
