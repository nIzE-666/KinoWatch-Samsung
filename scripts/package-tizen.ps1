param([string]$SdkRoot = $env:KINOWATCH_SDK_ROOT, [string]$Profile = $env:KINOWATCH_CERT_PROFILE, [switch]$SkipBuild)
$ErrorActionPreference = 'Stop'
if (-not $Profile) { throw 'Pass -Profile with your Samsung TV certificate profile name, or set KINOWATCH_CERT_PROFILE.' }
$kwProject = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $SdkRoot) {
    $kwCandidates = @('C:\tizen-studio', (Join-Path $env:USERPROFILE 'tizen-studio'))
    $SdkRoot = $kwCandidates | Where-Object { Test-Path -LiteralPath (Join-Path $_ 'tools\ide\bin\tizen.bat') } | Select-Object -First 1
}
if (-not $SdkRoot -or -not (Test-Path -LiteralPath (Join-Path $SdkRoot 'tools\ide\bin\tizen.bat'))) { throw 'Tizen SDK not found. Pass -SdkRoot or set KINOWATCH_SDK_ROOT.' }
$kwTizen = Join-Path $SdkRoot 'tools\ide\bin\tizen.bat'
$kwOutput = Join-Path $kwProject 'artifacts'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Read-WidgetConfigMetadata {
    param([Parameter(Mandatory = $true)][string]$XmlText)
    [xml]$doc = $XmlText
    $ns = New-Object System.Xml.XmlNamespaceManager($doc.NameTable)
    $ns.AddNamespace('w', 'http://www.w3.org/ns/widgets')
    $ns.AddNamespace('tizen', 'http://tizen.org/ns/widgets')
    $widgetNode = $doc.SelectSingleNode('/w:widget', $ns)
    if (-not $widgetNode) { $widgetNode = $doc.widget }
    $appNode = $doc.SelectSingleNode('//tizen:application', $ns)
    if (-not $widgetNode -or -not $appNode) {
        throw 'Invalid config.xml: missing <widget> or <tizen:application>.'
    }
    return [pscustomobject]@{
        Version = [string]$widgetNode.GetAttribute('version')
        AppId = [string]$appNode.GetAttribute('id')
        Package = [string]$appNode.GetAttribute('package')
        RequiredVersion = [string]$appNode.GetAttribute('required_version')
    }
}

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
    if ($LASTEXITCODE -ne 0 -or $kwResult -match '(?im)^\s*(Error:|Error code:|FAIL\b|failed)') {
        throw 'Samsung packaging failed. Check the Samsung TV certificate profile in Certificate Manager.'
    }

    $kwWidgets = @(Get-ChildItem -LiteralPath $kwTempPkg -Filter '*.wgt' -File)
    if ($kwWidgets.Count -ne 1) {
        throw ("Samsung packaging expected exactly 1 .wgt in isolated temp dir, found " + $kwWidgets.Count + '.')
    }
    $kwWidget = $kwWidgets[0]

    # Inspect internal config.xml inside the signed .wgt before replacing artifacts\KinoWatch.wgt (#76).
    $kwZip = [IO.Compression.ZipFile]::OpenRead($kwWidget.FullName)
    try {
        $cfgEntry = $kwZip.GetEntry('config.xml')
        if (-not $cfgEntry) { throw 'Produced .wgt does not contain config.xml.' }
        $reader = New-Object System.IO.StreamReader($cfgEntry.Open())
        try {
            $wgtXml = $reader.ReadToEnd()
        } finally {
            $reader.Dispose()
        }
    } finally {
        $kwZip.Dispose()
    }

    $actualMeta = Read-WidgetConfigMetadata -XmlText $wgtXml
    if ($actualMeta.AppId -ne $expectedMeta.AppId -or
        $actualMeta.Package -ne $expectedMeta.Package -or
        $actualMeta.Version -ne $expectedMeta.Version -or
        $actualMeta.RequiredVersion -ne $expectedMeta.RequiredVersion) {
        throw 'Produced .wgt config.xml metadata does not match dist\config.xml; refusing to update artifacts\KinoWatch.wgt.'
    }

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
