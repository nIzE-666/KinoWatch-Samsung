#!/usr/bin/env node
/**
 * Production bundle verification gate for Samsung Tizen 5.5 / Chromium 69 (#74).
 *
 * Verifies:
 *  1. Single built JS bundle parses cleanly as ES2019 classic script via Acorn AST,
 *     wraps code in a single IIFE, and contains zero webOS/dev-debug/diagnostics leakage.
 *  2. dist/index.html has 0 crossorigin, 0 type="module", and valid script order
 *     (globalThis polyfill -> $WEBAPIS/webapis/webapis.js -> single defer ./assets/ script).
 *  3. All bundled CSS (external .css, inline <style>, and JS-injected <style> strings)
 *     parses cleanly via PostCSS AST with 0 aspect-ratio, 0 gap/row-gap/column-gap,
 *     0 :has(), 0 inset, 0 overflow-wrap: anywhere, and 0 .remote-debug selectors.
 *  4. dist/config.xml and tizen-meta/config.xml match package.json version and keep
 *     KinoWatch1.App / KinoWatch1 / required_version="5.5" intact.
 *  5. Required license artifacts exist and raw/gzip bundle metrics are reported.
 */
import { existsSync, readdirSync, readFileSync, appendFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import * as acorn from 'acorn'
import postcss from 'postcss'

const FORBIDDEN_JS_TOKENS = [
  'PalmSystem',
  'launchNativePlayer',
  'luna://',
  '.remote-debug',
  '__TV_DIAGNOSTICS_URL__'
]

const DIAGNOSTICS_URL_RE = /https?:\/\/[^'"`\s]+:8767\/event\b/i

const FORBIDDEN_CSS_PROPS = new Set([
  'aspect-ratio',
  'gap',
  'row-gap',
  'column-gap',
  'grid-gap',
  'grid-row-gap',
  'grid-column-gap',
  'inset',
  'inset-block',
  'inset-block-start',
  'inset-block-end',
  'inset-inline',
  'inset-inline-start',
  'inset-inline-end'
])

function walkAst(node, visit) {
  if (!node || typeof node !== 'object') return
  visit(node)
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'range' || key === 'start' || key === 'end') continue
    const child = node[key]
    if (Array.isArray(child)) {
      for (const item of child) {
        if (item && typeof item.type === 'string') walkAst(item, visit)
      }
    } else if (child && typeof child.type === 'string') {
      walkAst(child, visit)
    }
  }
}

function isCreateStyleElementCall(node) {
  if (!node || node.type !== 'CallExpression') return false
  const callee = node.callee
  if (!callee || callee.type !== 'MemberExpression') return false
  const propName = callee.computed
    ? (callee.property.type === 'Literal' ? callee.property.value : null)
    : callee.property.name
  if (propName !== 'createElement') return false
  const arg0 = node.arguments && node.arguments[0]
  return Boolean(arg0 && arg0.type === 'Literal' && String(arg0.value).toLowerCase() === 'style')
}

function extractStaticString(node) {
  if (!node) return null
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis.map(q => q.value.cooked ?? q.value.raw).join('')
  }
  return null
}

function isIifeExpression(expr) {
  let target = expr
  if (target && target.type === 'UnaryExpression') {
    target = target.argument
  }
  if (!target || target.type !== 'CallExpression') return false
  const callee = target.callee
  return Boolean(
    callee &&
    (callee.type === 'FunctionExpression' || callee.type === 'ArrowFunctionExpression')
  )
}

/**
 * Parse and validate built JS bundle via Acorn ES2019 AST.
 * Returns { errors: string[], embeddedCss: string[] }.
 */
export function verifyBuiltJsBundle(jsSource, fileName = 'index.js') {
  const errors = []
  const embeddedCss = []

  let ast
  try {
    ast = acorn.parse(jsSource, {
      ecmaVersion: 2019,
      sourceType: 'script',
      allowHashBang: false
    })
  } catch (err) {
    errors.push(`${fileName}: ES2019 Acorn AST parse failed: ${err instanceof Error ? err.message : String(err)}`)
    return { errors, embeddedCss }
  }

  // Verify single IIFE (allowing esbuild top-level var helpers only).
  let iifeCount = 0
  for (const stmt of ast.body) {
    if (stmt.type === 'VariableDeclaration') continue
    if (stmt.type === 'ExpressionStatement' && isIifeExpression(stmt.expression)) {
      iifeCount += 1
      continue
    }
    errors.push(`${fileName}: unexpected top-level statement "${stmt.type}" outside single IIFE`)
  }
  if (iifeCount !== 1) {
    errors.push(`${fileName}: expected exactly 1 top-level IIFE, found ${iifeCount}`)
  }

  for (const token of FORBIDDEN_JS_TOKENS) {
    if (jsSource.includes(token)) {
      errors.push(`${fileName}: forbidden token "${token}" leaked into production bundle`)
    }
  }
  if (DIAGNOSTICS_URL_RE.test(jsSource)) {
    errors.push(`${fileName}: diagnostic receiver URL leaked into production bundle`)
  }

  // Track variables initialized to document.createElement('style') so injected CSS
  // textContent / innerHTML strings are extracted and verified through PostCSS AST.
  const styleVarNames = new Set()
  walkAst(ast, (node) => {
    if (node.type === 'VariableDeclarator' && node.id && node.id.type === 'Identifier') {
      if (isCreateStyleElementCall(node.init)) {
        styleVarNames.add(node.id.name)
      }
    } else if (
      node.type === 'AssignmentExpression' &&
      node.left &&
      node.left.type === 'Identifier' &&
      isCreateStyleElementCall(node.right)
    ) {
      styleVarNames.add(node.left.name)
    }
  })

  walkAst(ast, (node) => {
    if (
      node.type === 'AssignmentExpression' &&
      node.left &&
      node.left.type === 'MemberExpression' &&
      node.left.object &&
      node.left.object.type === 'Identifier' &&
      styleVarNames.has(node.left.object.name)
    ) {
      const propName = node.left.computed
        ? (node.left.property.type === 'Literal' ? node.left.property.value : null)
        : node.left.property.name
      if (propName === 'textContent' || propName === 'innerHTML' || propName === 'cssText') {
        const css = extractStaticString(node.right)
        if (css && css.trim()) embeddedCss.push(css)
      }
    }
  })

  return { errors, embeddedCss }
}

/**
 * Validate built CSS via PostCSS AST against Samsung Tizen 5.5 / Chromium 69 constraints.
 * Returns { errors: string[], ruleCount: number, declCount: number }.
 */
export function verifyBuiltCss(cssSource, fileName = 'bundle.css') {
  const errors = []
  let root
  try {
    root = postcss.parse(cssSource, { from: fileName })
  } catch (err) {
    errors.push(`${fileName}: PostCSS AST parse failed: ${err instanceof Error ? err.message : String(err)}`)
    return { errors, ruleCount: 0, declCount: 0 }
  }

  let ruleCount = 0
  let declCount = 0

  root.walkRules((rule) => {
    ruleCount += 1
    const sel = rule.selector || ''
    if (/:has\s*\(/i.test(sel)) {
      errors.push(`${fileName}: forbidden ":has()" selector: ${sel}`)
    }
    if (/\.remote-debug\b/.test(sel)) {
      errors.push(`${fileName}: forbidden ".remote-debug" selector leaked into production CSS: ${sel}`)
    }
  })

  root.walkDecls((decl) => {
    declCount += 1
    const prop = (decl.prop || '').toLowerCase()
    const value = (decl.value || '').trim().toLowerCase()
    if (FORBIDDEN_CSS_PROPS.has(prop)) {
      errors.push(`${fileName}: forbidden CSS property "${decl.prop}: ${decl.value}" (unsupported on Chrome 69)`)
    }
    if ((prop === 'overflow-wrap' || prop === 'word-wrap') && /\banywhere\b/.test(value)) {
      errors.push(`${fileName}: forbidden "${decl.prop}: ${decl.value}" (unsupported on Chrome 69)`)
    }
  })

  return { errors, ruleCount, declCount }
}

/**
 * Verify dist/index.html for Chrome 69 / Tizen 5.5 compatibility and strict script order.
 * Returns { errors: string[], inlineStyles: string[], scriptSrcs: string[] }.
 */
export function verifyBuiltHtml(htmlSource) {
  const errors = []
  const inlineStyles = []
  const scriptSrcs = []

  if (/\bcrossorigin\b/i.test(htmlSource)) {
    errors.push('dist/index.html: contains forbidden "crossorigin" attribute')
  }
  if (/\btype\s*=\s*["']module["']/i.test(htmlSource)) {
    errors.push('dist/index.html: contains forbidden type="module" attribute')
  }

  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
  const scripts = []
  let match
  while ((match = scriptRe.exec(htmlSource)) !== null) {
    const attrs = match[1] || ''
    const body = match[2] || ''
    const srcMatch = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i)
    const hasDefer = /\bdefer\b/i.test(attrs)
    scripts.push({ attrs, body, src: srcMatch ? srcMatch[1] : null, hasDefer })
    if (srcMatch) scriptSrcs.push(srcMatch[1])
  }

  const globalThisIdx = scripts.findIndex(s => !s.src && /\bglobalThis\b/.test(s.body))
  const webapisIdx = scripts.findIndex(s => s.src === '$WEBAPIS/webapis/webapis.js')
  const assetScripts = scripts
    .map((s, idx) => ({ ...s, idx }))
    .filter(s => s.src && /^\.\/assets\/index-[^"']+\.js$/i.test(s.src))

  if (globalThisIdx < 0) {
    errors.push('dist/index.html: missing inline globalThis polyfill script')
  }
  if (webapisIdx < 0) {
    errors.push('dist/index.html: missing $WEBAPIS/webapis/webapis.js script')
  }
  if (assetScripts.length !== 1) {
    errors.push(`dist/index.html: expected exactly 1 local ./assets/index-*.js script, found ${assetScripts.length}`)
  } else {
    const appScript = assetScripts[0]
    if (!appScript.hasDefer) {
      errors.push(`dist/index.html: app script "${appScript.src}" must include the defer attribute`)
    }
    if (globalThisIdx >= 0 && webapisIdx >= 0 && !(globalThisIdx < webapisIdx && webapisIdx < appScript.idx)) {
      errors.push('dist/index.html: script order must be globalThis polyfill -> $WEBAPIS/webapis/webapis.js -> defer app bundle')
    }
  }

  const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi
  while ((match = styleRe.exec(htmlSource)) !== null) {
    if (match[1] && match[1].trim()) inlineStyles.push(match[1])
  }

  return { errors, inlineStyles, scriptSrcs }
}

/**
 * Verify dist/config.xml and tizen-meta/config.xml version and Samsung TV app identity.
 */
export function verifyWidgetConfig(distConfigXml, sourceConfigXml, expectedVersion) {
  const errors = []

  const extractMeta = (xml, label) => {
    const widgetMatch = xml.match(/<widget\b([^>]*)>/i)
    const appMatch = xml.match(/<tizen:application\b([^>]*)\/?>/i)
    const contentMatch = xml.match(/<content\b([^>]*)\/?>/i)
    if (!widgetMatch) {
      errors.push(`${label}: missing <widget> element`)
      return null
    }
    if (!appMatch) {
      errors.push(`${label}: missing <tizen:application> element`)
      return null
    }
    const attr = (str, name) => {
      const m = str.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i'))
      return m ? m[1] : null
    }
    return {
      version: attr(widgetMatch[1], 'version'),
      appId: attr(appMatch[1], 'id'),
      pkg: attr(appMatch[1], 'package'),
      requiredVersion: attr(appMatch[1], 'required_version'),
      contentSrc: contentMatch ? attr(contentMatch[1], 'src') : null
    }
  }

  const distMeta = extractMeta(distConfigXml, 'dist/config.xml')
  const srcMeta = extractMeta(sourceConfigXml, 'tizen-meta/config.xml')

  for (const [label, meta] of [['dist/config.xml', distMeta], ['tizen-meta/config.xml', srcMeta]]) {
    if (!meta) continue
    if (meta.version !== expectedVersion) {
      errors.push(`${label}: version "${meta.version}" does not match package.json "${expectedVersion}"`)
    }
    if (meta.appId !== 'KinoWatch1.App') {
      errors.push(`${label}: tizen:application id must be "KinoWatch1.App", got "${meta.appId}"`)
    }
    if (meta.pkg !== 'KinoWatch1') {
      errors.push(`${label}: tizen:application package must be "KinoWatch1", got "${meta.pkg}"`)
    }
    if (meta.requiredVersion !== '5.5') {
      errors.push(`${label}: required_version must be "5.5", got "${meta.requiredVersion}"`)
    }
    if (meta.contentSrc !== 'index.html') {
      errors.push(`${label}: content src must be "index.html", got "${meta.contentSrc}"`)
    }
  }

  return { errors, distMeta, srcMeta }
}

/**
 * Run all production bundle verification checks against distDir + rootDir.
 */
export function verifyDistBundle(rootDir = resolve(fileURLToPath(new URL('..', import.meta.url)))) {
  const distDir = join(rootDir, 'dist')
  const assetsDir = join(distDir, 'assets')
  const errors = []

  const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'))
  const expectedVersion = String(pkg.version || '')

  if (!existsSync(distDir) || !existsSync(assetsDir)) {
    return {
      ok: false,
      errors: ['dist/assets directory is missing — run npm run build first'],
      metrics: null
    }
  }

  const assetFiles = readdirSync(assetsDir)
  const jsFiles = assetFiles.filter(f => /^index-.*\.js$/i.test(f))
  const cssFiles = assetFiles.filter(f => /\.css$/i.test(f))

  if (jsFiles.length !== 1) {
    errors.push(`dist/assets: expected exactly 1 index-*.js bundle, found ${jsFiles.length} (${jsFiles.join(', ')})`)
  }

  let jsBytes = 0
  let jsGzipBytes = 0
  let cssBytes = 0
  let cssGzipBytes = 0
  let totalCssRules = 0
  let totalCssDecls = 0
  let jsFileName = ''
  const cssPayloads = []

  if (jsFiles.length === 1) {
    jsFileName = jsFiles[0]
    const jsBuf = readFileSync(join(assetsDir, jsFileName))
    const jsSource = jsBuf.toString('utf8')
    jsBytes = jsBuf.length
    jsGzipBytes = gzipSync(jsBuf, { level: 9 }).length

    const jsCheck = verifyBuiltJsBundle(jsSource, `dist/assets/${jsFileName}`)
    errors.push(...jsCheck.errors)
    jsCheck.embeddedCss.forEach((css, i) => {
      cssPayloads.push({ label: `dist/assets/${jsFileName}#style[${i}]`, source: css, external: false })
    })
  }

  for (const cssFile of cssFiles) {
    const cssBuf = readFileSync(join(assetsDir, cssFile))
    cssBytes += cssBuf.length
    cssGzipBytes += gzipSync(cssBuf, { level: 9 }).length
    cssPayloads.push({ label: `dist/assets/${cssFile}`, source: cssBuf.toString('utf8'), external: true })
  }

  const htmlPath = join(distDir, 'index.html')
  if (!existsSync(htmlPath)) {
    errors.push('dist/index.html is missing')
  } else {
    const htmlSource = readFileSync(htmlPath, 'utf8')
    const htmlCheck = verifyBuiltHtml(htmlSource)
    errors.push(...htmlCheck.errors)
    htmlCheck.inlineStyles.forEach((css, i) => {
      cssPayloads.push({ label: `dist/index.html#style[${i}]`, source: css, external: false })
    })
  }

  if (cssPayloads.length === 0) {
    errors.push('No CSS payload found in dist/assets/*.css, dist/index.html, or built JS <style> injection')
  }
  for (const payload of cssPayloads) {
    const cssCheck = verifyBuiltCss(payload.source, payload.label)
    errors.push(...cssCheck.errors)
    totalCssRules += cssCheck.ruleCount
    totalCssDecls += cssCheck.declCount
  }
  if (totalCssRules === 0) {
    errors.push('PostCSS AST parsed 0 CSS rules across the entire production bundle')
  }

  const distConfigPath = join(distDir, 'config.xml')
  const srcConfigPath = join(rootDir, 'tizen-meta', 'config.xml')
  if (!existsSync(distConfigPath)) {
    errors.push('dist/config.xml is missing')
  } else if (!existsSync(srcConfigPath)) {
    errors.push('tizen-meta/config.xml is missing')
  } else {
    const cfgCheck = verifyWidgetConfig(
      readFileSync(distConfigPath, 'utf8'),
      readFileSync(srcConfigPath, 'utf8'),
      expectedVersion
    )
    errors.push(...cfgCheck.errors)
  }

  const requiredFiles = [
    'icon.png',
    'LICENSE',
    'THIRD_PARTY_NOTICES.md',
    join('licenses', 'preact.txt'),
    join('licenses', 'hls.js.txt'),
    join('licenses', 'APACHE-2.0.txt')
  ]
  for (const rel of requiredFiles) {
    if (!existsSync(join(distDir, rel))) {
      errors.push(`dist/${rel.replace(/\\/g, '/')} is missing`)
    }
  }

  const totalRawBytes = jsBytes + cssBytes
  const totalGzipBytes = jsGzipBytes + cssGzipBytes

  return {
    ok: errors.length === 0,
    errors,
    metrics: {
      version: expectedVersion,
      jsFileName,
      jsBytes,
      jsGzipBytes,
      cssFiles: cssFiles.length,
      cssPayloads: cssPayloads.length,
      cssBytes,
      cssGzipBytes,
      totalRawBytes,
      totalGzipBytes,
      totalCssRules,
      totalCssDecls
    }
  }
}

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(2)} KiB (${bytes.toLocaleString('en-US')} B)`
}

function main() {
  const result = verifyDistBundle()
  if (result.metrics) {
    const m = result.metrics
    console.log(`Bundle verification — KinoWatch v${m.version} (${m.jsFileName})`)
    console.log(`  JS raw / gzip-9:   ${formatKb(m.jsBytes)} / ${formatKb(m.jsGzipBytes)}`)
    if (m.cssBytes > 0) {
      console.log(`  CSS raw / gzip-9:  ${formatKb(m.cssBytes)} / ${formatKb(m.cssGzipBytes)}`)
    }
    console.log(`  Total raw / gzip:  ${formatKb(m.totalRawBytes)} / ${formatKb(m.totalGzipBytes)}`)
    console.log(`  CSS AST verified:  ${m.totalCssRules} rules, ${m.totalCssDecls} declarations (${m.cssPayloads} payload(s))`)

    const summaryPath = process.env.GITHUB_STEP_SUMMARY
    if (summaryPath) {
      const lines = [
        `### Production Bundle Verification (v${m.version})`,
        '',
        `| Metric | Value |`,
        `| --- | --- |`,
        `| Bundle | \`dist/assets/${m.jsFileName}\` |`,
        `| Raw size | ${formatKb(m.totalRawBytes)} |`,
        `| Gzip-9 size | ${formatKb(m.totalGzipBytes)} |`,
        `| CSS AST | ${m.totalCssRules} rules / ${m.totalCssDecls} declarations |`,
        `| Status | ${result.ok ? 'PASS (ES2019 AST + Chrome 69 CSS AST)' : `FAIL (${result.errors.length} error(s))`} |`,
        ''
      ]
      try {
        appendFileSync(summaryPath, lines.join('\n'))
      } catch {
        // Non-fatal if summary file is unavailable
      }
    }
  }

  if (!result.ok) {
    console.error('Bundle verification FAILED:')
    for (const err of result.errors) {
      console.error(`  - ${err}`)
    }
    process.exit(1)
  }

  console.log('Bundle verification PASSED (ES2019 AST, PostCSS Chrome 69 AST, HTML, config.xml, licenses).')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}
