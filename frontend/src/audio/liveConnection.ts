import { wsUrl } from "../api/client";
import type { LiveEvent } from "../api/types";

const SAMPLES_PER_FRAME = 1600; // 100 ms at 16 kHz
const MAX_BUFFER_FRAMES = 10 * 60 * 10; // keep up to 10 minutes for resend after a disconnect

export type ConnState = "connecting" | "open" | "reconnecting" | "closed";

/**
 * WebSocket to /ws/sessions/{id} with resend-on-reconnect.
 * Every frame gets an absolute sample offset. On (re)connect the server replies `ready` with how
 * much audio it has stored; we resend everything after that, so nothing is lost or duplicated.
 */
export class LiveConnection {
  private ws: WebSocket | null = null;
  private frames: { start: number; pcm: ArrayBuffer }[] = [];
  private nextStart = 0; // sample offset of the next captured frame
  private serverHas = 0; // samples the server confirmed
  private ready = false;
  private closed = false;
  private retry = 0;
  private liveTranslate = false;
  private pending: unknown[] = []; // control messages sent while disconnected (slide turns, pause)
  private onFinished: (() => void) | null = null;

  constructor(
    private sessionId: number,
    private onEvent: (e: LiveEvent) => void,
    private onState: (s: ConnState) => void,
  ) {
    this.connect();
  }

  private connect() {
    this.onState(this.retry ? "reconnecting" : "connecting");
    const ws = new WebSocket(wsUrl(`/ws/sessions/${this.sessionId}`));
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    this.ready = false;
    ws.onopen = () => ws.send(JSON.stringify({ type: "hello", sample_rate: 16000, resume_from_ms: 0 }));
    ws.onmessage = (m) => {
      const ev = JSON.parse(m.data as string) as LiveEvent;
      if (ev.type === "ready") {
        this.serverHas = Math.round((ev.received_ms * 16000) / 1000);
        // First connection of a resumed session: continue numbering after what the server has.
        if (this.nextStart < this.serverHas) this.nextStart = this.serverHas;
        this.ready = true;
        this.retry = 0;
        this.onState("open");
        if (this.liveTranslate) this.sendJson({ type: "live_translate", enabled: true });
        for (const f of this.frames) if (f.start >= this.serverHas) ws.send(f.pcm);
        for (const m of this.pending) ws.send(JSON.stringify(m));
        this.pending = [];
        return;
      }
      if (ev.type === "finished") {
        this.onFinished?.();
        return;
      }
      if (ev.type === "status") {
        this.serverHas = Math.round((ev.received_ms * 16000) / 1000);
        this.frames = this.frames.filter((f) => f.start + SAMPLES_PER_FRAME > this.serverHas - 16000 * 5);
      }
      this.onEvent(ev);
    };
    ws.onclose = (e) => {
      this.ws = null;
      this.ready = false;
      if (this.closed) return;
      if (e.code === 4404) {
        this.closed = true;
        this.onState("closed");
        return;
      }
      this.retry++;
      this.onState("reconnecting");
      setTimeout(() => this.connect(), Math.min(5000, 500 * this.retry));
    };
  }

  /** Called for every captured frame, connected or not. */
  sendAudio(pcm: ArrayBuffer) {
    const f = { start: this.nextStart, pcm };
    this.nextStart += SAMPLES_PER_FRAME;
    this.frames.push(f);
    if (this.frames.length > MAX_BUFFER_FRAMES) this.frames.shift();
    if (this.ready && this.ws?.readyState === WebSocket.OPEN) this.ws.send(pcm);
  }

  setLiveTranslate(enabled: boolean) {
    this.liveTranslate = enabled;
    this.sendJson({ type: "live_translate", enabled });
  }

  /** Control message that must not be lost (delivered after the audio sent before it). */
  sendControl(o: unknown) {
    if (this.ready && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(o));
    else this.pending.push(o);
  }

  get elapsedMs() {
    return (this.nextStart * 1000) / 16000;
  }

  /** Wait until the server has stored everything we captured (or timeout). */
  async flush(timeoutMs = 8000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      if (this.serverHas >= this.nextStart) return;
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  /** Ask the server to transcribe what it still has queued; resolves when the last sentence is out
   *  (finals arrive through onEvent before this) or after the timeout. */
  finish(timeoutMs = 90000): Promise<void> {
    return new Promise((resolve) => {
      const done = () => { clearTimeout(t); this.onFinished = null; resolve(); };
      const t = setTimeout(done, timeoutMs);
      this.onFinished = done;
      this.sendControl({ type: "finish" });
    });
  }

  close() {
    this.closed = true;
    this.ws?.close();
    this.onState("closed");
  }

  private sendJson(o: unknown) {
    if (this.ready && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(o));
  }
}
