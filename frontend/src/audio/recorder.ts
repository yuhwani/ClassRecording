import { api } from "../api/client";
import type { Lang, LiveEvent, Segment } from "../api/types";
import { startCapture, type Capture, type CaptureSource } from "./capture";
import { LiveConnection, type ConnState } from "./liveConnection";

export interface RecorderState {
  sessionId: number | null;
  source: CaptureSource | null;
  active: boolean;
  paused: boolean;
  slide: string | null;     // slide the student has open now
  segments: Segment[];
  partial: { text: string; lang: Lang } | null;
  level: number;
  conn: ConnState;
  elapsedMs: number;
  sttLagMs: number;
  liveTranslate: boolean;
  error: string | null;
  notice: string | null;
  finishing: boolean; // stop pressed: the last sentences are still being transcribed
}

const initial: RecorderState = {
  sessionId: null, source: null, active: false, paused: false, slide: null, segments: [], partial: null, level: 0, conn: "closed",
  elapsedMs: 0, sttLagMs: 0, liveTranslate: false, error: null, notice: null, finishing: false,
};

/**
 * Module-level singleton so recording survives navigation between pages.
 * Capture must start inside a click handler (browser rule for screen/tab sharing).
 */
class Recorder {
  state: RecorderState = initial;
  private listeners = new Set<(s: RecorderState) => void>();
  private capture: Capture | null = null;
  private conn: LiveConnection | null = null;
  private wakeLock: WakeLockSentinel | null = null;

  subscribe(fn: (s: RecorderState) => void) {
    this.listeners.add(fn);
    fn(this.state);
    return () => void this.listeners.delete(fn);
  }

  private set(patch: Partial<RecorderState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l(this.state));
  }

  /** Start (or resume) capturing for an existing session that is in `recording` status. */
  async start(sessionId: number, source: CaptureSource, existing: Segment[] = [], deviceId?: string) {
    if (this.state.active) throw new Error("이미 녹음 중인 수업이 있습니다");
    const capture = await startCapture(source, {
      onFrame: (pcm) => {
        if (this.state.paused) return; // paused: nothing is recorded (the timer stops too)
        this.conn?.sendAudio(pcm);
        if (this.conn) this.set({ elapsedMs: this.conn.elapsedMs });
      },
      onLevel: (rms) => { if (!this.state.paused) this.set({ level: rms }); },
      onEnded: (reason) => this.set({ error: `${reason}. 녹음은 저장되어 있습니다. '이어서 녹음'으로 계속할 수 있습니다.`, active: false }),
    }, deviceId);
    this.capture = capture;
    this.set({ ...initial, sessionId, source, active: true, segments: existing, conn: "connecting" });
    this.conn = new LiveConnection(sessionId, (e) => this.onEvent(e), (c) => this.set({ conn: c }));
    try {
      this.wakeLock = await navigator.wakeLock?.request("screen");
    } catch { /* not critical */ }
    window.addEventListener("beforeunload", beforeUnload);
  }

  private onEvent(e: LiveEvent) {
    switch (e.type) {
      case "partial":
        this.set({ partial: { text: e.text, lang: e.lang } });
        break;
      case "final":
        this.set({ segments: [...this.state.segments, e.segment], partial: null });
        break;
      case "revise": {
        const gone = new Set(e.remove);
        const at = this.state.segments.findIndex((s) => gone.has(s.id));
        const rest = this.state.segments.filter((s) => !gone.has(s.id));
        if (at < 0) break; // lines from before a reload: the next poll of the session brings the new text
        rest.splice(at, 0, e.segment);
        this.set({ segments: rest });
        break;
      }
      case "translation":
        this.set({ segments: this.state.segments.map((s) => (s.id === e.segment_id ? { ...s, text_ko: e.text_ko } : s)) });
        break;
      case "status":
        this.set({ sttLagMs: e.stt_lag_ms });
        break;
      case "error":
        this.set({ notice: e.message, liveTranslate: e.code === "translate_unavailable" ? false : this.state.liveTranslate });
        break;
    }
  }

  pause() {
    if (!this.state.active || this.state.paused) return;
    this.set({ paused: true, level: 0 });
    this.conn?.sendControl({ type: "pause" }); // server finalises the sentence in progress
  }

  resume() {
    if (this.state.active) this.set({ paused: false });
  }

  /** The student turned to `page` of the loaded deck. */
  setSlide(page: number, label: string) {
    if (!this.state.active || label === this.state.slide) return;
    this.set({ slide: label });
    this.conn?.sendControl({ type: "slide", page, label });
  }

  setLiveTranslate(on: boolean) {
    this.conn?.setLiveTranslate(on);
    this.set({ liveTranslate: on, notice: null });
  }

  updateSegment(seg: Segment) {
    this.set({ segments: this.state.segments.map((s) => (s.id === seg.id ? seg : s)) });
  }

  /** Stop capturing, make sure the server has every frame and has transcribed it, then end the session. */
  async stop() {
    const id = this.state.sessionId;
    this.capture?.stop();
    this.capture = null;
    this.set({ finishing: true, level: 0 });
    await this.conn?.flush();
    await this.conn?.finish();
    this.conn?.close();
    this.conn = null;
    void this.wakeLock?.release();
    this.wakeLock = null;
    window.removeEventListener("beforeunload", beforeUnload);
    this.set({ active: false });
    if (id) await api.stop(id);
    this.set({ ...initial });
  }

  dismissError() {
    this.set({ error: null });
  }
}

function beforeUnload(e: BeforeUnloadEvent) {
  e.preventDefault();
}

export const recorder = new Recorder();
