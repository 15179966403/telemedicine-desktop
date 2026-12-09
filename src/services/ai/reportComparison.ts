// 多份体检报告「医生指标对比」专用提示词与结构化 JSON 解析器（独立于微信客户版解读）
import type {
  ComparisonMode,
  ComparisonReportColumn,
  ComparisonTrend,
  CustomerRecord,
  FindingComparisonRow,
  IndicatorComparisonRow,
  MedicalReport,
  MultiReportComparisonResult,
  Patient,
} from '@/types'
import {
  buildMultiReportOcrSections,
  parseReportTimestamp,
  type MultiReportInterpretationItem,
} from './reportInterpretation'

export interface MultiReportComparisonPromptParams {
  patient?: Patient | null
  customer?: CustomerRecord | null
  reports: MultiReportInterpretationItem[]
}

export type ParsedComparisonOutcome =
  | { ok: true; data: MultiReportComparisonResult }
  | { ok: false; error: string; rawText: string }

const VALID_TRENDS = new Set<ComparisonTrend>([
  'worsened',
  'new_abnormal',
  'fluctuating',
  'improved',
  'abnormal_only',
  'stable',
  'check_needed',
])

const VALID_MODES = new Set<ComparisonMode>(['longitudinal', 'complementary', 'mixed'])

function resolveGenderText(patient?: Patient | null, customer?: CustomerRecord | null): string {
  const raw = customer?.gender ?? patient?.gender
  if (raw === 1 || raw === '1' || raw === 'male') return '男'
  if (raw === 2 || raw === '2' || raw === 'female') return '女'
  return '未知'
}

function sortItemsChronologically(
  items: MultiReportInterpretationItem[]
): MultiReportInterpretationItem[] {
  return items
    .map((entry, idx) => ({
      entry,
      idx,
      ts: parseReportTimestamp(
        entry.report.reportTime || entry.report.uploadTime || entry.report.createTime
      ),
    }))
    .sort((a, b) => {
      if (a.ts !== null && b.ts !== null) {
        if (a.ts !== b.ts) return a.ts - b.ts
        return a.idx - b.idx
      }
      if (a.ts !== null) return -1
      if (b.ts !== null) return 1
      return a.idx - b.idx
    })
    .map((x) => x.entry)
}

function formatColumnDateLabel(report: MedicalReport, index: number): string {
  const rawDate = (report.reportTime || report.uploadTime || '').trim()
  const dateMatch = rawDate.match(/\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/)
  if (dateMatch) {
    return dateMatch[0].replace(/[/.]/g, '-')
  }
  const name = (report.reportName || report.alias || '').trim()
  if (name) {
    return name.length > 14 ? `${name.slice(0, 14)}…` : name
  }
  return `报告 ${index + 1}`
}

/**
 * 按时间顺序生成稳定的报告列定义（键名 r1, r2, ...；保留原始 reportId 不做格式转换）
 */
export function buildDefaultComparisonColumns(reports: MedicalReport[]): ComparisonReportColumn[] {
  return reports.map((report, idx) => {
    const rawId = report.reportId ?? report.id
    const reportName = (report.reportName || report.alias || '').trim()
    const medicalOrg = (report.medicalOrg || '').trim()
    const subParts = [reportName, medicalOrg].filter(Boolean)
    return {
      key: `r${idx + 1}`,
      reportId: rawId !== undefined && rawId !== null ? String(rawId) : undefined,
      label: formatColumnDateLabel(report, idx),
      subLabel: subParts.join(' · ') || undefined,
    }
  })
}

/**
 * 组装「医生指标对比」专用提示词（面向医生速览，严格输出结构化 JSON）
 */
export function buildMultiReportComparisonMessages({
  patient,
  customer,
  reports,
}: MultiReportComparisonPromptParams): Array<{ role: 'system' | 'user'; content: string }> {
  const customerName = customer?.customerName || patient?.name || '客户'
  const genderText = resolveGenderText(patient, customer)
  const age = customer?.age ?? patient?.age
  const sortedItems = sortItemsChronologically(reports)
  const defaultColumns = buildDefaultComparisonColumns(sortedItems.map((i) => i.report))

  const reportManifestLines = sortedItems
    .map((item, idx) => {
      const col = defaultColumns[idx]
      const title = item.report.reportName || item.report.alias || `体检报告 ${idx + 1}`
      const org = item.report.medicalOrg || '未注明体检机构'
      const time = item.report.reportTime || item.report.uploadTime || '未注明日期'
      return `- 列键 "${col.key}"（报告 ${idx + 1}）：${title}｜日期：${time}｜机构：${org}`
    })
    .join('\n')

  const combinedSections = buildMultiReportOcrSections(sortedItems)

  const systemPrompt = `你是一名资深的临床体检医学分析助手，正在为医生整理同一位客户的多份体检报告「临床指标对比视图」。阅读对象是专业医生（不是患者），要求高信息密度、数据精确、严禁废话与客套。

【核心任务与筛选原则（重点聚焦异常与变化）】
1. 忠于原文、严禁跨报告张冠李戴或编造：只能提取【各份体检报告识别原文】中实际出现的检查项目、数值、单位、参考范围和阳性/影像结论。未检查的项目一律填 "—"，数值模糊或疑似 OCR 误差请填 "需核对原件" 并写入 dataWarnings。
2. 同名异写归并：将不同机构或年份的同一指标自动合并到同一行，规范命名（例如把 "LDL-C" 与 "低密度脂蛋白胆固醇" 合并为 "低密度脂蛋白胆固醇 (LDL-C)"，"ALT" 与 "谷丙转氨酶" 合并为 "谷丙转氨酶 (ALT)"）。
3. 单位不一致保护：若同一指标在不同报告中单位不同（如 mmol/L 与 mg/dL），严禁直接比较大小，必须在各单元格保留原数值与单位，将 trend 设为 "check_needed"，并在 note 与 dataWarnings 中提醒医生核对单位换算。
4. 聚焦重点（重要）：
   - indicatorRows（主对比表）：优先且完整纳入**全部异常指标、临界指标、以及跨报告出现明显升高/下降/新发/好转变化的数值指标**，按临床风险与加重程度从高到低排序。
   - stableIndicatorRows（折叠参考表）：仅收纳跨报告均有检测且持续正常、无明显变化的核心基础指标（最多 10 项），不要冗长罗列上百项无意义正常值。
   - findingRows（影像/超声/心电图/专项非数值发现）：将超声、CT、X线、心电图、幽门螺杆菌、尿常规定性等非数值阳性或跨次变化发现单独整理到 findingRows。如果所选报告属于同阶段互补检查、几乎无重合数值指标，将 comparisonMode 设为 "complementary"，切勿强行凑满是 "—" 的空洞对比行。

【严格输出格式】
必须且只能输出**一个合法的 JSON 对象**，严禁输出任何 JSON 之外的解释、前言、后语或 Markdown 标题。JSON 结构如下：
{
  "summary": "2~4句面向医生的临床速览摘要（直接点明最值得关注的恶化/新发/好转项与主要阳性发现）",
  "comparisonMode": "longitudinal | complementary | mixed",
  "columns": [
    { "key": "r1", "label": "2024-10-12", "subLabel": "报告简称或机构" }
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
      "note": "连续两年超标且增幅明显"
    }
  ],
  "stableIndicatorRows": [
    {
      "category": "肝功能",
      "indicator": "谷丙转氨酶 (ALT)",
      "unit": "U/L",
      "referenceRange": "7-40",
      "values": { "r1": "21", "r2": "23" },
      "trend": "stable",
      "trendLabel": "持续正常",
      "isAbnormal": false,
      "note": ""
    }
  ],
  "findingRows": [
    {
      "category": "甲状腺超声",
      "item": "甲状腺右叶结节",
      "findings": { "r1": "约 4×3mm，TI-RADS 3类", "r2": "约 6×4mm，TI-RADS 3类" },
      "trend": "worsened",
      "trendLabel": "较前略增大",
      "note": "建议关注随访周期"
    }
  ],
  "dataWarnings": [
    "如有单位不一致、数值模糊或疑似 OCR 识别异常，在此简明列出；无则输出空数组 []"
  ]
}

【trend 字段允许枚举值】
- "worsened": 升高/加重/恶化/病灶增大
- "new_abnormal": 既往正常或未见，本次新发异常
- "fluctuating": 多次波动但仍处异常区间
- "improved": 较前好转/回落/恢复正常
- "abnormal_only": 仅单份报告有检出的异常项（无历次对照）
- "stable": 保持正常或无明显变化
- "check_needed": 单位不一致、数值缺失矛盾或 OCR 模糊需医生核对原件`

  const userPrompt = `【客户基本信息】
姓名：${customerName}
性别：${genderText}${age !== undefined && age !== null && age !== '' ? `\n年龄：${age}岁` : ''}

【参与对比的报告列定义（共 ${sortedItems.length} 份，请严格使用下方列键 r1..r${sortedItems.length}）】
${reportManifestLines}

【各份体检报告识别原文】
${combinedSections}`

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ]
}

function extractBalancedJsonObject(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  // 1. 优先提取 ```json ... ``` 或 ``` ... ``` 代码块
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed

  // 2. 从首个 '{' 起按括号配对提取最外层 JSON 对象，容忍模型偶发的前后缀说明文字
  const start = candidate.indexOf('{')
  if (start === -1) return null

  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
    } else if (ch === '{') {
      depth++
    } else if (ch === '}') {
      depth--
      if (depth === 0) {
        return candidate.slice(start, i + 1)
      }
    }
  }
  return null
}

function normalizeTrend(raw: unknown): ComparisonTrend {
  if (typeof raw === 'string' && VALID_TRENDS.has(raw as ComparisonTrend)) {
    return raw as ComparisonTrend
  }
  return 'stable'
}

function normalizeMode(raw: unknown): ComparisonMode {
  if (typeof raw === 'string' && VALID_MODES.has(raw as ComparisonMode)) {
    return raw as ComparisonMode
  }
  return 'mixed'
}

function defaultTrendLabel(trend: ComparisonTrend): string {
  switch (trend) {
    case 'worsened':
      return '加重/升高'
    case 'new_abnormal':
      return '新发异常'
    case 'fluctuating':
      return '波动异常'
    case 'improved':
      return '较前好转'
    case 'abnormal_only':
      return '单次异常'
    case 'check_needed':
      return '需核对'
    default:
      return '稳定'
  }
}

function normalizeCellMap(
  rawMap: unknown,
  columns: ComparisonReportColumn[]
): Record<string, string> {
  const source =
    rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)
      ? (rawMap as Record<string, unknown>)
      : {}
  const result: Record<string, string> = {}
  for (const col of columns) {
    const val = source[col.key] ?? (col.label ? source[col.label] : undefined)
    if (val === null || val === undefined || String(val).trim() === '') {
      result[col.key] = '—'
    } else {
      result[col.key] = String(val).trim()
    }
  }
  return result
}

function normalizeIndicatorRow(
  raw: unknown,
  columns: ComparisonReportColumn[],
  defaultAbnormal: boolean
): IndicatorComparisonRow | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const indicator = typeof obj.indicator === 'string' ? obj.indicator.trim() : ''
  if (!indicator) return null

  const trend = normalizeTrend(obj.trend)
  const trendLabel =
    typeof obj.trendLabel === 'string' && obj.trendLabel.trim()
      ? obj.trendLabel.trim()
      : defaultTrendLabel(trend)

  return {
    category:
      typeof obj.category === 'string' && obj.category.trim() ? obj.category.trim() : '综合指标',
    indicator,
    unit: typeof obj.unit === 'string' && obj.unit.trim() ? obj.unit.trim() : undefined,
    referenceRange:
      typeof obj.referenceRange === 'string' && obj.referenceRange.trim()
        ? obj.referenceRange.trim()
        : undefined,
    values: normalizeCellMap(obj.values, columns),
    trend,
    trendLabel,
    isAbnormal: typeof obj.isAbnormal === 'boolean' ? obj.isAbnormal : defaultAbnormal,
    note: typeof obj.note === 'string' && obj.note.trim() ? obj.note.trim() : undefined,
  }
}

function normalizeFindingRow(
  raw: unknown,
  columns: ComparisonReportColumn[]
): FindingComparisonRow | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const item = typeof obj.item === 'string' ? obj.item.trim() : ''
  if (!item) return null

  const trend = normalizeTrend(obj.trend)
  const trendLabel =
    typeof obj.trendLabel === 'string' && obj.trendLabel.trim()
      ? obj.trendLabel.trim()
      : defaultTrendLabel(trend)

  return {
    category:
      typeof obj.category === 'string' && obj.category.trim() ? obj.category.trim() : '影像/专项',
    item,
    findings: normalizeCellMap(obj.findings, columns),
    trend,
    trendLabel,
    note: typeof obj.note === 'string' && obj.note.trim() ? obj.note.trim() : undefined,
  }
}

/**
 * 容错解析 AI 返回的医生指标对比 JSON，确保前端组件永远拿到结构安全的数据
 */
export function parseMultiReportComparisonJson(
  rawText: string,
  fallbackReports: MedicalReport[] = []
): ParsedComparisonOutcome {
  const jsonSlice = extractBalancedJsonObject(rawText)
  if (!jsonSlice) {
    return {
      ok: false,
      error: '模型输出未包含可解析的 JSON 对象，请重试生成',
      rawText,
    }
  }

  let parsed: Record<string, unknown>
  try {
    const obj = JSON.parse(jsonSlice)
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      return {
        ok: false,
        error: '模型输出 JSON 根节点不是对象结构',
        rawText,
      }
    }
    parsed = obj as Record<string, unknown>
  } catch (err: unknown) {
    return {
      ok: false,
      error: `JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`,
      rawText,
    }
  }

  const defaultColumns = buildDefaultComparisonColumns(fallbackReports)
  const rawColumns = Array.isArray(parsed.columns) ? parsed.columns : []

  let columns: ComparisonReportColumn[]
  if (defaultColumns.length > 0) {
    // 优先保持实际已选报告的确定列顺序与原始 reportId，并用模型给出的简洁标签做补充
    columns = defaultColumns.map((defCol, idx) => {
      const matched = rawColumns.find(
        (c): c is Record<string, unknown> =>
          Boolean(c && typeof c === 'object' && (c as Record<string, unknown>).key === defCol.key)
      ) || (rawColumns[idx] && typeof rawColumns[idx] === 'object'
        ? (rawColumns[idx] as Record<string, unknown>)
        : undefined)
      const label =
        matched && typeof matched.label === 'string' && matched.label.trim()
          ? matched.label.trim()
          : defCol.label
      const subLabel =
        defCol.subLabel ||
        (matched && typeof matched.subLabel === 'string' && matched.subLabel.trim()
          ? matched.subLabel.trim()
          : undefined)
      return {
        key: defCol.key,
        reportId: defCol.reportId,
        label,
        subLabel,
      }
    })
  } else {
    columns = rawColumns
      .map((c, idx): ComparisonReportColumn | null => {
        if (!c || typeof c !== 'object') return null
        const obj = c as Record<string, unknown>
        const key = typeof obj.key === 'string' && obj.key.trim() ? obj.key.trim() : `r${idx + 1}`
        const label =
          typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : `报告 ${idx + 1}`
        const subLabel =
          typeof obj.subLabel === 'string' && obj.subLabel.trim() ? obj.subLabel.trim() : undefined
        return { key, label, subLabel }
      })
      .filter((x): x is ComparisonReportColumn => x !== null)
  }

  if (columns.length === 0) {
    return {
      ok: false,
      error: '对比结果缺少有效的报告列定义',
      rawText,
    }
  }

  const indicatorRows = (Array.isArray(parsed.indicatorRows) ? parsed.indicatorRows : [])
    .map((r) => normalizeIndicatorRow(r, columns, true))
    .filter((r): r is IndicatorComparisonRow => r !== null)

  const stableIndicatorRows = (
    Array.isArray(parsed.stableIndicatorRows) ? parsed.stableIndicatorRows : []
  )
    .map((r) => normalizeIndicatorRow(r, columns, false))
    .filter((r): r is IndicatorComparisonRow => r !== null)

  const findingRows = (Array.isArray(parsed.findingRows) ? parsed.findingRows : [])
    .map((r) => normalizeFindingRow(r, columns))
    .filter((r): r is FindingComparisonRow => r !== null)

  const dataWarnings = (Array.isArray(parsed.dataWarnings) ? parsed.dataWarnings : [])
    .map((w) => (typeof w === 'string' ? w.trim() : ''))
    .filter(Boolean)

  const summary =
    typeof parsed.summary === 'string' && parsed.summary.trim()
      ? parsed.summary.trim()
      : '已完成多份体检报告重点异常与变化指标整理。'

  return {
    ok: true,
    data: {
      summary,
      comparisonMode: normalizeMode(parsed.comparisonMode),
      columns,
      indicatorRows,
      stableIndicatorRows,
      findingRows,
      dataWarnings,
    },
  }
}
