param(
  [string]$AvdName = 'unbound_api31',
  [string]$OutDir = '',
  [switch]$KeepRunning
)

# PowerShell 5.1 treats native stderr banners (like adb daemon startup) as errors under 'Stop'
$ErrorActionPreference = 'Continue'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$sdk = if ($env:ANDROID_HOME -and (Test-Path $env:ANDROID_HOME)) { $env:ANDROID_HOME } else { 'D:\DevTools\android-sdk' }
$avdHome = if ($env:ANDROID_AVD_HOME -and (Test-Path $env:ANDROID_AVD_HOME)) { $env:ANDROID_AVD_HOME } else { 'D:\DevTools\avd' }

$emu = Join-Path $sdk 'emulator\emulator.exe'
$adb = Join-Path $sdk 'platform-tools\adb.exe'
$apk = Join-Path $repoRoot 'android\app\build\outputs\apk\debug\app-debug.apk'

if (-not (Test-Path $emu)) { throw "Android Emulator not found at $emu" }
if (-not (Test-Path $adb)) { throw "adb not found at $adb" }
if (-not (Test-Path $apk)) { throw "Debug APK not found at $apk. Run npm run build:android:local first." }

if (-not $OutDir) {
  $OutDir = Join-Path $env:TEMP 'unbound-emu-shots'
}
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$env:ANDROID_HOME = $sdk
$env:ANDROID_SDK_ROOT = $sdk
$env:ANDROID_AVD_HOME = $avdHome

$proc = Start-Process -FilePath $emu `
  -ArgumentList '-avd', $AvdName, '-no-window', '-no-audio', '-no-boot-anim', '-gpu', 'swiftshader_indirect', '-no-snapshot-save' `
  -PassThru -WindowStyle Hidden

Write-Output "Started Android Emulator ($AvdName) PID=$($proc.Id)..."

try {
  & $adb wait-for-device
  $booted = $false
  for ($i = 0; $i -lt 90; $i++) {
    $val = ("" + (& $adb shell getprop sys.boot_completed 2>$null)).Trim()
    if ($val -eq '1') { $booted = $true; break }
    Start-Sleep -Seconds 2
  }
  if (-not $booted) { throw 'Android Emulator boot timed out.' }
  Start-Sleep -Seconds 3

  Write-Output '--- System WebView Version ---'
  & $adb shell dumpsys package com.google.android.webview | Select-String 'versionName' | Select-Object -First 2

  Write-Output '--- Installing Debug APK ---'
  & $adb install -r $apk
  if ($LASTEXITCODE -ne 0) { throw 'adb install failed' }

  & $adb logcat -c
  & $adb shell am start -n app.unbound.story/.MainActivity | Out-Null
  Start-Sleep -Seconds 5

  & $adb shell screencap -p /sdcard/ub_home.png
  & $adb pull /sdcard/ub_home.png (Join-Path $OutDir '01-home.png') | Out-Null

  Write-Output '--- Fatal / JS Error Logcat Check ---'
  $errs = & $adb logcat -d | Select-String -Pattern 'Uncaught|ReferenceError|TypeError|AndroidRuntime.*FATAL' | Select-Object -Last 15
  if ($errs) {
    $errs | ForEach-Object { Write-Output $_ }
  } else {
    Write-Output 'No fatal/JS errors detected in logcat.'
  }

  Write-Output "Saved emulator screenshot to $OutDir\01-home.png"
} finally {
  if (-not $KeepRunning) {
    & $adb emu kill 2>$null | Out-Null
    Start-Sleep -Seconds 2
    Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
  }
}
