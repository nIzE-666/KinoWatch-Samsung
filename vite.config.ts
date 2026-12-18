import { defineConfig } from 'vite'
import preact from '@preact/preset-vite'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import pkg from './package.json'

const REMOTE_DEBUG_NOOP_ID = '\0virtual:remote-debug-noop'

export default defineConfig(({ command }) => {
  const isTizenProdBuild = command === 'build' && process.env.KINOWATCH_TARGET !== 'webos'
  return {
    plugins: [
      {
        name: 'strip-remote-debug-and-tizen-dce',
        apply: 'build',
        enforce: 'pre',
        resolveId(source) {
          if (/(?:^|[\\/])components[\\/]RemoteDebugOverlay(?:\.tsx)?$/.test(source)) {
            return REMOTE_DEBUG_NOOP_ID
          }
          if (/(?:^|[\\/])styles[\\/]remote-debug\.css$/.test(source)) {
            return REMOTE_DEBUG_NOOP_ID
          }
          return null
        },
        load(id) {
          if (id === REMOTE_DEBUG_NOOP_ID) {
            return 'export function RemoteDebugOverlay() { return null }'
          }
          return null
        },
        transform(code, id) {
          if (!isTizenProdBuild) return null
          if (!/\.[cm]?[jt]sx?$/.test(id) || id.includes('node_modules')) return null
          if (!code.includes('__KINOWATCH_TIZEN_BUILD__')) return null
          return {
            code: code.replace(/\b__KINOWATCH_TIZEN_BUILD__\b/g, 'true'),
            map: null
          }
        }
      },
      preact(),
      {
        name: 'tizen-widget',
        closeBundle() {
          const config = readFileSync('tizen-meta/config.xml', 'utf-8')
            .replace(/(<widget\b[^>]*\bversion=")[^"]*(")/, `$1${pkg.version}$2`)
          writeFileSync('dist/config.xml', config)
          copyFileSync('tizen-meta/icon.png', 'dist/icon.png')
          copyFileSync('LICENSE', 'dist/LICENSE')
          copyFileSync('THIRD_PARTY_NOTICES.md', 'dist/THIRD_PARTY_NOTICES.md')
          mkdirSync('dist/licenses', { recursive: true })
          for (const dependency of ['preact', 'hls.js']) {
            copyFileSync(`node_modules/${dependency}/LICENSE`, `dist/licenses/${dependency.replace('/', '-').replace('@', '')}.txt`)
          }
          copyFileSync('licenses/APACHE-2.0.txt', 'dist/licenses/APACHE-2.0.txt')
          const htmlPath = 'dist/index.html'
          const html = readFileSync(htmlPath, 'utf-8')
            .replace(/\s+type="module"/g, '').replace(/\s+crossorigin/g, '')
            .replace('<script src="./assets/', '<script defer src="./assets/')
          writeFileSync(htmlPath, html)
        }
      }
    ],
    base: './',
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
      __TV_DIAGNOSTICS_URL__: JSON.stringify(process.env.KINOWATCH_DIAGNOSTICS_URL || ''),
      __KINOWATCH_TIZEN_BUILD__: JSON.stringify(isTizenProdBuild)
    },
    build: {
      target: 'chrome69',
      cssTarget: 'chrome69',
      outDir: 'dist',
      minify: 'esbuild',
      rollupOptions: { output: { manualChunks: undefined, format: 'iife' } }
    }
  }
})
