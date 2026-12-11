# ClassRecording launcher (desktop shortcut target).
#  - Docker not running  -> start Docker Desktop, wait, build, start, open the page
#  - Docker running      -> build only if the source changed since the last build, start, open the page
#  - Already up to date  -> just open the page
# With Tailscale signed in (and HTTPS certificates enabled for the tailnet), the app is published to YOUR
# tailnet only as https://<this-pc>.<tailnet>.ts.net (tailscale serve; kept across reboots). Other devices
# use that address; https is what lets their browsers use the microphone.
# With an NVIDIA GPU (nvidia-smi works) docker-compose.gpu.yml is added, unless COMPOSE_FILE is set.
# The last-built source fingerprint is kept in %LOCALAPPDATA%\ClassRecording\build.stamp (not in the repo).

param(
    [switch]$NoOpen,   # -NoOpen: do everything but open the browser (for testing)
    [switch]$NoGpu,    # -NoGpu: run on the CPU even if an NVIDIA GPU is present
    [switch]$NoRemote  # -NoRemote: don't publish the app to the other devices in your Tailscale network
)

$ErrorActionPreference = "Continue"   # native tools report through exit codes, checked below
$Root = Split-Path -Parent $PSScriptRoot
$Url = "http://localhost:8282"
$StampDir = Join-Path $env:LOCALAPPDATA "ClassRecording"
$Stamp = Join-Path $StampDir "build.stamp"
$Host.UI.RawUI.WindowTitle = "ClassRecording"

function Say($msg) { Write-Host ("[{0}] {1}" -f (Get-Date -Format "HH:mm:ss"), $msg) }
function Fail($msg) {
    Write-Host ""
    Write-Host $msg -ForegroundColor Red
    Read-Host "Enter를 누르면 창이 닫힙니다"
    exit 1
}

function Test-Docker {
    docker info --format "{{.ServerVersion}}" *> $null
    return $LASTEXITCODE -eq 0
}

function Get-SourceFingerprint {
    # Everything that goes into the image: path + size + last write time of each file.
    $items = @("backend", "frontend", "Dockerfile", "docker-compose.yml", "docker-compose.gpu.yml", ".env", ".dockerignore") |
        ForEach-Object { Join-Path $Root $_ } | Where-Object { Test-Path $_ }
    $files = foreach ($i in $items) {
        if ((Get-Item $i).PSIsContainer) {
            Get-ChildItem $i -Recurse -File -Force |
                Where-Object { $_.FullName -notmatch '\\(node_modules|dist|__pycache__|\.vite)\\' }
        } else { Get-Item $i -Force }
    }
    $text = ($files | Sort-Object FullName | ForEach-Object {
        "{0}|{1}|{2}" -f $_.FullName.Substring($Root.Length), $_.Length, $_.LastWriteTimeUtc.Ticks
    }) -join "`n"
    $text += "`ncompose=" + $env:COMPOSE_FILE   # switching CPU <-> GPU needs a rebuild
    $sha = [System.Security.Cryptography.SHA256]::Create()
    return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($text))).Replace("-", "")
}

function Test-AppRunning {
    $id = docker compose ps --status running -q app 2>$null
    return [bool]$id
}

function Publish-Tailnet {
    # Returns the https address other devices use, or $null (with the reason printed).
    $ts = (Get-Command tailscale -ErrorAction SilentlyContinue).Source
    if (-not $ts) { $ts = Join-Path $env:ProgramFiles "Tailscale\tailscale.exe" }
    if (-not (Test-Path $ts)) { return $null }   # no Tailscale: this PC only
    try { $st = & $ts status --json 2>$null | Out-String | ConvertFrom-Json } catch { return $null }
    if (-not $st -or $st.BackendState -ne "Running") { Say "Tailscale이 꺼져 있어 다른 기기 접속은 건너뜁니다"; return $null }
    $name = ([string]$st.Self.DNSName).TrimEnd(".")
    if (-not $st.CertDomains) {
        Say "다른 기기에서 쓰려면 Tailscale 관리 페이지 DNS에서 HTTPS Certificates를 켜세요"
        return $null
    }
    # Already published (any https port proxying to 8282)?
    $cfg = & $ts serve status --json 2>$null | Out-String | ConvertFrom-Json
    $used = @()
    if ($cfg -and $cfg.Web) {
        foreach ($site in $cfg.Web.PSObject.Properties) {
            $port = ($site.Name -split ":")[-1]
            $used += $port
            foreach ($h in $site.Value.Handlers.PSObject.Properties) {
                if ($h.Name -eq "/" -and "$($h.Value.Proxy)" -match ":8282/?$") {
                    return $(if ($port -eq "443") { "https://$name" } else { "https://${name}:$port" })
                }
            }
        }
    }
    # Tailscale serves https on 443, 8443 and 10000; take the first one no other project uses.
    $port = @("443", "8443", "10000") | Where-Object { $used -notcontains $_ } | Select-Object -First 1
    if (-not $port) { Say "Tailscale https 포트(443, 8443, 10000)가 모두 다른 프로젝트에 쓰이고 있습니다"; return $null }
    & $ts serve --bg --https=$port 8282 *> $null
    if ($LASTEXITCODE -ne 0) { Say "Tailscale 공개에 실패했습니다 ('tailscale serve --bg 8282'로 확인)"; return $null }
    return $(if ($port -eq "443") { "https://$name" } else { "https://${name}:$port" })
}

function Wait-Page {
    for ($i = 0; $i -lt 90; $i++) {
        try {
            $r = Invoke-WebRequest "$Url/api/settings" -UseBasicParsing -TimeoutSec 3
            if ($r.StatusCode -eq 200) { return $true }
        } catch { }
        Start-Sleep -Seconds 2
    }
    return $false
}

Set-Location $Root

# 0) NVIDIA GPU -> GPU build (CUDA libraries + GPU passthrough)
$envFileSetsCompose = (Test-Path ".env") -and (Select-String -Path ".env" -Pattern '^\s*COMPOSE_FILE\s*=' -Quiet)
if (-not $env:COMPOSE_FILE -and -not $envFileSetsCompose -and -not $NoGpu) {
    nvidia-smi -L *> $null
    if ($? -and $LASTEXITCODE -eq 0) {
        $env:COMPOSE_FILE = "docker-compose.yml;docker-compose.gpu.yml"
        Say "NVIDIA GPU를 찾았습니다. GPU로 실행합니다"
    }
}

# 1) Docker
if (-not (Test-Docker)) {
    $exe = Join-Path $env:ProgramFiles "Docker\Docker\Docker Desktop.exe"
    if (-not (Test-Path $exe)) { Fail "Docker Desktop을 찾을 수 없습니다: $exe" }
    Say "Docker를 켜는 중… (처음엔 1~2분 걸릴 수 있습니다)"
    Start-Process $exe
    $t = Get-Date
    while (-not (Test-Docker)) {
        if (((Get-Date) - $t).TotalSeconds -gt 240) { Fail "Docker가 4분 안에 켜지지 않았습니다. Docker Desktop 창을 확인하세요." }
        Start-Sleep -Seconds 3
    }
    Say "Docker 준비됨"
}

# 2) Build only when the source changed since the last successful build
$fp = Get-SourceFingerprint
$last = if (Test-Path $Stamp) { (Get-Content $Stamp -Raw).Trim() } else { "" }
if ($fp -ne $last) {
    Say "변경된 코드가 있어 빌드합니다… (몇 분 걸릴 수 있습니다)"
    docker compose up -d --build
    if ($LASTEXITCODE -ne 0) { Fail "빌드에 실패했습니다. 위 메시지를 확인하세요." }
    New-Item -ItemType Directory -Force $StampDir | Out-Null
    Set-Content -Path $Stamp -Value $fp -Encoding ascii
} elseif (-not (Test-AppRunning)) {
    Say "앱을 시작합니다…"
    docker compose up -d
    if ($LASTEXITCODE -ne 0) { Fail "앱을 시작하지 못했습니다. 위 메시지를 확인하세요." }
} else {
    Say "이미 실행 중입니다"
}

# 3) Page
Say "페이지가 준비되기를 기다리는 중…"
if (-not (Wait-Page)) { Fail "앱이 3분 안에 응답하지 않았습니다. 'docker compose logs app'으로 확인하세요." }
if (-not $NoOpen) { Start-Process $Url }
Say "열었습니다: $Url"
if (-not $NoRemote) {
    $remote = Publish-Tailnet
    if ($remote) {
        Write-Host ""
        Write-Host "다른 기기(노트북·태블릿, Tailscale 켜고)에서: $remote" -ForegroundColor Green
        Start-Sleep -Seconds 4
    }
}
Start-Sleep -Seconds 2
