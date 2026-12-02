import React from 'react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { MedicalReport, ReportOcrAttachment } from '@/types'

vi.mock('@/components/MedicalReportPreviewModal', () => ({
  ReportAttachmentViewer: ({ visible, activeIndex = 0, report }: any) =>
    visible ? (
      <div data-testid="split-left-viewer">
        左原件:{report?.reportName}:第{activeIndex + 1}份
      </div>
    ) : null,
  extractFileExtensionLabel: (url: string) =>
    url.toLowerCase().includes('.pdf') ? 'PDF' : 'JPG',
}))

import { normalizeOcrMarkdownForEditor } from '@/components/AIAgent/ocrMarkdownUtils'
import { OcrMarkdownEditor } from '@/components/AIAgent/OcrMarkdownEditor'
import { OcrVerifyModal } from '@/components/AIAgent/OcrVerifyModal'

const sampleReport: MedicalReport = {
  reportId: 'rep-202',
  reportName: '2026年肝肾功能与血脂体检',
  patientId: 'cust-9',
  fileUrls: [
    'https://example.com/page1.jpg',
    'https://example.com/page2.pdf',
  ],
}

const sampleAttachments: ReportOcrAttachment[] = [
  {
    id: 'att-0',
    report_id: 'rep-202',
    patient_id: 'cust-9',
    attachment_index: 0,
    file_url: 'https://example.com/page1.jpg',
    file_name: 'page1.jpg',
    status: 'completed',
    ocr_text: [
      '## 肝功能检查',
      '',
      '| 检查项目 | 测定值 | 参考范围 |',
      '| --- | --- | --- |',
      '| 谷丙转氨酶(ALT) | 52 ↑ | 9-50 U/L |',
    ].join('\n'),
    page_count: 1,
    error_message: null,
    updated_at: '2026-12-02T08:00:00Z',
  },
  {
    id: 'att-1',
    report_id: 'rep-202',
    patient_id: 'cust-9',
    attachment_index: 1,
    file_url: 'https://example.com/page2.pdf',
    file_name: 'page2.pdf',
    status: 'completed',
    ocr_text: [
      '    <table>',
      '      <tr><td>项目</td><td>结果</td><td>单位</td></tr>',
      '',
      '      <tr><td>甘油三酯</td><td>2.35</td><td>mmol/L</td></tr>',
      '    </table>',
    ].join('\n'),
    page_count: 1,
    error_message: null,
    updated_at: '2026-12-02T08:00:00Z',
  },
]

describe('OcrMarkdownEditor & OcrVerifyModal', () => {
  beforeAll(() => {
    HTMLElement.prototype.scrollIntoView = vi.fn()
  })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('normalizes indented HTML tables without <th> into clean table blocks', () => {
    const raw = [
      '### 检验单',
      '    <table>',
      '      <tr><td>项目</td><td>数值</td></tr>',
      '',
      '      <tr><td>血糖</td><td>6.8</td></tr>',
      '    </table>',
    ].join('\n')

    const normalized = normalizeOcrMarkdownForEditor(raw)
    expect(normalized).toContain('<tr><th>项目</th><th>数值</th></tr>')
    expect(normalized).toContain('<tr><td>血糖</td><td>6.8</td></tr>')
    expect(normalized).not.toContain('    <table>')
  })

  it('renders both Markdown tables and inline HTML tables as real visual HTML <table> in TipTap', async () => {
    const { rerender } = render(
      <OcrMarkdownEditor
        value={sampleAttachments[0].ocr_text || ''}
        documentKey="rep-202:0"
        onChange={vi.fn()}
      />
    )

    await waitFor(() => {
      const table = document.querySelector('.ocr-md-prosemirror table')
      expect(table).not.toBeNull()
      expect(table?.textContent).toContain('谷丙转氨酶(ALT)')
      expect(table?.textContent).toContain('52 ↑')
    })

    rerender(
      <OcrMarkdownEditor
        value={sampleAttachments[1].ocr_text || ''}
        documentKey="rep-202:1"
        onChange={vi.fn()}
      />
    )

    await waitFor(() => {
      const table = document.querySelector('.ocr-md-prosemirror table')
      expect(table).not.toBeNull()
      expect(table?.querySelectorAll('th').length).toBe(3)
      expect(table?.textContent).toContain('甘油三酯')
      expect(table?.textContent).toContain('2.35')
    })
  })

  it('syncs attachment switching between left original viewer and right editor, and saves edits per attachment', async () => {
    const onSaveAttachment = vi.fn().mockResolvedValue(undefined)
    const onClose = vi.fn()

    render(
      <OcrVerifyModal
        visible={true}
        report={sampleReport}
        attachments={sampleAttachments}
        combinedOcrText=""
        onSaveAttachment={onSaveAttachment}
        onClose={onClose}
      />
    )

    await waitFor(() => {
      expect(screen.getByTestId('split-left-viewer')).toHaveTextContent('第1份')
      expect(document.querySelector('.ocr-md-prosemirror table')?.textContent).toContain('52 ↑')
    })

    // 切换到第 2 份附件（PDF）
    fireEvent.click(screen.getByText('附件 2'))

    await waitFor(() => {
      expect(screen.getByTestId('split-left-viewer')).toHaveTextContent('第2份')
      expect(document.querySelector('.ocr-md-prosemirror table')?.textContent).toContain('甘油三酯')
    })

    // 切换到源码修改甘油三酯数值并保存当前附件
    fireEvent.click(screen.getByText('Markdown 源码'))
    const sourceTextarea = document.querySelector('.ocr-md-source-textarea') as HTMLTextAreaElement
    fireEvent.change(sourceTextarea, {
      target: {
        value: '| 项目 | 结果 | 单位 |\n| --- | --- | --- |\n| 甘油三酯 | 1.98 | mmol/L |',
      },
    })

    // 切回排版视图，确认可视化表格同步更新且可保存
    fireEvent.click(screen.getByText('排版视图'))
    await waitFor(() => {
      expect(document.querySelector('.ocr-md-prosemirror table')?.textContent).toContain('1.98')
    })

    fireEvent.click(screen.getByText('保存当前附件'))

    await waitFor(() => {
      expect(onSaveAttachment).toHaveBeenCalledWith(
        sampleAttachments[1],
        expect.stringContaining('1.98')
      )
    })
  })
})
