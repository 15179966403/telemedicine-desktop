// 体检报告微信群客户版 AI 解读提示词组装与文本工具
import type {
  CustomerRecord,
  MedicalReport,
  Patient,
  ReportOcrAttachment,
} from '@/types'

export interface InterpretationPromptParams {
  patient?: Patient | null
  customer?: CustomerRecord | null
  report: MedicalReport
  ocrText: string
  customPrompt?: string
}

export interface MultiReportInterpretationItem {
  report: MedicalReport
  ocrText: string
}

export interface MultiReportInterpretationPromptParams {
  patient?: Patient | null
  customer?: CustomerRecord | null
  reports: MultiReportInterpretationItem[]
  customPrompt?: string
}

/**
 * 将报告 ID 集合归一化为唯一组合键（忽略顺序与重复），与 Rust 后端保持完全一致
 */
export function buildReportSetKey(reportIds: Array<string | number>): string {
  const uniqueSorted = Array.from(
    new Set(reportIds.map((id) => String(id).trim()).filter(Boolean))
  ).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return JSON.stringify(uniqueSorted)
}

/**
 * 解析体检报告日期用于时间线排序；解析失败返回 null
 */
export function parseReportTimestamp(raw?: string | null): number | null {
  if (!raw) return null
  const trimmed = String(raw).trim()
  if (!trimmed) return null
  const normalized = trimmed.replace(/[./]/g, '-').replace(/\s+/, 'T')
  const direct = Date.parse(normalized)
  if (!Number.isNaN(direct)) return direct
  const dateOnlyMatch = trimmed.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/)
  if (dateOnlyMatch) {
    const [, y, m, d] = dateOnlyMatch
    const parsed = Date.UTC(Number(y), Number(m) - 1, Number(d))
    if (!Number.isNaN(parsed)) return parsed
  }
  return null
}

/**
 * 按体检日期从早到晚排序（便于 AI 识别历年变化趋势）；无有效日期的报告排在末尾
 */
export function sortReportsChronologically<T extends { reportTime?: string; uploadTime?: string; createTime?: string }>(
  reports: T[]
): T[] {
  return reports
    .map((item, idx) => ({
      item,
      idx,
      ts: parseReportTimestamp(item.reportTime || item.uploadTime || item.createTime),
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
    .map((entry) => entry.item)
}

function getShortReportLabel(report: MedicalReport): string {
  const rawDate = (report.reportTime || report.uploadTime || '').trim()
  const dateMatch = rawDate.match(/\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/)
  if (dateMatch) {
    return dateMatch[0].replace(/[/.]/g, '-')
  }
  const name = (report.reportName || report.alias || '').trim()
  if (name) {
    return name.length > 12 ? `${name.slice(0, 12)}…` : name
  }
  return '未注明日期'
}

/**
 * 生成多份联合解读的简洁展示标题
 */
export function buildMultiReportTitle(reports: MedicalReport[]): string {
  const ordered = sortReportsChronologically(reports)
  if (ordered.length === 0) return '多份报告联合解读'
  const labels = ordered.map(getShortReportLabel)
  if (labels.length <= 3) {
    return `${labels.join(' + ')}（${labels.length}份联合）`
  }
  return `${labels[0]} 等 ${labels.length} 份报告联合解读`
}

/**
 * 拼接多份报告的结构化 OCR 正文（用于提示词输入与审改对照参考）
 */
export function buildMultiReportOcrSections(items: MultiReportInterpretationItem[]): string {
  const sorted = items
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

  return sorted
    .map((item, idx) => {
      const title = item.report.reportName || item.report.alias || `体检报告 ${idx + 1}`
      const org = item.report.medicalOrg || '未注明体检机构'
      const time = item.report.reportTime || item.report.uploadTime || '未注明日期'
      const body = item.ocrText.trim()
      return `===== 报告 ${idx + 1}：${title}（体检日期：${time}｜体检机构：${org}） =====\n${body || '（暂无已识别正文）'}`
    })
    .join('\n\n')
}

/**
 * 从多个已完成的附件识别结果按顺序拼接完整正文
 */
export function buildCombinedOcrText(attachments: ReportOcrAttachment[]): string {
  return attachments
    .slice()
    .sort((a, b) => a.attachment_index - b.attachment_index)
    .filter((att) => att.status === 'completed' && att.ocr_text && att.ocr_text.trim() !== '')
    .map((att) => {
      const label = att.file_name?.trim()
        ? `【附件 ${att.attachment_index + 1} · ${att.file_name.trim()}】`
        : `【附件 ${att.attachment_index + 1}】`
      return `${label}\n${att.ocr_text!.trim()}`
    })
    .join('\n\n')
}

function resolveGenderText(
  patient?: Patient | null,
  customer?: CustomerRecord | null
): string {
  const raw = customer?.gender ?? patient?.gender
  if (raw === 1 || raw === '1' || raw === 'male') return '男'
  if (raw === 2 || raw === '2' || raw === 'female') return '女'
  return '未知'
}

/**
 * 组装生成体检报告解读的对话消息（面向医生审改后发到微信群给客户看）
 */
export function buildReportInterpretationMessages({
  patient,
  customer,
  report,
  ocrText,
  customPrompt,
}: InterpretationPromptParams): Array<{ role: 'system' | 'user'; content: string }> {
  const customerName =
    customer?.customerName || patient?.name || '客户'
  const genderText = resolveGenderText(patient, customer)
  const age = customer?.age ?? patient?.age
  const reportTitle = report.reportName || report.alias || '体检报告'
  const medicalOrg = report.medicalOrg || '未注明体检机构'
  const reportTime = report.reportTime || report.uploadTime || '未注明日期'

  const systemPrompt = `你是一名经验丰富的临床健康管理师与全科医学顾问，正在协助医生把客户的体检报告识别内容，整理成一份“准备直接发到微信群聊里给客户本人看”的体检报告解读。

【严格要求】
1. 忠于原文、严禁编造：只能依据下面提供的【体检报告识别原文】中出现的检查项目、数值、单位、参考范围、阳性体征和影像/超声结论来分析。如果某项数值模糊、疑似识别有误或缺少参考范围，请直接写“需核对原件”，严禁臆测或补造数字。
2. 面向客户、通俗友好：阅读对象是客户本人，请使用温和、易懂、有条理的表达，避免生涩专业缩写；对每项异常指标都要讲清楚“这项反映什么问题、本次偏差程度如何、日常该注意什么、是否需要复查或去哪个科室就诊”。
3. 微信群纯文本排版规范（重要）：最终文本会直接放在文本域并复制到微信群里发送，严禁使用任何 Markdown 语法符号（绝对不要出现 #、##、###、**、*、\`、- 列表或 | 表格 |）。请使用干净的空行分段与纯文本符号来组织结构，推荐如下结构：
【报告整体概览】
（用2~4句话概括本次体检总体情况与最需要关注的重点）

【重点关注指标与异常提示】
1. 指标/项目名称：本次结果（参考范围）
   通俗解读：...
   建议：...

【其他已检查项目情况】
（简要说明本次大致正常的项目范围，让客户安心）

【日常调理与复查建议】
• ...

4. 末尾禁令（极其重要）：当你写完最后一条实质建议后立即结束输出。严禁在文章末尾附带任何提示语、免责声明、温馨提示、客套结尾或祝福语（例如绝对不能出现“以上内容仅供参考”“不替代临床面诊/医生诊断”“如有不适请及时就医”“祝您健康”等任何结尾文字）。`

  const extraSection = customPrompt?.trim()
    ? `【医生本次补充要求（请优先遵循）】\n${customPrompt.trim()}\n\n`
    : ''

  const userPrompt = `【客户基本信息】
姓名：${customerName}
性别：${genderText}${age !== undefined && age !== null && age !== '' ? `\n年龄：${age}岁` : ''}

【体检报告信息】
报告名称：${reportTitle}
体检机构：${medicalOrg}
体检日期：${reportTime}

${extraSection}【体检报告识别原文】
${ocrText.trim()}`

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ]
}

/**
 * 组装多份体检报告联合 AI 解读对话消息（支持历年纵向对比与同阶段多份互补合并，面向微信群客户阅读）
 */
export function buildMultiReportInterpretationMessages({
  patient,
  customer,
  reports,
  customPrompt,
}: MultiReportInterpretationPromptParams): Array<{ role: 'system' | 'user'; content: string }> {
  const customerName = customer?.customerName || patient?.name || '客户'
  const genderText = resolveGenderText(patient, customer)
  const age = customer?.age ?? patient?.age

  const sortedItems = reports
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

  const reportManifestLines = sortedItems
    .map((item, idx) => {
      const title = item.report.reportName || item.report.alias || `体检报告 ${idx + 1}`
      const org = item.report.medicalOrg || '未注明体检机构'
      const time = item.report.reportTime || item.report.uploadTime || '未注明日期'
      return `- 报告 ${idx + 1}：${title}（日期：${time}｜机构：${org}）`
    })
    .join('\n')

  const combinedSections = buildMultiReportOcrSections(sortedItems)

  const systemPrompt = `你是一名经验丰富的临床健康管理师与全科医学顾问，正在协助医生把同一位客户的多份体检报告识别内容，综合整理成一份“准备直接发到微信群聊里给客户本人看”的联合体检报告解读。

【严格要求】
1. 忠于原文、严禁跨报告混淆或编造：只能依据下面提供的各份【体检报告识别原文】中实际出现的检查项目、数值、单位、参考范围、阳性体征和影像/超声结论来分析。引用具体数值时必须明确注明对应哪次日期/哪份报告，严禁把不同份报告的数据张冠李戴；如果某项数值模糊、疑似识别有误或缺少参考范围，请直接写“需核对原件”，严禁臆测或补造数字。
2. 智能结合纵向趋势对比与横向综合分析：
   - 若多份报告跨越不同体检日期且存在相同项目，请重点梳理动态变化趋势（如持续升高、新发异常、波动加重、较前好转或恢复正常），帮助客户看懂身体变化方向。
   - 若多份报告属于同阶段不同科室或专项检查（如常规体检叠加影像/专项复查），请将相关指标交叉印证、合并同类项综合研判，避免机械重复罗列。
3. 面向客户、通俗友好：阅读对象是客户本人，请使用温和、易懂、有条理的表达，避免生涩专业缩写；对重点异常与变化指标都要讲清楚“反映什么问题、前后变化或偏差程度如何、日常该注意什么、是否需要复查或去哪个科室就诊”。
4. 微信群纯文本排版规范（重要）：最终文本会直接放在文本域并复制到微信群里发送，严禁使用任何 Markdown 语法符号（绝对不要出现 #、##、###、**、*、\`、- 列表或 | 表格 |）。请使用干净的空行分段与纯文本符号来组织结构，推荐如下结构：
【多份报告整体概览】
（用2~4句话说明本次综合查看了哪几份报告、总体健康走势及最需要关注的重点）

【重点指标变化趋势与异常提示】
1. 指标/项目名称：历次或各份报告结果对比（参考范围）
   变化与通俗解读：...
   建议：...

【好转或保持稳定的项目】
（简明肯定较前改善或一直正常的项目，让客户安心并增强健康管理信心）

【综合调理与后续复查建议】
• ...

5. 末尾禁令（极其重要）：当你写完最后一条实质建议后立即结束输出。严禁在文章末尾附带任何提示语、免责声明、温馨提示、客套结尾或祝福语（例如绝对不能出现“以上内容仅供参考”“不替代临床面诊/医生诊断”“如有不适请及时就医”“祝您健康”等任何结尾文字）。`

  const extraSection = customPrompt?.trim()
    ? `【医生本次补充要求（请优先遵循）】\n${customPrompt.trim()}\n\n`
    : ''

  const userPrompt = `【客户基本信息】
姓名：${customerName}
性别：${genderText}${age !== undefined && age !== null && age !== '' ? `\n年龄：${age}岁` : ''}

【参与本次联合解读的体检报告清单（共 ${sortedItems.length} 份，按时间顺序排列）】
${reportManifestLines}

${extraSection}【各份体检报告识别原文】
${combinedSections}`

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ]
}
