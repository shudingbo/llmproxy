// 客户端 IP 提取单元测试：X-Forwarded-For 优先 / 回退 socket 地址 / IPv4 映射归一化
import type { Request } from 'express'
import { describe, expect, it } from 'vitest'
import { extractClientIp } from '../../src/session/ip.js'

// 构造最小 express Request：headers + socket.remoteAddress（仅被只读访问）
const makeReq = (
  headers: Record<string, unknown> = {},
  remoteAddress?: string,
): Request => ({ headers, socket: { remoteAddress } }) as unknown as Request

describe('extractClientIp', () => {
  it('无任何来源 → 返回空串', () => {
    expect(extractClientIp(makeReq())).toBe('')
    expect(extractClientIp(makeReq({}, ''))).toBe('')
  })

  it('无 X-Forwarded-For → 回退 TCP 直连地址', () => {
    expect(extractClientIp(makeReq({}, '192.168.1.10'))).toBe('192.168.1.10')
  })

  it('X-Forwarded-For 单值 → 取该值', () => {
    expect(extractClientIp(makeReq({ 'x-forwarded-for': '203.0.113.7' }, '10.0.0.1'))).toBe('203.0.113.7')
  })

  it('X-Forwarded-For 多跳 → 取最左一节（最靠近客户端）', () => {
    const req = makeReq({ 'x-forwarded-for': '203.0.113.7, 70.41.3.18, 150.172.238.178' }, '10.0.0.1')
    expect(extractClientIp(req)).toBe('203.0.113.7')
  })

  it('X-Forwarded-For 多跳且首节为空格 → trim 后取首个非空节', () => {
    const req = makeReq({ 'x-forwarded-for': '  , 203.0.113.7 , 10.0.0.1' }, '10.0.0.1')
    expect(extractClientIp(req)).toBe('203.0.113.7')
  })

  it('X-Forwarded-For 全为空 → 回退 TCP 直连地址', () => {
    expect(extractClientIp(makeReq({ 'x-forwarded-for': ' , ' }, '192.168.1.10'))).toBe('192.168.1.10')
    expect(extractClientIp(makeReq({ 'x-forwarded-for': '' }, '192.168.1.10'))).toBe('192.168.1.10')
  })

  it('IPv4 映射地址（::ffff:a.b.c.d）→ 归一化为纯 IPv4', () => {
    expect(extractClientIp(makeReq({}, '::ffff:192.168.1.10'))).toBe('192.168.1.10')
    expect(extractClientIp(makeReq({ 'x-forwarded-for': '::ffff:203.0.113.7' }, '10.0.0.1'))).toBe('203.0.113.7')
  })
})
