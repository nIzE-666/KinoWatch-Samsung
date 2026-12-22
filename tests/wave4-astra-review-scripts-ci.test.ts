import { describe, it, expect } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ESLint } from 'eslint'
import {
  verifyBuiltJsBundle,
  verifyBuiltHtml,
  verifyDistBundle,
  formatDelta
} from '../scripts/verify-bundle.mjs'
import { scrubText, validateDiagnosticEvent } from '../scripts/tv-diagnostics.mjs'
import { scrubDiagnosticText, sanitizeDiagnosticPayload } from '../src/tizen/diagnostics'

const ROOT = resolve(__dirname, '..')
const PARSERS_SCRIPT = resolve(ROOT, 'scripts/tizen-sdk-parsers.ps1')

const VALID_SYNTHETIC_JS = '(function(){"use strict";var s=document.createElement("style");s.textContent=".app{display:flex;margin-right:12px}";document.head.appendChild(s);})();'

function makeValidHtml(jsFileName = 'index-test1234.js') {
  return [
    '<!DOCTYPE html>',
    '<html><head>',
    '<script>if (typeof globalThis === "undefined") window.globalThis = window;</script>',
    '<script src="$WEBAPIS/webapis/webapis.js"></script>',
    `<script defer src="./assets/${jsFileName}"></script>`,
    '</head><body><div id="app"></div></body></html>'
  ].join('\n')
}

function createSyntheticReleaseWorkspace(options: { jsSource?: string; jsFileName?: string } = {}) {
  const jsFileName = options.jsFileName || 'index-test1234.js'
  const jsSource = options.jsSource || VALID_SYNTHETIC_JS
  const tmpRoot = mkdtempSync(join(tmpdir(), 'kw-wave4-rel-'))
  const nodeModulesJunction = join(tmpRoot, 'node_modules')
  symlinkSync(resolve(ROOT, 'node_modules'), nodeModulesJunction, 'junction')

  // Copy real fixed allowlist metadata/docs/scripts + create clean synthetic dist/
  for (const rel of [
    'package.json',
    'README.md',
    'LICENSE',
    'THIRD_PARTY_NOTICES.md',
    'CONTRIBUTING.md',
    'AGENTS.md',
    'tizen-meta/config.xml',
    'tizen-meta/icon.png',
    'licenses/APACHE-2.0.txt',
    'scripts/prepare-release.ps1',
    'scripts/verify-bundle.mjs',
    'scripts/package-tizen.ps1',
    'scripts/install-tizen.ps1',
    'scripts/tizen-sdk-parsers.ps1',
    'docs/COMPATIBILITY.md',
    'docs/INSTALL.md',
    'docs/PERFORMANCE.md',
    'docs/RELEASE.md',
    'docs/RELEASE_NOTES_0.2.2.md',
    'docs/TIZEN_VALIDATION.md',
    'docs/USAGE.md'
  ]) {
    const dst = join(tmpRoot, rel)
    mkdirSync(resolve(dst, '..'), { recursive: true })
    cpSync(resolve(ROOT, rel), dst)
  }

  const distDir = join(tmpRoot, 'dist')
  mkdirSync(join(distDir, 'assets'), { recursive: true })
  mkdirSync(join(distDir, 'licenses'), { recursive: true })
  writeFileSync(join(distDir, 'assets', jsFileName), jsSource, 'utf8')
  writeFileSync(join(distDir, 'index.html'), makeValidHtml(jsFileName), 'utf8')
  cpSync(resolve(ROOT, 'tizen-meta/config.xml'), join(distDir, 'config.xml'))
  cpSync(resolve(ROOT, 'tizen-meta/icon.png'), join(distDir, 'icon.png'))
  cpSync(resolve(ROOT, 'LICENSE'), join(distDir, 'LICENSE'))
  cpSync(resolve(ROOT, 'THIRD_PARTY_NOTICES.md'), join(distDir, 'THIRD_PARTY_NOTICES.md'))
  cpSync(resolve(ROOT, 'licenses/APACHE-2.0.txt'), join(distDir, 'licenses/APACHE-2.0.txt'))
  writeFileSync(join(distDir, 'licenses/preact.txt'), 'MIT Preact\n', 'utf8')
  writeFileSync(join(distDir, 'licenses/hls.js.txt'), 'Apache-2.0 hls.js\n', 'utf8')

  const cleanupWorkspace = () => {
    try {
      if (existsSync(nodeModulesJunction)) unlinkSync(nodeModulesJunction)
    } catch { /* ignore */ }
    rmSync(tmpRoot, { recursive: true, force: true })
  }

  return { tmpRoot, distDir, jsFileName, cleanupWorkspace }
}

function runPrepareRelease(tmpRoot: string, extraArgs: string[] = [], envOverrides: Record<string, string | undefined> = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env.GITHUB_REF_TYPE
  delete env.GITHUB_REF_NAME
  delete env.GITHUB_SHA
  delete env.KINOWATCH_EXPECTED_TAG
  delete env.KINOWATCH_EXPECTED_COMMIT
  delete env.KINOWATCH_BUILD_SHA
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete env[k]
    else env[k] = v
  }
  return spawnSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(tmpRoot, 'scripts/prepare-release.ps1'), '-SkipBuild', ...extraArgs],
    { cwd: tmpRoot, env, encoding: 'utf8' }
  )
}

describe('Wave 4 Astra Review Fixes — Release, CI, Scripts, ESLint & Docs (#1, #2, #9-#14, #16, #17)', () => {
  describe('Finding #1 (#75, #79): Diagnostics build on arbitrary port 9876 + token rejected by verify-bundle & prepare-release', () => {
    it('rejects custom port 9876 + token=demo-wave4-synthetic and port-independent markers in JS and prepare-release -SkipBuild', () => {
      const diagJs = '(function(){"use strict";var s=document.createElement("style");s.textContent=".a{display:flex}";var u="http://127.0.0.1:9876/event?token=demo-wave4-synthetic";var h={"X-Kinowatch-Diag-Build":"__KINOWATCH_DIAGNOSTICS_ENABLED__","X-Kinowatch-Diag-Token":"demo-wave4-synthetic"};fetch(u,{method:"POST",headers:h});})();'
      const jsCheck = verifyBuiltJsBundle(diagJs, 'dist/assets/index-diag.js')
      expect(jsCheck.errors.some(e => e.includes('__KINOWATCH_DIAGNOSTICS_ENABLED__'))).toBe(true)
      expect(jsCheck.errors.some(e => e.includes('X-Kinowatch-Diag-Token'))).toBe(true)
      expect(jsCheck.errors.some(e => e.includes('X-Kinowatch-Diag-Build'))).toBe(true)
      expect(jsCheck.errors.some(e => e.includes('diagnostic receiver URL'))).toBe(true)

      // Even if a custom domain/path is used without port 8767, the port-independent marker catches it!
      const customHostDiagJs = '(function(){"use strict";var h={"X-Kinowatch-Diag-Build":"__KINOWATCH_DIAGNOSTICS_ENABLED__"};fetch("https://diag.example.internal/collect",{headers:h});})();'
      const customCheck = verifyBuiltJsBundle(customHostDiagJs, 'dist/assets/index-custom.js')
      expect(customCheck.errors.some(e => e.includes('__KINOWATCH_DIAGNOSTICS_ENABLED__'))).toBe(true)

      // Full prepare-release.ps1 -SkipBuild MUST fail on a dist built with port 9876 + token
      const ws = createSyntheticReleaseWorkspace({ jsSource: diagJs })
      try {
        const res = runPrepareRelease(ws.tmpRoot)
        expect(res.status).not.toBe(0)
        expect((res.stdout + res.stderr)).toMatch(/__KINOWATCH_DIAGNOSTICS_ENABLED__|diagnostic|Bundle verification FAILED/i)
        expect(existsSync(join(ws.tmpRoot, 'artifacts/KinoWatch-0.3.0-build.zip'))).toBe(false)
      } finally {
        ws.cleanupWorkspace()
      }
    })
  })

  describe('Finding #2 (#74, #75): Exact allowlist manifest, hidden JS, stray files, and broken HTML src rejection', () => {
    it('rejects broken HTML src (index-missing.js), stray dist/assets/orphan.js, and stray dist/licenses/local.txt in verifyDistBundle', () => {
      const ws = createSyntheticReleaseWorkspace()
      try {
        // Baseline synthetic dist passes 100%
        expect(verifyDistBundle(ws.tmpRoot, { distDir: ws.distDir }).ok).toBe(true)

        // 1. Stray orphan.js in dist/assets -> FAIL
        writeFileSync(join(ws.distDir, 'assets/orphan.js'), '(function(){})();', 'utf8')
        const orphanRes = verifyDistBundle(ws.tmpRoot, { distDir: ws.distDir })
        expect(orphanRes.ok).toBe(false)
        expect(orphanRes.errors.some(e => e.includes('orphan.js'))).toBe(true)
        rmSync(join(ws.distDir, 'assets/orphan.js'))

        // 2. Stray dist/licenses/local.txt -> FAIL
        writeFileSync(join(ws.distDir, 'licenses/local.txt'), 'stray', 'utf8')
        const licRes = verifyDistBundle(ws.tmpRoot, { distDir: ws.distDir })
        expect(licRes.ok).toBe(false)
        expect(licRes.errors.some(e => e.includes('local.txt'))).toBe(true)
        rmSync(join(ws.distDir, 'licenses/local.txt'))

        // 3. Broken HTML src pointing to ./assets/index-missing.js while real JS exists -> FAIL
        writeFileSync(join(ws.distDir, 'index.html'), makeValidHtml('index-missing.js'), 'utf8')
        const missingSrcRes = verifyDistBundle(ws.tmpRoot, { distDir: ws.distDir })
        expect(missingSrcRes.ok).toBe(false)
        expect(missingSrcRes.errors.some(e => e.includes('index-missing.js') && e.includes('missing on disk'))).toBe(true)
      } finally {
        ws.cleanupWorkspace()
      }
    })

    it('excludes stray docs/private-note.md & licenses/local.txt from ZIP and rejects Hidden real JS + orphan.js in prepare-release.ps1', () => {
      const ws = createSyntheticReleaseWorkspace()
      try {
        // Add stray unapproved docs/private-note.md and licenses/local.txt in repo root
        writeFileSync(join(ws.tmpRoot, 'docs/private-note.md'), '# private\n', 'utf8')
        writeFileSync(join(ws.tmpRoot, 'licenses/local.txt'), 'private license\n', 'utf8')

        const okRes = runPrepareRelease(ws.tmpRoot)
        expect(okRes.status).toBe(0)
        const zipPath = join(ws.tmpRoot, 'artifacts/KinoWatch-0.3.0-build.zip')
        expect(existsSync(zipPath)).toBe(true)

        // Inspect exact ZIP entries: neither private-note.md nor local.txt may be present!
        const entriesJson = execFileSync(
          'powershell.exe',
          [
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
            `Add-Type -AssemblyName System.IO.Compression.FileSystem; $z = [IO.Compression.ZipFile]::OpenRead('${zipPath.replace(/'/g, "''")}'); try { ConvertTo-Json -Compress @($z.Entries | ForEach-Object { $_.FullName }) } finally { $z.Dispose() }`
          ],
          { encoding: 'utf8' }
        ).trim()
        const entries = JSON.parse(entriesJson) as string[]
        expect(entries).not.toContain('docs/private-note.md')
        expect(entries).not.toContain('licenses/local.txt')
        expect(entries).toContain(`dist/assets/${ws.jsFileName}`)

        // Now mark the real JS Hidden and place orphan.js beside it -> prepare-release MUST FAIL!
        writeFileSync(join(ws.distDir, 'assets/orphan.js'), '(function(){})();', 'utf8')
        execFileSync(
          'powershell.exe',
          [
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
            `[IO.File]::SetAttributes('${join(ws.distDir, 'assets', ws.jsFileName).replace(/'/g, "''")}', [IO.FileAttributes]::Hidden)`
          ]
        )
        const hiddenRes = runPrepareRelease(ws.tmpRoot)
        expect(hiddenRes.status).not.toBe(0)
      } finally {
        // Clear Hidden attribute so cleanup succeeds cleanly
        try {
          execFileSync(
            'powershell.exe',
            [
              '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
              `if (Test-Path -LiteralPath '${join(ws.distDir, 'assets', ws.jsFileName).replace(/'/g, "''")}') { [IO.File]::SetAttributes('${join(ws.distDir, 'assets', ws.jsFileName).replace(/'/g, "''")}', [IO.FileAttributes]::Normal) }`
            ]
          )
        } catch { /* ignore */ }
        ws.cleanupWorkspace()
      }
    })
  })

  describe('Finding #9 (#77): SDK output parsers reject foreign app, negated success, and prefixed errors', () => {
    function runCases(cases: Array<{ fn: string; args: Record<string, string | number> }>): boolean[] {
      const payload = JSON.stringify(cases)
      const psCmd = `
        $ErrorActionPreference = 'Stop'
        . '${PARSERS_SCRIPT.replace(/'/g, "''")}'
        $cases = ConvertFrom-Json @'
${payload}
'@
        $results = @()
        foreach ($c in $cases) {
          if ($c.fn -eq 'connect') {
            $results += [bool](Test-TizenSdbConnectOutput -Output $c.args.Output -Serial $c.args.Serial -ExitCode ([int]$c.args.ExitCode))
          } elseif ($c.fn -eq 'install') {
            $results += [bool](Test-TizenInstallOutput -Output $c.args.Output -AppId $c.args.AppId -ExitCode ([int]$c.args.ExitCode))
          } elseif ($c.fn -eq 'run') {
            $results += [bool](Test-TizenRunOutput -Output $c.args.Output -AppId $c.args.AppId -ExitCode ([int]$c.args.ExitCode))
          }
        }
        ConvertTo-Json -Compress $results
      `
      return JSON.parse(
        execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCmd], { encoding: 'utf8' }).trim()
      ) as boolean[]
    }

    it('rejects all 5 Astra counterexamples and generic/unbound lines while accepting target-bound confirmations', () => {
      const results = runCases([
        // Astra counterexamples (ALL MUST BE FALSE)
        { fn: 'run', args: { Output: 'Other.App successfully launched', AppId: 'KinoWatch1.App', ExitCode: 0 } },
        { fn: 'run', args: { Output: 'Launched the application KinoWatch1.AppX', AppId: 'KinoWatch1.App', ExitCode: 0 } },
        { fn: 'install', args: { Output: 'KinoWatch1.App not successfully installed', AppId: 'KinoWatch1.App', ExitCode: 0 } },
        { fn: 'install', args: { Output: 'package [KinoWatch1.Other] key[end] val[ok]', AppId: 'KinoWatch1.App', ExitCode: 0 } },
        { fn: 'connect', args: { Output: 'connected to 192.0.2.10:26101\nsdb: Error: no device', Serial: '192.0.2.10:26101', ExitCode: 0 } },
        { fn: 'run', args: { Output: '... successfully launched', AppId: 'KinoWatch1.App', ExitCode: 0 } },
        { fn: 'install', args: { Output: 'Target: KinoWatch1.App\nOther.App successfully installed', AppId: 'KinoWatch1.App', ExitCode: 0 } },
        // Round 2 #5 uninstall counterexamples (MUST BE FALSE)
        { fn: 'install', args: { Output: 'Uninstalled the package: Id(KinoWatch1.App), Version(0.3.0)', AppId: 'KinoWatch1.App', ExitCode: 0 } },
        { fn: 'install', args: { Output: 'package [KinoWatch1] key[start] val[uninstall]\npackage [KinoWatch1] key[end] val[ok]', AppId: 'KinoWatch1.App', ExitCode: 0 } },
        // Realistic anonymized positive target-bound outputs (ALL MUST BE TRUE)
        { fn: 'install', args: { Output: 'Installed the package: Id(KinoWatch1.App), Version(0.3.0)\nTizen application is successfully installed.', AppId: 'KinoWatch1.App', ExitCode: 0 } },
        { fn: 'install', args: { Output: 'package [KinoWatch1] key[start] val[install]\npackage [KinoWatch1] key[end] val[ok]', AppId: 'KinoWatch1.App', ExitCode: 0 } },
        { fn: 'run', args: { Output: 'Launched the application KinoWatch1.App\nThe application is successfully launched.', AppId: 'KinoWatch1.App', ExitCode: 0 } },
        { fn: 'run', args: { Output: 'Application KinoWatch1.App is successfully launched.', AppId: 'KinoWatch1.App', ExitCode: 0 } }
      ])

      expect(results).toEqual([
        false, false, false, false, false, false, false,
        false, false,
        true, true, true, true
      ])
    })
  })

  describe('Finding #10 (#76): WGT artifact verifier rejects hidden second .wgt and wrong-case AppId/Package', () => {
    it('enforces Get-ChildItem -Force count === 1 and exact case-sensitive -cne AppId/Package checks on synthetic WGTs', () => {
      const tmpDir = mkdtempSync(join(tmpdir(), 'kw-wave4-wgt-'))
      try {
        const psTest = `
          $ErrorActionPreference = 'Stop'
          Add-Type -AssemblyName System.IO.Compression
          Add-Type -AssemblyName System.IO.Compression.FileSystem
          . '${PARSERS_SCRIPT.replace(/'/g, "''")}'

          function New-SyntheticWgt([string]$Path, [string]$AppId, [string]$Pkg, [string]$Ver) {
            $xml = '<widget xmlns="http://www.w3.org/ns/widgets" xmlns:tizen="http://tizen.org/ns/widgets" version="' + $Ver + '"><tizen:application id="' + $AppId + '" package="' + $Pkg + '" required_version="5.5"/><content src="index.html"/></widget>'
            $z = [IO.Compression.ZipFile]::Open($Path, [IO.Compression.ZipArchiveMode]::Create)
            try {
              $e = $z.CreateEntry('config.xml')
              $w = New-Object System.IO.StreamWriter($e.Open())
              try { $w.Write($xml) } finally { $w.Dispose() }
            } finally { $z.Dispose() }
          }

          $expected = [pscustomobject]@{ Version = '0.3.0'; AppId = 'KinoWatch1.App'; Package = 'KinoWatch1'; RequiredVersion = '5.5' }
          $root = '${tmpDir.replace(/'/g, "''")}'

          # 1. Valid single WGT -> PASS
          $d1 = Join-Path $root 'valid'; New-Item -ItemType Directory $d1 | Out-Null
          New-SyntheticWgt (Join-Path $d1 'app.wgt') 'KinoWatch1.App' 'KinoWatch1' '0.3.0'
          $okValid = $false
          try { $r = Resolve-VerifiedWgtArtifact -TempDir $d1 -ExpectedMeta $expected; $okValid = ($r.Metadata.AppId -ceq 'KinoWatch1.App') } catch { $okValid = $false }

          # 2. One visible WGT + one Hidden WGT -> MUST FAIL
          $d2 = Join-Path $root 'hidden'; New-Item -ItemType Directory $d2 | Out-Null
          New-SyntheticWgt (Join-Path $d2 'app.wgt') 'KinoWatch1.App' 'KinoWatch1' '0.3.0'
          $hiddenWgt = Join-Path $d2 'shadow.wgt'
          New-SyntheticWgt $hiddenWgt 'KinoWatch1.App' 'KinoWatch1' '0.3.0'
          [IO.File]::SetAttributes($hiddenWgt, [IO.FileAttributes]::Hidden)
          $rejectedHidden = $false
          try { [void](Resolve-VerifiedWgtArtifact -TempDir $d2 -ExpectedMeta $expected) } catch { $rejectedHidden = ($_.Exception.Message -match 'found 2') }
          [IO.File]::SetAttributes($hiddenWgt, [IO.FileAttributes]::Normal)

          # 3. Wrong-case AppId kinowatch1.app -> MUST FAIL
          $d3 = Join-Path $root 'badcase-id'; New-Item -ItemType Directory $d3 | Out-Null
          New-SyntheticWgt (Join-Path $d3 'app.wgt') 'kinowatch1.app' 'KinoWatch1' '0.3.0'
          $rejectedCaseId = $false
          try { [void](Resolve-VerifiedWgtArtifact -TempDir $d3 -ExpectedMeta $expected) } catch { $rejectedCaseId = $true }

          # 4. Wrong-case Package kinowatch1 -> MUST FAIL
          $d4 = Join-Path $root 'badcase-pkg'; New-Item -ItemType Directory $d4 | Out-Null
          New-SyntheticWgt (Join-Path $d4 'app.wgt') 'KinoWatch1.App' 'kinowatch1' '0.3.0'
          $rejectedCasePkg = $false
          try { [void](Resolve-VerifiedWgtArtifact -TempDir $d4 -ExpectedMeta $expected) } catch { $rejectedCasePkg = $true }

          ConvertTo-Json -Compress @($okValid, $rejectedHidden, $rejectedCaseId, $rejectedCasePkg)
        `
        const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psTest], { encoding: 'utf8' }).trim()
        expect(JSON.parse(out)).toEqual([true, true, true, true])
      } finally {
        rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  })

  describe('Finding #11 (#78): capture-screenshots.mjs starts programmatic Vite preview on Windows with strictPort (no npm.cmd spawn)', () => {
    it('never spawns npm.cmd, starts preview server cleanly on loopback port in real Node, and rejects occupied ports with strictPort', () => {
      const scriptSrc = readFileSync(resolve(ROOT, 'scripts/capture-screenshots.mjs'), 'utf8')
      expect(scriptSrc).not.toMatch(/\bspawn\s*\(/)
      expect(scriptSrc).toContain('strictPort: true')

      const tmpRoot = mkdtempSync(join(tmpdir(), 'kw-wave4-preview-'))
      const distDir = join(tmpRoot, 'dist')
      mkdirSync(distDir, { recursive: true })
      writeFileSync(join(tmpRoot, 'vite.config.ts'), 'export default {}\n', 'utf8')
      writeFileSync(join(distDir, 'index.html'), '<!DOCTYPE html><html><body>ok-preview</body></html>', 'utf8')

      try {
        const scriptUrl = pathToFileURL(resolve(ROOT, 'scripts/capture-screenshots.mjs')).href
        const probeCode = `
          import http from 'node:http'
          import { startPreviewServer } from ${JSON.stringify(scriptUrl)}
          const rootDir = ${JSON.stringify(tmpRoot)}

          const blocker = http.createServer((_req, res) => res.end('busy'))
          await new Promise(r => blocker.listen(0, '127.0.0.1', () => r()))
          const busyPort = blocker.address().port
          let strictPortRejected = false
          try {
            await startPreviewServer({
              baseUrl: 'http://127.0.0.1:' + busyPort,
              externalServer: false,
              forceBuild: false,
              rootDir
            })
          } catch {
            strictPortRejected = true
          } finally {
            await new Promise(r => blocker.close(() => r()))
          }

          const handle = await startPreviewServer({
            baseUrl: 'http://127.0.0.1:0',
            externalServer: false,
            forceBuild: false,
            rootDir
          })
          let body = ''
          try {
            const res = await fetch(handle.url)
            body = await res.text()
          } finally {
            await handle.close()
          }
          console.log(JSON.stringify({ strictPortRejected, okBody: body.includes('ok-preview') }))
        `
        const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', probeCode], {
          cwd: ROOT,
          encoding: 'utf8'
        }).trim()
        const lastLine = stdout.split(/\r?\n/).pop() || '{}'
        expect(JSON.parse(lastLine)).toEqual({ strictPortRejected: true, okBody: true })
      } finally {
        rmSync(tmpRoot, { recursive: true, force: true })
      }
    })
  })

  describe('Finding #12 (#79): Full-line Cookie/header redaction before CR/LF stripping & strict error.code format', () => {
    it('redacts multi-value Cookie lines completely in both client and receiver and constrains error.code to safe codes', () => {
      const cookieLine = 'Cookie: a=one; sessionid=SECRET; b=two'
      for (const scrubber of [scrubDiagnosticText, scrubText]) {
        const out = scrubber(cookieLine)
        expect(out).toBe('[redacted-header]')
        expect(out).not.toContain('sessionid')
        expect(out).not.toContain('SECRET')
        expect(out).not.toContain('b=two')

        const multiLine = 'prefix\nCookie: a=one; sessionid=SECRET; b=two\nsuffix'
        const multiOut = scrubber(multiLine)
        expect(multiOut).toBe('prefix [redacted-header] suffix')
        expect(multiOut).not.toContain('SECRET')
      }

      // Client & server reject arbitrary/redacted strings in error.code while preserving valid AVPlay/error codes
      expect(sanitizeDiagnosticPayload('error', { code: cookieLine, state: 'PLAYING' })).toEqual({
        event: 'error',
        state: 'PLAYING'
      })
      expect(validateDiagnosticEvent({ event: 'error', code: cookieLine, state: 'PLAYING' })).toEqual({
        event: 'error',
        state: 'PLAYING'
      })
      expect(sanitizeDiagnosticPayload('error', { code: 'AVPlay(seekTo): TypeMismatchError' })).toEqual({
        event: 'error',
        code: 'AVPlay.seekTo:TypeMismatchError'
      })
      expect(validateDiagnosticEvent({ event: 'error', code: 'AVPlay(seekTo): TypeMismatchError' })).toEqual({
        event: 'error',
        code: 'AVPlay.seekTo:TypeMismatchError'
      })
    })
  })

  describe('Finding #13 (#74): Strict HTML parser rejects unquoted type=module, extra scripts & modulepreload', () => {
    it('rejects unquoted type=module, unquoted crossorigin, extra script tags, and rel=modulepreload', () => {
      const unquotedModule = `<!DOCTYPE html><html><head>
        <script>if (typeof globalThis === 'undefined') window.globalThis = window;</script>
        <script src="$WEBAPIS/webapis/webapis.js"></script>
        <script type=module defer src="./assets/index-abc123.js"></script>
      </head><body></body></html>`
      const modRes = verifyBuiltHtml(unquotedModule)
      expect(modRes.errors.some(e => e.includes('type="module"'))).toBe(true)

      const extraScript = `<!DOCTYPE html><html><head>
        <script>if (typeof globalThis === 'undefined') window.globalThis = window;</script>
        <script src="$WEBAPIS/webapis/webapis.js"></script>
        <script defer src="./assets/index-abc123.js"></script>
        <script src="./assets/extra.js"></script>
      </head><body></body></html>`
      const extraRes = verifyBuiltHtml(extraScript)
      expect(extraRes.errors.some(e => e.includes('expected exactly 3 <script> tags') && e.includes('found 4'))).toBe(true)

      const modulePreload = `<!DOCTYPE html><html><head>
        <link rel=modulepreload href="./assets/index-abc123.js">
        <script>if (typeof globalThis === 'undefined') window.globalThis = window;</script>
        <script src="$WEBAPIS/webapis/webapis.js"></script>
        <script defer src="./assets/index-abc123.js"></script>
      </head><body><div id="app"></div></body></html>`
      const preloadRes = verifyBuiltHtml(modulePreload)
      expect(preloadRes.errors.some(e => e.includes('modulepreload'))).toBe(true)
    })

    it('Round 2 #1: rejects self-closing <script ... />, missing #app in <body>, and ES2021 inline globalThis ??= in verifyBuiltHtml & prepare-release', () => {
      // Mutation 1: self-closing <script defer src="..." /> swallows <div id="app"> in HTML5 browsers!
      const selfClosingHtml = [
        '<!DOCTYPE html>',
        '<html><head>',
        '<script>if (typeof globalThis === "undefined") window.globalThis = window;</script>',
        '<script src="$WEBAPIS/webapis/webapis.js"></script>',
        '<script defer src="./assets/index-test1234.js" />',
        '</head><body><div id="app"></div></body></html>'
      ].join('\n')
      const scRes = verifyBuiltHtml(selfClosingHtml)
      expect(scRes.errors.some(e => e.includes('self-closing <script'))).toBe(true)
      expect(scRes.errors.some(e => e.includes('unclosed <script>'))).toBe(true)
      expect(scRes.errors.some(e => e.includes('<div id="app">'))).toBe(true)

      // Mutation 2: ES2021 ??= inside inline globalThis script (outside ES2019!)
      const es2021InlineHtml = [
        '<!DOCTYPE html>',
        '<html><head>',
        '<script>window.globalThis ??= window;</script>',
        '<script src="$WEBAPIS/webapis/webapis.js"></script>',
        '<script defer src="./assets/index-test1234.js"></script>',
        '</head><body><div id="app"></div></body></html>'
      ].join('\n')
      const inlineRes = verifyBuiltHtml(es2021InlineHtml)
      expect(inlineRes.errors.some(e => e.includes('ES2019 Acorn AST parse'))).toBe(true)
      expect(inlineRes.errors.some(e => e.includes('ES2019 globalThis polyfill'))).toBe(true)

      // Mutation 3: missing #app mount in <body>
      const noAppHtml = [
        '<!DOCTYPE html>',
        '<html><head>',
        '<script>if (typeof globalThis === "undefined") window.globalThis = window;</script>',
        '<script src="$WEBAPIS/webapis/webapis.js"></script>',
        '<script defer src="./assets/index-test1234.js"></script>',
        '</head><body></body></html>'
      ].join('\n')
      expect(verifyBuiltHtml(noAppHtml).errors.some(e => e.includes('<div id="app">'))).toBe(true)

      // Both mutations MUST also fail full prepare-release.ps1 -SkipBuild!
      const ws = createSyntheticReleaseWorkspace()
      try {
        writeFileSync(join(ws.distDir, 'index.html'), selfClosingHtml, 'utf8')
        const scPrep = runPrepareRelease(ws.tmpRoot)
        expect(scPrep.status).not.toBe(0)

        writeFileSync(join(ws.distDir, 'index.html'), es2021InlineHtml, 'utf8')
        const inlinePrep = runPrepareRelease(ws.tmpRoot)
        expect(inlinePrep.status).not.toBe(0)
      } finally {
        ws.cleanupWorkspace()
      }
    })

    it('Round 3 #2: rejects #app inside <template>, <noscript>, or nested element in both verify-bundle.mjs (parse5 scriptingEnabled) and prepare-release.ps1', () => {
      const makeHtmlWithBody = (bodyInner: string) => [
        '<!DOCTYPE html>',
        '<html><head>',
        '<script>if (typeof globalThis === "undefined") window.globalThis = window;</script>',
        '<script src="$WEBAPIS/webapis/webapis.js"></script>',
        '<script defer src="./assets/index-test1234.js"></script>',
        `</head><body>${bodyInner}</body></html>`
      ].join('\n')

      const templateHtml = makeHtmlWithBody('<template><div id="app"></div></template>')
      const noscriptHtml = makeHtmlWithBody('<noscript><div id="app"></div></noscript>')
      const nestedHtml = makeHtmlWithBody('<section><div id="app"></div></section>')
      const duplicateHtml = makeHtmlWithBody('<div id="app"></div><div id="app"></div>')

      for (const badHtml of [templateHtml, noscriptHtml, nestedHtml, duplicateHtml]) {
        const res = verifyBuiltHtml(badHtml)
        expect(res.errors.some(e => e.includes('body > <div id="app">'))).toBe(true)
      }

      // Verify both <template> and <noscript> fail verifyDistBundle AND full prepare-release.ps1 -SkipBuild!
      const ws = createSyntheticReleaseWorkspace()
      try {
        for (const badHtml of [templateHtml, noscriptHtml]) {
          writeFileSync(join(ws.distDir, 'index.html'), badHtml, 'utf8')
          const distRes = verifyDistBundle(ws.tmpRoot, { distDir: ws.distDir })
          expect(distRes.ok).toBe(false)
          expect(distRes.errors.some(e => e.includes('body > <div id="app">'))).toBe(true)

          const prepRes = runPrepareRelease(ws.tmpRoot)
          expect(prepRes.status).not.toBe(0)
        }
      } finally {
        ws.cleanupWorkspace()
      }
    })
  })

  describe('Finding #14 (#72): Release CI binds tag strictly to package version and commit SHA', () => {
    it('rejects mismatched tag v9.9.9 (both via -ExpectedTag and GITHUB_REF_TYPE=tag env) and verifies CI workflow flags', () => {
      const ciYaml = readFileSync(resolve(ROOT, '.github/workflows/ci.yml'), 'utf8')
      expect(ciYaml).toContain('-ExpectedTag "${{ github.ref_name }}"')
      expect(ciYaml).toContain('-ExpectedCommit "${{ github.sha }}"')

      const ws = createSyntheticReleaseWorkspace()
      try {
        // Explicit -ExpectedTag v9.9.9 -> MUST FAIL
        const badArg = runPrepareRelease(ws.tmpRoot, ['-ExpectedTag', 'v9.9.9'])
        expect(badArg.status).not.toBe(0)
        expect(badArg.stdout + badArg.stderr).toContain("Release tag 'v9.9.9' does not match package.json version '0.3.0'")

        // CI env GITHUB_REF_TYPE=tag + GITHUB_REF_NAME=v9.9.9 without explicit flag -> MUST FAIL
        const badEnv = runPrepareRelease(ws.tmpRoot, [], { GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v9.9.9' })
        expect(badEnv.status).not.toBe(0)
        expect(badEnv.stdout + badEnv.stderr).toContain("Release tag 'v9.9.9' does not match package.json version '0.3.0'")

        // Exact matching tag v0.3.0 -> PASS
        const okTag = runPrepareRelease(ws.tmpRoot, ['-ExpectedTag', 'v0.3.0'])
        expect(okTag.status).toBe(0)
        expect(existsSync(join(ws.tmpRoot, 'artifacts/KinoWatch-0.3.0-build.zip'))).toBe(true)
        expect(existsSync(join(ws.tmpRoot, 'artifacts/KinoWatch-0.3.0-build.zip.sha256'))).toBe(true)
      } finally {
        ws.cleanupWorkspace()
      }
    })
  })

  describe('Finding #16 (#74): Anonymous default export caught by ESLint Preact hooks rule & bundle size delta reported', () => {
    it('flags conditional/post-return hooks inside anonymous `export default function` and reports raw/gzip deltas', async () => {
      const eslint = new ESLint({ cwd: ROOT })
      const badFixture = [
        "import { useState } from 'preact/hooks'",
        'export default function({ show }: { show: boolean }) {',
        '  if (!show) return null',
        '  const [v] = useState(1)',
        '  return <div>{v}</div>',
        '}'
      ].join('\n')

      const [lintResult] = await eslint.lintText(badFixture, {
        filePath: resolve(ROOT, 'src/screens/SettingsScreen.tsx')
      })
      const hookError = lintResult.messages.find(m => m.ruleId === 'preact-hooks/rules-of-hooks')
      expect(hookError).toBeDefined()
      expect(hookError?.severity).toBe(2)

      // Verify bundle delta formatting & metrics calculation
      expect(formatDelta(1024, 10240)).toContain('+1.00 KiB')
      expect(formatDelta(1024, 10240)).toContain('+10.00%')
      expect(formatDelta(-512, 1024)).toContain('-0.50 KiB')
      expect(formatDelta(-512, 1024)).toContain('-50.00%')

      const ws = createSyntheticReleaseWorkspace()
      try {
        const res = verifyDistBundle(ws.tmpRoot, {
          distDir: ws.distDir,
          baselineRawBytes: 100,
          baselineGzipBytes: 50
        })
        expect(res.ok).toBe(true)
        expect(res.metrics).not.toBeNull()
        expect(res.metrics!.rawDeltaBytes).toBe(res.metrics!.totalRawBytes - 100)
        expect(res.metrics!.gzipDeltaBytes).toBe(res.metrics!.totalGzipBytes - 50)
      } finally {
        ws.cleanupWorkspace()
      }
    })
  })

  describe('Finding #17 (#73): Docs accurately describe published 0.3.0 release archive and OK vs Play/Pause prompts', () => {
    it('documents published v0.3.0 release archive alongside from-source build and separates OK from Play/Pause in README/USAGE', () => {
      const readme = readFileSync(resolve(ROOT, 'README.md'), 'utf8')
      const install = readFileSync(resolve(ROOT, 'docs/INSTALL.md'), 'utf8')
      const usage = readFileSync(resolve(ROOT, 'docs/USAGE.md'), 'utf8')

      expect(readme).toContain('Текущий выпуск — `v0.3.0`')
      expect(readme).toContain('KinoWatch-0.3.0-build.zip')
      expect(readme).not.toContain('ещё не опубликована в Releases')
      expect(install).toContain('KinoWatch-0.3.0-build.zip')
      expect(install).not.toContain('до публикации в Releases')

      // OK handles IntroDB/CDN prompts; Play / Pause pauses/resumes without triggering prompts
      expect(readme).not.toContain('| OK / Play-Pause |')
      expect(usage).not.toContain('| OK / Play-Pause |')
      expect(readme).toContain('| OK |')
      expect(readme).toContain('| Play / Pause |')
      expect(usage).toContain('| OK |')
      expect(usage).toContain('| Play / Pause |')
    })
  })
})
