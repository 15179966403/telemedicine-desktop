// 健管方案提交数据规范化与表单辅助工具（严格对齐 admin-web ReportScenario.toJSON 与 EditScenariosDialog.vue）
import type {
  HealthSchemeDetail,
  HealthSchemeIndicator,
  HealthSchemeMedicalReportItem,
  MedicalReport,
} from '@/types'

/**
 * 医师可进行“医师审核”或“快速修改”的方案审核状态集合
 * 对齐 admin-web reportScenariosList.vue：0 待审核, 3 医师通过, 4 医师驳回, 5 数据不全
 */
export function canDoctorOperateScheme(auditStatus?: number | null): boolean {
  if (auditStatus === undefined || auditStatus === null) return true
  return auditStatus === 0 || auditStatus === 3 || auditStatus === 4 || auditStatus === 5
}

/**
 * 判断是否为高血脂类方案（仅此类方案开放胆固醇、低密度蛋白胆固醇字段）
 */
export function isGxzScheme(codeType?: string | number | null): boolean {
  if (codeType === undefined || codeType === null) return false
  return String(codeType).includes('GXZ')
}

/**
 * 按服务类型映射核心指标值输入框标签（对齐 EditScenariosDialog.vue getTargetLabel）
 */
export function getTargetMetricLabel(codeType?: string | number | null): string {
  const code = codeType !== undefined && codeType !== null ? String(codeType) : ''
  if (code.includes('HCY')) return 'HCY值'
  if (code.includes('GNS')) return '尿酸值'
  if (code.includes('CD')) return '肠道状态'
  if (code.includes('SM')) return '睡眠状态'
  if (code.includes('GXT')) return '血糖值'
  if (code.includes('MYL')) return '免疫力状态'
  if (code.includes('GXY')) return '血压值'
  if (code.includes('GXZ')) return '甘油三酯'
  if (code.includes('BMI')) return 'BMI值'
  return '指标值'
}

export function getSchemeReportTypeLabel(type?: number | string | null): string {
  const num = Number(type)
  if (num === -1) return '未填'
  if (num === 2) return '用户自主反馈指标'
  if (num === 3) return '无回复用户提醒记录'
  return '体检报告'
}

/**
 * 判断所选体检报告是否属于“无回复用户提醒记录”(reportType === 3)
 * 对齐 EditScenariosDialog.vue：reportType === 3 时隐藏并清空异常指标列表
 */
export function hasReportType3(list?: HealthSchemeMedicalReportItem[] | null): boolean {
  if (!list || list.length === 0) return false
  return list.some(item => Number(item.reportType) === 3)
}

/**
 * 将从 /admin/peCustomer/reportPageList 选中的报告映射为方案绑定的 report 项
 * 严格保持 reportId/id 原始格式，不进行类型转换
 */
export function mapSelectedReportToSchemeItem(
  report: MedicalReport
): HealthSchemeMedicalReportItem {
  const rawId = report.reportId !== undefined && report.reportId !== null ? report.reportId : report.id
  return {
    ...report,
    id: rawId as string | number,
    reportType: report.reportType ? Number(report.reportType) : 1,
  }
}

/**
 * 校验异常指标完整性（严格对齐 EditScenariosDialog.vue：指标名称 AND 指标值两者均非空）
 */
export function partitionHealthSchemeIndicators(indicators: HealthSchemeIndicator[]): {
  validIndicators: HealthSchemeIndicator[]
  incompleteCount: number
} {
  const validIndicators = indicators
    .filter(item => Boolean(item.indicatorName?.trim() && item.indicatorValue?.trim()))
    .map(item => ({
      ...item,
      indicatorName: item.indicatorName.trim(),
      indicatorValue: item.indicatorValue.trim(),
    }))
  return {
    validIndicators,
    incompleteCount: indicators.length - validIndicators.length,
  }
}

function pickStr(primary: unknown, fallback: unknown): string {
  if (primary !== undefined && primary !== null) return String(primary)
  if (fallback !== undefined && fallback !== null) return String(fallback)
  return ''
}

/**
 * 严格按 admin-web ReportScenario.toJSON() 的 36 字段标准构建 updateHealthSchemeRecord 请求体：
 * 1. 所有缺省文本字段统一为 ""，避免 Form 返回的 undefined 覆盖并丢失 JSON key；
 * 2. 强制回填 medicalReportId 与 reportType（取 peMedicalReportList[0]）；
 * 3. reportType === 3 时强制清空 indicatorList 为 []；
 * 4. 保持 id / healthSchemeRecordId / medicalReportId / doctorId 原始格式不做转换。
 */
export function normalizeHealthSchemeUpdatePayload(params: {
  detailData: HealthSchemeDetail | null
  formValues: Partial<HealthSchemeDetail>
  healthSchemeRecordId: string | number
  peMedicalReportList: HealthSchemeMedicalReportItem[]
  indicatorList: HealthSchemeIndicator[]
  doctorName: string
}): HealthSchemeDetail {
  const {
    detailData,
    formValues,
    healthSchemeRecordId,
    peMedicalReportList,
    indicatorList,
    doctorName,
  } = params

  const primaryReport = peMedicalReportList.length > 0 ? peMedicalReportList[0] : undefined
  const medicalReportId =
    primaryReport !== undefined
      ? primaryReport.id !== undefined && primaryReport.id !== null
        ? primaryReport.id
        : (primaryReport as any).reportId
      : undefined

  const resolvedReportType =
    primaryReport?.reportType !== undefined && primaryReport?.reportType !== null
      ? Number(primaryReport.reportType)
      : detailData?.reportType ?? null

  const normalizedIndicators =
    Number(resolvedReportType) === 3
      ? []
      : partitionHealthSchemeIndicators(indicatorList).validIndicators

  const doctorId =
    formValues.doctorId !== undefined && formValues.doctorId !== null
      ? formValues.doctorId
      : detailData?.doctorId ?? null

  return {
    age: pickStr(formValues.age, detailData?.age),
    checkItem: pickStr(formValues.checkItem, detailData?.checkItem),
    codeType: pickStr(formValues.codeType, detailData?.codeType),
    diet: pickStr(formValues.diet, detailData?.diet),
    drink: pickStr(formValues.drink, detailData?.drink),
    gender: pickStr(formValues.gender, detailData?.gender),
    hcyLevel: pickStr(formValues.hcyLevel, detailData?.hcyLevel),
    hcyNo: pickStr(formValues.hcyNo, detailData?.hcyNo),
    healthFocus: pickStr(formValues.healthFocus, detailData?.healthFocus),
    healthManage: pickStr(formValues.healthManage, detailData?.healthManage),
    healthSchemeRecordId,
    medication: pickStr(formValues.medication, detailData?.medication),
    mobile: pickStr(formValues.mobile, detailData?.mobile),
    motion: pickStr(formValues.motion, detailData?.motion),
    nutritionalGoal: pickStr(formValues.nutritionalGoal, detailData?.nutritionalGoal),
    retestItem: pickStr(formValues.retestItem, detailData?.retestItem),
    sleep: pickStr(formValues.sleep, detailData?.sleep),
    smoke: pickStr(formValues.smoke, detailData?.smoke),
    socialize: pickStr(formValues.socialize, detailData?.socialize),
    userName: pickStr(formValues.userName, detailData?.userName),
    value: pickStr(formValues.value, detailData?.value),
    medicalHistory: pickStr(formValues.medicalHistory, detailData?.medicalHistory),
    dietSuitable: pickStr(formValues.dietSuitable, detailData?.dietSuitable),
    dietLimit: pickStr(formValues.dietLimit, detailData?.dietLimit),
    dietTaboo: pickStr(formValues.dietTaboo, detailData?.dietTaboo),
    doctorId: doctorId as string | number,
    doctorName: doctorName || detailData?.doctorName || '',
    async: detailData?.async ?? 0,
    cholesterol: pickStr(formValues.cholesterol, detailData?.cholesterol),
    protein: pickStr(formValues.protein, detailData?.protein),
    peMedicalReportList,
    indicatorList: normalizedIndicators,
    firstStage: pickStr(formValues.firstStage, detailData?.firstStage),
    secondStage: pickStr(formValues.secondStage, detailData?.secondStage),
    thirdStage: pickStr(formValues.thirdStage, detailData?.thirdStage),
    medicalReportId,
    allergyHistory: pickStr(formValues.allergyHistory, detailData?.allergyHistory),
    reportType: resolvedReportType as number,
  }
}
