param(
    [string]$CommitSha = $env:KINOWATCH_BUILD_SHA,
    [switch]$SkipBuild
)
$ErrorActionPreference = 'Stop'
$kwProject = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$kwDiagnostics = [Environment]::GetEnvironmentVariable('KINOWATCH_DIAGNOSTICS_URL', 'Process')

$kwForbiddenEntryRe = '(?i)(?:^|/)(\.[^/]+|profiles\.xml|author-signature\.xml|signature[^/]*\.xml|\.manifest\.tmp|\.env(?:\.[^/]+)?|\.kpuppy-tokens\.json)$|\.(p12|pfx|pem|key|wgt|crt|jks|keystore)$'
$kwDiagLeakRe = '(?i)https?://[^\s''"`]+:8767/event\b|__TV_DIAGNOSTICS_URL__'

function Get-FileSha256Hex {
    param([Parameter(Mandatory = $true)][string]$Path)
    $stream = [IO.File]::OpenRead($Path)
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant()
    } finally {
        $stream.Dispose()
        $sha.Dispose()
    }
}

function Copy-AllowlistedFile {
    param(
        [Parameter(Mandatory = $true)][string]$SourceRoot,
        [Parameter(Mandatory = $true)][string]$StageRoot,
        [Parameter(Mandatory = $true)][string]$RelativePath
    )
    $src = Join-Path $SourceRoot $RelativePath
    if (-not (Test-Path -LiteralPath $src -PathType Leaf)) {
        throw "Required release file missing: $RelativePath"
    }
    $dst = Join-Path $StageRoot $RelativePath
    $dstDir = Split-Path -Parent $dst
    if (-not (Test-Path -LiteralPath $dstDir)) {
        New-Item -ItemType Directory -Path $dstDir -Force | Out-Null
    }
    Copy-Item -LiteralPath $src -Destination $dst -Force
}

Push-Location $kwProject
try {
    # Public archives always contain the normal build, even after a diagnostic session.
    [Environment]::SetEnvironmentVariable('KINOWATCH_DIAGNOSTICS_URL', $null, 'Process')
    if (-not $SkipBuild) {
        & npm.cmd run build
        if ($LASTEXITCODE -ne 0) { throw 'Release build failed.' }
    }
    & npm.cmd run verify:bundle
    if ($LASTEXITCODE -ne 0) { throw 'Production bundle verification failed.' }

    $kwPackage = Get-Content -LiteralPath 'package.json' -Raw | ConvertFrom-Json
    if ($kwPackage.version -notmatch '^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$') { throw 'Invalid release version.' }

    [xml]$kwSrcConfig = Get-Content -LiteralPath 'tizen-meta\config.xml' -Raw
    if ($kwSrcConfig.widget.version -ne $kwPackage.version) { throw 'tizen-meta/config.xml and package.json versions differ.' }

    [xml]$kwDistConfig = Get-Content -LiteralPath 'dist\config.xml' -Raw
    if ($kwDistConfig.widget.version -ne $kwPackage.version) { throw 'dist/config.xml and package.json versions differ.' }

    $kwShaSuffix = ''
    if (-not [string]::IsNullOrWhiteSpace($CommitSha)) {
        $trimmedSha = $CommitSha.Trim().ToLowerInvariant()
        if ($trimmedSha -notmatch '^[0-9a-f]{7,40}$') {
            throw 'CommitSha must be a 7-40 character hexadecimal git SHA.'
        }
        $kwShaSuffix = '-' + $trimmedSha.Substring(0, 7)
    }

    $kwOutput = Join-Path $kwProject 'artifacts'
    New-Item -ItemType Directory -Path $kwOutput -Force | Out-Null
    $kwStage = Join-Path $kwOutput ('release-stage-' + [Guid]::NewGuid().ToString('N'))
    $kwVerifyDir = Join-Path $kwOutput ('release-verify-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $kwStage | Out-Null

    try {
        # Strict allowlist staging (#75): NEVER copy .cursor, hidden dotfiles, .env, or stray files.
        $allowlistedRootFiles = @(
            'README.md',
            'LICENSE',
            'THIRD_PARTY_NOTICES.md',
            'CONTRIBUTING.md',
            'AGENTS.md',
            'scripts\package-tizen.ps1',
            'scripts\install-tizen.ps1',
            'scripts\tizen-sdk-parsers.ps1',
            'dist\config.xml',
            'dist\index.html',
            'dist\icon.png',
            'dist\LICENSE',
            'dist\THIRD_PARTY_NOTICES.md',
            'dist\licenses\preact.txt',
            'dist\licenses\hls.js.txt',
            'dist\licenses\APACHE-2.0.txt'
        )
        foreach ($rel in $allowlistedRootFiles) {
            Copy-AllowlistedFile -SourceRoot $kwProject -StageRoot $kwStage -RelativePath $rel
        }

        # Allowlisted built assets inside dist/assets (non-hidden, allowed media/bundle extensions only).
        $assetDir = Join-Path $kwProject 'dist\assets'
        $assetFiles = @(Get-ChildItem -LiteralPath $assetDir -File | Where-Object {
            $_.Name -notmatch '^\.' -and $_.Extension -match '^\.(js|css|svg|png|jpg|jpeg|webp|woff|woff2)$'
        })
        if ($assetFiles.Count -eq 0) { throw 'No built assets found in dist\assets.' }
        foreach ($asset in $assetFiles) {
            Copy-AllowlistedFile -SourceRoot $kwProject -StageRoot $kwStage -RelativePath ('dist\assets\' + $asset.Name)
        }

        # Allowlisted markdown documentation in docs/.
        $docFiles = @(Get-ChildItem -LiteralPath (Join-Path $kwProject 'docs') -File -Filter '*.md' | Where-Object { $_.Name -notmatch '^\.' })
        foreach ($doc in $docFiles) {
            Copy-AllowlistedFile -SourceRoot $kwProject -StageRoot $kwStage -RelativePath ('docs\' + $doc.Name)
        }

        # Allowlisted text license files in licenses/.
        $licenseFiles = @(Get-ChildItem -LiteralPath (Join-Path $kwProject 'licenses') -File -Filter '*.txt' | Where-Object { $_.Name -notmatch '^\.' })
        foreach ($lic in $licenseFiles) {
            Copy-AllowlistedFile -SourceRoot $kwProject -StageRoot $kwStage -RelativePath ('licenses\' + $lic.Name)
        }

        # Full stage scan with -Force to catch any hidden/system files, secrets, signatures, or diagnostic URLs (#75).
        $allStaged = @(Get-ChildItem -LiteralPath $kwStage -Recurse -Force -File)
        foreach ($file in $allStaged) {
            $relPosix = $file.FullName.Substring($kwStage.Length + 1).Replace('\', '/')
            if ($relPosix -match $kwForbiddenEntryRe) {
                throw "Forbidden file detected in release stage: $relPosix"
            }
            if ($relPosix -match '^dist/(?:assets/.*\.(?:js|css)|index\.html|config\.xml)$') {
                $content = Get-Content -LiteralPath $file.FullName -Raw
                if ($content -match $kwDiagLeakRe) {
                    throw "Diagnostic endpoint leaked into staged build file: $relPosix"
                }
            }
        }

        $kwArchiveName = 'KinoWatch-' + $kwPackage.version + $kwShaSuffix + '-build.zip'
        $kwArchive = Join-Path $kwOutput $kwArchiveName
        if (Test-Path -LiteralPath $kwArchive) { Remove-Item -LiteralPath $kwArchive -Force }

        Add-Type -AssemblyName System.IO.Compression
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $kwZip = [IO.Compression.ZipFile]::Open($kwArchive, [IO.Compression.ZipArchiveMode]::Create)
        try {
            foreach ($kwFile in $allStaged) {
                $kwEntryName = $kwFile.FullName.Substring($kwStage.Length + 1).Replace('\', '/')
                [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($kwZip, $kwFile.FullName, $kwEntryName, [IO.Compression.CompressionLevel]::Optimal)
            }
        } finally {
            $kwZip.Dispose()
        }

        # Post-ZIP verification: inspect entries, reject forbidden/dot/traversal paths, unpack, verify config.xml & SHA256 (#75).
        $requiredEntries = @(
            'dist/config.xml',
            'dist/index.html',
            'dist/icon.png',
            'dist/LICENSE',
            'dist/THIRD_PARTY_NOTICES.md',
            'dist/licenses/preact.txt',
            'dist/licenses/hls.js.txt',
            'dist/licenses/APACHE-2.0.txt',
            'scripts/package-tizen.ps1',
            'scripts/install-tizen.ps1',
            'scripts/tizen-sdk-parsers.ps1',
            'docs/INSTALL.md',
            'README.md'
        )
        $entrySet = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::Ordinal)
        $kwReadZip = [IO.Compression.ZipFile]::OpenRead($kwArchive)
        try {
            foreach ($entry in $kwReadZip.Entries) {
                $name = $entry.FullName.Replace('\', '/')
                if ($name.Contains('..') -or $name.StartsWith('/')) {
                    throw "Invalid path in release ZIP: $name"
                }
                if ($name -match $kwForbiddenEntryRe) {
                    throw "Forbidden entry in release ZIP: $name"
                }
                [void]$entrySet.Add($name)
            }
        } finally {
            $kwReadZip.Dispose()
        }

        foreach ($req in $requiredEntries) {
            if (-not $entrySet.Contains($req)) {
                throw "Required entry missing from release ZIP: $req"
            }
        }

        [IO.Compression.ZipFile]::ExtractToDirectory($kwArchive, $kwVerifyDir)
        [xml]$unpackedCfg = Get-Content -LiteralPath (Join-Path $kwVerifyDir 'dist\config.xml') -Raw
        if ($unpackedCfg.widget.version -ne $kwPackage.version) {
            throw 'Unpacked ZIP dist/config.xml version mismatch.'
        }

        $kwHash = Get-FileSha256Hex -Path $kwArchive
        $kwShaPath = $kwArchive + '.sha256'
        ($kwHash + '  ' + $kwArchiveName) | Set-Content -LiteralPath $kwShaPath -Encoding ascii

        # Read back .sha256 and recompute hash to confirm integrity (#72/#75).
        $shaLine = (Get-Content -LiteralPath $kwShaPath -Raw).Trim()
        $recomputed = Get-FileSha256Hex -Path $kwArchive
        if ($shaLine -ne ($recomputed + '  ' + $kwArchiveName)) {
            throw 'SHA256 checksum verification failed after writing .sha256 file.'
        }

        Write-Output ('Public build archive verified: ' + $kwArchive)
        Write-Output ('SHA256: ' + $recomputed)
    } finally {
        $kwAllowedRoot = [IO.Path]::GetFullPath($kwOutput).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
        foreach ($dir in @($kwStage, $kwVerifyDir)) {
            if (Test-Path -LiteralPath $dir) {
                $resolved = [IO.Path]::GetFullPath($dir)
                if (-not $resolved.StartsWith($kwAllowedRoot, [StringComparison]::OrdinalIgnoreCase)) {
                    throw 'Release temp directory is outside artifacts; refusing cleanup.'
                }
                Remove-Item -LiteralPath $resolved -Recurse -Force
            }
        }
    }
} finally {
    [Environment]::SetEnvironmentVariable('KINOWATCH_DIAGNOSTICS_URL', $kwDiagnostics, 'Process')
    Pop-Location
}
