import React from 'react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { MedicalReport } from '@/types'

const viewerPropsSpy = vi.hoisted(() => vi.fn())

vi.mock('@/components/MedicalReportPreviewModal', () => ({
  ReportAttachmentViewer: (props: {
    visible: boolean
    report: MedicalReport | null
    showAttachmentBar?: boolean
    enableArrowNavigation?: boolean
  }) => {
    viewerPropsSpy(props)
    const [idx, setIdx] = React.useState(0)
    if (!props.visible) return null
    return (
      <div data-testid="interpret-left-viewer">
        <span>左原件:{props.report?.reportName}:第{idx + 1}份</span>
        <button type="button" onClick={() => setIdx(1)}>
          切换左原件到第2份
        </button>
      </div>
    )
  },
}))

import { InterpretationVerifyModal } from '@/components/AIAgent/InterpretationVerifyModal'

const sampleReport: MedicalReport = {
  reportId: 'rep-301',
  reportName: '2026年综合体检报告',
  patientId: 'cust-18',
  fileUrls: [
    'https://example.com/a.jpg',
    'https://example.com/b.pdf',
  ],
}

describe('InterpretationVerifyModal（左原件自由翻阅 + 右微信纯文本审改）', () => {
  beforeAll(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    })
  })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('左侧独立切换原件附件不会覆盖右侧正在修改的解读文本', async () => {
    const onSave = vi.fn().mockResolvedValue(true)

    render(
      <InterpretationVerifyModal
        visible={true}
        report={sampleReport}
        interpretationText="【报告整体概览】\n血糖偏高 7.2 mmol/L。"
        reasoningContent="空腹血糖高于参考上限 6.1"
        ocrText="空腹血糖 7.2 mmol/L"
        interpretationModel="deepseek-flash"
        onSave={onSave}
        onClose={vi.fn()}
      />
    )

    expect(viewerPropsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        showAttachmentBar: true,
        enableArrowNavigation: false,
      })
    )

    const textarea = screen.getByPlaceholderText(/AI 生成的体检报告解读将在此展示/) as HTMLTextAreaElement
    fireEvent.change(textarea, {
      target: { value: '【报告整体概览】\n血糖偏高 7.2 mmol/L，建议两周后内分泌科复查。' },
    })

    // 切换左侧原件到第 2 份
    fireEvent.click(screen.getByText('切换左原件到第2份'))
    expect(screen.getByTestId('interpret-left-viewer')).toHaveTextContent('第2份')

    // 右侧正在审改的内容应完整保留
    expect(textarea.value).toBe('【报告整体概览】\n血糖偏高 7.2 mmol/L，建议两周后内分泌科复查。')
    expect(screen.getByText('有未保存修改')).toBeInTheDocument()

    // 折叠参考区应可按需展开查看深度思考或 OCR 原文
    fireEvent.click(screen.getByText('已识别 OCR 原文（图片模糊时可辅助核对数值）'))
    await waitFor(() => {
      expect(screen.getByText('空腹血糖 7.2 mmol/L')).toBeInTheDocument()
    })
  })

  it('支持保存并一键复制微信文本；若保存返回失败则保留未保存标记且不写入剪贴板', async () => {
    const onSave = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)

    render(
      <InterpretationVerifyModal
        visible={true}
        report={sampleReport}
        interpretationText="初始解读文本"
        onSave={onSave}
        onClose={vi.fn()}
      />
    )

    const textarea = screen.getByPlaceholderText(/AI 生成的体检报告解读将在此展示/) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '  修改后的微信发送文本\n第二行建议  ' } })

    // 第一次保存失败：不得清空待保存状态，也不得复制
    fireEvent.click(screen.getByText('保存并一键复制微信文本'))
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1)
    })
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled()
    expect(screen.getByText('有未保存修改')).toBeInTheDocument()

    // 第二次保存成功并复制修剪后的纯文本
    fireEvent.click(screen.getByText('保存并一键复制微信文本'))
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(2)
      expect(onSave).toHaveBeenLastCalledWith('  修改后的微信发送文本\n第二行建议  ', {
        silent: true,
      })
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        '修改后的微信发送文本\n第二行建议'
      )
    })
    expect(screen.queryByText('有未保存修改')).not.toBeInTheDocument()
  })

  it('多份联合解读审改模式下支持左侧切换不同报告原件且保留右侧审改草稿', async () => {
    const rep1: MedicalReport = {
      reportId: 'rep-2024',
      reportName: '2024年度体检报告',
      reportTime: '2024-11-10',
      fileUrls: ['https://example.com/2024.jpg'],
    }
    const rep2: MedicalReport = {
      reportId: 'rep-2025',
      reportName: '2025年度体检报告',
      reportTime: '2025-11-20',
      fileUrls: ['https://example.com/2025.jpg'],
    }

    render(
      <InterpretationVerifyModal
        visible={true}
        report={rep1}
        reports={[rep1, rep2]}
        titleSubtitle="2024-11-10 + 2025-11-20（2份联合）"
        interpretationText="【多份报告整体概览】\n历年指标对比初始文本。"
        onSave={vi.fn().mockResolvedValue(true)}
        onClose={vi.fn()}
      />
    )

    expect(screen.getByText('多份报告联合解读对照审改')).toBeInTheDocument()
    expect(screen.getByTestId('interpret-left-viewer')).toHaveTextContent('2024年度体检报告')

    const textarea = screen.getByPlaceholderText(/AI 生成的体检报告解读将在此展示/) as HTMLTextAreaElement
    fireEvent.change(textarea, {
      target: { value: '【多份报告整体概览】\n医生已核对两份原件，血脂持续偏高。' },
    })

    // 左侧点击切换到第 2 份报告原件
    fireEvent.click(screen.getByText('2. 2025-11-20'))
    expect(screen.getByTestId('interpret-left-viewer')).toHaveTextContent('2025年度体检报告')

    // 右侧审改草稿应完整保留
    expect(textarea.value).toBe('【多份报告整体概览】\n医生已核对两份原件，血脂持续偏高。')
    expect(screen.getByText('有未保存修改')).toBeInTheDocument()
  })
})
