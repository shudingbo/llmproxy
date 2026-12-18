// 客户端 IP 提取：为会话粘附记录「会话创建时」的访问 IP
// 口径：
//   1. X-Forwarded-For 最左一节（最靠近客户端的那一跳）——网关前面挂 nginx / LB 时的真实来源
//   2. 回退 TCP 直连地址（req.socket.remoteAddress）
// 归一化：IPv4 映射地址（::ffff:1.2.3.4）统一去前缀写成 1.2.3.4，便于按同一口径比对
//
// 说明：本模块只做「读请求 + 提取字符串」，不落库、不写日志（由调用方决定用途）
import type { Request } from 'express'

// IPv4 映射 IPv6 前缀：Node 在 IPv4 连接上常返回 ::ffff:a.b.c.d
const IPV4_MAPPED_PREFIX = '::ffff:'

// 去除 IPv4 映射前缀；非该形态原样返回
const stripIpv4MappedPrefix = (ip: string): string =>
  ip.toLowerCase().startsWith(IPV4_MAPPED_PREFIX) ? ip.slice(IPV4_MAPPED_PREFIX.length) : ip

/**
 * 提取请求的客户端 IP：
 * - X-Forwarded-For 存在时取最左一节（客户端最先经过的那一跳），逐节 trim 后取首个非空值
 * - 否则回退到 TCP 直连地址（req.socket.remoteAddress）
 * - 均取不到时返回空串（调用方按「未知」处理，不写库也不报错）
 */
export function extractClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for']
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded
  if (typeof raw === 'string') {
    for (const part of raw.split(',')) {
      const ip = part.trim()
      if (ip !== '') {
        return stripIpv4MappedPrefix(ip)
      }
    }
  }
  const remote = req.socket?.remoteAddress
  if (typeof remote === 'string' && remote !== '') {
    return stripIpv4MappedPrefix(remote)
  }
  return ''
}
