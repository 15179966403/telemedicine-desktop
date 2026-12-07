import { describe, it, expect } from 'vitest'
import {
  canDoctorOperateScheme,
  getTargetMetricLabel,
  isGxzScheme,
  mapSelectedReportToSchemeItem,
  normalizeHealthSchemeUpdatePayload,
  partitionHealthSchemeIndicators,
} from '@/components/HealthScheme/healthSchemePayload'

describe('healthSchemePayload：对齐 admin-web ReportScenario.toJSON() 与表单校验', () => {
  it('强制回填 medicalReportId 与 reportType，保持原始 ID 格式且避免 undefined 丢字段', () => {
    const payload = normalizeHealthSchemeUpdatePayload({
      detailData: {
        age: 45,
        codeType: 'HCY_01',
        diet: '偏油腻',
        cholesterol: '',
        protein: '',
        reportType: undefined,
        mobile: '13800138000',
        extraServerField: 'should-not-leak',
      },
      formValues: {
        userName: '张伟',
        dietSuitable: '多吃深绿色蔬菜',
        dietLimit: '少吃动物内脏',
        dietTaboo: '忌暴饮暴食',
        nutritionalGoal: '3个月改善指标',
        healthFocus: '心血管保护',
        checkItem: '生化全套',
        retestItem: '30天复测',
        firstStage: '第一阶段',
        secondStage: '第二阶段',
        thirdStage: '第三阶段',
        // AntD 未填写字段会返回 undefined，不应抹掉为 undefined
        cholesterol: undefined,
        protein: undefined,
        smoke: undefined,
        doctorId: 'doc_10086',
      },
      healthSchemeRecordId: 'scheme_9001',
      peMedicalReportList: [
        {
          id: 'rep_7788',
          reportType: 2,
          reportTime: '2026-11-25',
        },
      ],
      indicatorList: [
        { indicatorName: '空腹血糖', indicatorValue: '6.8 mmol/L' },
        { indicatorName: '只有名字没有值', indicatorValue: '' },
        { indicatorName: '', indicatorValue: '只有值没有名字' },
      ],
      doctorName: '李医生',
    })

    // 关键：强制回填 reportType 与 medicalReportId，并保持原始 ID 格式
    expect(payload.healthSchemeRecordId).toBe('scheme_9001')
    expect(payload.medicalReportId).toBe('rep_7788')
    expect(payload.doctorId).toBe('doc_10086')
    expect(payload.reportType).toBe(2)

    // 缺省字段兜底为空字符串，不丢失 JSON key，也不透传多余字段
    expect(payload.cholesterol).toBe('')
    expect(payload.protein).toBe('')
    expect(payload.smoke).toBe('')
    expect((payload as any).extraServerField).toBeUndefined()

    // 异常指标严格使用 && 过滤，半空项不提交给后台
    expect(payload.indicatorList).toEqual([
      { indicatorName: '空腹血糖', indicatorValue: '6.8 mmol/L' },
    ])
  })

  it('当 reportType === 3（无回复用户提醒记录）时强制清空 indicatorList', () => {
    const payload = normalizeHealthSchemeUpdatePayload({
      detailData: null,
      formValues: { doctorId: 101 },
      healthSchemeRecordId: 202,
      peMedicalReportList: [{ id: 303, reportType: 3 }],
      indicatorList: [{ indicatorName: '甘油三酯', indicatorValue: '2.5' }],
      doctorName: '王医生',
    })

    expect(payload.reportType).toBe(3)
    expect(payload.medicalReportId).toBe(303)
    expect(payload.indicatorList).toEqual([])
  })

  it('partitionHealthSchemeIndicators 准确识别半空指标数量', () => {
    const res = partitionHealthSchemeIndicators([
      { indicatorName: '尿酸', indicatorValue: '480 μmol/L' },
      { indicatorName: '空腹血糖', indicatorValue: '   ' },
      { indicatorName: '', indicatorValue: '5.5' },
    ])
    expect(res.validIndicators).toHaveLength(1)
    expect(res.incompleteCount).toBe(2)
  })

  it('mapSelectedReportToSchemeItem 保持 reportId 原始格式并在缺省时默认 reportType=1', () => {
    const item = mapSelectedReportToSchemeItem({
      reportId: 'REP_2026_001',
      medicalOrg: '瑞慈体检',
    })
    expect(item.id).toBe('REP_2026_001')
    expect(item.reportType).toBe(1)
  })

  it('医师可操作状态、高血脂判断与指标标签对齐旧网页版规则', () => {
    expect(canDoctorOperateScheme(0)).toBe(true)
    expect(canDoctorOperateScheme(3)).toBe(true)
    expect(canDoctorOperateScheme(4)).toBe(true)
    expect(canDoctorOperateScheme(5)).toBe(true)
    expect(canDoctorOperateScheme(1)).toBe(false)
    expect(canDoctorOperateScheme(2)).toBe(false)

    expect(isGxzScheme('GXZ_VIP')).toBe(true)
    expect(isGxzScheme('HCY_VIP')).toBe(false)
    expect(getTargetMetricLabel('GXZ_01')).toBe('甘油三酯')
    expect(getTargetMetricLabel('HCY_01')).toBe('HCY值')
    expect(getTargetMetricLabel('GXT_01')).toBe('血糖值')
    expect(getTargetMetricLabel('OTHER')).toBe('指标值')
  })
})
