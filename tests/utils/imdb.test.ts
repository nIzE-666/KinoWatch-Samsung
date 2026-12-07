import { describe, expect, it } from 'vitest'
import { formatImdbId } from '../../src/utils/imdb'

describe('formatImdbId', () => {
  it('normalizes positive integers to zero-padded 7+ digit tt IDs', () => {
    expect(formatImdbId(903747)).toBe('tt0903747')
    expect(formatImdbId(10048342)).toBe('tt10048342')
    expect(formatImdbId(42)).toBe('tt0000042')
  })

  it('normalizes valid tt-prefixed and numeric strings', () => {
    expect(formatImdbId('tt0903747')).toBe('tt0903747')
    expect(formatImdbId('TT0903747')).toBe('tt0903747')
    expect(formatImdbId('  tt10048342  ')).toBe('tt10048342')
    expect(formatImdbId('903747')).toBe('tt0903747')
    expect(formatImdbId('tt903747')).toBe('tt0903747')
  })

  it('returns null for zero, negative, non-integer, empty, or malformed values', () => {
    expect(formatImdbId(null)).toBeNull()
    expect(formatImdbId(undefined)).toBeNull()
    expect(formatImdbId(0)).toBeNull()
    expect(formatImdbId(-903747)).toBeNull()
    expect(formatImdbId(903747.5)).toBeNull()
    expect(formatImdbId(Number.NaN)).toBeNull()
    expect(formatImdbId(Number.POSITIVE_INFINITY)).toBeNull()
    expect(formatImdbId('')).toBeNull()
    expect(formatImdbId('   ')).toBeNull()
    expect(formatImdbId('0')).toBeNull()
    expect(formatImdbId('tt0000000')).toBeNull()
    expect(formatImdbId('imdb-12345')).toBeNull()
    expect(formatImdbId('tt123abc')).toBeNull()
  })
})
