param([string]$SdkRoot = $env:KINOWATCH_SDK_ROOT, [string]$Profile = $env:KINOWATCH_CERT_PROFILE, [switch]$SkipBuild)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'tizen-sdk-parsers.ps1')

if (-not $Profile) { throw 'Pass -Profile with your Samsung TV certificate profile name, or set KINOWATCH_CERT_PROFILE.' }
$kwProject = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $SdkRoot) {
    $kwCandidates = @('C:\tizen-studio', (Join-Path $env:USERPROFILE 'tizen-studio'))
    $SdkRoot = $kwCandidates | Where-Object { Test-Path -LiteralPath (Join-Path $_ 'tools\ide\bin\tizen.bat') } | Select-Object -First 1
}
if (-not $SdkRoot -or -not (Test-Path -LiteralPath (Join-Path $SdkRoot 'tools\ide\bin\tizen.bat'))) { throw 'Tizen SDK not found. Pass -SdkRoot or set KINOWATCH_SDK_ROOT.' }
$kwTizen = Join-Path $SdkRoot 'tools\ide\bin\tizen.bat'
$kwOutput = Join-Path $kwProject 'artifacts'

Push-Location $kwProject
$kwTempPkg = [IO.Path]::Combine([IO.Path]::GetTempPath(), 'kw-pkg-' + [Guid]::NewGuid().ToString('N'))
$kwTempTarget = $null
try {
    if (-not $SkipBuild) {
        & npm.cmd run build
        if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }
    }
    if (-not (Test-Path -LiteralPath 'dist\config.xml')) { throw 'Run npm run build first.' }
    if (-not (Test-Path -LiteralPath 'dist\licenses')) { throw 'Dependency licenses missing. Use a complete build archive or run npm run build.' }

    $expectedMeta = Read-WidgetConfigMetadata -XmlText (Get-Content -LiteralPath 'dist\config.xml' -Raw)
    if (-not $expectedMeta.AppId -or -not $expectedMeta.Package -or -not $expectedMeta.Version) {
        throw 'dist\config.xml is missing required id, package, or version attributes.'
    }

    New-Item -ItemType Directory -Path $kwOutput -Force | Out-Null
    New-Item -ItemType Directory -Path $kwTempPkg -Force | Out-Null

    # SDK diagnostics can contain certificate details: keep them out of console/repository.
    # Package into an isolated per-run temp directory so concurrent/stale widgets can never be selected (#76).
    $kwResult = & $kwTizen package -t wgt -s $Profile -o $kwTempPkg -- (Join-Path $kwProject 'dist') 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0 -or $kwResult -match '(?im)(?:^|[:\s])(?:Error(?:\s+code)?\s*:|FAIL\b)|\bfailed\b') {
        throw 'Samsung packaging failed. Check the Samsung TV certificate profile in Certificate Manager.'
    }

    # Verify exact single non-hidden .wgt with -Force and exact case-sensitive (-cne) config.xml metadata (#76).
    $verified = Resolve-VerifiedWgtArtifact -TempDir $kwTempPkg -ExpectedMeta $expectedMeta
    $kwWidget = $verified.File
    $actualMeta = $verified.Metadata

    $kwTarget = Join-Path $kwOutput 'KinoWatch.wgt'
    $kwTempTarget = Join-Path $kwOutput ('KinoWatch.wgt.tmp-' + [Guid]::NewGuid().ToString('N'))
    Copy-Item -LiteralPath $kwWidget.FullName -Destination $kwTempTarget -Force
    Move-Item -LiteralPath $kwTempTarget -Destination $kwTarget -Force
    $kwTempTarget = $null
    Write-Output "Signed widget: $kwTarget (id=$($actualMeta.AppId), version=$($actualMeta.Version))"
} finally {
    if ($kwTempTarget -and (Test-Path -LiteralPath $kwTempTarget)) {
        Remove-Item -LiteralPath $kwTempTarget -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $kwTempPkg) {
        Remove-Item -LiteralPath $kwTempPkg -Recurse -Force -ErrorAction SilentlyContinue
    }
    Pop-Location
}
