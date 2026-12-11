# Let your other devices (laptop, tablet) use ClassRecording on this PC through Tailscale.
#  - Publishes http://127.0.0.1:8282 as https://<this-pc>.<tailnet>.ts.net to YOUR tailnet only
#    (not the internet). HTTPS is required: browsers allow the microphone only on https pages.
#  - The setting survives reboots; run once. Undo with:  tailscale serve --https=443 off
#  - -NoSleep: also stop this PC from sleeping while plugged in (it must be awake during lectures).

param([switch]$NoSleep)

$ts = Get-Command tailscale -ErrorAction SilentlyContinue
if (-not $ts) {
    $exe = Join-Path $env:ProgramFiles "Tailscale\tailscale.exe"
    if (Test-Path $exe) { Set-Alias tailscale $exe } else {
        Write-Host "Tailscale이 설치되어 있지 않습니다: https://tailscale.com/download" -ForegroundColor Red
        Read-Host "Enter를 누르면 창이 닫힙니다"; exit 1
    }
}

Write-Host "Tailscale로 이 PC의 ClassRecording(8282)을 HTTPS로 공개합니다 (내 Tailscale 기기들만 접속 가능)"
Write-Host "처음이면 HTTPS 인증서를 켜라는 링크가 나올 수 있습니다. 링크를 열어 켜고 다시 실행하세요."
tailscale serve --bg 8282
if ($LASTEXITCODE -ne 0) {
    Write-Host "설정하지 못했습니다. 위 메시지를 확인하세요." -ForegroundColor Red
    Read-Host "Enter를 누르면 창이 닫힙니다"; exit 1
}

$name = ((tailscale status --json | Out-String | ConvertFrom-Json).Self.DNSName).TrimEnd(".")
if ($NoSleep) {
    powercfg /change standby-timeout-ac 0
    Write-Host "전원이 연결된 동안 절전 모드로 들어가지 않게 했습니다."
}
Write-Host ""
Write-Host "노트북/태블릿에서 (Tailscale 켜고) 여기로 접속하세요:" -ForegroundColor Green
Write-Host "  https://$name" -ForegroundColor Green
Read-Host "Enter를 누르면 창이 닫힙니다"
