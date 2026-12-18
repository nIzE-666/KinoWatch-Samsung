# Pure Tizen SDK / SDB output validation helpers (#77).
# Checked line-by-line: explicit failure patterns are always rejected BEFORE
# looking for exact positive confirmation for the target serial or app ID.

function Test-TizenSdbConnectOutput {
    param(
        [AllowEmptyString()][string]$Output,
        [Parameter(Mandatory = $true)][string]$Serial,
        [int]$ExitCode = 0
    )

    if ($ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($Output)) {
        return $false
    }

    $escapedSerial = [regex]::Escape($Serial.Trim())
    $lines = $Output -split "`r?`n"

    foreach ($rawLine in $lines) {
        $line = $rawLine.Trim()
        if (-not $line) { continue }
        if ($line -match '(?i)\b(disconnected|unsuccessful|failed|offline)\b' -or
            $line -match '(?i)\b(cannot\s+connect|unable\s+to\s+connect|connection\s+refused|timed?\s*out)\b' -or
            $line -match '(?i)^\s*(Error:|Error code:|FAIL\b)') {
            return $false
        }
    }

    foreach ($rawLine in $lines) {
        $line = $rawLine.Trim()
        if (-not $line) { continue }
        if ($line -match "(?i)^(?:already\s+connected|connected)\s+to\s+$escapedSerial(?:\s|$|[.,;:])") {
            return $true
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

    $escapedAppId = [regex]::Escape($AppId.Trim())
    $pkgId = ($AppId.Trim() -split '\.')[0]
    $escapedPkgId = [regex]::Escape($pkgId)
    $lines = $Output -split "`r?`n"

    $sawExplicitAppId = $false
    $sawOtherAppId = $false
    $sawPositiveInstall = $false

    foreach ($rawLine in $lines) {
        $line = $rawLine.Trim()
        if (-not $line) { continue }
        if ($line -match '(?i)\b(unsuccessful|disconnected|failed)\b' -or
            $line -match '(?i)\b(cannot\s+install|no\s+target|not\s+installed)\b' -or
            $line -match '(?i)^\s*(Error:|Error code:|FAIL\b)' -or
            $line -match '(?i)\bFAIL\b') {
            return $false
        }
    }

    foreach ($rawLine in $lines) {
        $line = $rawLine.Trim()
        if (-not $line) { continue }
        if ($line -match '(?i)Installed\s+the\s+package:\s*Id\(([^)]+)\)') {
            $foundId = $Matches[1].Trim()
            if ($foundId -eq $AppId.Trim() -or $foundId -eq $pkgId) {
                $sawExplicitAppId = $true
                $sawPositiveInstall = $true
            } else {
                $sawOtherAppId = $true
            }
        } elseif ($line -match "(?i)\b$escapedAppId\b" -or $line -match "(?i)\bpackage\s*\[?$escapedPkgId\]?\b") {
            $sawExplicitAppId = $true
        }

        if ($line -match '(?i)\bsuccessfully\s+installed\b' -or
            $line -match '(?i)key\[end\]\s+val\[ok\]') {
            $sawPositiveInstall = $true
        }
    }

    if ($sawOtherAppId) {
        return $false
    }

    return ($sawPositiveInstall -and $sawExplicitAppId)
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

    $escapedAppId = [regex]::Escape($AppId.Trim())
    $lines = $Output -split "`r?`n"

    foreach ($rawLine in $lines) {
        $line = $rawLine.Trim()
        if (-not $line) { continue }
        if ($line -match '(?i)\b(unsuccessful|disconnected|failed)\b' -or
            $line -match '(?i)\b(cannot\s+launch|not\s+found|not\s+installed)\b' -or
            $line -match '(?i)^\s*(Error:|Error code:|FAIL\b)' -or
            $line -match '(?i)\bFAIL\b') {
            return $false
        }
    }

    foreach ($rawLine in $lines) {
        $line = $rawLine.Trim()
        if (-not $line) { continue }
        if ($line -match "(?i)\bsuccessfully\s+launched\b" -or
            $line -match "(?i)\blaunched\s+the\s+application\b.*$escapedAppId" -or
            $line -match "(?i)$escapedAppId.*\bsuccessfully\s+launched\b") {
            return $true
        }
    }

    return $false
}
