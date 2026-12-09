# Creates the "ClassRecording" shortcut on the desktop (runs start-classrecording.ps1).
$Root = Split-Path -Parent $PSScriptRoot
$Desktop = [Environment]::GetFolderPath("Desktop")
$Lnk = Join-Path $Desktop "ClassRecording.lnk"
$Shell = New-Object -ComObject WScript.Shell
$S = $Shell.CreateShortcut($Lnk)
$S.TargetPath = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
$S.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $PSScriptRoot 'start-classrecording.ps1')`""
$S.WorkingDirectory = $Root
$S.IconLocation = Join-Path $PSScriptRoot "classrecording.ico"
$S.Description = "ClassRecording: Docker 켜기 / 필요하면 빌드 / localhost:8282 열기"
$S.Save()
Write-Host "바로가기를 만들었습니다: $Lnk"
