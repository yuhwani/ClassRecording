# One-time setup on the PC that runs ClassRecording for your other devices (e.g. a home desktop).
#  - Stops the PC from sleeping while plugged in (it must be awake during lectures).
#  - Checks Tailscale: signed in, HTTPS certificates enabled for the tailnet.
# Publishing the app itself (tailscale serve) is done by start-classrecording.ps1 on every start.

$ts = (Get-Command tailscale -ErrorAction SilentlyContinue).Source
if (-not $ts) { $ts = Join-Path $env:ProgramFiles "Tailscale\tailscale.exe" }

powercfg /change standby-timeout-ac 0
Write-Host "전원이 연결된 동안 절전 모드로 들어가지 않게 했습니다." -ForegroundColor Green

if (-not (Test-Path $ts)) {
    Write-Host "Tailscale이 설치되어 있지 않습니다: https://tailscale.com/download" -ForegroundColor Red
} else {
    $st = & $ts status --json 2>$null | Out-String | ConvertFrom-Json
    if (-not $st -or $st.BackendState -ne "Running") {
        Write-Host "Tailscale에 로그인하세요 (트레이 아이콘 → Log in)." -ForegroundColor Red
    } elseif (-not $st.CertDomains) {
        Write-Host "Tailscale 관리 페이지 → DNS → HTTPS Certificates를 켜세요 (https://login.tailscale.com/admin/dns)." -ForegroundColor Red
    } else {
        $name = ([string]$st.Self.DNSName).TrimEnd(".")
        Write-Host "Tailscale 준비됨. 바로가기로 앱을 켜면 다른 기기에서 https://$name 로 접속합니다." -ForegroundColor Green
    }
}
Write-Host ""
Write-Host "직접 한 번 해 둘 것:"
Write-Host "  - Tailscale 트레이 메뉴에서 'Run unattended' 켜기 (Windows 로그인 전에도 연결 유지)"
Write-Host "  - 관리 페이지 Machines에서 이 PC의 ⋯ → 'Disable key expiry' (약 6개월 뒤 끊기는 것 방지)"
Write-Host "  - Docker Desktop 설정: 'Start Docker Desktop when you sign in' 켜기"
Read-Host "Enter를 누르면 창이 닫힙니다"
