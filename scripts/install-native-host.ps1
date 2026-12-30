$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$HostName = "com.snatch.helper"
$ExtId = "ceaiggihgebfgkjkjalhkjbdobmilbkp"
$BinPath = Join-Path $RootDir "bin\snatch-helper.exe"
$ExtDir = Join-Path $RootDir "extension\dist"
$ManifestDir = Join-Path $env:LOCALAPPDATA "Snatch"
$ManifestPath = Join-Path $ManifestDir "$HostName.json"
$WrapperPath = Join-Path $ManifestDir "snatch-helper-launch.cmd"

if (-not (Test-Path $BinPath)) {
  throw "Binary not found: $BinPath. Build helper first."
}

New-Item -ItemType Directory -Force -Path $ManifestDir | Out-Null

@"
@echo off
set SNATCH_EXTENSION_DIR=$ExtDir
"$BinPath" %*
"@ | Set-Content -Encoding ASCII $WrapperPath

@{
  name = $HostName
  description = "Snatch local yt-dlp + extension updater helper"
  path = $WrapperPath
  type = "stdio"
  allowed_origins = @("chrome-extension://$ExtId/")
} | ConvertTo-Json | Set-Content -Encoding UTF8 $ManifestPath

$RegPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName"
New-Item -Path $RegPath -Force | Out-Null
Set-ItemProperty -Path $RegPath -Name "(default)" -Value $ManifestPath

Write-Host "Installed Native Messaging Host -> $ManifestPath"
Write-Host "Registered Registry Key -> $RegPath"
