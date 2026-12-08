"""Check whether WASAPI loopback (capturing what the laptop plays) still receives audio when the
speaker endpoint is muted or at volume 0. Restores the original mute/volume state afterwards.
"""
import time
from pathlib import Path

import numpy as np
import pyaudiowpatch as pyaudio
from pycaw.pycaw import AudioUtilities

SR = 48000


def endpoint_volume():
    spk = AudioUtilities.GetSpeakers()
    if hasattr(spk, "EndpointVolume"):
        return spk.EndpointVolume
    from comtypes import CLSCTX_ALL
    from ctypes import POINTER, cast
    from pycaw.pycaw import IAudioEndpointVolume
    iface = spk.Activate(IAudioEndpointVolume._iid_, CLSCTX_ALL, None)
    return cast(iface, POINTER(IAudioEndpointVolume))


def play_tone(p, seconds=2.5, amp=0.05):
    t = np.arange(int(SR * seconds)) / SR
    tone = (amp * np.sin(2 * np.pi * 1000 * t)).astype(np.float32)
    stereo = np.repeat(tone[:, None], 2, axis=1).tobytes()
    out = p.open(format=pyaudio.paFloat32, channels=2, rate=SR, output=True)
    out.write(stereo)
    out.stop_stream()
    out.close()


def measure(p, loop_dev, label):
    # Callback mode: loopback delivers no packets while nothing is playing, so a blocking
    # read() would hang forever after the tone ends.
    frames = []
    ch = loop_dev["maxInputChannels"]
    rate = int(loop_dev["defaultSampleRate"])

    def cb(in_data, frame_count, time_info, status):
        frames.append(in_data)
        return (None, pyaudio.paContinue)

    stream = p.open(format=pyaudio.paFloat32, channels=ch, rate=rate, input=True,
                    input_device_index=loop_dev["index"], frames_per_buffer=1024, stream_callback=cb)
    time.sleep(0.3)
    play_tone(p)
    time.sleep(0.3)
    stream.stop_stream()
    stream.close()
    data = np.frombuffer(b"".join(frames), dtype=np.float32)
    rms = float(np.sqrt(np.mean(data ** 2))) if data.size else 0.0
    peak = float(np.max(np.abs(data))) if data.size else 0.0
    print(f"{label:<28} RMS={rms:.5f}  peak={peak:.4f}  -> {'CAPTURED' if peak > 0.005 else 'SILENT'}", flush=True)


def main():
    vol = endpoint_volume()
    orig_mute, orig_level = vol.GetMute(), vol.GetMasterVolumeLevelScalar()
    Path(__file__).with_suffix(".state.txt").write_text(f"mute={orig_mute} volume={orig_level}")
    print(f"original state: mute={bool(orig_mute)}, volume={orig_level:.2f}", flush=True)
    p = pyaudio.PyAudio()
    try:
        loop_dev = p.get_default_wasapi_loopback()
        print(f"loopback device: {loop_dev['name']}")
        vol.SetMute(0, None); vol.SetMasterVolumeLevelScalar(0.3, None)
        measure(p, loop_dev, "1) unmuted, volume 30%")
        vol.SetMute(1, None)
        measure(p, loop_dev, "2) MUTED")
        vol.SetMute(0, None); vol.SetMasterVolumeLevelScalar(0.0, None)
        measure(p, loop_dev, "3) unmuted, volume 0%")
    finally:
        vol.SetMasterVolumeLevelScalar(orig_level, None)
        vol.SetMute(orig_mute, None)
        p.terminate()
        print(f"restored: mute={bool(vol.GetMute())}, volume={vol.GetMasterVolumeLevelScalar():.2f}")


if __name__ == "__main__":
    main()
