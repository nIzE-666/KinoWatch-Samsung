#!/usr/bin/env node
/**
 * Capture GitHub README screenshots via Playwright (1920x1080).
 *
 * Security (#78):
 *   - Defaults to synthetic offline/mock API fixtures so zero real KinoPub tokens
 *     are ever required or written to disk.
 *   - Real capture mode requires explicit opt-in (`KPUPPY_REAL_AUTH=1`), restricts
 *     BASE_URL strictly to a loopback origin (127.0.0.1 / localhost / [::1]),
 *     guards localStorage injection with `window === window.top && location.origin === expectedOrigin`,
 *     and keeps real tokens strictly in memory (never persisting plaintext JSON by default).
 *
 * Usage:
 *   npm run capture:screenshots
 *   KPUPPY_REAL_AUTH=1 KPUPPY_BASE_URL=http://127.0.0.1:4173 npm run capture:screenshots
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import { setTimeout as sleep } from 'node:timers/promises'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const OUT_DIR = resolve(ROOT, '.github/screenshots')
const TOKENS_PATH = resolve(ROOT, '.kpuppy-tokens.json')
const DEFAULT_BASE_URL = 'http://127.0.0.1:4173'
const VIEWPORT = { width: 1920, height: 1080 }
const API = 'https://api.service-kp.com'
const CLIENT_ID = 'xbmc'
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

/**
 * Strictly enforce that BASE_URL is an HTTP loopback origin without credentials (#78).
 * Throws on any external host, HTTPS remote origin, userinfo, or malformed URL.
 */
export function assertLoopbackBaseUrl(rawUrl) {
  let parsed
  try {
    parsed = new URL(String(rawUrl || '').trim())
  } catch {
    throw new Error(`Invalid BASE_URL: ${rawUrl}`)
  }
  if (parsed.protocol !== 'http:') {
    throw new Error(`BASE_URL must use http:// loopback origin, got ${parsed.protocol}`)
  }
  if (parsed.username || parsed.password) {
    throw new Error('BASE_URL must not contain credentials')
  }
  const host = parsed.hostname.toLowerCase()
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(`Refusing non-loopback BASE_URL host "${parsed.hostname}" to prevent token leakage`)
  }
  return parsed.origin
}

/**
 * Pure origin/top-frame guard evaluated inside browser init scripts before writing tokens (#78).
 */
export function shouldInjectAuthForContext(ctx) {
  return Boolean(ctx && ctx.isTopFrame === true && typeof ctx.origin === 'string' && ctx.origin === ctx.expectedOrigin)
}

function createSyntheticPosterDataUrl(title, bgA, bgB) {
  const safeTitle = String(title || 'KinoWatch').replace(/[<>&"']/g, '')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="720" viewBox="0 0 480 720"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bgA}"/><stop offset="100%" stop-color="${bgB}"/></linearGradient></defs><rect width="480" height="720" fill="url(#g)"/><text x="32" y="640" fill="#ffffff" font-family="sans-serif" font-size="34" font-weight="700">${safeTitle}</text></svg>`
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`
}

export function createSyntheticApiFixtures() {
  const palettes = [
    ['#1d3557', '#457b9d'],
    ['#2b2d42', '#8d99ae'],
    ['#3c096c', '#7b2cbf'],
    ['#1b4332', '#40916c'],
    ['#590d22', '#a4133c'],
    ['#3d405b', '#e07a5f']
  ]
  const makeItem = (id, title, type = 'movie', year = 2025) => {
    const [a, b] = palettes[id % palettes.length]
    const poster = createSyntheticPosterDataUrl(title, a, b)
    return {
      id,
      title,
      type,
      year,
      plot: 'Synthetic offline fixture item for README screenshot capture.',
      posters: { small: poster, medium: poster, big: poster },
      rating: 8.4,
      imdb_rating: 8.2,
      kinopoisk_rating: 8.5,
      rating_percentage: 92,
      quality: 2160,
      views: 15000,
      countries: [{ id: 1, title: 'Demo' }],
      genres: [{ id: 1, title: 'Sci-Fi' }],
      cast: 'Alex Mercer, Dana Sterling',
      director: 'Jordan Hale',
      videos: [
        {
          id: id * 10,
          number: 1,
          title,
          duration: 5400,
          files: [
            {
              quality: '1080p',
              url: {
                hls: 'http://127.0.0.1:4173/synthetic-stream.m3u8',
                http: 'http://127.0.0.1:4173/synthetic-stream.mp4'
              }
            }
          ],
          audios: [{ index: 0, lang: 'rus', type: { title: 'Dub', short_title: 'Dub' }, author: { title: 'Studio' } }],
          subtitles: []
        }
      ]
    }
  }
  const movies = Array.from({ length: 12 }, (_, i) => makeItem(100 + i, `Sample Film ${i + 1}`, 'movie', 2020 + (i % 6)))
  const series = Array.from({ length: 8 }, (_, i) => makeItem(200 + i, `Sample Series ${i + 1}`, 'serial', 2021 + (i % 5)))
  const allById = new Map([...movies, ...series].map(item => [item.id, item]))

  return {
    movies,
    series,
    resolve(pathname) {
      if (pathname.startsWith('/v1/types')) {
        return { items: [{ id: 'movie', title: 'Movies' }, { id: 'serial', title: 'Series' }] }
      }
      if (pathname.startsWith('/v1/genres') || pathname.startsWith('/v1/countries') || pathname.startsWith('/v1/subtitles')) {
        return { items: [] }
      }
      if (pathname.startsWith('/v1/device/info')) {
        return {
          device: {
            id: 1,
            title: 'KinoWatch Demo',
            settings: {
              support4k: 1,
              supportHevc: 0,
              supportHdr: 0,
              supportSsl: 1,
              mixedPlaylist: 0,
              serverLocation: [{ id: 1, label: 'Demo CDN', selected: 1 }],
              streamingType: [{ id: 1, label: 'HLS', selected: 1 }]
            }
          }
        }
      }
      if (pathname.startsWith('/v1/user')) {
        return { user: { username: 'demo', subscription: { active: true, days: 365 } } }
      }
      if (pathname.startsWith('/v1/watching')) {
        return { items: movies.slice(0, 4) }
      }
      const itemMatch = pathname.match(/^\/v1\/items\/(\d+)$/)
      if (itemMatch) {
        const found = allById.get(Number(itemMatch[1])) || movies[0]
        return { item: found }
      }
      if (pathname.startsWith('/v1/items/similar')) {
        return { items: movies.slice(1, 7) }
      }
      if (pathname.startsWith('/v1/items/media-links')) {
        return {
          files: movies[0].videos[0].files,
          audios: movies[0].videos[0].audios,
          subtitles: []
        }
      }
      if (pathname.startsWith('/v1/items')) {
        return {
          items: pathname.includes('serial') ? series : movies,
          pagination: { current: 1, total: 1, total_items: movies.length, perpage: 48 }
        }
      }
      if (pathname.startsWith('/v1/bookmarks')) {
        return { items: [] }
      }
      return { items: [], status: 200 }
    }
  }
}

function loadPublicClientSecret() {
  // Note: KinoPub public OAuth client secret is public in the client bundle;
  // never pass private server secrets into VITE_* variables (#78).
  try {
    const env = readFileSync(resolve(ROOT, '.env'), 'utf8')
    const m = env.match(/^VITE_CLIENT_SECRET=(.+)$/m)
    if (m) return m[1].trim().replace(/^['"]|['"]$/g, '')
  } catch {
    /* ignore */
  }
  return process.env.VITE_CLIENT_SECRET || 'cgg3gtifu46urtfp2zp1nqtba0k2ezxh'
}

function loadOptionalDiskTokens() {
  if (process.env.KPUPPY_PERSIST_TOKENS !== '1' || !existsSync(TOKENS_PATH)) return null
  try {
    const tokens = JSON.parse(readFileSync(TOKENS_PATH, 'utf8'))
    if (!tokens?.access || !tokens?.refresh || !tokens?.expiresAt) return null
    return tokens
  } catch {
    return null
  }
}

function maybePersistTokens(tokens) {
  if (process.env.KPUPPY_PERSIST_TOKENS !== '1') return
  writeFileSync(TOKENS_PATH, JSON.stringify(tokens, null, 2) + '\n', { mode: 0o600 })
  console.log(`Saved tokens -> ${TOKENS_PATH} (opt-in KPUPPY_PERSIST_TOKENS=1)`)
}

async function refreshTokens(refreshToken, clientSecret) {
  const body = `grant_type=refresh_token&client_id=${CLIENT_ID}&client_secret=${encodeURIComponent(clientSecret)}&refresh_token=${encodeURIComponent(refreshToken)}`
  const res = await fetch(`${API}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  })
  if (!res.ok) throw new Error(`refresh failed: ${res.status}`)
  const data = await res.json()
  return {
    access: data.access_token,
    refresh: data.refresh_token,
    expiresAt: Date.now() + data.expires_in * 1000,
  }
}

async function deviceCodeLogin(clientSecret) {
  const body = `grant_type=device_code&client_id=${CLIENT_ID}&client_secret=${encodeURIComponent(clientSecret)}`
  const res = await fetch(`${API}/oauth2/device`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  })
  if (!res.ok) throw new Error(`device code request failed: ${res.status}`)
  const data = await res.json()
  const code = data.code
  const userCode = data.user_code
  const uri = data.verification_uri || 'https://kino.pub/device'
  const interval = (data.interval || 5) * 1000
  const expiresAt = Date.now() + (data.expires_in || 300) * 1000

  console.log('\n========================================')
  console.log('Authorize KinoWatch for screenshots (in-memory session):')
  console.log(`  1. Open: ${uri}`)
  console.log(`  2. Enter code: ${userCode}`)
  console.log('========================================\n')

  while (Date.now() < expiresAt) {
    await sleep(interval)
    const pollBody = `grant_type=device_token&client_id=${CLIENT_ID}&client_secret=${encodeURIComponent(clientSecret)}&code=${encodeURIComponent(code)}`
    const poll = await fetch(`${API}/oauth2/device`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: pollBody,
    })
    if (poll.status === 400) {
      const err = await poll.json().catch(() => ({}))
      if (err.error === 'authorization_pending') {
        process.stdout.write('.')
        continue
      }
      if (err.error === 'slow_down') {
        await sleep(interval)
        continue
      }
      throw new Error(`device poll error: ${err.error || poll.status}`)
    }
    if (!poll.ok) throw new Error(`device poll failed: ${poll.status}`)
    const tok = await poll.json()
    console.log('\nAuthorized.')
    return {
      access: tok.access_token,
      refresh: tok.refresh_token,
      expiresAt: Date.now() + tok.expires_in * 1000,
    }
  }
  throw new Error('Device code expired before authorization')
}

async function ensureRealTokens() {
  if (process.env.KPUPPY_ACCESS_TOKEN && process.env.KPUPPY_REFRESH_TOKEN) {
    return {
      access: process.env.KPUPPY_ACCESS_TOKEN,
      refresh: process.env.KPUPPY_REFRESH_TOKEN,
      expiresAt: Date.now() + 3600_000,
    }
  }
  const clientSecret = loadPublicClientSecret()
  let tokens = loadOptionalDiskTokens()
  if (tokens) {
    if (tokens.expiresAt < Date.now() + 300_000) {
      try {
        tokens = await refreshTokens(tokens.refresh, clientSecret)
        maybePersistTokens(tokens)
      } catch (err) {
        console.warn('Token refresh failed, re-auth:', err.message)
        tokens = null
      }
    }
  }
  if (!tokens) {
    tokens = await deviceCodeLogin(clientSecret)
    maybePersistTokens(tokens)
  }
  return tokens
}

async function waitForServer(url, timeoutMs = 60_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok || res.status === 304) return
    } catch {
      /* retry */
    }
    await sleep(400)
  }
  throw new Error(`Server not ready: ${url}`)
}

/**
 * Start an in-process Vite preview server via the programmatic Vite API (#78).
 * Avoids spawning `npm.cmd` directly (which fails with `spawn EINVAL` on Windows Node 24+),
 * enforces `strictPort: true` so we never attach to an unrelated server, and guarantees the
 * returned handle is our own listening server.
 */
export async function startPreviewServer(options = {}) {
  const {
    baseUrl = process.env.KPUPPY_BASE_URL || DEFAULT_BASE_URL,
    externalServer = Boolean(process.env.KPUPPY_BASE_URL),
    forceBuild = process.env.KPUPPY_FORCE_BUILD === '1',
    rootDir = ROOT
  } = options
  if (externalServer) return null

  const parsed = new URL(baseUrl)
  const host = parsed.hostname === '[::1]' ? '::1' : parsed.hostname
  const port = parsed.port ? Number(parsed.port) : 4173
  const hasDist = existsSync(resolve(rootDir, 'dist/index.html'))
  const { build: viteBuild, preview: vitePreview } = await import('vite')

  if (!hasDist || forceBuild) {
    console.log('Building production bundle for screenshots...')
    await viteBuild({
      root: rootDir,
      configFile: resolve(rootDir, 'vite.config.ts'),
      logLevel: process.env.DEBUG ? 'info' : 'warn'
    })
  } else {
    console.log('Using existing dist/ for screenshots')
  }

  console.log(`Starting Vite preview on ${host}:${port} (strictPort)...`)
  const server = await vitePreview({
    root: rootDir,
    configFile: resolve(rootDir, 'vite.config.ts'),
    preview: {
      host,
      port,
      strictPort: true,
      open: false
    },
    logLevel: process.env.DEBUG ? 'info' : 'silent'
  })

  const addr = server.httpServer && typeof server.httpServer.address === 'function'
    ? server.httpServer.address()
    : null
  const actualPort = addr && typeof addr === 'object' ? addr.port : port
  const actualHost = host.includes(':') ? `[${host}]` : host
  const resolvedUrl = `http://${actualHost}:${actualPort}`

  return {
    url: resolvedUrl,
    server,
    async close() {
      await server.close()
    }
  }
}

async function injectScopedAuth(page, expectedOrigin, tokens) {
  await page.addInitScript(({ origin, tok }) => {
    // Strictly guard against leaking credentials to iframes or off-origin redirects (#78).
    if (window !== window.top || window.location.origin !== origin) return
    localStorage.setItem('kpuppy_tokens', JSON.stringify(tok))
    localStorage.setItem('kpuppy_language', 'ru')
    localStorage.setItem('kpuppy_device_defaults_applied', '1')
    localStorage.setItem('kinowatch_tizen_avc_hls_defaults_applied_v2', '1')
    localStorage.setItem(
      'kpuppy_settings',
      JSON.stringify({
        defaultQuality: '720p',
        playerType: 'builtin',
        showContinueWatching: true,
        pinSideMenu: false,
        enableIntroSkip: false,
        showEpisodeSchedule: false,
      })
    )
  }, { origin: expectedOrigin, tok: tokens })
}

async function installSyntheticRoutes(page) {
  const fixtures = createSyntheticApiFixtures()
  await page.route('https://api.service-kp.com/**', async (route) => {
    const reqUrl = new URL(route.request().url())
    const body = fixtures.resolve(reqUrl.pathname)
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    })
  })
  await page.route('https://api.tvmaze.com/**', route => route.fulfill({ status: 404, body: '{}' }))
  await page.route('https://api.introdb.app/**', route => route.fulfill({ status: 404, body: '{}' }))
}

async function waitForHome(page) {
  await page.waitForSelector('.movie-card img.movie-card-image', { timeout: 90_000 })
  await page.waitForFunction(() => {
    const imgs = [...document.querySelectorAll('.movie-card img.movie-card-image')]
    return imgs.some((img) => img.complete && img.naturalWidth > 40 && img.src && !img.src.endsWith('/'))
  }, { timeout: 90_000 })
  await sleep(1500)
}

async function capture(page, name) {
  mkdirSync(OUT_DIR, { recursive: true })
  const path = resolve(OUT_DIR, name)
  await page.screenshot({ path, type: 'png' })
  console.log(`Wrote ${path}`)
}

async function openTitleCard(page) {
  const popular = page.locator('.movie-row').nth(1).locator('.movie-card').first()
  if (await popular.count()) {
    await popular.click()
  } else {
    await page.locator('.movie-row .movie-card').first().click()
  }
  await page.waitForSelector('.item-summary .item-button-primary', { timeout: 30_000 })
  await sleep(1800)
}

const MENU_INDEX = {
  home: 0,
  search: 1,
  history: 2,
  movies: 3,
  series: 4,
  livetv: 9,
  collections: 10,
}

async function goMenu(page, menuId) {
  const index = MENU_INDEX[menuId]
  if (index == null) throw new Error(`Unknown menu: ${menuId}`)
  const items = page.locator('.side-menu-items > .side-menu-item')
  await items.nth(index).click()
  await sleep(1500)
}

async function goHome(page) {
  await goMenu(page, 'home')
  await waitForHome(page)
}

async function capturePlayer(page) {
  for (let n = 0; n < 4; n++) {
    if ((await page.locator('.category-grid .movie-card').count()) >= 2) break
    await page.keyboard.press('Backspace')
    await sleep(500)
  }
  if ((await page.locator('.category-grid .movie-card').count()) < 2) {
    await goMenu(page, 'movies')
    await page.waitForSelector('.category-grid .movie-card, .movie-card img.movie-card-image', { timeout: 45_000 })
    await sleep(1000)
  }

  const card = page.locator('.category-grid .movie-card, .movie-card').first()
  await card.click()
  await page.waitForSelector('.item-button-primary', { timeout: 20_000 })
  await sleep(900)
  await page.locator('.item-button-primary').first().click()
  await page.waitForSelector('.player-screen', { timeout: 20_000 })
  await sleep(2500)

  await page.addStyleTag({
    content: '.player-error, .player-error-title, .player-error-message, .player-error-url { display: none !important; }',
  })
  await page.keyboard.press('ArrowUp')
  await sleep(800)
  await capture(page, 'screen4.png')
}

async function run() {
  const baseUrl = process.env.KPUPPY_BASE_URL || DEFAULT_BASE_URL
  assertLoopbackBaseUrl(baseUrl)
  const useRealAuth = process.env.KPUPPY_REAL_AUTH === '1'
  const tokens = useRealAuth
    ? await ensureRealTokens()
    : { access: 'synthetic-demo-token', refresh: 'synthetic-demo-refresh', expiresAt: Date.now() + 86_400_000 }

  if (!useRealAuth) {
    console.log('Using synthetic offline API fixtures (set KPUPPY_REAL_AUTH=1 to opt into real account capture).')
  }

  const previewHandle = await startPreviewServer({ baseUrl })
  const effectiveUrl = previewHandle ? previewHandle.url : baseUrl
  const effectiveOrigin = assertLoopbackBaseUrl(effectiveUrl)
  try {
    await waitForServer(effectiveUrl)
    const browser = await chromium.launch({
      headless: true,
      args: ['--autoplay-policy=no-user-gesture-required'],
    })
    const context = await browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: 1,
    })
    const page = await context.newPage()
    if (!useRealAuth) {
      await installSyntheticRoutes(page)
    }
    await injectScopedAuth(page, effectiveOrigin, tokens)
    await page.goto(effectiveUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await waitForHome(page)

    const only = (process.env.KPUPPY_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean)
    const want = (n) => only.length === 0 || only.includes(String(n))

    if (want(1)) {
      await capture(page, 'screen1.png')
    }
    if (want(2)) {
      await openTitleCard(page)
      await capture(page, 'screen2.png')
    }
    if (want(3) || want(4)) {
      await goHome(page)
      await goMenu(page, 'movies')
      await page.waitForSelector('.movie-card img.movie-card-image', { timeout: 45_000 })
      await sleep(1500)
      if (want(3)) await capture(page, 'screen3.png')
    }
    if (want(4)) {
      await capturePlayer(page)
    }

    await browser.close()
    console.log('Done.')
  } finally {
    if (previewHandle) {
      await previewHandle.close()
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  run().catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
