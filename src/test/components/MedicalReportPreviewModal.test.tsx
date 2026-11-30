import React from 'react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import * as pdfjsLib from 'pdfjs-dist'
import type { MedicalReport } from '@/types'

const mockReportFileService = vi.hoisted(() => ({
  getPdfFileBytes: vi.fn(),
  getReportFileBytes: vi.fn(),
  openExternalUrl: vi.fn(),
  openLocalFile: vi.fn(),
}))

vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({
  default: '/mock/pdf.worker.min.mjs',
}))

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: vi.fn(),
}))

vi.mock('@/services/reportFileService', () => ({
  ReportFileService: {
    getInstance: () => mockReportFileService,
  },
  reportFileService: mockReportFileService,
}))

vi.mock('@/services', async importOriginal => {
  const actual = await importOriginal<typeof import('@/services')>()
  return {
    ...actual,
    ReportFileService: {
      getInstance: () => mockReportFileService,
    },
    reportFileService: mockReportFileService,
  }
})

vi.mock('@/stores/authStore', () => ({
  useAuthStore: (selector: (state: any) => any) =>
    selector({
      user: { name: '张医生', phone: '13800001234' },
      token: 'test-token',
    }),
}))

import { MedicalReportPreviewModal } from '@/components/MedicalReportPreviewModal'

function createMockPdfDoc(options?: { failRender?: boolean }) {
  return {
    numPages: 1,
    destroy: vi.fn().mockResolvedValue(undefined),
    getPage: vi.fn().mockResolvedValue({
      rotate: 0,
      getViewport: () => ({ width: 400, height: 600 }),
      render: () => ({
        cancel: vi.fn(),
        promise: options?.failRender
          ? Promise.reject(new Error('OpenJPEG WASM blocked'))
          : Promise.resolve(),
      }),
    }),
  }
}

describe('MedicalReportPreviewModal & PdfViewer regression coverage', () => {
  const mockGetDocument = vi.mocked(pdfjsLib.getDocument)

  beforeAll(() => {
    HTMLElement.prototype.scrollIntoView = vi.fn()
    HTMLCanvasElement.prototype.getContext = vi.fn(
      () =>
        ({
          save: vi.fn(),
          restore: vi.fn(),
          scale: vi.fn(),
          translate: vi.fn(),
          rotate: vi.fn(),
          clearRect: vi.fn(),
          fillRect: vi.fn(),
          fillText: vi.fn(),
          strokeText: vi.fn(),
          drawImage: vi.fn(),
          beginPath: vi.fn(),
          closePath: vi.fn(),
          measureText: vi.fn(() => ({ width: 60 })),
          imageSmoothingEnabled: true,
          imageSmoothingQuality: 'high',
          font: '',
          fillStyle: '',
          textAlign: 'left',
          textBaseline: 'top',
          globalAlpha: 1,
        }) as any
    )
    HTMLCanvasElement.prototype.toDataURL = vi.fn(() => 'data:image/png;base64,')
    if (!URL.createObjectURL) {
      URL.createObjectURL = vi.fn(() => 'blob:mock-preview')
    } else {
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-preview')
    }
    if (!URL.revokeObjectURL) {
      URL.revokeObjectURL = vi.fn()
    } else {
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    }
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockReportFileService.openExternalUrl.mockResolvedValue(undefined)
    mockReportFileService.openLocalFile.mockResolvedValue(undefined)
  })

  it('splits comma-joined fileUrls inside array and configures PDF.js standardFontDataUrl without iframe', async () => {
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37])
    mockReportFileService.getPdfFileBytes.mockResolvedValue(pdfBytes)
    const mockDoc = createMockPdfDoc()
    mockGetDocument.mockReturnValue({
      promise: Promise.resolve(mockDoc),
      destroy: vi.fn(),
    } as any)

    const report: MedicalReport = {
      id: 'rep-1',
      reportName: '年度体检报告',
      fileUrls: ['https://example.com/a.pdf,https://example.com/b.jpg'],
    }

    render(<MedicalReportPreviewModal visible={true} report={report} onClose={vi.fn()} />)

    expect(screen.getByText('附件 1 (PDF)')).toBeInTheDocument()
    expect(screen.getByText('附件 2 (JPG)')).toBeInTheDocument()
    expect(document.querySelector('iframe')).toBeNull()

    await waitFor(() => {
      expect(mockGetDocument).toHaveBeenCalledTimes(1)
    })

    const getDocArg = mockGetDocument.mock.calls[0][0] as any
    expect(getDocArg.cMapUrl).toBe('/pdfjs/cmaps/')
    expect(getDocArg.standardFontDataUrl).toBe('/pdfjs/standard_fonts/')
    expect(getDocArg.data).toBeInstanceOf(Uint8Array)
    expect(getDocArg.data.buffer).not.toBe(pdfBytes.buffer)

    await waitFor(() => {
      expect(screen.getByText('第 1 页')).toBeInTheDocument()
    })
  })

  it('probes extensionless download URLs by magic bytes and renders PDF via PdfViewer instead of blank iframe', async () => {
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34])
    mockReportFileService.getReportFileBytes.mockResolvedValue(pdfBytes)
    const mockDoc = createMockPdfDoc()
    mockGetDocument.mockReturnValue({
      promise: Promise.resolve(mockDoc),
      destroy: vi.fn(),
    } as any)

    const report: MedicalReport = {
      id: 'rep-2',
      reportName: '动态接口报告',
      fileUrls: ['https://example.com/api/report/download?id=99'],
    }

    render(<MedicalReportPreviewModal visible={true} report={report} onClose={vi.fn()} />)

    await waitFor(() => {
      expect(mockReportFileService.getReportFileBytes).toHaveBeenCalledWith(
        'https://example.com/api/report/download?id=99'
      )
      expect(mockGetDocument).toHaveBeenCalledTimes(1)
    })

    const getDocArg = mockGetDocument.mock.calls[0][0] as any
    expect(getDocArg.data.buffer).not.toBe(pdfBytes.buffer)
    expect(document.querySelector('iframe')).toBeNull()

    await waitFor(() => {
      expect(screen.getByText('第 1 页')).toBeInTheDocument()
    })
  })

  it('prefers locally archived file path from reportStatus when available', async () => {
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])
    mockReportFileService.getPdfFileBytes.mockResolvedValue(pdfBytes)
    const mockDoc = createMockPdfDoc()
    mockGetDocument.mockReturnValue({
      promise: Promise.resolve(mockDoc),
      destroy: vi.fn(),
    } as any)

    const report: MedicalReport = {
      id: 'rep-3',
      reportName: '已归档报告',
      fileUrls: ['https://example.com/remote.pdf'],
    }

    render(
      <MedicalReportPreviewModal
        visible={true}
        report={report}
        onClose={vi.fn()}
        reportStatus={{
          reportId: 'rep-3',
          reportDir: 'D:\\Reports\\rep-3',
          allDownloaded: true,
          hasUpdates: false,
          files: [
            {
              url: 'https://example.com/remote.pdf',
              fileName: 'remote.pdf',
              localPath: 'D:\\Reports\\rep-3\\remote.pdf',
              exists: true,
              fileSize: 1024,
              isOutdated: false,
            },
          ],
        }}
      />
    )

    await waitFor(() => {
      expect(mockReportFileService.getPdfFileBytes).toHaveBeenCalledWith(
        'D:\\Reports\\rep-3\\remote.pdf'
      )
    })
  })

  it('shows visible page error state instead of blank screen when PdfPageItem rendering fails', async () => {
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])
    mockReportFileService.getPdfFileBytes.mockResolvedValue(pdfBytes)
    const mockDoc = createMockPdfDoc({ failRender: true })
    mockGetDocument.mockReturnValue({
      promise: Promise.resolve(mockDoc),
      destroy: vi.fn(),
    } as any)

    const report: MedicalReport = {
      id: 'rep-4',
      reportName: 'JPEG2000 扫描报告',
      fileUrls: ['https://example.com/scan.pdf'],
    }

    render(<MedicalReportPreviewModal visible={true} report={report} onClose={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('第 1 页渲染失败')).toBeInTheDocument()
      expect(screen.getByText('OpenJPEG WASM blocked')).toBeInTheDocument()
    })
  })

  it('shows informative fallback panel with external open action when binary format is unsupported', async () => {
    mockReportFileService.getReportFileBytes.mockResolvedValue(
      new TextEncoder().encode('PK\x03\x04not-a-pdf-or-image')
    )

    const report: MedicalReport = {
      id: 'rep-5',
      reportName: '压缩包附件',
      fileUrls: ['https://example.com/files/archive.zip'],
    }

    render(<MedicalReportPreviewModal visible={true} report={report} onClose={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByText('当前附件格式暂不支持内嵌预览')).toBeInTheDocument()
    })

    expect(document.querySelector('iframe')).toBeNull()

    const openBtn = screen.getByRole('button', { name: /在浏览器中打开/ })
    fireEvent.click(openBtn)
    expect(mockReportFileService.openExternalUrl).toHaveBeenCalledWith(
      'https://example.com/files/archive.zip'
    )
  })
})
