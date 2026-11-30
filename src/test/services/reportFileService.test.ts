import { beforeEach, describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import { isDesktopApp } from '@/services/desktopEnv'
import { ReportFileService } from '@/services/reportFileService'

vi.mock('@tauri-apps/plugin-opener', () => ({
  openUrl: vi.fn(),
  openPath: vi.fn(),
}))

vi.mock('@/services/desktopEnv', () => ({
  isDesktopApp: vi.fn(),
}))

vi.mock('@/utils/constants', async importOriginal => {
  const actual = await importOriginal<typeof import('@/utils/constants')>()
  return {
    ...actual,
    API_BASE_URL: 'https://api.example.com/prod-api',
  }
})

describe('ReportFileService byte loading and external opener', () => {
  const service = ReportFileService.getInstance()
  const mockInvoke = vi.mocked(invoke)
  const mockOpenUrl = vi.mocked(openUrl)
  const mockIsDesktop = vi.mocked(isDesktopApp)

  const store = new Map<string, string>()

  beforeEach(() => {
    vi.clearAllMocks()
    store.clear()
    vi.mocked(localStorage.getItem).mockImplementation((key: string) => store.get(key) ?? null)
    vi.mocked(localStorage.setItem).mockImplementation((key: string, val: string) => {
      store.set(key, val)
    })
    vi.mocked(localStorage.clear).mockImplementation(() => {
      store.clear()
    })
  })

  it('invokes get_pdf_file_bytes with auth token and API_BASE_URL in desktop mode and decodes ArrayBuffer', async () => {
    mockIsDesktop.mockReturnValue(true)
    localStorage.setItem('auth_token', 'jwt-token-123')
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37])
    mockInvoke.mockResolvedValue(pdfBytes.buffer)

    const result = await service.getPdfFileBytes('/profile/upload/report.pdf')

    expect(mockInvoke).toHaveBeenCalledWith('get_pdf_file_bytes', {
      fileUrlOrPath: '/profile/upload/report.pdf',
      authToken: 'jwt-token-123',
      apiBaseUrl: 'https://api.example.com/prod-api',
    })
    expect(result).toEqual(pdfBytes)
  })

  it('propagates desktop IPC failure directly without masking behind unauthenticated browser fetch', async () => {
    mockIsDesktop.mockReturnValue(true)
    const fetchSpy = vi.fn()
    globalThis.fetch = fetchSpy as unknown as typeof fetch
    mockInvoke.mockRejectedValue(new Error('下载文件失败: HTTP 401'))

    await expect(service.getReportFileBytes('https://api.example.com/report.pdf')).rejects.toThrow(
      'HTTP 401'
    )
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('uses fetch with Bearer token only for same-origin URLs in browser mode and fails on non-OK HTTP status', async () => {
    mockIsDesktop.mockReturnValue(false)
    localStorage.setItem('auth_token', 'jwt-browser-456')
    const sampleBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: 'OK',
        arrayBuffer: async () => sampleBytes.buffer,
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: 'OK',
        arrayBuffer: async () => sampleBytes.buffer,
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: 'Not Found',
      })
    globalThis.fetch = fetchSpy as unknown as typeof fetch

    const resSameOrigin = await service.getReportFileBytes('/profile/a.pdf')
    expect(resSameOrigin).toEqual(sampleBytes)
    expect(fetchSpy).toHaveBeenNthCalledWith(1, 'https://api.example.com/profile/a.pdf', {
      headers: { Authorization: 'Bearer jwt-browser-456' },
    })

    await service.getReportFileBytes('https://cdn.other.com/b.pdf')
    expect(fetchSpy).toHaveBeenNthCalledWith(2, 'https://cdn.other.com/b.pdf', {
      headers: {},
    })

    await expect(service.getReportFileBytes('/profile/missing.pdf')).rejects.toThrow(
      '获取文件失败 (HTTP 404 Not Found)'
    )
  })

  it('opens remote links with plugin-opener openUrl and local paths with open_report_local_file in desktop mode', async () => {
    mockIsDesktop.mockReturnValue(true)
    mockOpenUrl.mockResolvedValue(undefined)
    mockInvoke.mockResolvedValue(undefined)

    await service.openExternalUrl('/profile/upload/report.pdf')
    expect(mockOpenUrl).toHaveBeenCalledWith('https://api.example.com/profile/upload/report.pdf')

    await service.openExternalUrl('D:\\Reports\\report.pdf')
    expect(mockInvoke).toHaveBeenCalledWith('open_report_local_file', {
      filePath: 'D:\\Reports\\report.pdf',
    })
  })
})
