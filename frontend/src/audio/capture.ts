export type CaptureSource = "mic" | "tab";

export interface Capture {
  stop(): void;
  label: string;
}

export interface CaptureHandlers {
  onFrame(pcm: ArrayBuffer): void; // PCM16LE, 16 kHz, mono, 100 ms
  onLevel(rms: number): void;
  onEnded(reason: string): void; // track ended (device unplugged, tab sharing stopped)
}

/** Why the microphone can't be used here (browsers allow it only on https pages and localhost). */
export function micBlockedReason(): string | null {
  if (window.isSecureContext && navigator.mediaDevices) return null;
  return "이 주소(http)에서는 브라우저가 마이크를 막습니다. https 주소로 접속하세요 (다른 기기에서는 Tailscale의 https://….ts.net 주소).";
}

/** Tab / screen audio sharing exists only in desktop browsers (not on phones or tablets). */
export const canShareTab = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getDisplayMedia;

export async function listMics(): Promise<MediaDeviceInfo[]> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((d) => d.kind === "audioinput");
}

/** Ask once so device labels become visible. */
export async function ensureMicPermission(): Promise<void> {
  const s = await navigator.mediaDevices.getUserMedia({ audio: true });
  s.getTracks().forEach((t) => t.stop());
}

async function getStream(source: CaptureSource, deviceId?: string): Promise<MediaStream> {
  if (source === "mic") {
    return navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false, // lecture audio, not a call
        noiseSuppression: false,
        autoGainControl: true, // distant lecturer
        channelCount: 1,
      },
    });
  }
  // Tab / screen audio. Chrome requires video; the user picks the tab with the lecture and
  // must leave "탭 오디오도 공유" checked.
  const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false,
    suppressLocalAudioPlayback: false } as MediaTrackConstraints; // keep the lecture audible locally
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: true, audio, systemAudio: "include", selfBrowserSurface: "exclude",
  } as DisplayMediaStreamOptions);
  if (stream.getAudioTracks().length === 0) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error("공유한 화면에 소리가 없습니다. 강의 영상이 있는 탭을 고르고 '탭 오디오도 공유'를 체크하세요.");
  }
  return stream;
}

export async function startCapture(source: CaptureSource, h: CaptureHandlers, deviceId?: string): Promise<Capture> {
  const stream = await getStream(source, deviceId);
  const ctx = new AudioContext({ sampleRate: 16000 });
  await ctx.audioWorklet.addModule("/pcm-worklet.js");
  const node = new AudioWorkletNode(ctx, "pcm-processor");
  node.port.onmessage = (e) => {
    h.onFrame(e.data.pcm);
    h.onLevel(e.data.rms);
  };
  const audioStream = new MediaStream(stream.getAudioTracks());
  ctx.createMediaStreamSource(audioStream).connect(node);
  // Not connected to ctx.destination: nothing is played back (no echo, independent of laptop mute).
  if (ctx.state === "suspended") await ctx.resume();

  let stopped = false;
  const track = stream.getAudioTracks()[0];
  const ended = () => {
    if (!stopped) h.onEnded(source === "tab" ? "화면 공유가 중지되었습니다" : "마이크 연결이 끊겼습니다");
  };
  stream.getTracks().forEach((t) => t.addEventListener("ended", ended));

  return {
    label: track.label,
    stop() {
      stopped = true;
      node.port.onmessage = null;
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close();
    },
  };
}
