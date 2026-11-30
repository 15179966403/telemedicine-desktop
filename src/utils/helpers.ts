// 通用辅助函数

/**
 * 格式化日期
 */
export function formatDate(
  date: Date | string,
  format: 'date' | 'datetime' | 'time' = 'datetime'
): string {
  const d = typeof date === 'string' ? new Date(date) : date

  if (isNaN(d.getTime())) {
    return '无效日期'
  }

  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const hours = String(d.getHours()).padStart(2, '0')
  const minutes = String(d.getMinutes()).padStart(2, '0')
  const seconds = String(d.getSeconds()).padStart(2, '0')

  switch (format) {
    case 'date':
      return `${year}-${month}-${day}`
    case 'time':
      return `${hours}:${minutes}:${seconds}`
    case 'datetime':
    default:
      return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`
  }
}

/**
 * 格式化相对时间
 */
export function formatRelativeTime(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date
  const now = new Date()
  const diff = now.getTime() - d.getTime()

  const seconds = Math.floor(diff / 1000)
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)

  if (seconds < 60) {
    return '刚刚'
  } else if (minutes < 60) {
    return `${minutes}分钟前`
  } else if (hours < 24) {
    return `${hours}小时前`
  } else if (days < 7) {
    return `${days}天前`
  } else {
    return formatDate(d, 'date')
  }
}

/**
 * 防抖函数
 */
export function debounce<T extends (...args: any[]) => any>(
  func: T,
  wait: number
): (...args: Parameters<T>) => void {
  let timeout: number | null = null

  return (...args: Parameters<T>) => {
    if (timeout) {
      clearTimeout(timeout)
    }
    timeout = setTimeout(() => func(...args), wait)
  }
}

/**
 * 节流函数
 */
export function throttle<T extends (...args: any[]) => any>(
  func: T,
  limit: number
): (...args: Parameters<T>) => void {
  let inThrottle: boolean = false

  return (...args: Parameters<T>) => {
    if (!inThrottle) {
      func(...args)
      inThrottle = true
      setTimeout(() => (inThrottle = false), limit)
    }
  }
}

/**
 * 生成唯一ID
 */
export function generateId(prefix: string = ''): string {
  const timestamp = Date.now().toString(36)
  const randomStr = Math.random().toString(36).substring(2, 8)
  return prefix
    ? `${prefix}-${timestamp}-${randomStr}`
    : `${timestamp}-${randomStr}`
}

/**
 * 深拷贝对象
 */
export function deepClone<T>(obj: T): T {
  if (obj === null || typeof obj !== 'object') {
    return obj
  }

  if (obj instanceof Date) {
    return new Date(obj.getTime()) as T
  }

  if (obj instanceof Array) {
    return obj.map(item => deepClone(item)) as T
  }

  if (typeof obj === 'object') {
    const clonedObj = {} as T
    for (const key in obj) {
      if (obj.hasOwnProperty(key)) {
        clonedObj[key] = deepClone(obj[key])
      }
    }
    return clonedObj
  }

  return obj
}

/**
 * 格式化文件大小
 */
export function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 B'

  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))

  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
}

/**
 * 获取文件扩展名
 */
export function getFileExtension(filename: string): string {
  return filename.slice(((filename.lastIndexOf('.') - 1) >>> 0) + 2)
}

/**
 * 检查是否为移动设备
 */
export function isMobile(): boolean {
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
    navigator.userAgent
  )
}

/**
 * 复制文本到剪贴板
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
      return true
    } else {
      // 降级方案
      const textArea = document.createElement('textarea')
      textArea.value = text
      textArea.style.position = 'fixed'
      textArea.style.left = '-999999px'
      textArea.style.top = '-999999px'
      document.body.appendChild(textArea)
      textArea.focus()
      textArea.select()
      const result = document.execCommand('copy')
      textArea.remove()
      return result
    }
  } catch (error) {
    console.error('Failed to copy text:', error)
    return false
  }
}

/**
 * 构建健管方案下载文件名（严格去除手机号等敏感信息，格式规范：姓名_方案类型_日期.pdf）
 */
export function buildHealthSchemeFileName(record: {
  customerName?: string
  userName?: string
  recordsType?: number
  createTime?: string
}): string {
  let custName = (record.customerName || record.userName || '客户').trim()
  // 严格过滤任何 11 位手机号（如 13800138000、-13800138000、_13800138000、(13800138000) 等）
  custName = custName.replace(/[(（_/\s-]*1[3-9]\d{9}[)）_/\s-]*/g, '').trim()
  // 去除首尾的多余分隔符
  custName = custName.replace(/^[-_]+|[-_]+$/g, '').trim() || '客户'
  // 移除特殊非法文件名字符
  custName = custName.replace(/[\\/:*?"<>|]/g, '_').trim() || '客户'

  const schemeTitle = record.recordsType === 6 ? '安颐健管方案' : '三师健管方案'
  const timeStr = (record.createTime || '').slice(0, 10).replace(/[-:]/g, '')

  let fileName = `${custName}_${schemeTitle}_${timeStr || '方案'}.pdf`
  // 再次双重校验彻底去除文件名中任何可能夹带的 11 位连续手机号及包裹符号
  fileName = fileName.replace(/[(（_/\s-]*1[3-9]\d{9}[)）_/\s-]*/g, '')
  // 去除多重下划线
  fileName = fileName.replace(/_+/g, '_')
  return fileName
}

/**
 * 下载文件
 */
export function downloadFile(url: string, filename: string): void {
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.style.display = 'none'
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
}

/**
 * 获取URL参数
 */
export function getUrlParams(url?: string): Record<string, string> {
  const urlStr = url || window.location.href
  const urlObj = new URL(urlStr)
  const params: Record<string, string> = {}

  urlObj.searchParams.forEach((value, key) => {
    params[key] = value
  })

  return params
}

/**
 * 设置URL参数
 */
export function setUrlParams(
  params: Record<string, string>,
  replace: boolean = false
): void {
  const url = new URL(window.location.href)

  Object.entries(params).forEach(([key, value]) => {
    if (value) {
      url.searchParams.set(key, value)
    } else {
      url.searchParams.delete(key)
    }
  })

  if (replace) {
    window.history.replaceState({}, '', url.toString())
  } else {
    window.history.pushState({}, '', url.toString())
  }
}

/**
 * 睡眠函数
 */
export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * 重试函数
 */
export async function retry<T>(
  fn: () => Promise<T>,
  attempts: number = 3,
  delay: number = 1000
): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    if (attempts <= 1) {
      throw error
    }
    await sleep(delay)
    return retry(fn, attempts - 1, delay * 2) // 指数退避
  }
}

/**
 * 判断字符串是否为本地文件系统路径
 */
export function isLocalFileSystemPath(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return false
  if (/^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\')) {
    return true
  }
  return /^\/(Users|home|var|tmp|opt|mnt|Volumes|private)\//.test(trimmed)
}

/**
 * 规范化体检报告 fileUrls（兼容数组、逗号拼接字符串、嵌套逗号字符串数组与 data URL）
 */
export function normalizeReportFileUrls(fileUrls: unknown): string[] {
  if (!fileUrls) return []

  const rawItems = Array.isArray(fileUrls)
    ? fileUrls
    : typeof fileUrls === 'string'
      ? [fileUrls]
      : []

  const normalized: string[] = []
  const seen = new Set<string>()

  for (const item of rawItems) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed) continue

    const parts = /^data:/i.test(trimmed)
      ? [trimmed]
      : trimmed
          .split(',')
          .map(part => part.trim())
          .filter(Boolean)

    for (const part of parts) {
      if (!seen.has(part)) {
        seen.add(part)
        normalized.push(part)
      }
    }
  }

  return normalized
}

/**
 * 解析远程文件 URL（将相对 API 路径解析为完整 HTTP(S) 地址，保留完整 URL 与本地路径）
 */
export function resolveRemoteFileUrl(rawUrl: string, apiBaseUrl?: string): string {
  const trimmed = (rawUrl || '').trim()
  if (!trimmed) return ''

  if (/^(https?:|blob:|data:|file:)/i.test(trimmed)) {
    return trimmed
  }

  if (trimmed.startsWith('//')) {
    return `https:${trimmed}`
  }

  if (isLocalFileSystemPath(trimmed)) {
    return trimmed
  }

  const trimmedBase = (apiBaseUrl || '').trim()
  const base =
    /^https?:/i.test(trimmedBase)
      ? trimmedBase
      : typeof window !== 'undefined' && /^https?:/i.test(window.location?.origin || '')
        ? window.location.origin
        : ''

  if (!base) {
    return trimmed
  }

  try {
    const resolvedBase = trimmed.startsWith('/')
      ? base
      : base.endsWith('/')
        ? base
        : `${base}/`
    return new URL(trimmed, resolvedBase).toString()
  } catch {
    return trimmed
  }
}

/**
 * 根据 URL 后缀推测图片 MIME 类型
 */
export function guessImageMimeFromUrl(url: string): string {
  const cleanUrl = (url || '').split('#')[0].split('?')[0].toLowerCase()
  if (cleanUrl.endsWith('.png')) return 'image/png'
  if (cleanUrl.endsWith('.jpg') || cleanUrl.endsWith('.jpeg')) return 'image/jpeg'
  if (cleanUrl.endsWith('.gif')) return 'image/gif'
  if (cleanUrl.endsWith('.webp')) return 'image/webp'
  if (cleanUrl.endsWith('.bmp')) return 'image/bmp'
  if (cleanUrl.endsWith('.svg')) return 'image/svg+xml'
  return 'application/octet-stream'
}

/**
 * 根据文件头魔数识别二进制文件类型（支持无后缀或动态下载接口返回的内容）
 */
export function detectBinaryFileKind(
  bytes: Uint8Array
): { kind: 'pdf' | 'image' | 'unknown'; mimeType?: string } {
  if (!bytes || bytes.length < 4) {
    return { kind: 'unknown' }
  }

  // 检查 %PDF- 魔数（允许前导 UTF-8 BOM 或空白字符）
  let offset = 0
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    offset = 3
  }
  while (offset < Math.min(bytes.length, 64) && bytes[offset] <= 0x20) {
    offset += 1
  }
  if (
    offset + 5 <= bytes.length &&
    bytes[offset] === 0x25 &&
    bytes[offset + 1] === 0x50 &&
    bytes[offset + 2] === 0x44 &&
    bytes[offset + 3] === 0x46 &&
    bytes[offset + 4] === 0x2d
  ) {
    return { kind: 'pdf', mimeType: 'application/pdf' }
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { kind: 'image', mimeType: 'image/png' }
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { kind: 'image', mimeType: 'image/jpeg' }
  }

  // GIF: GIF87a / GIF89a
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return { kind: 'image', mimeType: 'image/gif' }
  }

  // WEBP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { kind: 'image', mimeType: 'image/webp' }
  }

  // BMP: BM
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return { kind: 'image', mimeType: 'image/bmp' }
  }

  // SVG: <svg or <?xml ... <svg
  const headText = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.subarray(offset, Math.min(bytes.length, offset + 256)))
    .trimStart()
    .toLowerCase()
  if (headText.startsWith('<svg') || (headText.startsWith('<?xml') && headText.includes('<svg'))) {
    return { kind: 'image', mimeType: 'image/svg+xml' }
  }

  return { kind: 'unknown' }
}
