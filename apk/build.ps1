<#
.SYNOPSIS
  Builds NetLatticeClashWebUI.apk without Gradle.

.DESCRIPTION
  Pipeline: aapt2 compile -> aapt2 link -> javac (Java 8 bytecode, android.jar
  bootclasspath) -> host-JVM tests -> d8 -> add classes.dex -> zipalign ->
  apksigner sign -> verify (+ aapt2 dump badging).

  Nothing large is written into apk/: Android SDK archives and build
  intermediates live in the system temp directory and can be deleted at any
  time. Only the signed APK at apk/NetLatticeClashWebUI.apk is a build
  deliverable. This script never builds a module ZIP.

  Requirements:
    * Windows PowerShell 5.1+ (or PowerShell 7)
    * JDK 17 or 21 (javac, java, keytool)
    * Android SDK platform android-35 (android.jar) and build-tools 35.0.1
      (aapt2, d8, apksigner, zipalign). If they are missing, the script calls
      apk/tools/fetch_sdk.py, which needs Python 3 (standard library only).
      The archives are SHA-256 verified before extraction.

.PARAMETER Jdk
  Explicit JDK home. Defaults to JAVA_HOME, then common install locations,
  then javac on PATH.

.PARAMETER ToolsDir
  Where android.jar / build-tools live. Default:
  %TEMP%\netlattice-android-tools. Kept outside apk/.

.PARAMETER BuildDir
  Intermediate directory. Default: %TEMP%\netlattice-apk-build.

.PARAMETER Proxy
  Optional HTTP(S) proxy URL for the SDK download, e.g.
  http://127.0.0.1:7897. fetch_sdk.py also auto-detects HTTPS_PROXY and a local
  proxy on 127.0.0.1:7897.

.PARAMETER SkipIcons
  Do not regenerate res/mipmap-* and res/drawable-nodpi/* from the artwork.

.PARAMETER SkipDownload
  Fail instead of downloading Android SDK tools when they are missing.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\apk\build.ps1

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\apk\build.ps1 -Proxy http://127.0.0.1:7897
#>
[CmdletBinding()]
param(
    [string]$Jdk = '',
    [string]$ToolsDir = '',
    [string]$BuildDir = '',
    [string]$Proxy = '',
    [switch]$SkipIcons,
    [switch]$SkipDownload
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# Signing identity: the keystore and password are local secrets and are not
# committed. The password comes from NETLATTICE_KEYSTORE_PASS, or from the
# git-ignored apk/keystore/password.txt on the maintainer's machine. Every
# build (and every module update) must keep using the same signature.
$KeystoreAlias = 'netlattice'

$apkDir = $PSScriptRoot
$projectRoot = Split-Path -Parent $apkDir
$KeystorePass = $env:NETLATTICE_KEYSTORE_PASS
if (-not $KeystorePass) {
    $passwordFile = Join-Path $apkDir 'keystore\password.txt'
    if (Test-Path -LiteralPath $passwordFile) {
        $KeystorePass = (Get-Content -LiteralPath $passwordFile -Raw).Trim()
    }
}
if (-not $KeystorePass) {
    throw '缺少签名口令：请设置环境变量 NETLATTICE_KEYSTORE_PASS，或创建被 .gitignore 忽略的 apk/keystore/password.txt。'
}
$resDir = Join-Path $apkDir 'res'
$manifest = Join-Path $apkDir 'AndroidManifest.xml'
$keystore = Join-Path $apkDir 'keystore\netlattice-shortcut.p12'
$outputApk = Join-Path $apkDir 'NetLatticeClashWebUI.apk'
if (-not $ToolsDir) { $ToolsDir = Join-Path $env:TEMP 'netlattice-android-tools' }
if (-not $BuildDir) { $BuildDir = Join-Path $env:TEMP 'netlattice-apk-build' }

function Step {
    param([string]$Message)
    Write-Host ''
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Invoke-Tool {
    param(
        [Parameter(Mandatory = $true)][string]$Exe,
        [Parameter(Mandatory = $true)][string[]]$Arguments,
        [Parameter(Mandatory = $true)][string]$Label
    )
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $code = 0
    try {
        & $Exe @Arguments 2>&1 | ForEach-Object { Write-Host ('    ' + $_.ToString()) }
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
    }
    if ($null -eq $code) { $code = 0 }
    if ($code -ne 0) {
        throw "$Label 失败（退出码 $code）"
    }
}

function Find-Jdk {
    param([string]$Preferred)
    if ($Preferred) {
        if (Test-Path -LiteralPath (Join-Path $Preferred 'bin\javac.exe')) {
            return (Resolve-Path -LiteralPath $Preferred).Path
        }
        throw "指定的 JDK 无效（缺少 bin\javac.exe）：$Preferred"
    }
    $candidates = New-Object 'System.Collections.Generic.List[string]'
    if ($env:JAVA_HOME) { $candidates.Add($env:JAVA_HOME) }
    $globs = @(
        'C:\Program Files\Java\jdk-17*',
        'C:\Program Files\Java\jdk-21*',
        'C:\Program Files\Java\jdk-*',
        'C:\Program Files\Eclipse Adoptium\jdk-*',
        'C:\Program Files\Microsoft\jdk-*',
        'C:\Program Files\Android\Android Studio\jbr',
        'C:\Program Files\Android\Android Studio\jre'
    )
    foreach ($glob in $globs) {
        Get-ChildItem -Path $glob -Directory -ErrorAction SilentlyContinue |
            ForEach-Object { $candidates.Add($_.FullName) }
    }
    $javacCommand = Get-Command javac.exe -ErrorAction SilentlyContinue
    if ($javacCommand) {
        $candidates.Add((Split-Path -Parent (Split-Path -Parent $javacCommand.Source)))
    }
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path -LiteralPath (Join-Path $candidate 'bin\javac.exe')) -and
            (Test-Path -LiteralPath (Join-Path $candidate 'bin\java.exe'))) {
            return (Resolve-Path -LiteralPath $candidate).Path
        }
    }
    throw '未找到 JDK（需要 JDK 17 或 21，含 bin\javac.exe）。可用 -Jdk 指定，或设置 JAVA_HOME。'
}

function Resolve-AndroidTools {
    param([string]$Root)
    if (-not (Test-Path -LiteralPath $Root)) { return $null }
    $d8 = Get-ChildItem -LiteralPath $Root -Recurse -Filter 'd8.jar' -File -ErrorAction SilentlyContinue |
        Where-Object { Test-Path -LiteralPath (Join-Path $_.Directory.FullName 'apksigner.jar') } |
        Select-Object -First 1
    if (-not $d8) { return $null }
    $libDir = $d8.Directory.FullName
    $buildTools = Split-Path -Parent $libDir
    $aapt2 = Join-Path $buildTools 'aapt2.exe'
    $zipalign = Join-Path $buildTools 'zipalign.exe'
    if (-not (Test-Path -LiteralPath $aapt2) -or -not (Test-Path -LiteralPath $zipalign)) { return $null }
    $jars = @(Get-ChildItem -LiteralPath $Root -Recurse -Filter 'android.jar' -File -ErrorAction SilentlyContinue)
    if ($jars.Count -eq 0) { return $null }
    $androidJar = ($jars | Where-Object { $_.FullName -like '*android-35*' } | Select-Object -First 1)
    if (-not $androidJar) { $androidJar = $jars | Select-Object -First 1 }
    return [pscustomobject]@{
        BuildTools     = $buildTools
        AndroidJar     = $androidJar.FullName
        Aapt2          = $aapt2
        Zipalign       = $zipalign
        D8Jar          = (Join-Path $libDir 'd8.jar')
        ApkSignerJar   = (Join-Path $libDir 'apksigner.jar')
    }
}

# ---------------------------------------------------------------------------
# Toolchain
# ---------------------------------------------------------------------------
Step '0/7 定位工具链'
$jdkPath = Find-Jdk -Preferred $Jdk
$javaExe = Join-Path $jdkPath 'bin\java.exe'
$javacExe = Join-Path $jdkPath 'bin\javac.exe'
$keytoolExe = Join-Path $jdkPath 'bin\keytool.exe'
# Make sure the batch files that ship with any fallback tools use the same JDK.
$env:JAVA_HOME = $jdkPath
$env:Path = (Join-Path $jdkPath 'bin') + ';' + $env:Path

$tools = Resolve-AndroidTools -Root $ToolsDir
if (-not $tools) {
    if ($SkipDownload) {
        throw "在 $ToolsDir 未找到 Android 构建工具（android.jar / d8.jar / apksigner.jar / aapt2.exe），且指定了 -SkipDownload。"
    }
    Step "0b 未找到 Android 构建工具，下载 Android SDK 15 / build-tools 35.0.1 到 $ToolsDir"
    $python = Get-Command python.exe -ErrorAction SilentlyContinue
    $pythonPrefix = @()
    if (-not $python) {
        $python = Get-Command py.exe -ErrorAction SilentlyContinue
        if ($python) { $pythonPrefix = @('-3') }
    }
    if (-not $python) {
        throw '自动下载需要 Python 3（仅标准库）。请安装 Python，或手动准备 android.jar 与 build-tools 后用 -ToolsDir 指定。'
    }
    $fetchArgs = @($pythonPrefix) + @((Join-Path $apkDir 'tools\fetch_sdk.py'), '--dest', $ToolsDir)
    if ($Proxy) { $fetchArgs += @('--proxy', $Proxy) }
    Invoke-Tool -Exe $python.Source -Arguments $fetchArgs -Label '下载 Android SDK 工具'
    $tools = Resolve-AndroidTools -Root $ToolsDir
    if (-not $tools) { throw '下载完成，但仍未在工具目录中找到 android.jar / d8.jar / apksigner.jar / aapt2.exe。' }
}
Write-Host "    JDK        : $jdkPath"
Write-Host "    android.jar: $($tools.AndroidJar)"
Write-Host "    build-tools: $($tools.BuildTools)"
Write-Host "    临时目录   : $BuildDir（不会进入 apk/ 交付目录）"

# ---------------------------------------------------------------------------
# Icons
# ---------------------------------------------------------------------------
if (-not $SkipIcons) {
Step '1/7 生成无边框应用图标（launcher <- shortcut-full-noborder.png）'
    & (Join-Path $apkDir 'tools\make_icons.ps1') -ProjectRoot $projectRoot -ResDir $resDir
    if (-not $?) { throw '图标生成失败' }
} else {
Step '1/7 跳过图标生成（-SkipIcons），使用 apk/res 中现有图标'
}

# ---------------------------------------------------------------------------
# Clean intermediates (only known entries inside BuildDir)
# ---------------------------------------------------------------------------
New-Item -ItemType Directory -Force -Path $BuildDir | Out-Null
foreach ($entry in @('work', 'gen', 'classes', 'dex', 'hosttest', 'res.zip', 'unsigned.apk', 'with-dex.apk', 'aligned.apk', 'signed.apk')) {
    $path = Join-Path $BuildDir $entry
    if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force }
}
$resZip = Join-Path $BuildDir 'res.zip'
$genDir = Join-Path $BuildDir 'gen'
$unsignedApk = Join-Path $BuildDir 'unsigned.apk'
$classesDir = Join-Path $BuildDir 'classes'
$dexDir = Join-Path $BuildDir 'dex'
$withDexApk = Join-Path $BuildDir 'with-dex.apk'
$alignedApk = Join-Path $BuildDir 'aligned.apk'
$signedApk = Join-Path $BuildDir 'signed.apk'
$workDir = Join-Path $BuildDir 'work'

# Windows aapt2.exe (2.19) cannot open input paths that contain non-ASCII
# characters, and this project lives in a folder with Chinese characters in its
# path. Copy every build input to an ASCII-only working directory first; the
# signed APK is published back to apk/ afterwards. The project files are only
# read, never modified.
Step '1b 复制构建输入到 ASCII 临时工作目录（规避 aapt2 对非 ASCII 路径的限制）'
New-Item -ItemType Directory -Force -Path $workDir | Out-Null
Copy-Item -LiteralPath $resDir -Destination (Join-Path $workDir 'res') -Recurse -Force
Copy-Item -LiteralPath $manifest -Destination (Join-Path $workDir 'AndroidManifest.xml') -Force
Copy-Item -LiteralPath (Join-Path $apkDir 'java') -Destination (Join-Path $workDir 'java') -Recurse -Force
if (Test-Path -LiteralPath $keystore) {
    # Copy-Item with -LiteralPath needs an existing target directory.
    Copy-Item -LiteralPath $keystore -Destination (Join-Path $workDir 'signing.p12') -Force
}
$workRes = Join-Path $workDir 'res'
$workManifest = Join-Path $workDir 'AndroidManifest.xml'
$workJava = Join-Path $workDir 'java'
$workKeystore = Join-Path $workDir 'signing.p12'

# ---------------------------------------------------------------------------
# aapt2 compile + link
# ---------------------------------------------------------------------------
Step '2/7 aapt2 compile 资源（--no-crunch：保持 PNG 字节）'
Invoke-Tool -Exe $tools.Aapt2 -Arguments @('compile', '--no-crunch', '--dir', $workRes, '-o', $resZip) -Label 'aapt2 compile'

Step '3/7 aapt2 link（生成未签名 APK 与 R.java）'
New-Item -ItemType Directory -Force -Path $genDir | Out-Null
Invoke-Tool -Exe $tools.Aapt2 -Arguments @(
    'link', '-o', $unsignedApk, '-I', $tools.AndroidJar,
    '--manifest', $workManifest, '--java', $genDir, $resZip
) -Label 'aapt2 link'

# ---------------------------------------------------------------------------
# javac
# ---------------------------------------------------------------------------
Step '4/7 javac 编译 Java 源码（Java 8 字节码，android.jar 作为 bootclasspath）'
New-Item -ItemType Directory -Force -Path $classesDir | Out-Null
$rJava = Join-Path $genDir 'com\netlattice\clash\shortcut\R.java'
if (-not (Test-Path -LiteralPath $rJava)) { throw "aapt2 未生成预期的 R.java：$rJava" }
$sources = @($rJava) + @(
    Get-ChildItem -LiteralPath $workJava -Recurse -Filter '*.java' -File |
        Sort-Object FullName | ForEach-Object { $_.FullName }
)
$javacArgs = @(
    '-encoding', 'UTF-8', '-source', '8', '-target', '8',
    '-bootclasspath', $tools.AndroidJar, '-Xlint:-options', '-nowarn',
    '-d', $classesDir
) + $sources
Invoke-Tool -Exe $javacExe -Arguments $javacArgs -Label 'javac'

# ---------------------------------------------------------------------------
# ---------------------------------------------------------------------------
# d8 -> classes.dex
# ---------------------------------------------------------------------------
Step '5/7 d8 生成 classes.dex（--release --min-api 25）'
New-Item -ItemType Directory -Force -Path $dexDir | Out-Null
$classFiles = @(Get-ChildItem -LiteralPath $classesDir -Recurse -Filter '*.class' -File | ForEach-Object { $_.FullName })
if ($classFiles.Count -eq 0) { throw 'javac 没有产出任何 class 文件' }
$d8Args = @(
    '-cp', $tools.D8Jar, 'com.android.tools.r8.D8',
    '--release', '--min-api', '25', '--lib', $tools.AndroidJar,
    '--output', $dexDir
) + $classFiles
Invoke-Tool -Exe $javaExe -Arguments $d8Args -Label 'd8'
if (-not (Test-Path -LiteralPath (Join-Path $dexDir 'classes.dex'))) { throw 'd8 未生成 classes.dex' }

# ---------------------------------------------------------------------------
# Add classes.dex + zipalign
# ---------------------------------------------------------------------------
Step '6/7 写入 classes.dex 并 zipalign 对齐'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
Copy-Item -LiteralPath $unsignedApk -Destination $withDexApk -Force
$archive = [System.IO.Compression.ZipFile]::Open($withDexApk, [System.IO.Compression.ZipArchiveMode]::Update)
try {
    $entry = $archive.CreateEntry('classes.dex', [System.IO.Compression.CompressionLevel]::Optimal)
    $input = [System.IO.File]::OpenRead((Join-Path $dexDir 'classes.dex'))
    $output = $entry.Open()
    try {
        $input.CopyTo($output)
    } finally {
        $output.Dispose()
        $input.Dispose()
    }
} finally {
    $archive.Dispose()
}
Invoke-Tool -Exe $tools.Zipalign -Arguments @('-p', '-f', '4', $withDexApk, $alignedApk) -Label 'zipalign'

# ---------------------------------------------------------------------------
# Sign + verify
# ---------------------------------------------------------------------------
Step '7/7 apksigner 签名并校验'
if (-not (Test-Path -LiteralPath $workKeystore)) {
    Write-Host "    keystore 不存在，使用 keytool 生成新的自签名密钥：$keystore"
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $workKeystore) | Out-Null
    Invoke-Tool -Exe $keytoolExe -Arguments @(
        '-genkeypair', '-keystore', $workKeystore, '-storetype', 'PKCS12',
        '-storepass', $KeystorePass, '-keypass', $KeystorePass,
        '-alias', $KeystoreAlias, '-keyalg', 'RSA', '-keysize', '2048',
        '-validity', '10000',
        '-dname', 'CN=NetLattice Clash, OU=NetLattice, O=NetLattice, C=CN'
    ) -Label 'keytool'
    # Persist the new key so subsequent builds keep the same signing identity.
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $keystore) | Out-Null
    Copy-Item -LiteralPath $workKeystore -Destination $keystore -Force
}
$signArgs = @(
    '-jar', $tools.ApkSignerJar, 'sign',
    '--ks', $workKeystore, '--ks-type', 'PKCS12',
    '--ks-key-alias', $KeystoreAlias,
    '--ks-pass', ('pass:' + $KeystorePass),
    '--key-pass', ('pass:' + $KeystorePass),
    '--v1-signing-enabled', 'true',
    '--v2-signing-enabled', 'true',
    '--v3-signing-enabled', 'true',
    '--out', $signedApk, $alignedApk
)
Invoke-Tool -Exe $javaExe -Arguments $signArgs -Label 'apksigner sign'

Write-Host ''
Write-Host '    --- apksigner verify --verbose --print-certs ---'
Invoke-Tool -Exe $javaExe -Arguments @('-jar', $tools.ApkSignerJar, 'verify', '--verbose', '--print-certs', $signedApk) -Label 'apksigner verify'

Write-Host ''
Write-Host '    --- zipalign -c -v 4 ---'
Invoke-Tool -Exe $tools.Zipalign -Arguments @('-c', '-v', '4', $signedApk) -Label 'zipalign check'

Write-Host ''
Write-Host '    --- aapt2 dump badging ---'
$previous = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
$badging = & $tools.Aapt2 'dump' 'badging' $signedApk 2>&1 | ForEach-Object { $_.ToString() }
$ErrorActionPreference = $previous
$badging | Where-Object {
    $_ -match '^package:|^sdkVersion:|^targetSdkVersion:|^application-label:|^application:|^application-icon-|^launchable-activity:|^native-code:|^uses-'
} | ForEach-Object { Write-Host ('    ' + $_) }
$badgeText = ($badging -join "`n")

# Structural checks that the aapt2/apksigner output does not cover.
$zip = [System.IO.Compression.ZipFile]::OpenRead($signedApk)
try {
    $names = @($zip.Entries | ForEach-Object { $_.FullName })
    $arsc = $zip.Entries | Where-Object { $_.FullName -eq 'resources.arsc' } | Select-Object -First 1
    $resourcesStored = $arsc -and ($arsc.CompressedLength -eq $arsc.Length)
} finally {
    $zip.Dispose()
}
if (-not ($names -contains 'classes.dex')) { throw 'APK 中缺少 classes.dex' }
if (-not $resourcesStored) { throw 'resources.arsc 不是 Stored（targetSdk 30+ 会拒绝安装）' }

# Publish only after every check passed.
Copy-Item -LiteralPath $signedApk -Destination $outputApk -Force
$finalSize = (Get-Item -LiteralPath $outputApk).Length
$finalHash = (Get-FileHash -LiteralPath $outputApk -Algorithm SHA256).Hash

$packageName = ''
$versionCode = ''
$versionName = ''
$minSdk = ''
$targetSdk = ''
$launchable = ''
if ($badgeText -match "package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'") {
    $packageName = $Matches[1]; $versionCode = $Matches[2]; $versionName = $Matches[3]
}
if ($badgeText -match "minSdkVersion:'([^']+)'") { $minSdk = $Matches[1] }
if ($badgeText -match "targetSdkVersion:'([^']+)'") { $targetSdk = $Matches[1] }
if ($badgeText -match "launchable-activity: name='([^']+)'") { $launchable = $Matches[1] }

Write-Host ''
Write-Host '================ 构建成功 ================' -ForegroundColor Green
Write-Host "APK          : $outputApk"
Write-Host "大小         : $finalSize bytes ($([math]::Round($finalSize / 1KB, 1)) KiB)"
Write-Host "SHA-256      : $finalHash"
Write-Host "包名         : $packageName"
Write-Host "versionCode  : $versionCode"
Write-Host "versionName  : $versionName"
Write-Host "minSdk/target: $minSdk / $targetSdk"
Write-Host "启动 Activity: $launchable"
Write-Host "Keystore     : $keystore (alias $KeystoreAlias, PKCS12)"
Write-Host '签名方案     : v1 + v2 + v3（见上方 apksigner verify 输出）'
Write-Host "临时构建目录 : $BuildDir（可删除）"
