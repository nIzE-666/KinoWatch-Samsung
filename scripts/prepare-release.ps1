param(
    [string]$CommitSha = $env:KINOWATCH_BUILD_SHA,
    [string]$ExpectedTag = $(if ($env:GITHUB_REF_TYPE -eq 'tag') { $env:GITHUB_REF_NAME } else { $env:KINOWATCH_EXPECTED_TAG }),
    [string]$ExpectedCommit = $env:KINOWATCH_EXPECTED_COMMIT,
    [switch]$SkipBuild
)
$ErrorActionPreference = 'Stop'
$kwProject = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$kwDiagnostics = [Environment]::GetEnvironmentVariable('KINOWATCH_DIAGNOSTICS_URL', 'Process')

$kwForbiddenEntryRe = '(?i)(?:^|/)(\.[^/]+|profiles\.xml|author-signature\.xml|signature[^/]*\.xml|\.manifest\.tmp|\.env(?:\.[^/]+)?|\.kpuppy-tokens\.json)$|\.(p12|pfx|pem|key|wgt|crt|jks|keystore)$'
$kwDiagLeakRe = '(?i)__KINOWATCH_DIAGNOSTICS_ENABLED__|X-Kinowatch-Diag-Token|X-Kinowatch-Diag-Build|__TV_DIAGNOSTICS_URL__|https?://(?:127\.0\.0\.1|localhost|\[::1\]|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?/event\b|https?://[^\s''"`]+/event\?[^\s''"`]*\btoken='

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
    $srcItem = Get-Item -LiteralPath $src -Force
    if (($srcItem.Attributes -band [IO.FileAttributes]::Hidden) -or ($srcItem.Attributes -band [IO.FileAttributes]::System)) {
        throw "Required release file has Hidden or System attribute: $RelativePath"
    }
    $dst = Join-Path $StageRoot $RelativePath
    $dstDir = Split-Path -Parent $dst
    if (-not (Test-Path -LiteralPath $dstDir)) {
        New-Item -ItemType Directory -Path $dstDir -Force | Out-Null
    }
    Copy-Item -LiteralPath $src -Destination $dst -Force
}

function Get-ReferencedDistAssets {
    param([Parameter(Mandatory = $true)][string]$HtmlPath)
    if (-not (Test-Path -LiteralPath $HtmlPath -PathType Leaf)) {
        throw 'dist/index.html is missing.'
    }
    $html = Get-Content -LiteralPath $HtmlPath -Raw
    if ($html -match '(?i)<script\b[^>]*/>') {
        throw 'Self-closing <script ... /> tag is invalid in dist/index.html.'
    }
    $assets = New-Object 'System.Collections.Generic.List[string]'

    $scriptMatches = [regex]::Matches($html, '<script\b[^>]*\bsrc\s*=\s*(?:"(\./assets/[^"]+)"|''(\./assets/[^'']+)''|(\./assets/[^\s>]+))', [Text.RegularExpressions.RegexOptions]::IgnoreCase)
    foreach ($m in $scriptMatches) {
        $raw = if ($m.Groups[1].Success) { $m.Groups[1].Value } elseif ($m.Groups[2].Success) { $m.Groups[2].Value } else { $m.Groups[3].Value }
        $name = $raw.Substring('./assets/'.Length)
        if ($name -notmatch '^index-[A-Za-z0-9_-]+\.js$') {
            throw "Unexpected script asset referenced in dist/index.html: $raw"
        }
        if (-not $assets.Contains($name)) { [void]$assets.Add($name) }
    }
    if ($assets.Count -ne 1) {
        throw ("Expected exactly 1 ./assets/index-*.js script reference in dist/index.html, found " + $assets.Count + '.')
    }

    $cssMatches = [regex]::Matches($html, '<link\b[^>]*\bhref\s*=\s*(?:"(\./assets/[^"]+\.css)"|''(\./assets/[^'']+\.css)''|(\./assets/[^\s>]+\.css))', [Text.RegularExpressions.RegexOptions]::IgnoreCase)
    foreach ($m in $cssMatches) {
        $raw = if ($m.Groups[1].Success) { $m.Groups[1].Value } elseif ($m.Groups[2].Success) { $m.Groups[2].Value } else { $m.Groups[3].Value }
        $name = $raw.Substring('./assets/'.Length)
        if ($name -notmatch '^[A-Za-z0-9._-]+\.css$') {
            throw "Unexpected stylesheet asset referenced in dist/index.html: $raw"
        }
        if (-not $assets.Contains($name)) { [void]$assets.Add($name) }
    }

    return @($assets)
}

Push-Location $kwProject
try {
    $kwPackage = Get-Content -LiteralPath 'package.json' -Raw | ConvertFrom-Json
    if ($kwPackage.version -notmatch '^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$') { throw 'Invalid release version.' }

    # Enforce tag/version binding when preparing a tagged release (#72).
    if (-not [string]::IsNullOrWhiteSpace($ExpectedTag)) {
        $trimmedTag = $ExpectedTag.Trim()
        $requiredTag = 'v' + $kwPackage.version
        if ($trimmedTag -cne $requiredTag) {
            throw "Release tag '$trimmedTag' does not match package.json version '$($kwPackage.version)' (expected '$requiredTag')."
        }
    }

    $kwShaSuffix = ''
    $trimmedSha = ''
    if (-not [string]::IsNullOrWhiteSpace($CommitSha)) {
        $trimmedSha = $CommitSha.Trim().ToLowerInvariant()
        if ($trimmedSha -notmatch '^[0-9a-f]{7,40}$') {
            throw 'CommitSha must be a 7-40 character hexadecimal git SHA.'
        }
        $kwShaSuffix = '-' + $trimmedSha.Substring(0, 7)
    }

    # Verify checkout commit matches target SHA when provided (#72).
    if (-not [string]::IsNullOrWhiteSpace($ExpectedCommit)) {
        $trimmedExpectedCommit = $ExpectedCommit.Trim().ToLowerInvariant()
        if ($trimmedExpectedCommit -notmatch '^[0-9a-f]{7,40}$') {
            throw 'ExpectedCommit must be a 7-40 character hexadecimal git SHA.'
        }
        $headSha = (& git rev-parse HEAD 2>&1 | Out-String).Trim().ToLowerInvariant()
        if ($LASTEXITCODE -ne 0 -or $headSha -notmatch '^[0-9a-f]{40}$') {
            throw 'Unable to resolve git HEAD commit while verifying ExpectedCommit.'
        }
        if (-not $headSha.StartsWith($trimmedExpectedCommit, [StringComparison]::Ordinal)) {
            throw "Git HEAD '$headSha' does not match ExpectedCommit '$trimmedExpectedCommit'."
        }
        if ($trimmedSha -and -not $headSha.StartsWith($trimmedSha, [StringComparison]::Ordinal)) {
            throw "CommitSha '$trimmedSha' does not match Git HEAD '$headSha'."
        }
    }

    # Public archives always contain the normal build, even after a diagnostic session.
    [Environment]::SetEnvironmentVariable('KINOWATCH_DIAGNOSTICS_URL', $null, 'Process')
    if (-not $SkipBuild) {
        & npm.cmd run build
        if ($LASTEXITCODE -ne 0) { throw 'Release build failed.' }
    }

    $kwVerifyScript = Join-Path $kwProject 'scripts\verify-bundle.mjs'
    & node $kwVerifyScript --dist (Join-Path $kwProject 'dist') --root $kwProject
    if ($LASTEXITCODE -ne 0) { throw 'Production bundle verification failed.' }

    [xml]$kwSrcConfig = Get-Content -LiteralPath 'tizen-meta\config.xml' -Raw
    if ($kwSrcConfig.widget.version -cne $kwPackage.version) { throw 'tizen-meta/config.xml and package.json versions differ.' }

    [xml]$kwDistConfig = Get-Content -LiteralPath 'dist\config.xml' -Raw
    if ($kwDistConfig.widget.version -cne $kwPackage.version) { throw 'dist/config.xml and package.json versions differ.' }

    $kwOutput = Join-Path $kwProject 'artifacts'
    New-Item -ItemType Directory -Path $kwOutput -Force | Out-Null
    $kwStage = Join-Path $kwOutput ('release-stage-' + [Guid]::NewGuid().ToString('N'))
    $kwVerifyDir = Join-Path $kwOutput ('release-verify-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $kwStage | Out-Null

    try {
        # Exact fixed allowlist of root, scripts, docs, licenses, and dist metadata (#75).
        # NEVER wildcard-copy docs/*.md, licenses/*.txt, or dist/assets/* so stray/unapproved files cannot enter the ZIP.
        $allowlistedFiles = New-Object 'System.Collections.Generic.List[string]'
        $fixedAllowlist = @(
            'README.md',
            'LICENSE',
            'THIRD_PARTY_NOTICES.md',
            'CONTRIBUTING.md',
            'AGENTS.md',
            'scripts\package-tizen.ps1',
            'scripts\install-tizen.ps1',
            'scripts\tizen-sdk-parsers.ps1',
            'docs\COMPATIBILITY.md',
            'docs\INSTALL.md',
            'docs\PERFORMANCE.md',
            'docs\RELEASE.md',
            'docs\RELEASE_NOTES_0.2.2.md',
            'docs\TIZEN_VALIDATION.md',
            'docs\USAGE.md',
            'licenses\APACHE-2.0.txt',
            'dist\config.xml',
            'dist\index.html',
            'dist\icon.png',
            'dist\LICENSE',
            'dist\THIRD_PARTY_NOTICES.md',
            'dist\licenses\preact.txt',
            'dist\licenses\hls.js.txt',
            'dist\licenses\APACHE-2.0.txt'
        )
        foreach ($rel in $fixedAllowlist) {
            [void]$allowlistedFiles.Add($rel)
        }

        # Derive exact dist/assets/ files from dist/index.html and verify on-disk dist/assets/ with -Force (#74/#75).
        $referencedAssets = Get-ReferencedDistAssets -HtmlPath (Join-Path $kwProject 'dist\index.html')
        $assetDir = Join-Path $kwProject 'dist\assets'
        $diskAssets = @(Get-ChildItem -LiteralPath $assetDir -Force)
        $expectedAssetNames = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::Ordinal)
        foreach ($assetName in $referencedAssets) {
            [void]$expectedAssetNames.Add($assetName)
        }
        foreach ($diskEntry in $diskAssets) {
            if ($diskEntry.PSIsContainer) {
                throw "Unexpected directory inside dist\assets: $($diskEntry.Name)"
            }
            if (($diskEntry.Attributes -band [IO.FileAttributes]::Hidden) -or ($diskEntry.Attributes -band [IO.FileAttributes]::System)) {
                throw "Hidden or System file detected in dist\assets: $($diskEntry.Name)"
            }
            if (-not $expectedAssetNames.Contains($diskEntry.Name)) {
                throw "Unreferenced or stray file detected in dist\assets: $($diskEntry.Name)"
            }
        }
        foreach ($assetName in $referencedAssets) {
            [void]$allowlistedFiles.Add('dist\assets\' + $assetName)
        }

        $expectedZipEntries = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::Ordinal)
        foreach ($rel in $allowlistedFiles) {
            Copy-AllowlistedFile -SourceRoot $kwProject -StageRoot $kwStage -RelativePath $rel
            [void]$expectedZipEntries.Add($rel.Replace('\', '/'))
        }

        # Full stage scan with -Force to verify exact membership and zero secrets/signatures/diagnostic markers (#75).
        $allStaged = @(Get-ChildItem -LiteralPath $kwStage -Recurse -Force -File)
        foreach ($file in $allStaged) {
            $relPosix = $file.FullName.Substring($kwStage.Length + 1).Replace('\', '/')
            if ($relPosix -match $kwForbiddenEntryRe) {
                throw "Forbidden file detected in release stage: $relPosix"
            }
            if (-not $expectedZipEntries.Contains($relPosix)) {
                throw "Unapproved file detected in release stage: $relPosix"
            }
            if ($relPosix -match '^dist/(?:assets/.*\.(?:js|css)|index\.html|config\.xml)$') {
                $content = Get-Content -LiteralPath $file.FullName -Raw
                if ($content -match $kwDiagLeakRe) {
                    throw "Diagnostic marker or endpoint leaked into staged build file: $relPosix"
                }
            }
        }
        if ($allStaged.Count -ne $expectedZipEntries.Count) {
            throw ("Release stage file count mismatch: expected " + $expectedZipEntries.Count + ", got " + $allStaged.Count + '.')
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

        # Post-ZIP exact membership verification (#75).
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
                if (-not $expectedZipEntries.Contains($name)) {
                    throw "Unexpected entry in release ZIP: $name"
                }
                if (-not $entrySet.Add($name)) {
                    throw "Duplicate entry in release ZIP: $name"
                }
            }
        } finally {
            $kwReadZip.Dispose()
        }

        foreach ($req in $expectedZipEntries) {
            if (-not $entrySet.Contains($req)) {
                throw "Required entry missing from release ZIP: $req"
            }
        }

        # Unpack ZIP and run full verify-bundle.mjs (ES2019 AST + PostCSS AST + HTML manifest + diag check) on unpacked dist (#74/#75).
        [IO.Compression.ZipFile]::ExtractToDirectory($kwArchive, $kwVerifyDir)
        $unpackedDist = Join-Path $kwVerifyDir 'dist'
        [xml]$unpackedCfg = Get-Content -LiteralPath (Join-Path $unpackedDist 'config.xml') -Raw
        if ($unpackedCfg.widget.version -cne $kwPackage.version) {
            throw 'Unpacked ZIP dist/config.xml version mismatch.'
        }
        & node $kwVerifyScript --dist $unpackedDist --root $kwProject
        if ($LASTEXITCODE -ne 0) {
            throw 'Unpacked ZIP bundle verification failed.'
        }
        $unpackedFiles = @(Get-ChildItem -LiteralPath $unpackedDist -Recurse -Force -File)
        foreach ($uf in $unpackedFiles) {
            $uRel = $uf.FullName.Substring($kwVerifyDir.Length + 1).Replace('\', '/')
            if ($uRel -match '^dist/(?:assets/.*\.(?:js|css)|index\.html|config\.xml)$') {
                $uContent = Get-Content -LiteralPath $uf.FullName -Raw
                if ($uContent -match $kwDiagLeakRe) {
                    throw "Diagnostic marker or endpoint leaked into unpacked ZIP file: $uRel"
                }
            }
        }

        $kwHash = Get-FileSha256Hex -Path $kwArchive
        $kwShaPath = $kwArchive + '.sha256'
        ($kwHash + '  ' + $kwArchiveName) | Set-Content -LiteralPath $kwShaPath -Encoding ascii

        # Read back .sha256 and recompute hash to confirm integrity (#72/#75).
        $shaLine = (Get-Content -LiteralPath $kwShaPath -Raw).Trim()
        $recomputed = Get-FileSha256Hex -Path $kwArchive
        if ($shaLine -cne ($recomputed + '  ' + $kwArchiveName)) {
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
