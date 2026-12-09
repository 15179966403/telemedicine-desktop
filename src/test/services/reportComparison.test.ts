import { describe, it, expect } from 'vitest'
import {
  buildDefaultComparisonColumns,
  buildMultiReportComparisonMessages,
  parseMultiReportComparisonJson,
} from '@/services/ai/reportComparison'
import type { MedicalReport } from '@/types'

describe('reportComparison：医生指标对比提示词与结构化 JSON 解析', () => {
  const rep2024: MedicalReport = {
    reportId: 'rep_2024_001',
    reportName: '2024年度体检',
    medicalOrg: '美年大健康',
    reportTime: '2024-10-12',
  }

  const rep2025: MedicalReport = {
    reportId: 'rep_2025_002',
    reportName: '2025年度深度体检',
    medicalOrg: '瑞慈体检',
    reportTime: '2025-11-18',
  }

  it('按时间顺序生成列定义并保留原始 reportId，提示词面向医生且聚焦异常与变化项', () => {
    const cols = buildDefaultComparisonColumns([rep2024, rep2025])
    expect(cols).toEqual([
      {
        key: 'r1',
        reportId: 'rep_2024_001',
        label: '2024-10-12',
        subLabel: '2024年度体检 · 美年大健康',
      },
      {
        key: 'r2',
        reportId: 'rep_2025_002',
        label: '2025-11-18',
        subLabel: '2025年度深度体检 · 瑞慈体检',
      },
    ])

    const messages = buildMultiReportComparisonMessages({
      customer: {
        id: 'cust_88',
        customerName: '李明',
        mobile: '13800138000',
        gender: 1,
        age: 46,
      },
      // 故意乱序传入，验证内部按时间线升序排列
      reports: [
        { report: rep2025, ocrText: 'LDL-C 4.12 mmol/L ↑' },
        { report: rep2024, ocrText: '低密度脂蛋白胆固醇 3.45 mmol/L ↑' },
      ],
    })

    expect(messages).toHaveLength(2)
    expect(messages[0].role).toBe('system')
    expect(messages[0].content).toContain('阅读对象是专业医生')
    expect(messages[0].content).toContain('同名异写归并')
    expect(messages[0].content).toContain('单位不一致保护')
    expect(messages[0].content).toContain('indicatorRows')
    expect(messages[0].content).toContain('stableIndicatorRows')
    expect(messages[0].content).toContain('findingRows')
    expect(messages[1].content.indexOf('列键 "r1"')).toBeLessThan(
      messages[1].content.indexOf('列键 "r2"')
    )
    expect(messages[1].content.indexOf('2024年度体检')).toBeLessThan(
      messages[1].content.indexOf('2025年度深度体检')
    )
  })

  it('能容错提取带 Markdown 代码块与前后说明文字的 JSON，并补齐缺省单元格为 "—"', () => {
    const rawOutput = `以下是对比结果：
\`\`\`json
{
  "summary": "LDL-C 持续升高，甲状腺结节略增大，肝功持续正常。",
  "comparisonMode": "mixed",
  "columns": [
    { "key": "r1", "label": "2024-10-12" },
    { "key": "r2", "label": "2025-11-18" }
  ],
  "indicatorRows": [
    {
      "category": "血脂代谢",
      "indicator": "低密度脂蛋白胆固醇 (LDL-C)",
      "unit": "mmol/L",
      "referenceRange": "<3.37",
      "values": { "r1": "3.45 ↑", "r2": "4.12 ↑" },
      "trend": "worsened",
      "trendLabel": "持续升高 (+0.67)",
      "isAbnormal": true,
      "note": "连续两年偏高"
    },
    {
      "category": "糖代谢",
      "indicator": "糖化血红蛋白",
      "values": { "r2": "6.4% ↑" },
      "trend": "abnormal_only",
      "trendLabel": "单次异常"
    }
  ],
  "stableIndicatorRows": [
    {
      "category": "肝功能",
      "indicator": "谷丙转氨酶 (ALT)",
      "values": { "r1": "21", "r2": "23" },
      "trend": "stable",
      "trendLabel": "持续正常"
    }
  ],
  "findingRows": [
    {
      "category": "甲状腺超声",
      "item": "右叶结节",
      "findings": { "r1": "4×3mm", "r2": "6×4mm" },
      "trend": "worsened",
      "trendLabel": "较前增大"
    }
  ],
  "dataWarnings": ["2024 年报告未检糖化血红蛋白"]
}
\`\`\`
请查收。`

    const parsed = parseMultiReportComparisonJson(rawOutput, [rep2024, rep2025])
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    expect(parsed.data.comparisonMode).toBe('mixed')
    expect(parsed.data.columns[0].reportId).toBe('rep_2024_001')
    expect(parsed.data.columns[1].reportId).toBe('rep_2025_002')
    expect(parsed.data.indicatorRows).toHaveLength(2)
    // 缺失项自动补 "—"
    expect(parsed.data.indicatorRows[1].values.r1).toBe('—')
    expect(parsed.data.indicatorRows[1].values.r2).toBe('6.4% ↑')
    expect(parsed.data.stableIndicatorRows).toHaveLength(1)
    expect(parsed.data.findingRows).toHaveLength(1)
    expect(parsed.data.dataWarnings).toEqual(['2024 年报告未检糖化血红蛋白'])
  })

  it('遇到非合法 JSON 时安全返回 ok=false 与原始文本而不抛出异常', () => {
    const outcome = parseMultiReportComparisonJson('模型意外中断，未输出结构化数据', [
      rep2024,
      rep2025,
    ])
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.error).toContain('未包含可解析的 JSON 对象')
    expect(outcome.rawText).toContain('模型意外中断')
  })
})
