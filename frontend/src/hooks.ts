import { useEffect, useState } from "react";
import { recorder, type RecorderState } from "./audio/recorder";

export function useRecorder(): RecorderState {
  const [s, setS] = useState(recorder.state);
  useEffect(() => recorder.subscribe(setS), []);
  return s;
}

/** Load data, with optional polling while `pollWhile(data)` is true. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[], pollWhile?: (d: T) => boolean, intervalMs = 3000) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    const run = async () => {
      try {
        const d = await load();
        if (!alive) return;
        setData(d);
        setError(null);
        if (pollWhile?.(d)) timer = window.setTimeout(run, intervalMs);
      } catch (e) {
        if (alive) setError((e as Error).message);
      }
    };
    void run();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { data, error, reload: () => setTick((t) => t + 1), setData };
}
