export function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
}

export function buildHealthSchemeFileName(record: {
  customerName?: string
  userName?: string
  recordsType?: number
  createTime?: string
}): string {
  let custName = (record.customerName || record.userName || '客户').trim()
  custName = custName.replace(/[(（_/\s-]*1[3-9]\d{9}[)）_/\s-]*/g, '').trim()
  custName = custName.replace(/^[-_]+|[-_]+$/g, '').trim() || '客户'
  custName = custName.replace(/[\\/:*?"<>|]/g, '_').trim() || '客户'

  const schemeTitle = record.recordsType === 6 ? '安颐健管方案' : '三师健管方案'
  const timeStr = (record.createTime || '').slice(0, 10).replace(/[-:]/g, '')

  let fileName = `${custName}_${schemeTitle}_${timeStr || '方案'}.pdf`
  fileName = fileName.replace(/[(（_/\s-]*1[3-9]\d{9}[)）_/\s-]*/g, '')
  fileName = fileName.replace(/_+/g, '_')
  return fileName
}

export function downloadFile(url: string, filename: string): void {
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.style.display = 'none'
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
}

export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function isLocalFileSystemPath(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return false
  if (/^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\')) {
    return true
  }
  return /^\/(Users|home|var|tmp|opt|mnt|Volumes|private)\//.test(trimmed)
}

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
      : trimmed.split(',').map(part => part.trim()).filter(Boolean)

    for (const part of parts) {
      if (!seen.has(part)) {
        seen.add(part)
        normalized.push(part)
      }
    }
  }
  return normalized
}

export function resolveRemoteFileUrl(rawUrl: string, apiBaseUrl?: string): string {
  const trimmed = (rawUrl || '').trim()
  if (!trimmed) return ''
  if (/^(https?:|blob:|data:|file:)/i.test(trimmed)) return trimmed
  if (trimmed.startsWith('//')) return `https:${trimmed}`
  if (isLocalFileSystemPath(trimmed)) return trimmed

  const trimmedBase = (apiBaseUrl || '').trim()
  const base = /^https?:/i.test(trimmedBase)
    ? trimmedBase
    : typeof window !== 'undefined' && /^https?:/i.test(window.location?.origin || '')
      ? window.location.origin
      : ''

  if (!base) return trimmed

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

export function detectBinaryFileKind(
  bytes: Uint8Array
): { kind: 'pdf' | 'image' | 'unknown'; mimeType?: string } {
  if (!bytes || bytes.length < 4) return { kind: 'unknown' }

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

  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { kind: 'image', mimeType: 'image/jpeg' }
  }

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

  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return { kind: 'image', mimeType: 'image/bmp' }
  }

  const headText = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.subarray(offset, Math.min(bytes.length, offset + 256)))
    .trimStart()
    .toLowerCase()
  if (headText.startsWith('<svg') || (headText.startsWith('<?xml') && headText.includes('<svg'))) {
    return { kind: 'image', mimeType: 'image/svg+xml' }
  }

  return { kind: 'unknown' }
}
