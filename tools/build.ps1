$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$pythonCandidates = @("python", "python3")
$python = $null
foreach ($candidate in $pythonCandidates) {
    if (Test-Path -LiteralPath $candidate) { $python = $candidate; break }
    $cmd = Get-Command $candidate -ErrorAction SilentlyContinue
    if ($cmd) { $python = $cmd.Source; break }
}
if (-not $python) { throw "Python not found; install Python 3.9+ and run tools/build_release.py" }
& $python (Join-Path $PSScriptRoot "build_release.py") @args
exit $LASTEXITCODE
