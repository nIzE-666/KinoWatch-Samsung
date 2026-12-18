export class ResponseTooLargeError extends Error {
  readonly limitBytes: number

  constructor(limitBytes: number, message = 'Response exceeds maximum allowed byte size') {
    super(message)
    this.name = 'ResponseTooLargeError'
    this.limitBytes = limitBytes
  }
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Aborted', 'AbortError')
  }
  const err = new Error('Aborted')
  err.name = 'AbortError'
  return err
}

function cancelResponseBody(response: Response): void {
  try {
    if (response.body && typeof response.body.cancel === 'function') {
      void response.body.cancel().catch(() => {})
    }
  } catch {
    // ignore
  }
}

function parseDeclaredContentLength(response: Response): number | null {
  const raw = response.headers?.get?.('content-length')
  if (raw == null || raw.trim() === '') return null
  const contentLength = Number(raw)
  if (!Number.isFinite(contentLength) || contentLength < 0) return null
  return contentLength
}

function checkContentLength(response: Response, maxBytes: number): number | null {
  const contentLength = parseDeclaredContentLength(response)
  if (contentLength !== null && contentLength > maxBytes) {
    cancelResponseBody(response)
    throw new ResponseTooLargeError(maxBytes)
  }
  return contentLength
}

/**
 * Stream-read an HTTP response body into bytes while strictly bounding memory
 * to `maxBytes`. When `response.body.getReader` is unavailable, refuses to
 * allocate unbounded `arrayBuffer()`/`text()` reads unless a valid
 * `Content-Length <= maxBytes` header is declared (#62, #65).
 */
export async function readBoundedResponseBytes(
  response: Response,
  maxBytes: number,
  signal?: AbortSignal
): Promise<Uint8Array> {
  if (signal?.aborted) {
    cancelResponseBody(response)
    throw createAbortError()
  }

  const declaredLength = checkContentLength(response, maxBytes)

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let totalBytes = 0
    try {
      while (true) {
        if (signal?.aborted) {
          try { await reader.cancel() } catch { /* ignore */ }
          throw createAbortError()
        }
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        totalBytes += value.byteLength
        if (totalBytes > maxBytes) {
          try { await reader.cancel() } catch { /* ignore */ }
          throw new ResponseTooLargeError(maxBytes)
        }
        chunks.push(value)
      }
    } finally {
      try { reader.releaseLock() } catch { /* ignore */ }
    }

    const result = new Uint8Array(totalBytes)
    let offset = 0
    for (const chunk of chunks) {
      result.set(chunk, offset)
      offset += chunk.byteLength
    }
    return result
  }

  // Without ReadableStream incremental reading, never allocate an unbounded
  // unknown-size payload via arrayBuffer()/text() (#62, #65).
  if (declaredLength === null) {
    cancelResponseBody(response)
    throw new ResponseTooLargeError(maxBytes, 'Response size cannot be bounded without ReadableStream or Content-Length')
  }

  if (typeof response.arrayBuffer === 'function') {
    const buffer = await response.arrayBuffer()
    if (signal?.aborted) throw createAbortError()
    if (buffer.byteLength > maxBytes) {
      throw new ResponseTooLargeError(maxBytes)
    }
    return new Uint8Array(buffer)
  }

  if (typeof response.text === 'function') {
    const text = await response.text()
    if (signal?.aborted) throw createAbortError()
    const encoded = typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(text)
      : Uint8Array.from(text, ch => ch.charCodeAt(0) & 0xff)
    if (encoded.byteLength > maxBytes) {
      throw new ResponseTooLargeError(maxBytes)
    }
    return encoded
  }

  throw new Error('Response body is unreadable')
}

/**
 * Stream-cap an HTTP JSON response to `maxBytes` before `JSON.parse` so
 * oversized third-party payloads cannot spike TV JS heap (#65).
 */
export async function readBoundedJson<T = unknown>(
  response: Response,
  maxBytes: number,
  signal?: AbortSignal
): Promise<T> {
  const bytes = await readBoundedResponseBytes(response, maxBytes, signal)
  if (signal?.aborted) throw createAbortError()
  const text = typeof TextDecoder !== 'undefined'
    ? new TextDecoder('utf-8').decode(bytes)
    : String.fromCharCode(...Array.from(bytes))
  return JSON.parse(text) as T
}
