# Pure Tizen SDK / SDB output validation helpers (#77).
# Checked line-by-line: explicit failure patterns, negations, and prefixed errors
# are always rejected BEFORE looking for exact, target-bound positive confirmation.

$script:CommonFailurePatterns = @(
    '(?i)\b(?:disconnected|unsuccessful|failed|failure|offline)\b',
    '(?i)\bnot\s+(?:successfully\s+)?(?:connected|installed|launched|found|ready)\b',
    '(?i)\b(?:cannot|unable\s+to|failed\s+to)\s+(?:connect|install|launch|run|find)\b',
    '(?i)\b(?:connection\s+refused|timed?\s*out|no\s+target|no\s+device|device\s+not\s+found)\b',
    '(?i)(?:^|[:\s])Error(?:\s+code)?\s*:',
    '(?i)\bFAIL\b',
    '(?i)val\[fail\]'
)

function Test-HasTizenFailureLine {
    param([string[]]$Lines)
    foreach ($rawLine in $Lines) {
        $line = $rawLine.Trim()
        if (-not $line) { continue }
        foreach ($pattern in $script:CommonFailurePatterns) {
            if ($line -match $pattern) {
                return $true
            }
        }
    }
    return $false
}

function Test-TizenSdbConnectOutput {
    param(
        [AllowEmptyString()][string]$Output,
        [Parameter(Mandatory = $true)][string]$Serial,
        [int]$ExitCode = 0
    )

    if ($ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($Output)) {
        return $false
    }

    $targetSerial = $Serial.Trim()
    $lines = $Output -split "`r?`n"

    if (Test-HasTizenFailureLine -Lines $lines) {
        return $false
    }

    foreach ($rawLine in $lines) {
        $line = $rawLine.Trim()
        if (-not $line) { continue }
        if ($line -match '(?i)^(?:already\s+connected|connected)\s+to\s+([^\s,;]+)(?:\s|$|[.,;:])') {
            $foundSerial = $Matches[1].Trim()
            if ($foundSerial -ceq $targetSerial) {
                return $true
            }
        }
    }

    return $false
}

function Test-TizenInstallOutput {
    param(
        [AllowEmptyString()][string]$Output,
        [string]$AppId = 'KinoWatch1.App',
        [int]$ExitCode = 0
    )

    if ($ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($Output)) {
        return $false
    }

    $targetAppId = $AppId.Trim()
    $targetPkgId = ($targetAppId -split '\.')[0]
    $lines = $Output -split "`r?`n"

    if (Test-HasTizenFailureLine -Lines $lines) {
        return $false
    }

    $confirmed = $false
    $pkgcmdActiveInstall = $false

    foreach ($rawLine in $lines) {
        $line = $rawLine.Trim()
        if (-not $line) { continue }

        # Format 1: anchored `Installed the package: Id(KinoWatch1.App)` (whole-word Installed; rejects Uninstalled!)
        if ($line -match '(?i)^(?:(?:tizen|sdb|cli)\s*:\s*)?\bInstalled\s+the\s+package:\s*Id\(([^)]+)\)') {
            $foundId = $Matches[1].Trim()
            if ($foundId -ceq $targetAppId -or $foundId -ceq $targetPkgId) {
                $confirmed = $true
            } else {
                return $false
            }
            continue
        }

        # Format 2: pkgcmd install operation pairing `package [<pkg>] key[start] val[install]` -> `key[end] val[ok]`
        # Rejects foreign packages and non-install operations such as `val[uninstall]`!
        if ($line -match '(?i)\bpackage\s+\[([^\]]+)\]') {
            $foundPkg = $Matches[1].Trim()
            if ($foundPkg -cne $targetPkgId -and $foundPkg -cne $targetAppId) {
                return $false
            }
            if ($line -match '(?i)key\[start\]\s+val\[([^\]]+)\]') {
                $op = $Matches[1].Trim().ToLowerInvariant()
                $pkgcmdActiveInstall = ($op -eq 'install' -or $op -eq 'reinstall' -or $op -eq 'upgrade')
            }
            if ($line -match '(?i)key\[end\]\s+val\[ok\]') {
                if ($pkgcmdActiveInstall) {
                    $confirmed = $true
                }
                $pkgcmdActiveInstall = $false
            }
            continue
        }

        if ($line -match '(?i)key\[end\]\s+val\[ok\]') {
            if ($pkgcmdActiveInstall) {
                $confirmed = $true
            }
            $pkgcmdActiveInstall = $false
            continue
        }

        # Format 3: target-bound `<id> successfully installed` or `successfully installed <id>`
        # Ignore generic summary phrasing like `Tizen application is successfully installed.`
        if ($line -match '(?i)(?:^|[\s(\[''"])([A-Za-z0-9_.-]+)[''"\])]?\s+(?:is\s+|was\s+)?successfully\s+installed(?=$|[\s,.!)\]])') {
            $found = $Matches[1].Trim()
            if ($found -in @('application', 'package', 'widget', 'app')) {
                continue
            }
            if ($found -ceq $targetAppId -or $found -ceq $targetPkgId) {
                $confirmed = $true
            } else {
                return $false
            }
            continue
        }

        if ($line -match '(?i)\bsuccessfully\s+installed\s+(?:the\s+(?:package|application)\s+)?[''"]?([A-Za-z0-9_.-]+)[''"]?(?=$|[\s,.!)\]])') {
            $found = $Matches[1].Trim()
            if ($found -ceq $targetAppId -or $found -ceq $targetPkgId) {
                $confirmed = $true
            } else {
                return $false
            }
            continue
        }
    }

    return $confirmed
}

function Test-TizenRunOutput {
    param(
        [AllowEmptyString()][string]$Output,
        [string]$AppId = 'KinoWatch1.App',
        [int]$ExitCode = 0
    )

    if ($ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($Output)) {
        return $false
    }

    $targetAppId = $AppId.Trim()
    $lines = $Output -split "`r?`n"

    if (Test-HasTizenFailureLine -Lines $lines) {
        return $false
    }

    $confirmed = $false

    foreach ($rawLine in $lines) {
        $line = $rawLine.Trim()
        if (-not $line) { continue }

        # Format 1: `Launched the application KinoWatch1.App` / `Launched the application: KinoWatch1.App`
        if ($line -match '(?i)\blaunched\s+the\s+application(?:\s+with\s+id)?\s*[:=]?\s*[''"]?([A-Za-z0-9_.-]+)[''"]?(?=$|[\s,.!)\]])') {
            $found = $Matches[1].Trim()
            if ($found -ceq $targetAppId) {
                $confirmed = $true
            } else {
                return $false
            }
            continue
        }

        # Format 2: `... app_id[KinoWatch1.App] ... successfully launched` or `Application KinoWatch1.App is successfully launched`
        if ($line -match '(?i)\b(?:app(?:_id|lication)?\s*[\[:=\s]\s*)[''"]?([A-Za-z0-9_.-]+)[''"]?[\]\s].*\bsuccessfully\s+launched(?=$|[\s,.!)\]])') {
            $found = $Matches[1].Trim()
            if ($found -in @('is', 'was', 'has', 'been', 'will')) {
                continue
            }
            if ($found -ceq $targetAppId) {
                $confirmed = $true
            } else {
                return $false
            }
            continue
        }

        # Format 3: `KinoWatch1.App successfully launched` / `KinoWatch1.App is successfully launched`
        # Generic `application is successfully launched` alone never confirms without target AppId.
        if ($line -match '(?i)(?:^|[\s(\[''"])([A-Za-z0-9_.-]+)[''"\])]?\s+(?:is\s+|was\s+)?successfully\s+launched(?=$|[\s,.!)\]])') {
            $found = $Matches[1].Trim()
            if ($found -in @('application', 'package', 'widget', 'app')) {
                continue
            }
            if ($found -ceq $targetAppId) {
                $confirmed = $true
            } else {
                return $false
            }
            continue
        }

        # Format 4: `successfully launched KinoWatch1.App`
        if ($line -match '(?i)\bsuccessfully\s+launched\s+(?:the\s+application\s+)?[''"]?([A-Za-z0-9_.-]+)[''"]?(?=$|[\s,.!)\]])') {
            $found = $Matches[1].Trim()
            if ($found -ceq $targetAppId) {
                $confirmed = $true
            } else {
                return $false
            }
            continue
        }
    }

    return $confirmed
}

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

function Resolve-VerifiedWgtArtifact {
    param(
        [Parameter(Mandatory = $true)][string]$TempDir,
        [Parameter(Mandatory = $true)][pscustomobject]$ExpectedMeta
    )
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem

    # Enumerate with -Force so a hidden second .wgt cannot bypass the count === 1 check (#76).
    $widgets = @(Get-ChildItem -LiteralPath $TempDir -Filter '*.wgt' -File -Force)
    if ($widgets.Count -ne 1) {
        throw ("Samsung packaging expected exactly 1 .wgt in isolated temp dir, found " + $widgets.Count + '.')
    }
    $widget = $widgets[0]
    if (($widget.Attributes -band [IO.FileAttributes]::Hidden) -or ($widget.Attributes -band [IO.FileAttributes]::System)) {
        throw 'Produced .wgt has Hidden or System attribute; refusing to update artifacts\KinoWatch.wgt.'
    }

    $zip = [IO.Compression.ZipFile]::OpenRead($widget.FullName)
    try {
        $cfgEntry = $zip.GetEntry('config.xml')
        if (-not $cfgEntry) { throw 'Produced .wgt does not contain config.xml.' }
        $reader = New-Object System.IO.StreamReader($cfgEntry.Open())
        try {
            $wgtXml = $reader.ReadToEnd()
        } finally {
            $reader.Dispose()
        }
    } finally {
        $zip.Dispose()
    }

    $actualMeta = Read-WidgetConfigMetadata -XmlText $wgtXml
    # Case-sensitive ordinal comparison (-cne) so kinowatch1.app cannot pass for KinoWatch1.App (#76).
    if ($actualMeta.AppId -cne $ExpectedMeta.AppId -or
        $actualMeta.Package -cne $ExpectedMeta.Package -or
        $actualMeta.Version -cne $ExpectedMeta.Version -or
        $actualMeta.RequiredVersion -cne $ExpectedMeta.RequiredVersion) {
        throw 'Produced .wgt config.xml metadata does not match dist\config.xml; refusing to update artifacts\KinoWatch.wgt.'
    }

    return [pscustomobject]@{
        File = $widget
        Metadata = $actualMeta
    }
}
