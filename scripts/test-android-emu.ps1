param(
  [string]$AvdName = 'unbound_api31',
  [string]$ShotsDir = '',
  [int]$CdpPort = 9222,
  [switch]$ReuseRunning,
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
$runner = Join-Path $repoRoot 'tests\android-emu\run-android-emu-e2e.mjs'

if (-not (Test-Path $emu)) { throw "Android Emulator not found at $emu" }
if (-not (Test-Path $adb)) { throw "adb not found at $adb" }
if (-not (Test-Path $apk)) { throw "Debug APK not found at $apk. Run npm run build:android:local first." }
if (-not (Test-Path $runner)) { throw "E2E runner not found at $runner" }

if (-not $ShotsDir) {
  $ShotsDir = Join-Path $env:TEMP 'unbound-android12-e2e-shots'
}
New-Item -ItemType Directory -Force -Path $ShotsDir | Out-Null

$env:ANDROID_HOME = $sdk
$env:ANDROID_SDK_ROOT = $sdk
$env:ANDROID_AVD_HOME = $avdHome

$proc = $null
$startedHere = $false

$existingDevice = (& $adb devices 2>$null | Select-String 'emulator-\d+\s+device')
if (-not ($ReuseRunning -and $existingDevice)) {
  $proc = Start-Process -FilePath $emu `
    -ArgumentList '-avd', $AvdName, '-no-window', '-no-audio', '-no-boot-anim', '-gpu', 'swiftshader_indirect', '-no-snapshot-save' `
    -PassThru -WindowStyle Hidden
  $startedHere = $true
  Write-Output "Booting Android 12 Emulator ($AvdName) PID=$($proc.Id)..."
} else {
  Write-Output "Reusing running Android Emulator: $existingDevice"
}

$exitCode = 1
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

  Write-Output '--- Android 12 System WebView ---'
  & $adb shell dumpsys package com.google.android.webview | Select-String 'versionName' | Select-Object -First 2

  Write-Output '--- Installing Latest Debug APK (Fresh State) ---'
  & $adb install -r $apk | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'adb install failed' }
  & $adb shell pm clear app.unbound.story | Out-Null
  & $adb logcat -c

  Write-Output '--- Launching app.unbound.story ---'
  & $adb shell am start -n app.unbound.story/.MainActivity | Out-Null

  $appPid = ''
  $socketReady = $false
  for ($i = 0; $i -lt 60; $i++) {
    $pidRaw = ("" + (& $adb shell pidof app.unbound.story 2>$null)).Trim()
    if ($pidRaw) {
      # Take first PID if multiple exist
      $appPid = ($pidRaw -split '\s+')[0]
      $unixSock = "" + (& $adb shell "cat /proc/net/unix 2>/dev/null | grep webview_devtools_remote_$appPid" 2>$null)
      if ($unixSock -match "webview_devtools_remote_$appPid") {
        $socketReady = $true
        break
      }
    }
    Start-Sleep -Milliseconds 500
  }
  if (-not $appPid) { throw 'app.unbound.story did not start.' }
  if (-not $socketReady) { throw "WebView DevTools socket webview_devtools_remote_$appPid did not appear in time." }
  Start-Sleep -Seconds 2

  & $adb forward "tcp:$CdpPort" "localabstract:webview_devtools_remote_$appPid" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Failed to forward CDP port $CdpPort for PID $appPid" }

  Write-Output '--- Running Android 12 True-Native E2E Suite ---'
  node $runner --adb $adb --shots $ShotsDir --cdp-port $CdpPort
  $nodeExit = $LASTEXITCODE

  Write-Output '--- Checking Android Logcat for Fatal / UnboundBridge Crashes ---'
  $fatalLines = & $adb logcat -d | Select-String -Pattern 'AndroidRuntime.*FATAL|UnboundBridge.*Exception|Object\.groupBy|Uncaught ReferenceError|Uncaught SyntaxError'
  if ($fatalLines) {
    Write-Error "Fatal logcat entries detected:`n$($fatalLines -join "`n")"
    $exitCode = 1
  } elseif ($nodeExit -ne 0) {
    $exitCode = $nodeExit
  } else {
    Write-Output 'Logcat clean: zero fatal crashes or JS syntax/reference errors.'
    $exitCode = 0
  }
} finally {
  & $adb forward --remove-all 2>$null | Out-Null
  if ($startedHere -and -not $KeepRunning) {
    & $adb emu kill 2>$null | Out-Null
    Start-Sleep -Seconds 2
    if ($proc) {
      Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    }
  }
}

exit $exitCode
