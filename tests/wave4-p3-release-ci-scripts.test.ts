import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  verifyBuiltJsBundle,
  verifyBuiltCss,
  verifyBuiltHtml,
  verifyWidgetConfig
} from '../scripts/verify-bundle.mjs'
import {
  assertLoopbackBaseUrl,
  shouldInjectAuthForContext,
  createSyntheticApiFixtures
} from '../scripts/capture-screenshots.mjs'
import {
  validateDiagnosticEvent,
  resolveCorsOrigin,
  createDiagnosticsServer
} from '../scripts/tv-diagnostics.mjs'
import { sanitizeDiagnosticPayload, scrubDiagnosticText } from '../src/tizen/diagnostics'

const ROOT = resolve(__dirname, '..')

describe('Wave 4 P3 (#72-#79): Version 0.3.0, ES2019/CSS AST Gate & Hardened Scripts', () => {
  describe('#72: Consistent 0.3.0 version & safe in-place TV upgrade identity', () => {
    it('matches version 0.3.0 across package.json, package-lock.json, and tizen-meta/config.xml without changing app ID/package', () => {
      const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'))
      const lock = JSON.parse(readFileSync(resolve(ROOT, 'package-lock.json'), 'utf8'))
      const cfg = readFileSync(resolve(ROOT, 'tizen-meta/config.xml'), 'utf8')

      expect(pkg.version).toBe('0.3.0')
      expect(lock.version).toBe('0.3.0')
      expect(lock.packages[''].version).toBe('0.3.0')
      expect(cfg).toContain('version="0.3.0"')
      expect(cfg).toContain('id="KinoWatch1.App"')
      expect(cfg).toContain('package="KinoWatch1"')
      expect(cfg).toContain('required_version="5.5"')
      expect(cfg).toContain('<content src="index.html"/>')
    })
  })

  describe('#74: Production bundle ES2019 JS AST, PostCSS Chrome 69 CSS AST, HTML & config.xml gate', () => {
    it('accepts ES2019 IIFE including hls.js ternary ?.5 and rejects ES2020 optional chaining, nullish coalescing, and webOS leakage', () => {
      const validIife = '(function(){"use strict";var s=document.createElement("style");s.textContent=`.app{display:flex;margin-right:12px}`;var x=1?.5:.75;console.log(x);})();'
      const ok = verifyBuiltJsBundle(validIife, 'index.js')
      expect(ok.errors).toEqual([])
      expect(ok.embeddedCss).toEqual(['.app{display:flex;margin-right:12px}'])

      const optChain = '(function(){var a={};return a?.b;})();'
      expect(verifyBuiltJsBundle(optChain, 'bad-opt.js').errors.join('\n')).toMatch(/Acorn AST parse failed/i)

      const nullish = '(function(){var a=null;return a ?? 1;})();'
      expect(verifyBuiltJsBundle(nullish, 'bad-nullish.js').errors.join('\n')).toMatch(/Acorn AST parse failed/i)

      const leaked = '(function(){window.PalmSystem&&launchNativePlayer("luna://com.webos");})();'
      const leakedRes = verifyBuiltJsBundle(leaked, 'leaked.js')
      expect(leakedRes.errors.some(e => e.includes('PalmSystem'))).toBe(true)
      expect(leakedRes.errors.some(e => e.includes('launchNativePlayer'))).toBe(true)
      expect(leakedRes.errors.some(e => e.includes('luna://'))).toBe(true)

      const diagLeak = '(function(){fetch("http://192.0.2.5:8767/event");})();'
      expect(verifyBuiltJsBundle(diagLeak, 'diag.js').errors.some(e => e.includes('diagnostic receiver URL'))).toBe(true)
    })

    it('validates CSS via PostCSS AST and rejects aspect-ratio, gap, :has(), inset, overflow-wrap: anywhere, and .remote-debug', () => {
      const clean = verifyBuiltCss('.movie-grid{display:flex;margin-right:22px}.title{overflow-wrap:break-word}', 'clean.css')
      expect(clean.errors).toEqual([])
      expect(clean.ruleCount).toBe(2)

      const forbiddenCss = [
        '.poster{aspect-ratio:2/3}',
        '.row{display:flex;gap:12px;row-gap:8px;column-gap:8px}',
        '.card:has(.badge){color:#fff}',
        '.overlay{position:fixed;inset:0}',
        '.desc{overflow-wrap:anywhere}',
        '.remote-debug{display:block}'
      ].join('\n')
      const bad = verifyBuiltCss(forbiddenCss, 'bad.css')
      expect(bad.errors.some(e => e.includes('aspect-ratio'))).toBe(true)
      expect(bad.errors.some(e => e.includes('"gap:'))).toBe(true)
      expect(bad.errors.some(e => e.includes('row-gap'))).toBe(true)
      expect(bad.errors.some(e => e.includes('column-gap'))).toBe(true)
      expect(bad.errors.some(e => e.includes(':has()'))).toBe(true)
      expect(bad.errors.some(e => e.includes('"inset:'))).toBe(true)
      expect(bad.errors.some(e => e.includes('overflow-wrap: anywhere'))).toBe(true)
      expect(bad.errors.some(e => e.includes('.remote-debug'))).toBe(true)
    })

    it('verifies dist/index.html attributes and script ordering', () => {
      const validHtml = `<!DOCTYPE html><html><head>
        <script>if (typeof globalThis === 'undefined') window.globalThis = window;</script>
        <script src="$WEBAPIS/webapis/webapis.js"></script>
        <script defer src="./assets/index-abc123.js"></script>
      </head><body><div id="app"></div></body></html>`
      expect(verifyBuiltHtml(validHtml).errors).toEqual([])

      const badHtml = `<!DOCTYPE html><html><head>
        <script src="$WEBAPIS/webapis/webapis.js"></script>
        <script>if (typeof globalThis === 'undefined') window.globalThis = window;</script>
        <script type="module" crossorigin src="./assets/index-abc123.js"></script>
      </head><body></body></html>`
      const badRes = verifyBuiltHtml(badHtml)
      expect(badRes.errors.some(e => e.includes('crossorigin'))).toBe(true)
      expect(badRes.errors.some(e => e.includes('type="module"'))).toBe(true)
      expect(badRes.errors.some(e => e.includes('defer'))).toBe(true)
      expect(badRes.errors.some(e => e.includes('script order'))).toBe(true)
    })

    it('verifies dist/config.xml matches package version and Tizen app identity', () => {
      const goodXml = '<widget version="0.3.0"><tizen:application id="KinoWatch1.App" package="KinoWatch1" required_version="5.5"/><content src="index.html"/></widget>'
      expect(verifyWidgetConfig(goodXml, goodXml, '0.3.0').errors).toEqual([])

      const badXml = '<widget version="0.2.2"><tizen:application id="Wrong.App" package="Wrong" required_version="6.0"/><content src="other.html"/></widget>'
      const bad = verifyWidgetConfig(badXml, goodXml, '0.3.0')
      expect(bad.errors.length).toBeGreaterThanOrEqual(4)
    })
  })

  describe('#75 & #76: Hardened prepare-release.ps1 & package-tizen.ps1 invariants', () => {
    it('enforces strict allowlist staging (never .cursor), -Force scan, and isolated temp packaging', () => {
      const prepareSrc = readFileSync(resolve(ROOT, 'scripts/prepare-release.ps1'), 'utf8')
      expect(prepareSrc).not.toMatch(/Copy-Item[^`r`n]*\.cursor/)
      expect(prepareSrc).toContain('-Force')
      expect(prepareSrc).toContain('ExtractToDirectory')
      expect(prepareSrc).toContain('CommitSha')

      const packageSrc = readFileSync(resolve(ROOT, 'scripts/package-tizen.ps1'), 'utf8')
      const parsersSrc = readFileSync(resolve(ROOT, 'scripts/tizen-sdk-parsers.ps1'), 'utf8')
      expect(packageSrc).toContain('GetTempPath()')
      expect(packageSrc).toContain('kw-pkg-')
      expect(packageSrc).toContain('Resolve-VerifiedWgtArtifact')
      expect(parsersSrc).toContain('-File -Force')
      expect(parsersSrc).toContain('$widgets.Count -ne 1')
      expect(parsersSrc).toContain('-cne')
      expect(parsersSrc).toContain('ZipFile]::OpenRead')
    })
  })

  describe('#77: Tizen SDK / SDB output parsers (pure PowerShell, zero TV contact)', () => {
    const parserScript = resolve(ROOT, 'scripts/tizen-sdk-parsers.ps1')

    function runPsParserCheck(cases: Array<{ fn: string; args: Record<string, string | number> }>): boolean[] {
      const payload = JSON.stringify(cases)
      const psCmd = `
        $ErrorActionPreference = 'Stop'
        . '${parserScript.replace(/'/g, "''")}'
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
      const stdout = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCmd], {
        encoding: 'utf8'
      }).trim()
      return JSON.parse(stdout) as boolean[]
    }

    it('rejects disconnected, unsuccessful, wrong serial/appId, and ambiguous outputs while accepting exact confirmations', () => {
      const results = runPsParserCheck([
        // SDB connect cases
        { fn: 'connect', args: { Output: 'connected to 192.0.2.10:26101', Serial: '192.0.2.10:26101', ExitCode: 0 } },
        { fn: 'connect', args: { Output: 'already connected to 192.0.2.10:26101', Serial: '192.0.2.10:26101', ExitCode: 0 } },
        { fn: 'connect', args: { Output: 'disconnected from 192.0.2.10:26101', Serial: '192.0.2.10:26101', ExitCode: 0 } },
        { fn: 'connect', args: { Output: 'connected to 192.0.2.99:26101', Serial: '192.0.2.10:26101', ExitCode: 0 } },
        { fn: 'connect', args: { Output: 'cannot connect to 192.0.2.10:26101', Serial: '192.0.2.10:26101', ExitCode: 0 } },
        { fn: 'connect', args: { Output: 'sdb daemon started', Serial: '192.0.2.10:26101', ExitCode: 0 } },
        // Tizen install cases
        { fn: 'install', args: { Output: 'Installed the package: Id(KinoWatch1.App), Version(0.3.0)\nTizen application is successfully installed.', AppId: 'KinoWatch1.App', ExitCode: 0 } },
        { fn: 'install', args: { Output: 'Installation was unsuccessful.', AppId: 'KinoWatch1.App', ExitCode: 0 } },
        { fn: 'install', args: { Output: 'Installed the package: Id(OtherApp.App), Version(1.0.0)\nTizen application is successfully installed.', AppId: 'KinoWatch1.App', ExitCode: 0 } },
        { fn: 'install', args: { Output: 'Total time: 00:00:02.100', AppId: 'KinoWatch1.App', ExitCode: 0 } },
        { fn: 'install', args: { Output: 'Error: failed to install KinoWatch1.App', AppId: 'KinoWatch1.App', ExitCode: 0 } },
        // Tizen run cases (realistic anonymized target-bound output)
        { fn: 'run', args: { Output: 'Application KinoWatch1.App is successfully launched.', AppId: 'KinoWatch1.App', ExitCode: 0 } },
        { fn: 'run', args: { Output: 'Launch unsuccessful', AppId: 'KinoWatch1.App', ExitCode: 0 } },
        { fn: 'run', args: { Output: 'Done.', AppId: 'KinoWatch1.App', ExitCode: 0 } }
      ])

      expect(results).toEqual([
        true,  // connected to target serial
        true,  // already connected to target serial
        false, // disconnected!
        false, // wrong serial!
        false, // cannot connect!
        false, // ambiguous!
        true,  // exact install confirmation for KinoWatch1.App
        false, // unsuccessful!
        false, // wrong app ID!
        false, // ambiguous!
        false, // explicit Error/failed!
        true,  // successfully launched
        false, // unsuccessful!
        false  // ambiguous!
      ])
    })
  })

  describe('#78: capture-screenshots.mjs loopback origin & top-frame guard + synthetic fixtures', () => {
    it('allows only loopback HTTP origins and rejects external hosts, credentials, and iframes', () => {
      expect(assertLoopbackBaseUrl('http://127.0.0.1:4173')).toBe('http://127.0.0.1:4173')
      expect(assertLoopbackBaseUrl('http://localhost:5173/path')).toBe('http://localhost:5173')

      expect(() => assertLoopbackBaseUrl('https://evil.example')).toThrow()
      expect(() => assertLoopbackBaseUrl('http://192.168.1.50:4173')).toThrow()
      expect(() => assertLoopbackBaseUrl('http://127.0.0.1.evil.test:4173')).toThrow()
      expect(() => assertLoopbackBaseUrl('http://user:pass@127.0.0.1:4173')).toThrow()

      expect(shouldInjectAuthForContext({ isTopFrame: true, origin: 'http://127.0.0.1:4173', expectedOrigin: 'http://127.0.0.1:4173' })).toBe(true)
      expect(shouldInjectAuthForContext({ isTopFrame: false, origin: 'http://127.0.0.1:4173', expectedOrigin: 'http://127.0.0.1:4173' })).toBe(false)
      expect(shouldInjectAuthForContext({ isTopFrame: true, origin: 'https://evil.example', expectedOrigin: 'http://127.0.0.1:4173' })).toBe(false)

      const fixtures = createSyntheticApiFixtures()
      expect(fixtures.movies.length).toBeGreaterThan(0)
      expect(fixtures.movies[0].posters.medium).toMatch(/^data:image\/svg\+xml;base64,/)
    })
  })

  describe('#79: Diagnostics per-event schema, URL/header scrubbing, CORS & one-time session token', () => {
    it('preserves live/VOD switch fields, rejects unknown events/bad enums, and scrubs URLs and headers', () => {
      expect(sanitizeDiagnosticPayload('live-engine-fallback', { from: 'mse', to: 'avplay', extra: 'drop' }))
        .toEqual({ event: 'live-engine-fallback', from: 'mse', to: 'avplay' })
      expect(sanitizeDiagnosticPayload('live-reconnect', { attempt: 2, engine: 'avplay', refresh: true }))
        .toEqual({ event: 'live-reconnect', attempt: 2, engine: 'avplay', refresh: true })
      expect(sanitizeDiagnosticPayload('live-level-fallback', { from: 3, to: 1, status: 403 }))
        .toEqual({ event: 'live-level-fallback', from: 3, to: 1, status: 403 })
      expect(sanitizeDiagnosticPayload('reconnect', { attempt: 1, resume: 120.5, engine: 'mse', refresh: true, stage: 'preparing', elapsedMs: 2400 }))
        .toEqual({ event: 'reconnect', attempt: 1, resume: 120.5, engine: 'mse', refresh: true, stage: 'preparing', elapsedMs: 2400 })

      // Unknown event rejected
      expect(sanitizeDiagnosticPayload('arbitrary-event', { foo: 'bar' })).toBeNull()
      expect(validateDiagnosticEvent({ event: 'arbitrary-event', foo: 'bar' })).toBeNull()

      // URLs and headers scrubbed client-side and server-side
      const scrubbed = scrubDiagnosticText('Failed https://cdn.secret.test/hls/master.m3u8?token=abc Authorization: Bearer xyz123')
      expect(scrubbed).not.toContain('cdn.secret.test')
      expect(scrubbed).not.toContain('xyz123')
      expect(scrubbed).toContain('[redacted-url]')

      // Unsafe/redacted error.code strings are dropped strictly by safe-code validation (#79),
      // while known codes like PLAYER_ERROR_* and AVPlay(method): CODE are preserved.
      const serverChecked = validateDiagnosticEvent({
        event: 'error',
        code: 'AVPlay https://cdn.secret.test/video.m3u8?sig=999 Authorization: Bearer secret',
        state: 'PLAYING',
        stage: 'preparing',
        injected: 'ignored'
      })
      expect(serverChecked).toEqual({
        event: 'error',
        state: 'PLAYING',
        stage: 'preparing'
      })
      expect(validateDiagnosticEvent({
        event: 'error',
        code: 'PLAYER_ERROR_CONNECTION_FAILED',
        state: 'PLAYING',
        stage: 'preparing'
      })).toEqual({
        event: 'error',
        code: 'PLAYER_ERROR_CONNECTION_FAILED',
        state: 'PLAYING',
        stage: 'preparing'
      })

      // CORS rejects wildcard and arbitrary external origins
      expect(resolveCorsOrigin('*')).toBeNull()
      expect(resolveCorsOrigin('https://evil.example')).toBeNull()
      expect(resolveCorsOrigin('http://127.0.0.1:4173')).toBe('http://127.0.0.1:4173')
    })

    it('enforces one-time session token, explicit CORS origin, and schema validation over loopback HTTP', async () => {
      const received: Array<Record<string, unknown>> = []
      const token = '0123456789abcdef0123456789abcdef'
      const server = createDiagnosticsServer({
        tvAddress: '127.0.0.1',
        sessionToken: token,
        onEntry: (entry) => received.push(entry)
      })

      await new Promise<void>((res) => server.listen(0, '127.0.0.1', () => res()))
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      const base = `http://127.0.0.1:${port}`

      try {
        // Disallowed origin -> 403
        const badOriginRes = await fetch(`${base}/event`, {
          method: 'POST',
          headers: {
            Origin: 'https://evil.example',
            'Content-Type': 'application/json',
            'X-Kinowatch-Diag-Token': token
          },
          body: JSON.stringify({ event: 'live-engine-fallback', from: 'mse', to: 'avplay' })
        })
        expect(badOriginRes.status).toBe(403)
        expect(badOriginRes.headers.get('access-control-allow-origin')).toBeNull()

        // Missing/wrong token -> 401
        const badTokenRes = await fetch(`${base}/event`, {
          method: 'POST',
          headers: {
            Origin: 'http://127.0.0.1:4173',
            'Content-Type': 'application/json',
            'X-Kinowatch-Diag-Token': 'wrong-token'
          },
          body: JSON.stringify({ event: 'live-engine-fallback', from: 'mse', to: 'avplay' })
        })
        expect(badTokenRes.status).toBe(401)

        // Valid request with matching token + allowlisted origin -> 204 and fields preserved!
        const okRes = await fetch(`${base}/event`, {
          method: 'POST',
          headers: {
            Origin: 'http://127.0.0.1:4173',
            'Content-Type': 'application/json',
            'X-Kinowatch-Diag-Token': token
          },
          body: JSON.stringify({ event: 'live-reconnect', attempt: 1, engine: 'mse', refresh: true, unknownField: 'drop' })
        })
        expect(okRes.status).toBe(204)
        expect(okRes.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:4173')
        expect(received.length).toBe(1)
        expect(received[0]).toMatchObject({ event: 'live-reconnect', attempt: 1, engine: 'mse', refresh: true })
        expect(received[0].unknownField).toBeUndefined()
      } finally {
        await new Promise<void>((res) => server.close(() => res()))
      }
    })
  })
})
