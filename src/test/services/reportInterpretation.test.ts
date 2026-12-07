import { describe, it, expect, vi, beforeEach } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { AIService, DEFAULT_MODEL, normalizeModelName } from '@/services/ai/aiService'
import {
  buildCombinedOcrText,
  buildMultiReportInterpretationMessages,
  buildMultiReportTitle,
  buildReportInterpretationMessages,
  buildReportSetKey,
  sortReportsChronologically,
} from '@/services/ai/reportInterpretation'
import type { MedicalReport, ReportOcrAttachment } from '@/types'

const mockedInvoke = vi.mocked(invoke)

describe('模型标识统一升级为 deepseek-flash', () => {
  it('默认模型为 deepseek-flash，旧模型标识自动映射为 deepseek-flash', () => {
    expect(DEFAULT_MODEL).toBe('deepseek-flash')
    expect(normalizeModelName('deepseek-chat')).toBe('deepseek-flash')
    expect(normalizeModelName('deepseek-reasoner')).toBe('deepseek-flash')
    expect(normalizeModelName('deepseek-4.1-flash')).toBe('deepseek-flash')
    expect(normalizeModelName('')).toBe('deepseek-flash')
    expect(normalizeModelName('deepseek-v4-pro')).toBe('deepseek-v4-pro')
  })
})

describe('reportInterpretation：识别拼接与微信群解读提示词', () => {
  it('按附件序号拼接已完成识别的正文并跳过失败/待识别项', () => {
    const attachments: ReportOcrAttachment[] = [
      {
        id: '2',
        report_id: 'rep-1',
        patient_id: 'pat-1',
        attachment_index: 1,
        file_url: 'https://example.com/2.jpg',
        file_name: 'page2.jpg',
        status: 'completed',
        ocr_text: '甘油三酯 2.6 mmol/L ↑',
        page_count: 1,
        updated_at: '2026-11-30T00:00:00Z',
      },
      {
        id: '1',
        report_id: 'rep-1',
        patient_id: 'pat-1',
        attachment_index: 0,
        file_url: 'https://example.com/1.jpg',
        file_name: 'page1.jpg',
        status: 'completed',
        ocr_text: '空腹血糖 6.3 mmol/L ↑',
        page_count: 1,
        updated_at: '2026-11-30T00:00:00Z',
      },
      {
        id: '3',
        report_id: 'rep-1',
        patient_id: 'pat-1',
        attachment_index: 2,
        file_url: 'https://example.com/3.jpg',
        file_name: 'page3.jpg',
        status: 'failed',
        ocr_text: null,
        page_count: 0,
        error_message: 'timeout',
        updated_at: '2026-11-30T00:00:00Z',
      },
    ]

    const combined = buildCombinedOcrText(attachments)
    expect(combined.indexOf('【附件 1 · page1.jpg】')).toBeLessThan(
      combined.indexOf('【附件 2 · page2.jpg】')
    )
    expect(combined).toContain('空腹血糖 6.3 mmol/L ↑')
    expect(combined).toContain('甘油三酯 2.6 mmol/L ↑')
    expect(combined).not.toContain('page3.jpg')
  })

  it('生成的提示词要求微信纯文本排版、包含医生补充要求且禁止文末附带提示语', () => {
    const report: MedicalReport = {
      reportId: 'rep-99',
      reportName: '2026 年度深度体检',
      medicalOrg: '瑞慈体检',
      reportTime: '2026-11-28',
    }
    const messages = buildReportInterpretationMessages({
      customer: {
        id: 'cust-1',
        customerName: '王女士',
        mobile: '13800000000',
        gender: 2,
        age: 42,
      },
      report,
      ocrText: '总胆固醇 6.2 mmol/L（参考 3.1-5.2）',
      customPrompt: '重点解释血脂饮食注意，下个月复查',
    })

    expect(messages).toHaveLength(2)
    expect(messages[0].role).toBe('system')
    expect(messages[0].content).toContain('严禁使用任何 Markdown 语法符号')
    expect(messages[0].content).toContain('严禁在文章末尾附带任何提示语、免责声明')
    expect(messages[1].content).toContain('【医生本次补充要求（请优先遵循）】\n重点解释血脂饮食注意，下个月复查')
    expect(messages[1].content).toContain('总胆固醇 6.2 mmol/L（参考 3.1-5.2）')
  })

  it('多份报告集合键忽略勾选顺序与重复项，且按体检日期从早到晚排序组装联合提示词', () => {
    expect(buildReportSetKey(['rep-2', 'rep-1', 'rep-2'])).toBe('["rep-1","rep-2"]')
    expect(buildReportSetKey(['rep-1', 'rep-2'])).toBe('["rep-1","rep-2"]')

    const rep2026: MedicalReport = {
      reportId: 'rep-2026',
      reportName: '2026年度体检',
      medicalOrg: '瑞慈体检',
      reportTime: '2026-11-25',
    }
    const rep2024: MedicalReport = {
      reportId: 'rep-2024',
      reportName: '2024年度体检',
      medicalOrg: '美年大健康',
      reportTime: '2024-10-12',
    }
    const repUndated: MedicalReport = {
      reportId: 'rep-extra',
      reportName: '专项超声复查',
    }

    const sorted = sortReportsChronologically([rep2026, repUndated, rep2024])
    expect(sorted.map((r) => r.reportId)).toEqual(['rep-2024', 'rep-2026', 'rep-extra'])
    expect(buildMultiReportTitle([rep2026, rep2024])).toBe('2024-10-12 + 2026-11-25（2份联合）')

    const messages = buildMultiReportInterpretationMessages({
      customer: {
        id: 'cust-1',
        customerName: '王女士',
        mobile: '13800000000',
        gender: 2,
        age: 42,
      },
      reports: [
        { report: rep2026, ocrText: '总胆固醇 6.4 mmol/L' },
        { report: rep2024, ocrText: '总胆固醇 5.5 mmol/L' },
      ],
      customPrompt: '重点对比近两年血脂升高趋势',
    })

    expect(messages).toHaveLength(2)
    expect(messages[0].content).toContain('严禁使用任何 Markdown 语法符号')
    expect(messages[0].content).toContain('严禁在文章末尾附带任何提示语、免责声明')
    expect(messages[0].content).toContain('严禁把不同份报告的数据张冠李戴')
    expect(messages[1].content).toContain('【医生本次补充要求（请优先遵循）】\n重点对比近两年血脂升高趋势')
    // 2024 应排在 2026 之前
    expect(messages[1].content.indexOf('2024年度体检')).toBeLessThan(
      messages[1].content.indexOf('2026年度体检')
    )
    expect(messages[1].content).toContain('总胆固醇 5.5 mmol/L')
    expect(messages[1].content).toContain('总胆固醇 6.4 mmol/L')
  })
})

describe('AIService：报告 OCR 与解读缓存 IPC 调用', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
  })

  it('调用 ai_ocr_report_attachment 时携带原始 reportId 与 patientId 并走 rich_layout_recognition', async () => {
    mockedInvoke.mockResolvedValue({
      id: 'att-1',
      report_id: 'rep_001',
      patient_id: 'cust_009',
      attachment_index: 0,
      file_url: 'https://example.com/a.jpg',
      status: 'completed',
      ocr_text: '白细胞 5.6',
      page_count: 1,
      updated_at: '2026-11-30T00:00:00Z',
    })

    const service = new AIService()
    const res = await service.recognizeReportAttachment({
      reportId: 'rep_001',
      patientId: 'cust_009',
      attachmentIndex: 0,
      fileUrl: 'https://example.com/a.jpg',
    })

    expect(res.status).toBe('completed')
    expect(mockedInvoke).toHaveBeenCalledWith(
      'ai_ocr_report_attachment',
      expect.objectContaining({
        request: expect.objectContaining({
          report_id: 'rep_001',
          patient_id: 'cust_009',
          attachment_index: 0,
          purpose: 'rich_layout_recognition',
        }),
      })
    )
  })

  it('调用多份联合解读列表、保存与删除 IPC 命令时携带原始 patientId 与 report_ids', async () => {
    const mockSaved = {
      id: 'multi-1',
      patient_id: 'cust_100',
      report_ids_json: '["r2","r1"]',
      report_set_key: '["r1","r2"]',
      title: '2025 + 2026',
      interpretation_text: '联合解读内容',
      created_at: '2026-12-07T08:00:00Z',
      updated_at: '2026-12-07T08:00:00Z',
    }
    mockedInvoke
      .mockResolvedValueOnce(mockSaved)
      .mockResolvedValueOnce([mockSaved])
      .mockResolvedValueOnce(undefined)

    const service = new AIService()
    const saved = await service.saveMultiReportInterpretation({
      patient_id: 'cust_100',
      report_ids: ['r2', 'r1'],
      title: '2025 + 2026',
      interpretation_text: '联合解读内容',
    })
    expect(saved.id).toBe('multi-1')
    expect(mockedInvoke).toHaveBeenNthCalledWith(1, 'ai_save_multi_report_interpretation', {
      input: expect.objectContaining({
        patient_id: 'cust_100',
        report_ids: ['r2', 'r1'],
        interpretation_text: '联合解读内容',
      }),
    })

    const list = await service.listMultiReportInterpretations('cust_100')
    expect(list).toHaveLength(1)
    expect(mockedInvoke).toHaveBeenNthCalledWith(2, 'ai_list_multi_report_interpretations', {
      patientId: 'cust_100',
      patient_id: 'cust_100',
    })

    await service.deleteMultiReportInterpretation('multi-1')
    expect(mockedInvoke).toHaveBeenNthCalledWith(3, 'ai_delete_multi_report_interpretation', {
      id: 'multi-1',
    })
  })
})
