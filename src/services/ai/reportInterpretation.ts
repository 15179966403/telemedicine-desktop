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
