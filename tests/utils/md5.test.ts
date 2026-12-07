import { describe, expect, it } from 'vitest'
import { actorPortraitUrl, md5 } from '../../src/utils/md5'

describe('UTF-8 MD5 & actorPortraitUrl', () => {
  it('matches standard RFC 1321 ASCII vectors', () => {
    expect(md5('')).toBe('d41d8cd98f00b204e9800998ecf8427e')
    expect(md5('a')).toBe('0cc175b9c0f1b6a831c399e269772661')
    expect(md5('abc')).toBe('900150983cd24fb0d6963f7d28e17f72')
    expect(md5('message digest')).toBe('f96b697d7cb7938d525a2f31aaf161d0')
    expect(md5('abcdefghijklmnopqrstuvwxyz')).toBe('c3fcd3d76192e4007dfb496cca67e13b')
  })

  it('matches empirically verified Cyrillic actor vectors case-sensitively', () => {
    expect(md5('Том Хэнкс')).toBe('29b1d4187dab8b3cd430d82d35ca81bd')
    expect(actorPortraitUrl('Том Хэнкс')).toBe('https://media.srvkp.com/actors/29b1d4187dab8b3cd430d82d35ca81bd.jpg')
    expect(actorPortraitUrl('  Том Хэнкс  ')).toBe('https://media.srvkp.com/actors/29b1d4187dab8b3cd430d82d35ca81bd.jpg')
    // Must preserve original casing (lowercase produces a different hash / HTTP 404 on CDN).
    expect(md5('том хэнкс')).not.toBe('29b1d4187dab8b3cd430d82d35ca81bd')
    expect(actorPortraitUrl('том хэнкс')).not.toBe(actorPortraitUrl('Том Хэнкс'))
  })

  it('returns null for empty or whitespace-only actor names', () => {
    expect(actorPortraitUrl('')).toBeNull()
    expect(actorPortraitUrl('   ')).toBeNull()
  })
})
