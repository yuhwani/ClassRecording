export function LevelMeter({ rms }: { rms: number }) {
  // map RMS (0..~0.3) to 0..100% on a rough log scale
  const db = 20 * Math.log10(Math.max(rms, 1e-4));
  const pct = Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
  return (
    <div className="meter" title={`입력 레벨 ${db.toFixed(0)} dB`}>
      <div className="meter-fill" style={{ width: `${pct}%` }} />
    </div>
  );
}
