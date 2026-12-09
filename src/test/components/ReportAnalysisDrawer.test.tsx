import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import type { MedicalReport, ReportAiDetail, ReportOcrAttachment, StreamChunkPayload } from '@/types'

const aiMocks = vi.hoisted(() => ({
  getApiKeyStatus: vi.fn(),
  getAIConfig: vi.fn(),
  listReportAiSummaries: vi.fn(),
  listMultiReportInterpretations: vi.fn(),
  saveMultiReportInterpretation: vi.fn(),
  deleteMultiReportInterpretation: vi.fn(),
  reconcileReportAttachments: vi.fn(),
  recognizeReportAttachment: vi.fn(),
  getReportAiDetail: vi.fn(),
  saveReportAiRecord: vi.fn(),
  saveReportOcrAttachment: vi.fn(),
  startStreamChat: vi.fn(),
  abortStreamChat: vi.fn(),
}))

vi.mock('@/services/ai/aiService', () => ({
  aiService: aiMocks,
  DEFAULT_MODEL: 'deepseek-flash',
}))

vi.mock('@/components/MedicalReportPreviewModal', () => ({
  MedicalReportPreviewModal: ({ visible, report }: any) =>
    visible ? <div data-testid="mock-preview-modal">原件预览:{report?.reportName}</div> : null,
  ReportAttachmentViewer: ({ visible, activeIndex = 0, report }: any) =>
    visible ? (
      <div data-testid="mock-attachment-viewer">
        原件视图:{report?.reportName}:附件{activeIndex + 1}
      </div>
    ) : null,
  extractFileExtensionLabel: (url: string) =>
    url.toLowerCase().includes('.pdf') ? 'PDF' : 'JPG',
}))

import { ReportAnalysisDrawer } from '@/components/AIAgent/ReportAnalysisDrawer'

const sampleReport: MedicalReport = {
  reportId: 'rep-101',
  reportName: '2026年度常规体检报告',
  medicalOrg: '美年大健康',
  reportTime: '2026-11-25',
  fileUrls: [
    'https://example.com/img1.jpg',
    'https://example.com/img2.jpg',
  ],
}

function makeAttachment(
  index: number,
  status: 'pending' | 'completed' | 'failed',
  ocrText: string | null = null,
  errorMessage: string | null = null
): ReportOcrAttachment {
  return {
    id: `att-${index}`,
    report_id: 'rep-101',
    patient_id: 'cust-1',
    attachment_index: index,
    file_url: `https://example.com/img${index + 1}.jpg`,
    file_name: `img${index + 1}.jpg`,
    status,
    ocr_text: ocrText,
    page_count: status === 'completed' ? 1 : 0,
    error_message: errorMessage,
    updated_at: '2026-11-30T08:00:00Z',
  }
}

describe('ReportAnalysisDrawer：识别、局部重试、原件查看与深度思考解读', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    aiMocks.getApiKeyStatus.mockResolvedValue(true)
    aiMocks.getAIConfig.mockResolvedValue({
      has_configured: true,
      base_url: 'https://api.deepseek.com/v1',
      model: 'deepseek-flash',
    })
    aiMocks.listReportAiSummaries.mockResolvedValue([])
    aiMocks.listMultiReportInterpretations.mockResolvedValue([])
    aiMocks.saveMultiReportInterpretation.mockImplementation(async (input: any) => ({
      id: 'multi-1',
      patient_id: input.patient_id,
      report_ids_json: JSON.stringify(input.report_ids),
      report_set_key: JSON.stringify([...input.report_ids].sort()),
      reports_snapshot_json: input.reports_snapshot_json ?? null,
      title: input.title ?? null,
      custom_prompt: input.custom_prompt ?? null,
      interpretation_text: input.interpretation_text ?? null,
      reasoning_content: input.reasoning_content ?? null,
      interpretation_model: input.interpretation_model ?? 'deepseek-flash',
      interpretation_updated_at: input.interpretation_updated_at ?? '2026-12-07T08:00:00Z',
      created_at: '2026-12-07T08:00:00Z',
      updated_at: '2026-12-07T08:00:00Z',
    }))
    aiMocks.deleteMultiReportInterpretation.mockResolvedValue(undefined)
    aiMocks.saveReportAiRecord.mockImplementation(async (input: any) => ({
      ...input,
      ocr_status: 'completed',
      created_at: '2026-11-30T08:00:00Z',
      updated_at: '2026-11-30T08:00:00Z',
    }))

    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    })
  })

  it('部分附件识别失败后，仅重试失败的附件并支持查看报告原件', async () => {
    const initialDetail: ReportAiDetail = {
      record: null,
      attachments: [makeAttachment(0, 'pending'), makeAttachment(1, 'pending')],
    }
    aiMocks.reconcileReportAttachments.mockResolvedValue(initialDetail)

    // 第一次：第1个成功，第2个失败
    aiMocks.recognizeReportAttachment
      .mockResolvedValueOnce(makeAttachment(0, 'completed', '谷丙转氨酶 52 U/L'))
      .mockResolvedValueOnce(makeAttachment(1, 'failed', null, '连接超时'))
      // 重试失败项时，仅会再调一次（index 1）
      .mockResolvedValueOnce(makeAttachment(1, 'completed', '甘油三酯 2.3 mmol/L'))

    aiMocks.getReportAiDetail
      .mockResolvedValueOnce({
        record: {
          report_id: 'rep-101',
          patient_id: 'cust-1',
          ocr_combined_text: '【附件 1 · img1.jpg】\n谷丙转氨酶 52 U/L',
          ocr_status: 'partial',
          created_at: '2026-11-30T08:00:00Z',
          updated_at: '2026-11-30T08:00:00Z',
        },
        attachments: [
          makeAttachment(0, 'completed', '谷丙转氨酶 52 U/L'),
          makeAttachment(1, 'failed', null, '连接超时'),
        ],
      })
      .mockResolvedValueOnce({
        record: {
          report_id: 'rep-101',
          patient_id: 'cust-1',
          ocr_combined_text: '【附件 1 · img1.jpg】\n谷丙转氨酶 52 U/L',
          ocr_status: 'partial',
          created_at: '2026-11-30T08:00:00Z',
          updated_at: '2026-11-30T08:00:00Z',
        },
        attachments: [
          makeAttachment(0, 'completed', '谷丙转氨酶 52 U/L'),
          makeAttachment(1, 'failed', null, '连接超时'),
        ],
      })
      .mockResolvedValueOnce({
        record: {
          report_id: 'rep-101',
          patient_id: 'cust-1',
          ocr_combined_text:
            '【附件 1 · img1.jpg】\n谷丙转氨酶 52 U/L\n\n【附件 2 · img2.jpg】\n甘油三酯 2.3 mmol/L',
          ocr_status: 'completed',
          created_at: '2026-11-30T08:00:00Z',
          updated_at: '2026-11-30T08:00:00Z',
        },
        attachments: [
          makeAttachment(0, 'completed', '谷丙转氨酶 52 U/L'),
          makeAttachment(1, 'completed', '甘油三酯 2.3 mmol/L'),
        ],
      })

    render(
      <ReportAnalysisDrawer
        visible={true}
        onClose={vi.fn()}
        customer={{ id: 'cust-1', customerName: '张伟', mobile: '13900000000' }}
        reports={[sampleReport]}
        initialReportId="rep-101"
      />
    )

    await waitFor(() => {
      expect(screen.getByText('开始识别报告')).toBeInTheDocument()
    })

    // 点击“查看报告原件”
    fireEvent.click(screen.getAllByText('查看报告原件')[0])
    expect(screen.getByTestId('mock-preview-modal')).toHaveTextContent('2026年度常规体检报告')

    // 开始顺序识别
    fireEvent.click(screen.getByText('开始识别报告'))

    await waitFor(() => {
      expect(screen.getByText(/仅重试失败附件 \(1\)/)).toBeInTheDocument()
    })
    expect(aiMocks.recognizeReportAttachment).toHaveBeenCalledTimes(2)

    // 仅重试失败的附件（index 1）
    fireEvent.click(screen.getByText(/仅重试失败附件 \(1\)/))

    await waitFor(() => {
      expect(aiMocks.recognizeReportAttachment).toHaveBeenCalledTimes(3)
    })
    expect(aiMocks.recognizeReportAttachment).toHaveBeenLastCalledWith(
      expect.objectContaining({ attachmentIndex: 1 })
    )
  })

  it('生成解读时默认开启深度思考、带上医生补充要求，并可修改和一键复制微信文本', async () => {
    const readyDetail: ReportAiDetail = {
      record: {
        report_id: 'rep-101',
        patient_id: 'cust-1',
        ocr_combined_text: '空腹血糖 7.2 mmol/L（参考 3.9-6.1）',
        ocr_status: 'completed',
        created_at: '2026-11-30T08:00:00Z',
        updated_at: '2026-11-30T08:00:00Z',
      },
      attachments: [makeAttachment(0, 'completed', '空腹血糖 7.2 mmol/L（参考 3.9-6.1）')],
    }
    aiMocks.reconcileReportAttachments.mockResolvedValue(readyDetail)

    aiMocks.startStreamChat.mockImplementation(
      async (_params: any, onChunk: (payload: StreamChunkPayload) => void) => {
        onChunk({
          request_id: _params.requestId,
          delta_reasoning: '先分析空腹血糖升高幅度...',
          done: false,
        })
        onChunk({
          request_id: _params.requestId,
          delta_content: '【报告整体概览】\n本次血糖偏高，建议控制精制碳水。',
          done: false,
        })
        onChunk({
          request_id: _params.requestId,
          done: true,
        })
        return () => {}
      }
    )

    render(
      <ReportAnalysisDrawer
        visible={true}
        onClose={vi.fn()}
        customer={{ id: 'cust-1', customerName: '张伟', mobile: '13900000000' }}
        reports={[sampleReport]}
        initialReportId="rep-101"
      />
    )

    await waitFor(() => {
      expect(screen.getByText('生成解读报告')).toBeInTheDocument()
    })

    // 填写医生补充要求
    const promptInput = screen.getByPlaceholderText(/输入您对本次解读的特别要求/)
    fireEvent.change(promptInput, { target: { value: '提醒客户少喝含糖饮料' } })

    fireEvent.click(screen.getByText('生成解读报告'))

    await waitFor(() => {
      expect(aiMocks.startStreamChat).toHaveBeenCalledTimes(1)
    })

    const callParams = aiMocks.startStreamChat.mock.calls[0][0]
    expect(callParams.thinking).toEqual({ type: 'enabled' })
    expect(callParams.messages[1].content).toContain('提醒客户少喝含糖饮料')

    // 医生在文本域手动修改并一键复制
    const editor = screen.getByPlaceholderText(/生成后的体检报告解读将呈现在这里/) as HTMLTextAreaElement
    await waitFor(() => {
      expect(editor.value).toContain('本次血糖偏高')
    })

    fireEvent.change(editor, {
      target: { value: '【报告整体概览】\n张伟您好，本次血糖略偏高，建议先控糖并在两周后复查。' },
    })

    fireEvent.click(screen.getByText('一键复制微信文本'))

    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        '【报告整体概览】\n张伟您好，本次血糖略偏高，建议先控糖并在两周后复查。'
      )
    })
  })

  it('点击“放大核对与修正”打开左原件右可视化校对窗，保存附件修改后自动更新识别文本', async () => {
    const initialDetail: ReportAiDetail = {
      record: {
        report_id: 'rep-101',
        patient_id: 'cust-1',
        ocr_combined_text:
          '【附件 1 · img1.jpg】\n| 项目 | 结果 |\n| --- | --- |\n| ALT | 42 |',
        ocr_status: 'partial',
        created_at: '2026-11-30T08:00:00Z',
        updated_at: '2026-11-30T08:00:00Z',
      },
      attachments: [
        makeAttachment(0, 'completed', '| 项目 | 结果 |\n| --- | --- |\n| ALT | 42 |'),
        makeAttachment(1, 'completed', '心电图正常'),
      ],
    }
    aiMocks.reconcileReportAttachments.mockResolvedValue(initialDetail)
    aiMocks.saveReportOcrAttachment.mockResolvedValue(
      makeAttachment(0, 'completed', '| 项目 | 结果 |\n| --- | --- |\n| ALT | 45 |')
    )
    aiMocks.getReportAiDetail.mockResolvedValue({
      record: {
        report_id: 'rep-101',
        patient_id: 'cust-1',
        ocr_combined_text:
          '【附件 1 · img1.jpg】\n| 项目 | 结果 |\n| --- | --- |\n| ALT | 45 |\n\n【附件 2 · img2.jpg】\n心电图正常',
        ocr_status: 'completed',
        created_at: '2026-11-30T08:00:00Z',
        updated_at: '2026-11-30T08:01:00Z',
      },
      attachments: [
        makeAttachment(0, 'completed', '| 项目 | 结果 |\n| --- | --- |\n| ALT | 45 |'),
        makeAttachment(1, 'completed', '心电图正常'),
      ],
    })

    render(
      <ReportAnalysisDrawer
        visible={true}
        onClose={vi.fn()}
        customer={{ id: 'cust-1', customerName: '张伟', mobile: '13900000000' }}
        reports={[sampleReport]}
        initialReportId="rep-101"
      />
    )

    await waitFor(() => {
      expect(screen.getByText('放大核对与修正（左原件右排版）')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByText('放大核对与修正（左原件右排版）'))

    await waitFor(() => {
      expect(screen.getByText('OCR 识别结果对照核对与表格校对')).toBeInTheDocument()
      expect(screen.getByTestId('mock-attachment-viewer')).toHaveTextContent('附件1')
    })

    // 切换到 Markdown 源码模式修改数值后点击保存当前附件
    fireEvent.click(screen.getByText('Markdown 源码'))
    const sourceArea = document.querySelector('.ocr-md-source-textarea') as HTMLTextAreaElement
    expect(sourceArea).not.toBeNull()
    fireEvent.change(sourceArea, {
      target: { value: '| 项目 | 结果 |\n| --- | --- |\n| ALT | 45 |' },
    })

    fireEvent.click(screen.getByText('保存当前附件'))

    await waitFor(() => {
      expect(aiMocks.saveReportOcrAttachment).toHaveBeenCalledWith(
        expect.objectContaining({
          report_id: 'rep-101',
          attachment_index: 0,
          status: 'completed',
          ocr_text: '| 项目 | 结果 |\n| --- | --- |\n| ALT | 45 |',
        })
      )
    })

    await waitFor(() => {
      expect(screen.getByText(/【附件 1 · img1\.jpg】[\s\S]*\| ALT \| 45 \|/)).toBeInTheDocument()
    })
  })

  it('点击“对照原件审改”打开左原件右解读分屏弹窗，修改保存后同步更新抽屉文本', async () => {
    const initialDetail: ReportAiDetail = {
      record: {
        report_id: 'rep-101',
        patient_id: 'cust-1',
        ocr_combined_text: '空腹血糖 7.2 mmol/L',
        ocr_status: 'completed',
        interpretation_text: '【报告整体概览】\n初版解读内容。',
        reasoning_content: '血糖略超标',
        interpretation_model: 'deepseek-flash',
        interpretation_updated_at: '2026-12-01T10:00:00Z',
        created_at: '2026-11-30T08:00:00Z',
        updated_at: '2026-12-01T10:00:00Z',
      },
      attachments: [
        makeAttachment(0, 'completed', '空腹血糖 7.2 mmol/L'),
        makeAttachment(1, 'completed', '血脂正常'),
      ],
    }
    aiMocks.reconcileReportAttachments.mockResolvedValue(initialDetail)

    render(
      <ReportAnalysisDrawer
        visible={true}
        onClose={vi.fn()}
        customer={{ id: 'cust-1', customerName: '张伟', mobile: '13900000000' }}
        reports={[sampleReport]}
        initialReportId="rep-101"
      />
    )

    await waitFor(() => {
      expect(screen.getByText('对照原件审改')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByText('对照原件审改'))

    await waitFor(() => {
      expect(screen.getByText('AI 解读对照原件审改')).toBeInTheDocument()
      expect(screen.getByTestId('mock-attachment-viewer')).toHaveTextContent('2026年度常规体检报告')
    })

    const modalEditor = screen.getByPlaceholderText(/AI 生成的体检报告解读将在此展示/) as HTMLTextAreaElement
    fireEvent.change(modalEditor, {
      target: { value: '【报告整体概览】\n已对照原件确认：空腹血糖 7.2 mmol/L，建议控糖。' },
    })

    fireEvent.click(screen.getByText('保存并一键复制微信文本'))

    await waitFor(() => {
      expect(aiMocks.saveReportAiRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          report_id: 'rep-101',
          interpretation_text: '【报告整体概览】\n已对照原件确认：空腹血糖 7.2 mmol/L，建议控糖。',
        })
      )
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        '【报告整体概览】\n已对照原件确认：空腹血糖 7.2 mmol/L，建议控糖。'
      )
    })

    // 抽屉里的解读文本域应已同步为最新保存后的内容
    const drawerEditor = screen.getByPlaceholderText(/生成后的体检报告解读将呈现在这里/) as HTMLTextAreaElement
    expect(drawerEditor.value).toBe('【报告整体概览】\n已对照原件确认：空腹血糖 7.2 mmol/L，建议控糖。')
  })

  it('支持多份报告联合解读：复用已识别报告、一键补齐待识别报告、覆盖保存并在超过阈值时给出软提醒', async () => {
    const rep2024: MedicalReport = {
      reportId: 'rep-2024',
      reportName: '2024年度体检报告',
      medicalOrg: '美年大健康',
      reportTime: '2024-11-10',
      fileUrls: ['https://example.com/2024_1.jpg'],
    }
    const rep2025: MedicalReport = {
      reportId: 'rep-2025',
      reportName: '2025年度体检报告',
      medicalOrg: '瑞慈体检',
      reportTime: '2025-11-20',
      fileUrls: ['https://example.com/2025_1.jpg'],
    }
    const rep2026a: MedicalReport = {
      reportId: 'rep-2026a',
      reportName: '2026综合体检报告',
      medicalOrg: '瑞慈体检',
      reportTime: '2026-11-25',
      fileUrls: ['https://example.com/2026a.jpg'],
    }
    const rep2026b: MedicalReport = {
      reportId: 'rep-2026b',
      reportName: '2026专项超声报告',
      medicalOrg: '瑞慈体检',
      reportTime: '2026-11-28',
      fileUrls: ['https://example.com/2026b.jpg'],
    }

    aiMocks.reconcileReportAttachments.mockImplementation(async (repId: string) => {
      if (repId === 'rep-2024') {
        return {
          record: {
            report_id: 'rep-2024',
            patient_id: 'cust-1',
            ocr_combined_text: '总胆固醇 5.3 mmol/L',
            ocr_status: 'completed',
            created_at: '2026-12-01T00:00:00Z',
            updated_at: '2026-12-01T00:00:00Z',
          },
          attachments: [
            {
              ...makeAttachment(0, 'completed', '总胆固醇 5.3 mmol/L'),
              report_id: 'rep-2024',
              file_url: 'https://example.com/2024_1.jpg',
            },
          ],
        }
      }
      return {
        record: null,
        attachments: [
          {
            ...makeAttachment(0, 'pending'),
            report_id: repId,
            file_url: `https://example.com/${repId}.jpg`,
          },
        ],
      }
    })

    aiMocks.recognizeReportAttachment.mockResolvedValue({
      ...makeAttachment(0, 'completed', '总胆固醇 6.4 mmol/L ↑'),
      report_id: 'rep-2025',
    })
    aiMocks.getReportAiDetail.mockResolvedValue({
      record: {
        report_id: 'rep-2025',
        patient_id: 'cust-1',
        ocr_combined_text: '总胆固醇 6.4 mmol/L ↑',
        ocr_status: 'completed',
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
      attachments: [
        {
          ...makeAttachment(0, 'completed', '总胆固醇 6.4 mmol/L ↑'),
          report_id: 'rep-2025',
        },
      ],
    })

    aiMocks.startStreamChat.mockImplementation(
      async (_params: any, onChunk: (payload: StreamChunkPayload) => void) => {
        onChunk({
          request_id: _params.requestId,
          delta_content: '【多份报告整体概览】\n总胆固醇由 2024 年 5.3 升至 2025 年 6.4，呈上升趋势。',
          done: false,
        })
        onChunk({ request_id: _params.requestId, done: true })
        return () => {}
      }
    )

    render(
      <ReportAnalysisDrawer
        visible={true}
        onClose={vi.fn()}
        customer={{ id: 'cust-1', customerName: '张伟', mobile: '13900000000' }}
        reports={[rep2024, rep2025, rep2026a, rep2026b]}
        initialReportIds={['rep-2025', 'rep-2024']}
        initialMode="multi"
      />
    )

    // 应自动进入多份联合模式，并显示有 1 个待处理附件（仅 rep-2025，跳过已完成的 rep-2024）
    await waitFor(() => {
      expect(screen.getByText(/一键识别待处理附件 \(1\)/)).toBeInTheDocument()
    })

    fireEvent.click(screen.getByText(/一键识别待处理附件 \(1\)/))

    await waitFor(() => {
      expect(aiMocks.recognizeReportAttachment).toHaveBeenCalledTimes(1)
      expect(aiMocks.recognizeReportAttachment).toHaveBeenCalledWith(
        expect.objectContaining({ reportId: 'rep-2025', attachmentIndex: 0 })
      )
    })

    // 补齐后即可生成联合解读
    await waitFor(() => {
      const genBtn = screen.getByText('生成联合解读报告').closest('button')
      expect(genBtn).not.toBeDisabled()
    })
    fireEvent.click(screen.getByText('生成联合解读报告'))

    await waitFor(() => {
      expect(aiMocks.startStreamChat).toHaveBeenCalledTimes(1)
      expect(aiMocks.saveMultiReportInterpretation).toHaveBeenCalledWith(
        expect.objectContaining({
          patient_id: 'cust-1',
          report_ids: ['rep-2024', 'rep-2025'],
          interpretation_text:
            '【多份报告整体概览】\n总胆固醇由 2024 年 5.3 升至 2025 年 6.4，呈上升趋势。',
        })
      )
    })

    // 全选 4 份报告时不做硬限制，并给出解读可能偏慢的软提醒
    fireEvent.click(screen.getByText('全选'))
    await waitFor(() => {
      expect(screen.getByText('勾选报告数量或内容较多，解读耗时可能偏长')).toBeInTheDocument()
    })
  })

  it('仅在多份模式下展示「医生指标对比」独立 Tab，支持独立触发、默认折叠稳定项并独立缓存', async () => {
    const rep2024: MedicalReport = {
      reportId: 'rep-2024',
      reportName: '2024年度体检',
      medicalOrg: '美年大健康',
      reportTime: '2024-10-12',
      fileUrls: ['https://example.com/2024.jpg'],
    }
    const rep2025: MedicalReport = {
      reportId: 'rep-2025',
      reportName: '2025年度体检',
      medicalOrg: '瑞慈体检',
      reportTime: '2025-11-18',
      fileUrls: ['https://example.com/2025.jpg'],
    }

    aiMocks.reconcileReportAttachments.mockImplementation(async (repId: string) => ({
      record: {
        report_id: repId,
        patient_id: 'cust-1',
        ocr_combined_text:
          repId === 'rep-2024'
            ? '低密度脂蛋白胆固醇 3.45 mmol/L ↑；ALT 21 U/L'
            : 'LDL-C 4.12 mmol/L ↑；ALT 23 U/L',
        ocr_status: 'completed',
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
      attachments: [
        {
          ...makeAttachment(0, 'completed', repId === 'rep-2024' ? 'LDL 3.45' : 'LDL 4.12'),
          report_id: repId,
        },
      ],
    }))

    const comparisonPayload = JSON.stringify({
      summary: 'LDL-C 连续两年升高，建议强化血脂干预。',
      comparisonMode: 'longitudinal',
      columns: [
        { key: 'r1', label: '2024-10-12', subLabel: '美年大健康' },
        { key: 'r2', label: '2025-11-18', subLabel: '瑞慈体检' },
      ],
      indicatorRows: [
        {
          category: '血脂代谢',
          indicator: '低密度脂蛋白胆固醇 (LDL-C)',
          unit: 'mmol/L',
          referenceRange: '<3.37',
          values: { r1: '3.45 ↑', r2: '4.12 ↑' },
          trend: 'worsened',
          trendLabel: '持续升高 (+0.67)',
          isAbnormal: true,
          note: '连续两年超标',
        },
      ],
      stableIndicatorRows: [
        {
          category: '肝功能',
          indicator: '谷丙转氨酶 (ALT)',
          unit: 'U/L',
          referenceRange: '7-40',
          values: { r1: '21', r2: '23' },
          trend: 'stable',
          trendLabel: '持续正常',
          isAbnormal: false,
        },
      ],
      findingRows: [],
      dataWarnings: [],
    })

    aiMocks.startStreamChat.mockImplementation(
      async (_params: any, onChunk: (payload: StreamChunkPayload) => void) => {
        onChunk({
          request_id: _params.requestId,
          delta_reasoning: '归并 LDL-C 与低密度脂蛋白胆固醇...',
          done: false,
        })
        onChunk({
          request_id: _params.requestId,
          delta_content: comparisonPayload,
          done: false,
        })
        onChunk({ request_id: _params.requestId, done: true })
        return () => {}
      }
    )

    // 先验证单份模式不显示「医生指标对比」Tab
    const { rerender } = render(
      <ReportAnalysisDrawer
        visible={true}
        onClose={vi.fn()}
        customer={{ id: 'cust-1', customerName: '张伟', mobile: '13900000000' }}
        reports={[rep2024, rep2025]}
        initialReportId="rep-2024"
      />
    )
    await waitFor(() => {
      expect(screen.getByText('解读报告编辑（微信群发送版）')).toBeInTheDocument()
    })
    expect(screen.queryByText('医生指标对比')).not.toBeInTheDocument()

    // 切换到多份联合模式
    rerender(
      <ReportAnalysisDrawer
        visible={true}
        onClose={vi.fn()}
        customer={{ id: 'cust-1', customerName: '张伟', mobile: '13900000000' }}
        reports={[rep2024, rep2025]}
        initialReportIds={['rep-2024', 'rep-2025']}
        initialMode="multi"
      />
    )

    await waitFor(() => {
      expect(screen.getByText('医生指标对比')).toBeInTheDocument()
    })

    // 点击切换到独立「医生指标对比」Tab 并触发生成
    fireEvent.click(screen.getByText('医生指标对比'))

    await waitFor(() => {
      expect(screen.getAllByText('生成指标对比表').length).toBeGreaterThan(0)
    })

    fireEvent.click(screen.getAllByText('生成指标对比表')[0])

    await waitFor(() => {
      expect(screen.getByText('低密度脂蛋白胆固醇 (LDL-C)')).toBeInTheDocument()
      expect(screen.getByText('持续升高 (+0.67)')).toBeInTheDocument()
      expect(screen.getByText(/保持正常或稳定的核心指标（共 1 项，默认折叠）/)).toBeInTheDocument()
    })

    // 验证独立保存 comparison_json，不传入/覆盖 interpretation_text
    expect(aiMocks.saveMultiReportInterpretation).toHaveBeenCalledWith(
      expect.objectContaining({
        patient_id: 'cust-1',
        report_ids: ['rep-2024', 'rep-2025'],
        comparison_json: expect.stringContaining('低密度脂蛋白胆固醇 (LDL-C)'),
      })
    )
    const savedPayload = aiMocks.saveMultiReportInterpretation.mock.calls[0][0]
    expect(savedPayload.interpretation_text).toBeUndefined()
  })
})
