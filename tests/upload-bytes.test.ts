// SEC-2026-12-24 (L1): an upload's bytes must match the type it claims.
import { describe, it, expect } from 'vitest'
import { bytesMatchType } from '../src/lib/multipart.js'

const hex = (h: string, pad = 16) => Buffer.concat([Buffer.from(h, 'hex'), Buffer.alloc(pad)])

describe('SEC-2026-12-24 · upload bytes match the declared type', () => {
  it('real files pass', () => {
    expect(bytesMatchType(hex('89504e470d0a1a0a'), 'image/png')).toBe(true)
    expect(bytesMatchType(hex('ffd8ffe0'), 'image/jpeg')).toBe(true)
    expect(bytesMatchType(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]), 'image/webp')).toBe(true)
    expect(bytesMatchType(Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.alloc(8)]), 'video/mp4')).toBe(true)
    expect(bytesMatchType(hex('1a45dfa3'), 'video/webm')).toBe(true)
  })
  it('a script or HTML calling itself an image is refused', () => {
    expect(bytesMatchType(Buffer.from('<script>alert(1)</script>'), 'image/png')).toBe(false)
    expect(bytesMatchType(Buffer.from('<html><body>x</body></html>'), 'image/jpeg')).toBe(false)
    expect(bytesMatchType(hex('89504e470d0a1a0a'), 'image/jpeg')).toBe(false)
    expect(bytesMatchType(Buffer.alloc(0), 'video/mp4')).toBe(false)
  })
})
