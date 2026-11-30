import { describe, expect, it } from 'vitest'
import {
  detectBinaryFileKind,
  guessImageMimeFromUrl,
  isLocalFileSystemPath,
  normalizeReportFileUrls,
  resolveRemoteFileUrl,
} from '@/utils/helpers'

describe('report helpers', () => {
  describe('normalizeReportFileUrls', () => {
    it('returns empty array for empty or invalid values', () => {
      expect(normalizeReportFileUrls(null)).toEqual([])
      expect(normalizeReportFileUrls(undefined)).toEqual([])
      expect(normalizeReportFileUrls('')).toEqual([])
      expect(normalizeReportFileUrls([])).toEqual([])
      expect(normalizeReportFileUrls(123)).toEqual([])
    })

    it('splits comma-separated strings and comma-joined array entries while deduplicating', () => {
      expect(
        normalizeReportFileUrls(
          ' https://example.com/a.pdf , https://example.com/b.jpg , https://example.com/a.pdf '
        )
      ).toEqual(['https://example.com/a.pdf', 'https://example.com/b.jpg'])

      expect(
        normalizeReportFileUrls([
          'https://example.com/1.pdf,https://example.com/2.pdf',
          'https://example.com/3.png',
        ])
      ).toEqual([
        'https://example.com/1.pdf',
        'https://example.com/2.pdf',
        'https://example.com/3.png',
      ])
    })

    it('preserves data URLs containing base64 commas intact', () => {
      const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ'
      expect(normalizeReportFileUrls([dataUrl, 'https://example.com/report.pdf'])).toEqual([
        dataUrl,
        'https://example.com/report.pdf',
      ])
    })
  })

  describe('isLocalFileSystemPath', () => {
    it('detects Windows, UNC, and local Unix paths', () => {
      expect(isLocalFileSystemPath('D:\\Reports\\张三\\report.pdf')).toBe(true)
      expect(isLocalFileSystemPath('C:/temp/report.png')).toBe(true)
      expect(isLocalFileSystemPath('\\\\server\\share\\report.pdf')).toBe(true)
      expect(isLocalFileSystemPath('/Users/doctor/Desktop/report.pdf')).toBe(true)
      expect(isLocalFileSystemPath('/profile/upload/2025/report.pdf')).toBe(false)
      expect(isLocalFileSystemPath('https://example.com/report.pdf')).toBe(false)
    })
  })

  describe('resolveRemoteFileUrl', () => {
    it('resolves relative server paths against API base origin while preserving full URLs and local paths', () => {
      expect(
        resolveRemoteFileUrl('/profile/upload/2025/report.pdf', 'https://api.example.com:8443/prod-api')
      ).toBe('https://api.example.com:8443/profile/upload/2025/report.pdf')

      expect(
        resolveRemoteFileUrl('profile/upload/report.pdf', 'https://api.example.com/prod-api')
      ).toBe('https://api.example.com/prod-api/profile/upload/report.pdf')

      expect(
        resolveRemoteFileUrl('//cdn.example.com/file.pdf', 'https://api.example.com/prod-api')
      ).toBe('https://cdn.example.com/file.pdf')

      expect(
        resolveRemoteFileUrl('https://oss.example.com/a.pdf', 'https://api.example.com/prod-api')
      ).toBe('https://oss.example.com/a.pdf')

      expect(
        resolveRemoteFileUrl('D:\\Reports\\a.pdf', 'https://api.example.com/prod-api')
      ).toBe('D:\\Reports\\a.pdf')
    })
  })

  describe('detectBinaryFileKind', () => {
    it('identifies PDF magic bytes including optional BOM and leading whitespace', () => {
      const plainPdf = new TextEncoder().encode('%PDF-1.7\n1 0 obj')
      expect(detectBinaryFileKind(plainPdf)).toEqual({
        kind: 'pdf',
        mimeType: 'application/pdf',
      })

      const bomPdf = new Uint8Array([0xef, 0xbb, 0xbf, 0x20, 0x0a, 0x25, 0x50, 0x44, 0x46, 0x2d, 0x31])
      expect(detectBinaryFileKind(bomPdf)).toEqual({
        kind: 'pdf',
        mimeType: 'application/pdf',
      })
    })

    it('identifies common image signatures and SVG', () => {
      expect(
        detectBinaryFileKind(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]))
      ).toEqual({ kind: 'image', mimeType: 'image/png' })

      expect(detectBinaryFileKind(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00]))).toEqual({
        kind: 'image',
        mimeType: 'image/jpeg',
      })

      expect(
        detectBinaryFileKind(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))
      ).toEqual({ kind: 'image', mimeType: 'image/svg+xml' })
    })

    it('returns unknown for unrecognized or truncated data', () => {
      expect(detectBinaryFileKind(new Uint8Array([0x01, 0x02]))).toEqual({ kind: 'unknown' })
      expect(detectBinaryFileKind(new TextEncoder().encode('<html><body>Not a PDF</body></html>'))).toEqual({
        kind: 'unknown',
      })
    })
  })

  describe('guessImageMimeFromUrl', () => {
    it('guesses image mime types regardless of query parameters', () => {
      expect(guessImageMimeFromUrl('https://example.com/img/scan.PNG?token=abc#page=1')).toBe('image/png')
      expect(guessImageMimeFromUrl('https://example.com/img/scan.jpeg')).toBe('image/jpeg')
      expect(guessImageMimeFromUrl('https://example.com/img/scan.webp')).toBe('image/webp')
      expect(guessImageMimeFromUrl('https://example.com/download?id=1')).toBe('application/octet-stream')
    })
  })
})
