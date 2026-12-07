/**
 * Normalize a KinoPub IMDb identifier (number or string) to canonical `tt0000000` format.
 * Returns null for missing, zero, negative, NaN, or malformed values so external
 * metadata APIs are never queried with invalid IDs.
 */
export function formatImdbId(raw: number | string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || !Number.isInteger(raw) || raw <= 0) return null
    return `tt${String(raw).padStart(7, '0')}`
  }

  if (typeof raw !== 'string') return null
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed) return null

  const ttMatch = trimmed.match(/^tt(\d+)$/)
  if (ttMatch) {
    const digits = ttMatch[1]
    const numeric = Number(digits)
    if (!Number.isFinite(numeric) || numeric <= 0) return null
    return `tt${digits.length < 7 ? digits.padStart(7, '0') : digits}`
  }

  if (/^\d+$/.test(trimmed)) {
    const numeric = Number(trimmed)
    if (!Number.isFinite(numeric) || numeric <= 0) return null
    return `tt${trimmed.length < 7 ? trimmed.padStart(7, '0') : trimmed}`
  }

  return null
}
