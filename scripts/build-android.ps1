$ErrorActionPreference = 'Stop'

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$jdkCandidates = @(
  $env:JAVA_HOME,
  'D:\DevTools\jdk-21',
  'C:\Program Files\Eclipse Adoptium\jdk-21*'
)
$sdkCandidates = @(
  $env:ANDROID_HOME,
  $env:ANDROID_SDK_ROOT,
  'D:\DevTools\android-sdk',
  "$env:LOCALAPPDATA\Android\Sdk"
)

$jdk = $null
foreach ($c in $jdkCandidates) {
  if (-not $c) { continue }
  $resolved = Get-Item $c -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($resolved -and (Test-Path (Join-Path $resolved.FullName 'bin\java.exe'))) {
    $jdk = $resolved.FullName
    break
  }
}

$sdk = $null
foreach ($c in $sdkCandidates) {
  if (-not $c) { continue }
  if (Test-Path $c) {
    $sdk = (Resolve-Path $c).Path
    break
  }
}

if (-not $jdk) { throw 'JDK 21 not found. Set JAVA_HOME or install portable JDK 21 to D:\DevTools\jdk-21.' }
if (-not $sdk) { throw 'Android SDK not found. Set ANDROID_HOME or install SDK to D:\DevTools\android-sdk.' }

$env:JAVA_HOME = $jdk
$env:ANDROID_HOME = $sdk
$env:ANDROID_SDK_ROOT = $sdk
$env:PATH = "$jdk\bin;$sdk\platform-tools;$env:PATH"

Push-Location $repoRoot
try {
  npm run cap:sync:android
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  Set-Location (Join-Path $repoRoot 'android')
  .\gradlew.bat assembleDebug assembleRelease --no-daemon
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  $debugApk = Join-Path $repoRoot 'android\app\build\outputs\apk\debug\app-debug.apk'
  $releaseApk = Join-Path $repoRoot 'android\app\build\outputs\apk\release\app-release-unsigned.apk'
  Write-Output '--- Built Android APKs ---'
  Get-Item $debugApk, $releaseApk | Select-Object FullName, Length | Format-Table -AutoSize
  Get-FileHash $debugApk, $releaseApk -Algorithm SHA256 | Format-Table -AutoSize
} finally {
  Pop-Location
}
