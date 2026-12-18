#!/usr/bin/env node
/**
 * Production bundle verification gate for Samsung Tizen 5.5 / Chromium 69 (#74).
 *
 * Verifies:
 *  1. Single built JS bundle parses cleanly as ES2019 classic script via Acorn AST,
 *     wraps code in a single IIFE, and contains zero webOS/dev-debug/diagnostics leakage
 *     (including port-independent diagnostics build markers).
 *  2. dist/index.html is parsed with a strict HTML tag/attribute parser:
 *     0 crossorigin, 0 type=module (quoted or unquoted), exact 3-script sequence
 *     (globalThis polyfill -> $WEBAPIS/webapis/webapis.js -> single defer ./assets/index-*.js),
 *     and every referenced local asset matches the exact on-disk manifest with zero stray files.
 *  3. All bundled CSS (external .css, inline <style>, and JS-injected <style> strings)
 *     parses cleanly via PostCSS AST with 0 aspect-ratio, 0 gap/row-gap/column-gap,
 *     0 :has(), 0 inset, 0 overflow-wrap: anywhere, and 0 .remote-debug selectors.
 *  4. dist/config.xml and tizen-meta/config.xml match package.json version and keep
 *     KinoWatch1.App / KinoWatch1 / required_version="5.5" intact.
 *  5. Exact dist/ and dist/licenses/ allowlists match with zero missing or extra files,
 *     and raw/gzip bundle metrics + delta vs baseline are reported.
 */
import { existsSync, readdirSync, readFileSync, appendFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import * as acorn from 'acorn'
import * as parse5 from 'parse5'
import postcss from 'postcss'

/** Wave 3 verified production baseline from docs/PERFORMANCE.md (914,203 B raw / 269,463 B gzip-9). */
export const DEFAULT_BASELINE_RAW_BYTES = 914203
export const DEFAULT_BASELINE_GZIP_BYTES = 269463

const FORBIDDEN_JS_TOKENS = [
  'PalmSystem',
  'launchNativePlayer',
  'luna://',
  '.remote-debug',
  '__TV_DIAGNOSTICS_URL__',
  '__KINOWATCH_DIAGNOSTICS_ENABLED__',
  'X-Kinowatch-Diag-Token',
  'X-Kinowatch-Diag-Build'
]

// Port-independent diagnostic endpoint patterns (any IPv4/localhost port /event or /event?token=...).
const DIAGNOSTICS_URL_RE = /https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?\/event\b|https?:\/\/[^'"`\s]+\/event\?[^'"`\s]*\btoken=/i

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

const ALLOWED_DIST_ROOT_FILES = new Set([
  'config.xml',
  'icon.png',
  'index.html',
  'LICENSE',
  'THIRD_PARTY_NOTICES.md'
])

const ALLOWED_DIST_ROOT_DIRS = new Set(['assets', 'licenses'])

const ALLOWED_DIST_LICENSE_FILES = new Set([
  'APACHE-2.0.txt',
  'hls.js.txt',
  'preact.txt'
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

function getAttrMap(node) {
  const map = new Map()
  const list = Array.isArray(node.attrs) ? node.attrs : []
  for (const attr of list) {
    const key = String(attr.name || '').toLowerCase()
    if (!map.has(key)) {
      map.set(key, String(attr.value ?? ''))
    }
  }
  return map
}

function getElementText(node) {
  if (!Array.isArray(node.childNodes)) return ''
  let out = ''
  for (const child of node.childNodes) {
    if (child && child.nodeName === '#text' && typeof child.value === 'string') {
      out += child.value
    }
  }
  return out
}

function walkNormalDom(node, visit, parent = null) {
  if (!node || typeof node !== 'object') return
  if (typeof node.tagName === 'string') {
    visit(node, parent)
  }
  // Intentionally traverse ONLY normal DOM childNodes (NEVER template.content DocumentFragment;
  // with parse5 scriptingEnabled: true, <noscript> children are parsed as raw #text, not elements).
  if (Array.isArray(node.childNodes)) {
    for (const child of node.childNodes) {
      walkNormalDom(child, visit, node)
    }
  }
}

function hasSelfClosingStartTag(htmlSource, node) {
  const startTag = node?.sourceCodeLocation?.startTag
  if (!startTag || typeof startTag.startOffset !== 'number' || typeof startTag.endOffset !== 'number') {
    return false
  }
  const rawTag = htmlSource.slice(startTag.startOffset, startTag.endOffset)
  return /\/\s*>$/.test(rawTag)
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

const EXPECTED_GLOBALTHIS_POLYFILL_RE = /^if\s*\(\s*typeof\s+globalThis\s*===\s*(['"])undefined\1\s*\)\s*window\.globalThis\s*=\s*window\s*;?$/

/**
 * Verify dist/index.html using WHATWG HTML5 parser (`parse5`, `scriptingEnabled: true`)
 * for Chrome 69 / Tizen 5.5 compatibility, a single direct `body > div#app` mount in the
 * real DOM (excluding `<template>` fragments and `<noscript>` text), exact 3-script order,
 * ES2019 Acorn parse of inline globalThis polyfill, and strict asset allowlisting (#74/#75).
 */
export function verifyBuiltHtml(htmlSource) {
  const errors = []
  const inlineStyles = []
  const scriptSrcs = []
  const stylesheetHrefs = []
  let appScriptSrc = null

  const doc = parse5.parse(htmlSource, {
    scriptingEnabled: true,
    sourceCodeLocationInfo: true
  })

  const scripts = []
  let bodyNode = null
  let totalAppIdCount = 0
  let directBodyDivAppCount = 0

  walkNormalDom(doc, (node, parent) => {
    const tagName = String(node.tagName || '').toLowerCase()
    const rawAttrs = Array.isArray(node.attrs) ? node.attrs : []
    const attrs = getAttrMap(node)

    if (tagName === 'body') {
      bodyNode = node
    }

    for (const attr of rawAttrs) {
      if (String(attr.name || '').toLowerCase() === 'crossorigin') {
        errors.push(`dist/index.html: <${tagName}> contains forbidden "crossorigin" attribute`)
      }
    }

    if (attrs.get('id') === 'app') {
      totalAppIdCount += 1
      if (tagName === 'div' && parent && String(parent.tagName || '').toLowerCase() === 'body') {
        if (hasSelfClosingStartTag(htmlSource, node)) {
          errors.push('dist/index.html: <div id="app" /> must not be self-closing in HTML')
        } else {
          directBodyDivAppCount += 1
        }
      }
    }

    if (tagName === 'style') {
      if (hasSelfClosingStartTag(htmlSource, node)) {
        errors.push('dist/index.html: self-closing <style /> tag is invalid in HTML')
      }
      if (!node.sourceCodeLocation?.endTag) {
        errors.push('dist/index.html: unclosed <style> tag is missing </style>')
      }
      const text = getElementText(node)
      if (text && text.trim()) inlineStyles.push(text)
      return
    }

    if (tagName === 'link') {
      const relTokens = (attrs.get('rel') || '').toLowerCase().split(/\s+/).filter(Boolean)
      if (relTokens.includes('modulepreload')) {
        errors.push('dist/index.html: contains forbidden rel="modulepreload" link')
      }
      if (relTokens.includes('stylesheet')) {
        const href = (attrs.get('href') || '').trim()
        if (!/^\.\/assets\/[A-Za-z0-9._-]+\.css$/.test(href)) {
          errors.push(`dist/index.html: unexpected stylesheet href "${href}"`)
        } else {
          stylesheetHrefs.push(href)
        }
      }
      return
    }

    if (tagName === 'script') {
      const selfClosing = hasSelfClosingStartTag(htmlSource, node)
      const closed = Boolean(node.sourceCodeLocation?.endTag)
      if (selfClosing) {
        errors.push('dist/index.html: self-closing <script ... /> tag is invalid in HTML (must end with </script>)')
      }
      if (!closed) {
        errors.push('dist/index.html: unclosed <script> tag is missing explicit </script>')
      }
      for (const attr of rawAttrs) {
        const name = String(attr.name || '').toLowerCase()
        if (name === 'type') {
          const lowered = String(attr.value || '').trim().toLowerCase()
          if (lowered === 'module') {
            errors.push('dist/index.html: contains forbidden type="module" attribute')
          } else if (lowered && lowered !== 'text/javascript' && lowered !== 'application/javascript') {
            errors.push(`dist/index.html: unexpected script type "${attr.value}"`)
          }
        }
        if (name === 'nomodule' || name === 'async') {
          errors.push(`dist/index.html: <script> contains forbidden "${name}" attribute`)
        }
      }
      const src = attrs.has('src') ? attrs.get('src').trim() : null
      if (src) scriptSrcs.push(src)
      scripts.push({
        src,
        hasDefer: attrs.has('defer'),
        body: getElementText(node),
        selfClosing,
        closed
      })
    }
  })

  if (!bodyNode || directBodyDivAppCount !== 1 || totalAppIdCount !== 1) {
    errors.push(`dist/index.html: expected exactly 1 direct body > <div id="app"> mount in active DOM, found ${directBodyDivAppCount} direct (${totalAppIdCount} total #app)`)
  }

  if (scripts.length !== 3) {
    errors.push(`dist/index.html: expected exactly 3 <script> tags (globalThis polyfill, $WEBAPIS, defer app bundle), found ${scripts.length}`)
  }

  const [first, second, third] = scripts
  if (!first || first.src) {
    errors.push('dist/index.html: invalid script order — script #1 must be the inline globalThis polyfill')
  } else {
    const inlineBody = first.body.trim()
    try {
      acorn.parse(inlineBody, {
        ecmaVersion: 2019,
        sourceType: 'script',
        allowHashBang: false
      })
    } catch (err) {
      errors.push(`dist/index.html: inline script #1 failed ES2019 Acorn AST parse: ${err instanceof Error ? err.message : String(err)}`)
    }
    if (!EXPECTED_GLOBALTHIS_POLYFILL_RE.test(inlineBody)) {
      errors.push('dist/index.html: invalid script order — script #1 must match the ES2019 globalThis polyfill')
    }
  }
  if (!second || second.src !== '$WEBAPIS/webapis/webapis.js' || second.body.trim().length > 0) {
    errors.push('dist/index.html: invalid script order — script #2 must be external "$WEBAPIS/webapis/webapis.js"')
  }
  if (!third || !third.src || !/^\.\/assets\/index-[A-Za-z0-9_-]+\.js$/.test(third.src)) {
    errors.push(`dist/index.html: invalid script order — script #3 must be a single local ./assets/index-*.js bundle, got "${third ? (third.src || '<inline>') : '<missing>'}"`)
  } else {
    appScriptSrc = third.src
    if (!third.hasDefer) {
      errors.push(`dist/index.html: app script "${third.src}" must include the defer attribute`)
    }
    if (third.body.trim().length > 0) {
      errors.push(`dist/index.html: app script "${third.src}" must not contain inline body`)
    }
  }

  return { errors, inlineStyles, scriptSrcs, appScriptSrc, stylesheetHrefs }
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

function resolveBaselineBytes(envVar, fallback) {
  const raw = process.env[envVar]
  if (raw && /^\d+$/.test(raw.trim())) {
    return Number(raw.trim())
  }
  return fallback
}

/**
 * Run all production bundle verification checks against distDir + rootDir.
 */
export function verifyDistBundle(
  rootDir = resolve(fileURLToPath(new URL('..', import.meta.url))),
  options = {}
) {
  const distDir = options.distDir ? resolve(options.distDir) : join(rootDir, 'dist')
  const assetsDir = join(distDir, 'assets')
  const licensesDir = join(distDir, 'licenses')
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

  // Verify exact top-level dist/ entries (no stray files, dotfiles, or unapproved dirs).
  const rootEntries = readdirSync(distDir, { withFileTypes: true })
  const seenRootFiles = new Set()
  for (const entry of rootEntries) {
    if (entry.name.startsWith('.')) {
      errors.push(`dist/${entry.name}: hidden dotfile is forbidden in dist/`)
      continue
    }
    if (entry.isDirectory()) {
      if (!ALLOWED_DIST_ROOT_DIRS.has(entry.name)) {
        errors.push(`dist/${entry.name}/: unexpected directory in dist/`)
      }
    } else if (entry.isFile()) {
      if (!ALLOWED_DIST_ROOT_FILES.has(entry.name)) {
        errors.push(`dist/${entry.name}: unexpected file in dist/`)
      } else {
        seenRootFiles.add(entry.name)
      }
    } else {
      errors.push(`dist/${entry.name}: unexpected non-regular entry in dist/`)
    }
  }
  for (const requiredFile of ALLOWED_DIST_ROOT_FILES) {
    if (!seenRootFiles.has(requiredFile)) {
      errors.push(`dist/${requiredFile} is missing`)
    }
  }

  // Verify exact dist/licenses/ entries (no missing or unapproved extra license files).
  if (!existsSync(licensesDir)) {
    errors.push('dist/licenses directory is missing')
  } else {
    const licEntries = readdirSync(licensesDir, { withFileTypes: true })
    const seenLicenses = new Set()
    for (const entry of licEntries) {
      if (!entry.isFile() || entry.name.startsWith('.') || !ALLOWED_DIST_LICENSE_FILES.has(entry.name)) {
        errors.push(`dist/licenses/${entry.name}: unexpected entry in dist/licenses/`)
      } else {
        seenLicenses.add(entry.name)
      }
    }
    for (const requiredLic of ALLOWED_DIST_LICENSE_FILES) {
      if (!seenLicenses.has(requiredLic)) {
        errors.push(`dist/licenses/${requiredLic} is missing`)
      }
    }
  }

  // Parse dist/index.html FIRST so on-disk dist/assets/ files are cross-checked against HTML manifest (#74/#75).
  let jsBytes = 0
  let jsGzipBytes = 0
  let cssBytes = 0
  let cssGzipBytes = 0
  let totalCssRules = 0
  let totalCssDecls = 0
  let jsFileName = ''
  const cssPayloads = []
  let expectedJsName = null
  const expectedCssNames = []

  const htmlPath = join(distDir, 'index.html')
  if (existsSync(htmlPath)) {
    const htmlSource = readFileSync(htmlPath, 'utf8')
    const htmlCheck = verifyBuiltHtml(htmlSource)
    errors.push(...htmlCheck.errors)
    htmlCheck.inlineStyles.forEach((css, i) => {
      cssPayloads.push({ label: `dist/index.html#style[${i}]`, source: css, external: false })
    })
    if (htmlCheck.appScriptSrc) {
      expectedJsName = htmlCheck.appScriptSrc.slice('./assets/'.length)
    }
    for (const href of htmlCheck.stylesheetHrefs) {
      expectedCssNames.push(href.slice('./assets/'.length))
    }
  }

  // Exact dist/assets/ verification against HTML-referenced manifest (no missing ref, no stray/orphan JS).
  const assetEntries = readdirSync(assetsDir, { withFileTypes: true })
  const onDiskAssets = new Set()
  for (const entry of assetEntries) {
    if (!entry.isFile() || entry.name.startsWith('.')) {
      errors.push(`dist/assets/${entry.name}: unexpected non-file or dotfile in dist/assets/`)
      continue
    }
    onDiskAssets.add(entry.name)
  }

  const expectedAssetSet = new Set()
  if (expectedJsName) expectedAssetSet.add(expectedJsName)
  for (const cssName of expectedCssNames) expectedAssetSet.add(cssName)

  if (expectedJsName && !onDiskAssets.has(expectedJsName)) {
    errors.push(`dist/assets/${expectedJsName}: referenced by dist/index.html but missing on disk`)
  }
  for (const cssName of expectedCssNames) {
    if (!onDiskAssets.has(cssName)) {
      errors.push(`dist/assets/${cssName}: referenced stylesheet missing on disk`)
    }
  }
  for (const diskFile of onDiskAssets) {
    if (!expectedAssetSet.has(diskFile)) {
      errors.push(`dist/assets/${diskFile}: unreferenced/stray asset file is forbidden in dist/assets/`)
    }
  }

  if (expectedJsName && onDiskAssets.has(expectedJsName)) {
    jsFileName = expectedJsName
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

  for (const cssFile of expectedCssNames) {
    if (!onDiskAssets.has(cssFile)) continue
    const cssBuf = readFileSync(join(assetsDir, cssFile))
    cssBytes += cssBuf.length
    cssGzipBytes += gzipSync(cssBuf, { level: 9 }).length
    cssPayloads.push({ label: `dist/assets/${cssFile}`, source: cssBuf.toString('utf8'), external: true })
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

  const totalRawBytes = jsBytes + cssBytes
  const totalGzipBytes = jsGzipBytes + cssGzipBytes
  const baselineRawBytes = typeof options.baselineRawBytes === 'number'
    ? options.baselineRawBytes
    : resolveBaselineBytes('KINOWATCH_BUNDLE_BASELINE_RAW', DEFAULT_BASELINE_RAW_BYTES)
  const baselineGzipBytes = typeof options.baselineGzipBytes === 'number'
    ? options.baselineGzipBytes
    : resolveBaselineBytes('KINOWATCH_BUNDLE_BASELINE_GZIP', DEFAULT_BASELINE_GZIP_BYTES)
  const rawDeltaBytes = totalRawBytes - baselineRawBytes
  const gzipDeltaBytes = totalGzipBytes - baselineGzipBytes

  const manifestFiles = [
    ...Array.from(ALLOWED_DIST_ROOT_FILES).map(f => `dist/${f}`),
    ...Array.from(ALLOWED_DIST_LICENSE_FILES).map(f => `dist/licenses/${f}`),
    ...Array.from(expectedAssetSet).map(f => `dist/assets/${f}`)
  ].sort()

  return {
    ok: errors.length === 0,
    errors,
    metrics: {
      version: expectedVersion,
      jsFileName,
      jsBytes,
      jsGzipBytes,
      cssFiles: expectedCssNames.length,
      cssPayloads: cssPayloads.length,
      cssBytes,
      cssGzipBytes,
      totalRawBytes,
      totalGzipBytes,
      baselineRawBytes,
      baselineGzipBytes,
      rawDeltaBytes,
      gzipDeltaBytes,
      totalCssRules,
      totalCssDecls,
      manifestFiles
    }
  }
}

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(2)} KiB (${bytes.toLocaleString('en-US')} B)`
}

export function formatDelta(deltaBytes, baselineBytes) {
  const sign = deltaBytes >= 0 ? '+' : '-'
  const absBytes = Math.abs(deltaBytes)
  const pct = baselineBytes > 0 ? ((deltaBytes / baselineBytes) * 100).toFixed(2) : '0.00'
  const pctSign = deltaBytes > 0 ? '+' : ''
  return `${sign}${(absBytes / 1024).toFixed(2)} KiB (${sign}${absBytes.toLocaleString('en-US')} B, ${pctSign}${pct}%)`
}

function parseCliArgs(argv) {
  let rootDir = resolve(fileURLToPath(new URL('..', import.meta.url)))
  let distDir = null
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dist' && argv[i + 1]) {
      distDir = resolve(argv[i + 1])
      i += 1
    } else if (argv[i] === '--root' && argv[i + 1]) {
      rootDir = resolve(argv[i + 1])
      i += 1
    }
  }
  return { rootDir, distDir }
}

function main() {
  const { rootDir, distDir } = parseCliArgs(process.argv.slice(2))
  const result = verifyDistBundle(rootDir, distDir ? { distDir } : {})
  if (result.metrics) {
    const m = result.metrics
    const rawDelta = formatDelta(m.rawDeltaBytes, m.baselineRawBytes)
    const gzipDelta = formatDelta(m.gzipDeltaBytes, m.baselineGzipBytes)
    console.log(`Bundle verification — KinoWatch v${m.version} (${m.jsFileName || 'missing'})`)
    console.log(`  JS raw / gzip-9:   ${formatKb(m.jsBytes)} / ${formatKb(m.jsGzipBytes)}`)
    if (m.cssBytes > 0) {
      console.log(`  CSS raw / gzip-9:  ${formatKb(m.cssBytes)} / ${formatKb(m.cssGzipBytes)}`)
    }
    console.log(`  Total raw / gzip:  ${formatKb(m.totalRawBytes)} / ${formatKb(m.totalGzipBytes)}`)
    console.log(`  Delta vs baseline: raw ${rawDelta} | gzip-9 ${gzipDelta}`)
    console.log(`  CSS AST verified:  ${m.totalCssRules} rules, ${m.totalCssDecls} declarations (${m.cssPayloads} payload(s))`)

    const summaryPath = process.env.GITHUB_STEP_SUMMARY
    if (summaryPath) {
      const lines = [
        `### Production Bundle Verification (v${m.version})`,
        '',
        `| Metric | Value | Delta vs baseline |`,
        `| --- | --- | --- |`,
        `| Bundle | \`dist/assets/${m.jsFileName}\` | — |`,
        `| Raw size | ${formatKb(m.totalRawBytes)} | ${rawDelta} |`,
        `| Gzip-9 size | ${formatKb(m.totalGzipBytes)} | ${gzipDelta} |`,
        `| CSS AST | ${m.totalCssRules} rules / ${m.totalCssDecls} declarations | — |`,
        `| Status | ${result.ok ? 'PASS (ES2019 AST + Chrome 69 CSS AST)' : `FAIL (${result.errors.length} error(s))`} | — |`,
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

  console.log('Bundle verification PASSED (ES2019 AST, PostCSS Chrome 69 AST, HTML manifest, config.xml, licenses).')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}
