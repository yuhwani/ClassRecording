// Runs in the AudioWorklet thread. The AudioContext is created at 16 kHz, so input is already
// resampled; we convert Float32 -> PCM16 and post 100 ms frames (1600 samples) plus the RMS level.
class PcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Int16Array(1600);
    this.pos = 0;
    this.sumSq = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch0 = input[0];
    const ch1 = input[1];
    for (let i = 0; i < ch0.length; i++) {
      const v = ch1 ? (ch0[i] + ch1[i]) / 2 : ch0[i]; // downmix stereo (tab audio)
      const c = Math.max(-1, Math.min(1, v));
      this.frame[this.pos++] = c < 0 ? c * 0x8000 : c * 0x7fff;
      this.sumSq += c * c;
      if (this.pos === this.frame.length) {
        const rms = Math.sqrt(this.sumSq / this.frame.length);
        this.port.postMessage({ pcm: this.frame.buffer, rms }, [this.frame.buffer]);
        this.frame = new Int16Array(1600);
        this.pos = 0;
        this.sumSq = 0;
      }
    }
    return true;
  }
}

registerProcessor("pcm-processor", PcmProcessor);
