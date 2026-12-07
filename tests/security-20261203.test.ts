// SEC-2026-12-03: the 3 Dec 2026 security review — S3 (trust the local proxy
// only). S1 (AI repair credits) is in drillgen.test.ts.
import { describe, it, expect } from 'vitest'
import Fastify from 'fastify'
import { trustProxySetting } from '../src/app.js'

describe('SEC-2026-12-03 S3 · the visitor’s IP behind nginx', () => {
  it('loopback by default; false trusts nobody; true is refused', () => {
    expect(trustProxySetting('loopback')).toBe('loopback')
    expect(trustProxySetting('false')).toBe(false)
    expect(trustProxySetting('')).toBe(false)
    expect(() => trustProxySetting('true')).toThrow(/fake their IP/)
  })

  it('through the local proxy the real address is used; from anywhere else the header is ignored', async () => {
    const app = Fastify({ trustProxy: trustProxySetting('loopback') })
    app.get('/ip', async (req) => ({ ip: req.ip }))
    const viaNginx = await app.inject({ url: '/ip', remoteAddress: '127.0.0.1', headers: { 'x-forwarded-for': '203.0.113.9' } })
    expect(viaNginx.json().ip).toBe('203.0.113.9')
    const direct = await app.inject({ url: '/ip', remoteAddress: '198.51.100.7', headers: { 'x-forwarded-for': '203.0.113.9' } })
    expect(direct.json().ip).toBe('198.51.100.7')
  })
})
