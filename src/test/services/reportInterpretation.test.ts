import { describe, it, expect, vi, beforeEach } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { AIService, DEFAULT_MODEL, normalizeModelName } from '@/services/ai/aiService'
import {
  buildCombinedOcrText,
  buildReportInterpretationMessages,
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
})
