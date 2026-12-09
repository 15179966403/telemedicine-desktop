import React, { useState, useEffect, useMemo, useCallback } from 'react'
import {
  Modal,
  Form,
  Input,
  Select,
  Button,
  Row,
  Col,
  Card,
  Divider,
  Space,
  Tag,
  Spin,
  Alert,
  message,
  Table,
  Tooltip,
  Segmented,
  Empty,
} from 'antd'
import {
  FormOutlined,
  PlusOutlined,
  DeleteOutlined,
  SaveOutlined,
  FilePdfOutlined,
  ExclamationCircleOutlined,
  DownloadOutlined,
  FolderOpenOutlined,
  SplitCellsOutlined,
  EyeOutlined,
  UndoOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  SwapOutlined,
} from '@ant-design/icons'
import type {
  HealthSchemeRecord,
  HealthSchemeDetail,
  HealthSchemeIndicator,
  HealthSchemeMedicalReportItem,
  MedicalReport,
} from '@/types'
import { PatientService } from '@/services/patientService'
import { ReportFileService, SchemeStatusResult } from '@/services/reportFileService'
import { buildHealthSchemeFileName, downloadFile } from '@/utils/helpers'
import { PdfViewer } from '@/components/PdfViewer'
import {
  getSchemeReportTypeLabel,
  getTargetMetricLabel,
  hasReportType3,
  isGxzScheme,
  mapSelectedReportToSchemeItem,
  normalizeHealthSchemeUpdatePayload,
  partitionHealthSchemeIndicators,
} from './healthSchemePayload'

const { TextArea } = Input

export interface EditHealthSchemeModalProps {
  visible: boolean
  schemeRecord: HealthSchemeRecord | null
  customer?: {
    id?: string | number
    customerId?: string | number
    customerName?: string
    mobile?: string
  } | null
  onClose: () => void
  onSuccess?: () => void
  onDownloadSuccess?: (schemeId: string | number) => void
}

const COVER_BASE_FIELDS = [
  { name: 'userName', label: '客户姓名', placeholder: '客户姓名' },
  { name: 'age', label: '年龄', placeholder: '年龄' },
  { name: 'gender', label: '性别', placeholder: '性别' },
  { name: 'hcyNo', label: '健康档案编号', placeholder: '档案号' },
] as const

const LIFESTYLE_FIELDS = [
  { span: 8, name: 'diet', label: '饮食习惯', placeholder: '如：高盐高油、不规律' },
  { span: 8, name: 'motion', label: '运动习惯', placeholder: '如：极少运动、每周散步2次' },
  { span: 8, name: 'smoke', label: '吸烟史', placeholder: '如：吸烟10年，每日半包' },
  { span: 8, name: 'drink', label: '饮酒史', placeholder: '如：偶有应酬饮酒' },
  { span: 8, name: 'sleep', label: '睡眠情况', placeholder: '如：入睡困难，睡眠6小时' },
  { span: 8, name: 'socialize', label: '社交压力', placeholder: '如：工作节奏快，压力较大' },
  { span: 12, name: 'allergyHistory', label: '过敏史', placeholder: '如：青霉素过敏、海鲜轻度过敏' },
  { span: 12, name: 'medicalHistory', label: '疾病史', placeholder: '如：高血压病史3年，规律服药' },
] as const

const DIET_ADVICE_FIELDS = [
  {
    name: 'dietSuitable',
    label: '饮食宜 (推荐摄入食物与营养配比)',
    reqMsg: '请输入饮食宜内容',
    maxLength: 133,
    placeholder: '多摄入深绿色十字花科蔬菜、富含B族维生素食物、深海鱼类及全谷物...',
  },
  {
    name: 'dietLimit',
    label: '饮食限制吃 (需严格控量摄入)',
    reqMsg: '请输入饮食限制吃内容',
    maxLength: 80,
    placeholder: '限制动物内脏、油炸食品、精制糖及高盐加工肉制品摄入...',
  },
  {
    name: 'dietTaboo',
    label: '饮食禁忌 (明确禁止或严重冲突)',
    reqMsg: '请输入饮食禁忌内容',
    maxLength: 88,
    placeholder: '忌暴饮暴食、忌空腹大量饮酒、忌霉变或生冷不洁食物...',
  },
] as const

const STAGE_FIELDS = [
  {
    name: 'firstStage',
    label: '第一阶段 (启动期 / 1~30天)',
    reqMsg: '请输入第一阶段内容',
    maxLength: 300,
    placeholder: '建立健康档案与企微专属服务群，调整膳食结构，按医嘱补充靶向营养素...',
  },
  {
    name: 'secondStage',
    label: '第二阶段 (巩固期 / 31~60天)',
    reqMsg: '请输入第二阶段内容',
    maxLength: 300,
    placeholder: '评估阶段性生化指标与饮食依从性，强化有氧运动方案，动态调整干预节奏...',
  },
  {
    name: 'thirdStage',
    label: '第三阶段 (维持期 / 61~90天)',
    reqMsg: '请输入第三阶段内容',
    maxLength: 310,
    placeholder: '巩固良好生活方式，形成长效健康防护盾，安排终末期全套复查与健康管理综合总结...',
  },
] as const

const AUDIT_TAG_CONFIG: Record<number, { color: string; text: string; icon: 'clock' | 'check' | 'close' }> = {
  0: { color: 'default', text: '待审核', icon: 'clock' },
  1: { color: 'cyan', text: '营养师通过', icon: 'check' },
  2: { color: 'error', text: '营养师驳回', icon: 'close' },
  3: { color: 'success', text: '医师通过', icon: 'check' },
  4: { color: 'error', text: '医师驳回', icon: 'close' },
  5: { color: 'warning', text: '数据不全', icon: 'clock' },
}

function renderAuditStatusTag(status?: number) {
  const cfg = status !== undefined ? AUDIT_TAG_CONFIG[status] : undefined
  if (!cfg) return <Tag color="default">方案已生成</Tag>
  const IconComp =
    cfg.icon === 'check'
      ? CheckCircleOutlined
      : cfg.icon === 'close'
        ? CloseCircleOutlined
        : ClockCircleOutlined
  return (
    <Tag color={cfg.color}>
      <IconComp /> {cfg.text}
    </Tag>
  )
}

function buildSchemeFormValues(detail: HealthSchemeDetail, record: HealthSchemeRecord) {
  return {
    userName: detail.userName || record.customerName || record.userName,
    age: detail.age,
    gender: detail.gender,
    hcyNo: detail.hcyNo,
    value: detail.value,
    cholesterol: detail.cholesterol,
    protein: detail.protein,
    diet: detail.diet,
    motion: detail.motion,
    smoke: detail.smoke,
    drink: detail.drink,
    sleep: detail.sleep,
    socialize: detail.socialize,
    allergyHistory: detail.allergyHistory,
    medicalHistory: detail.medicalHistory,
    dietSuitable: detail.dietSuitable,
    dietLimit: detail.dietLimit,
    dietTaboo: detail.dietTaboo,
    nutritionalGoal: detail.nutritionalGoal,
    healthFocus: detail.healthFocus,
    checkItem: detail.checkItem,
    retestItem: detail.retestItem,
    firstStage: detail.firstStage,
    secondStage: detail.secondStage,
    thirdStage: detail.thirdStage,
    doctorId: detail.doctorId || record.doctorId,
  }
}

export const EditHealthSchemeModal: React.FC<EditHealthSchemeModalProps> = ({
  visible,
  schemeRecord,
  customer,
  onClose,
  onSuccess,
  onDownloadSuccess,
}) => {
  const [form] = Form.useForm()
  const [loading, setLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [detailData, setDetailData] = useState<HealthSchemeDetail | null>(null)
  const [boundReports, setBoundReports] = useState<HealthSchemeMedicalReportItem[]>([])
  const [indicators, setIndicators] = useState<HealthSchemeIndicator[]>([])
  const [doctorOptions, setDoctorOptions] = useState<Array<{ value: string | number; label: string }>>([])
  const [layoutMode, setLayoutMode] = useState<'split' | 'form' | 'preview'>('split')
  const [previewVersion, setPreviewVersion] = useState<'doctor' | 'original'>('doctor')
  const [localStatus, setLocalStatus] = useState<SchemeStatusResult | null>(null)
  const [reportPickerVisible, setReportPickerVisible] = useState(false)
  const [reportPickerLoading, setReportPickerLoading] = useState(false)
  const [availableReports, setAvailableReports] = useState<MedicalReport[]>([])

  const reportFileService = ReportFileService.getInstance()
  const custName = schemeRecord?.customerName || schemeRecord?.userName || customer?.customerName || '客户'
  const custMobile = schemeRecord?.mobile || customer?.mobile || ''
  const custId = customer?.id ?? customer?.customerId ?? schemeRecord?.customerId ?? schemeRecord?.id ?? ''

  const hasMedicalReport = boundReports.length > 0
  const isNoReplyReport = hasReportType3(boundReports)
  const schemeCodeType = schemeRecord?.codeType ?? detailData?.codeType
  const showGxzFields = isGxzScheme(schemeCodeType)
  const metricLabel = getTargetMetricLabel(schemeCodeType)
  const isAnyiCustomer = schemeRecord?.recordsType === 6

  const doctorUrl = schemeRecord?.doctorFileUrl || detailData?.doctorFileUrl || ''
  const originalUrl = schemeRecord?.fileUrl || detailData?.fileUrl || ''
  const activePdfUrl = useMemo(() => {
    if (previewVersion === 'doctor' && doctorUrl) return doctorUrl
    if (previewVersion === 'original' && originalUrl) return originalUrl
    return doctorUrl || originalUrl || ''
  }, [previewVersion, doctorUrl, originalUrl])

  const checkStatus = useCallback(async () => {
    if (!schemeRecord?.id) return
    try {
      const st = await reportFileService.checkSchemeStatus({
        customerName: custName,
        mobile: custMobile,
        customerId: custId,
        schemeId: schemeRecord.id,
        fileName: buildHealthSchemeFileName(schemeRecord),
      })
      setLocalStatus(st)
    } catch {
      // ignore local status error
    }
  }, [schemeRecord, custName, custMobile, custId, reportFileService])

  useEffect(() => {
    if (visible) {
      PatientService.getInstance()
        .fetchStaffByRole('医师')
        .then(setDoctorOptions)
        .catch(() => {})
    }
  }, [visible])

  useEffect(() => {
    if (!visible || !schemeRecord?.id) {
      form.resetFields()
      setDetailData(null)
      setBoundReports([])
      setIndicators([])
      setLocalStatus(null)
      setReportPickerVisible(false)
      setAvailableReports([])
      return
    }

    setLoading(true)
    checkStatus()
    PatientService.getInstance()
      .fetchHealthSchemeDetail(schemeRecord.id)
      .then(detail => {
        setDetailData(detail)
        setBoundReports(Array.isArray(detail.peMedicalReportList) ? [...detail.peMedicalReportList] : [])
        setIndicators(Array.isArray(detail.indicatorList) ? [...detail.indicatorList] : [])
        setPreviewVersion(detail.doctorFileUrl || schemeRecord.doctorFileUrl ? 'doctor' : 'original')
        form.setFieldsValue(buildSchemeFormValues(detail, schemeRecord))
      })
      .catch(err => message.error(`获取健管方案详情失败: ${err.message || err}`))
      .finally(() => setLoading(false))
  }, [visible, schemeRecord, form, checkStatus])

  const handleOpenReportPicker = async () => {
    setReportPickerVisible(true)
    setReportPickerLoading(true)
    try {
      const patientService = PatientService.getInstance()
      let archiveCustomerId: string | number | undefined = customer?.id
      if (custMobile) {
        const profile = await patientService.fetchCustomerProfile({ mobile: custMobile })
        if (profile.customer?.id != null && profile.customer?.id !== '') {
          archiveCustomerId = profile.customer.id
        }
      }
      if (!archiveCustomerId) archiveCustomerId = schemeRecord?.customerId
      if (!archiveCustomerId) {
        message.warning('无法获取客户系统档案编号，请先在客户档案中查看')
        setAvailableReports([])
        return
      }
      const list = await patientService.fetchCustomerReports(
        archiveCustomerId,
        isAnyiCustomer ? { anyiHealth: 1 } : undefined
      )
      setAvailableReports(list || [])
    } catch (err) {
      message.error(`拉取客户体检报告失败: ${err instanceof Error ? err.message : String(err)}`)
      setAvailableReports([])
    } finally {
      setReportPickerLoading(false)
    }
  }

  const handleSelectReport = (report: MedicalReport) => {
    const mapped = mapSelectedReportToSchemeItem(report)
    setBoundReports([mapped])
    if (Number(mapped.reportType) === 3) setIndicators([])
    setReportPickerVisible(false)
    message.success(`已关联报告：${mapped.id}`)
  }

  const handleResetForm = () => {
    if (!detailData || !schemeRecord) return
    form.setFieldsValue(buildSchemeFormValues(detailData, schemeRecord))
    setBoundReports(Array.isArray(detailData.peMedicalReportList) ? [...detailData.peMedicalReportList] : [])
    setIndicators(Array.isArray(detailData.indicatorList) ? [...detailData.indicatorList] : [])
    message.info('表单已重置为服务器保存内容')
  }

  const handleOpenFolder = async () => {
    if (!localStatus) return
    try {
      await reportFileService.openLocalFolder(
        localStatus.schemeDir,
        localStatus.exists ? localStatus.localPath : undefined
      )
    } catch {
      message.error('定位本地方案目录失败')
    }
  }

  const handleDownloadPdf = async () => {
    if (!schemeRecord || !activePdfUrl) {
      message.warning('该方案暂无有效 PDF 附件文件')
      return
    }
    try {
      setDownloading(true)
      const fileName = buildHealthSchemeFileName(schemeRecord)
      let downloadedLocally = false
      try {
        const res = await reportFileService.downloadSchemeFile({
          customerName: custName,
          mobile: custMobile,
          customerId: custId,
          schemeId: schemeRecord.id,
          fileUrl: activePdfUrl,
          fileName,
        })
        downloadedLocally = res.success
      } catch {
        // fallback browser download
      }
      if (!downloadedLocally) downloadFile(activePdfUrl, fileName)
      if (schemeRecord.id) {
        await PatientService.getInstance().recordHealthSchemeDownload(schemeRecord.id)
        onDownloadSuccess?.(schemeRecord.id)
      }
      await checkStatus()
      message.success('方案已保存至本地客户文件夹，并已记录系统下载计数！')
    } catch (err) {
      message.error(`下载失败: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setDownloading(false)
    }
  }

  const executeUpdateSubmit = async (
    values: Partial<HealthSchemeDetail>,
    finalIndicators: HealthSchemeIndicator[]
  ) => {
    if (!schemeRecord?.id) return
    let doctorName = detailData?.doctorName || schemeRecord.doctorName || ''
    if (values.doctorId != null) {
      const matched = doctorOptions.find(d => String(d.value) === String(values.doctorId))
      if (matched) doctorName = matched.label
    }
    const payload = normalizeHealthSchemeUpdatePayload({
      detailData,
      formValues: values,
      healthSchemeRecordId: schemeRecord.id,
      peMedicalReportList: boundReports,
      indicatorList: finalIndicators,
      doctorName,
    })
    setSubmitting(true)
    try {
      await PatientService.getInstance().updateHealthSchemeRecord(payload)
      message.success('方案修改已提交，系统后台正在异步重新排版生成 PDF...')
      onSuccess?.()
      onClose()
    } catch (err) {
      if (err instanceof Error) message.error(`提交失败: ${err.message}`)
    } finally {
      setSubmitting(false)
    }
  }

  const handleSubmit = async () => {
    try {
      if (!schemeRecord?.id) {
        message.warning('缺少方案编号')
        return
      }
      if (boundReports.length === 0) {
        message.warning('请先关联/选择体检报告，再提交重生成')
        return
      }
      const values = await form.validateFields()
      if (isNoReplyReport) {
        await executeUpdateSubmit(values, [])
        return
      }
      const { validIndicators, incompleteCount } = partitionHealthSchemeIndicators(indicators)
      if (incompleteCount > 0) {
        Modal.confirm({
          title: '检测到未填写完整的异常指标',
          content: `当前有 ${incompleteCount} 条异常指标缺少指标名称或指标值，是否自动移除这些不完整项并继续提交？`,
          okText: '自动移除并提交',
          cancelText: '我来修改',
          onOk: async () => {
            setIndicators(validIndicators)
            await executeUpdateSubmit(values, validIndicators)
          },
        })
        return
      }
      await executeUpdateSubmit(values, validIndicators)
    } catch (err) {
      if (err instanceof Error) message.error(`提交失败: ${err.message}`)
    }
  }

  const isAsyncProcessing = detailData?.async === 1 || schemeRecord?.async === 1

  const reportColumns = [
    { title: '报告编号', dataIndex: 'id', width: 110 },
    {
      title: '报告类型',
      dataIndex: 'reportType',
      width: 130,
      render: (type: number) => (
        <Tag color={Number(type) === 3 ? 'default' : 'blue'}>{getSchemeReportTypeLabel(type)}</Tag>
      ),
    },
    { title: '体检时间', dataIndex: 'reportTime', width: 120, render: (t: string) => t || '-' },
    { title: '体检机构', dataIndex: 'medicalOrg', ellipsis: true, render: (t: string) => t || '-' },
    { title: '上传时间', dataIndex: 'uploadTime', width: 145, render: (t: string) => t || '-' },
  ]

  return (
    <>
      <Modal
        title={
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingRight: 24 }}>
            <Space size="middle" wrap>
              <Space size="small">
                <FormOutlined style={{ color: '#1890ff', fontSize: 18 }} />
                <span style={{ fontWeight: 600, fontSize: 16 }}>健管方案修改与效果实时对照</span>
              </Space>
              <Tag color="blue">{custName}</Tag>
              <Tag color={isAnyiCustomer ? 'volcano' : 'cyan'}>
                {isAnyiCustomer ? '安颐健康方案' : '三好卡方案'}
              </Tag>
              {renderAuditStatusTag(schemeRecord?.auditStatus)}
              {schemeRecord?.doctorDownload !== undefined && (
                <Tag color="purple">
                  已下载: <b>{schemeRecord.doctorDownload}</b> 次
                </Tag>
              )}
            </Space>
            <Segmented
              size="small"
              value={layoutMode}
              onChange={val => setLayoutMode(val as any)}
              options={[
                { label: '左右对照', value: 'split', icon: <SplitCellsOutlined /> },
                { label: '专注表单', value: 'form', icon: <FormOutlined /> },
                { label: '仅看预览', value: 'preview', icon: <EyeOutlined /> },
              ]}
            />
          </div>
        }
        open={visible}
        onCancel={onClose}
        width="96vw"
        style={{ top: 16, maxWidth: 1680 }}
        styles={{ body: { padding: '10px 16px', height: '80vh', overflow: 'hidden' } }}
        footer={[
          <Button key="reset" icon={<UndoOutlined />} onClick={handleResetForm} disabled={submitting}>
            重置表单为已保存内容
          </Button>,
          <Button key="cancel" onClick={onClose} disabled={submitting}>
            取消
          </Button>,
          activePdfUrl && (
            <Button key="download" icon={<DownloadOutlined />} loading={downloading} onClick={handleDownloadPdf}>
              下载 PDF 并发给客户
            </Button>
          ),
          <Button
            key="submit"
            type="primary"
            icon={<SaveOutlined />}
            loading={submitting}
            disabled={isAsyncProcessing || !hasMedicalReport}
            onClick={handleSubmit}
          >
            保存修改并触发系统重生成
          </Button>,
        ]}
      >
        <Spin spinning={loading} tip="正在拉取健管方案详情...">
          <div style={{ display: 'flex', height: '78vh', gap: 16, width: '100%', overflow: 'hidden' }}>
            <div
              style={{
                flex: layoutMode === 'preview' ? '0 0 0px' : layoutMode === 'form' ? '1 1 100%' : '1 1 52%',
                display: layoutMode === 'preview' ? 'none' : 'flex',
                flexDirection: 'column',
                height: '100%',
                overflow: 'hidden',
                minWidth: 0,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '6px 12px',
                  background: '#f0f5ff',
                  borderRadius: '4px 4px 0 0',
                  border: '1px solid #d6e4ff',
                  borderBottom: 'none',
                  flexShrink: 0,
                }}
              >
                <Space size="small">
                  <FormOutlined style={{ color: '#2f54eb' }} />
                  <span style={{ fontWeight: 600, color: '#1d39c4', fontSize: 13 }}>
                    方案表单参数编辑 (左侧输入修改，右侧实时参考原版效果)
                  </span>
                </Space>
                {hasMedicalReport ? (
                  <Tag color="geekblue" style={{ margin: 0 }}>
                    关联报告: ID {boundReports[0].id} · {getSchemeReportTypeLabel(boundReports[0].reportType)}
                  </Tag>
                ) : (
                  <Tag color="error" style={{ margin: 0 }}>
                    未关联体检报告
                  </Tag>
                )}
              </div>

              <div
                style={{
                  flex: 1,
                  overflowY: 'auto',
                  padding: '12px 14px 24px',
                  border: '1px solid #d6e4ff',
                  borderRadius: '0 0 4px 4px',
                  background: '#fff',
                }}
              >
                {isAsyncProcessing && (
                  <Alert
                    type="warning"
                    showIcon
                    icon={<ExclamationCircleOutlined />}
                    message="该方案目前正处于后台异步生成排队中，请等待约30秒生成完毕后再行修改。"
                    style={{ marginBottom: 14 }}
                  />
                )}

                <Form form={form} layout="vertical" size="small">
                  <Card size="small" title="1. 封面客户基本信息" style={{ marginBottom: 12 }}>
                    <Row gutter={12}>
                      {COVER_BASE_FIELDS.map(f => (
                        <Col span={6} key={f.name}>
                          <Form.Item label={f.label} name={f.name}>
                            <Input disabled placeholder={f.placeholder} />
                          </Form.Item>
                        </Col>
                      ))}
                    </Row>
                    <Row gutter={12}>
                      <Col span={showGxzFields ? 8 : 12}>
                        <Form.Item label={metricLabel} name="value">
                          <Input disabled={!hasMedicalReport} placeholder={`输入${metricLabel}`} />
                        </Form.Item>
                      </Col>
                      {showGxzFields && (
                        <>
                          <Col span={8}>
                            <Form.Item label="总胆固醇 (mmol/L)" name="cholesterol">
                              <Input disabled={!hasMedicalReport} placeholder="输入总胆固醇数值" />
                            </Form.Item>
                          </Col>
                          <Col span={8}>
                            <Form.Item label="低密度脂蛋白胆固醇 (mmol/L)" name="protein">
                              <Input disabled={!hasMedicalReport} placeholder="输入低密度脂蛋白数值" />
                            </Form.Item>
                          </Col>
                        </>
                      )}
                    </Row>
                  </Card>

                  <Card
                    size="small"
                    title={
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span>关联体检报告（生成方案必填）</span>
                        <Button
                          type="primary"
                          ghost
                          size="small"
                          icon={<SwapOutlined />}
                          onClick={handleOpenReportPicker}
                        >
                          {hasMedicalReport ? '更换报告' : '选择体检报告'}
                        </Button>
                      </div>
                    }
                    style={{ marginBottom: 12 }}
                  >
                    {hasMedicalReport ? (
                      <Table
                        dataSource={boundReports}
                        rowKey={record => String(record.id)}
                        pagination={false}
                        size="small"
                        columns={reportColumns}
                      />
                    ) : (
                      <Alert
                        type="error"
                        showIcon
                        message="当前方案未绑定体检报告，无法触发系统生成 PDF"
                        description={
                          isAnyiCustomer
                            ? '请提醒用户从安颐健康/健康档案服务入口自主上传体检报告（特别提示：安颐客户的体检报告必须由用户从安颐入口上传，否则无效），上传后点击右上角【选择体检报告】进行关联。'
                            : '请先确保客户已上传体检报告，然后点击右上角【选择体检报告】进行关联后再编辑提交。'
                        }
                      />
                    )}
                  </Card>

                  {hasMedicalReport && !isNoReplyReport && (
                    <Card
                      size="small"
                      title={
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span>2. 异常指标列表 ({indicators.length})</span>
                          <Button
                            type="primary"
                            ghost
                            size="small"
                            icon={<PlusOutlined />}
                            disabled={!hasMedicalReport || indicators.length >= 20}
                            onClick={() => {
                              if (indicators.length >= 20) {
                                message.warning('最多只能添加20个异常指标')
                                return
                              }
                              setIndicators(prev => [...prev, { indicatorName: '', indicatorValue: '' }])
                            }}
                          >
                            添加指标
                          </Button>
                        </div>
                      }
                      style={{ marginBottom: 12 }}
                    >
                      {indicators.length === 0 ? (
                        <div style={{ color: '#999', textAlign: 'center', padding: '10px 0' }}>
                          暂无异常指标，如需补充请点击右上角【添加指标】
                        </div>
                      ) : (
                        <Table
                          dataSource={indicators}
                          rowKey={(_, idx) => String(idx)}
                          pagination={false}
                          size="small"
                          columns={[
                            { title: '序号', width: 50, align: 'center', render: (_, __, idx) => idx + 1 },
                            {
                              title: '指标名称',
                              dataIndex: 'indicatorName',
                              render: (text, _, idx) => (
                                <Input
                                  value={text}
                                  disabled={!hasMedicalReport}
                                  placeholder="如：空腹血糖、同型半胱氨酸"
                                  onChange={e =>
                                    setIndicators(prev =>
                                      prev.map((item, i) => (i === idx ? { ...item, indicatorName: e.target.value } : item))
                                    )
                                  }
                                />
                              ),
                            },
                            {
                              title: '指标值与异常标识',
                              dataIndex: 'indicatorValue',
                              render: (text, _, idx) => (
                                <Input
                                  value={text}
                                  disabled={!hasMedicalReport}
                                  placeholder="如：6.8 mmol/L ↑"
                                  onChange={e =>
                                    setIndicators(prev =>
                                      prev.map((item, i) => (i === idx ? { ...item, indicatorValue: e.target.value } : item))
                                    )
                                  }
                                />
                              ),
                            },
                            {
                              title: '操作',
                              width: 60,
                              align: 'center',
                              render: (_, __, idx) => (
                                <Button
                                  type="text"
                                  danger
                                  size="small"
                                  disabled={!hasMedicalReport}
                                  icon={<DeleteOutlined />}
                                  onClick={() => setIndicators(prev => prev.filter((_, i) => i !== idx))}
                                />
                              ),
                            },
                          ]}
                        />
                      )}
                    </Card>
                  )}

                  <Card size="small" title="3. 客户健康状况与生活习惯" style={{ marginBottom: 12 }}>
                    <Row gutter={12}>
                      {LIFESTYLE_FIELDS.map(f => (
                        <Col span={f.span} key={f.name}>
                          <Form.Item label={f.label} name={f.name}>
                            <Input disabled={!hasMedicalReport} placeholder={f.placeholder} />
                          </Form.Item>
                        </Col>
                      ))}
                    </Row>
                  </Card>

                  <Card size="small" title="4. 饮食宜忌（核心膳食营养医嘱）" style={{ marginBottom: 12 }}>
                    {DIET_ADVICE_FIELDS.map(f => (
                      <Form.Item
                        key={f.name}
                        label={f.label}
                        name={f.name}
                        rules={[{ required: true, message: f.reqMsg }]}
                      >
                        <TextArea
                          rows={2}
                          maxLength={f.maxLength}
                          showCount
                          disabled={!hasMedicalReport}
                          placeholder={f.placeholder}
                        />
                      </Form.Item>
                    ))}
                  </Card>

                  <Card size="small" title="5. 改善目标与健康焦点" style={{ marginBottom: 12 }}>
                    <Row gutter={12}>
                      <Col span={12}>
                        <Form.Item
                          label="改善目标 (营养与代谢目标)"
                          name="nutritionalGoal"
                          rules={[{ required: true, message: '请输入改善目标' }]}
                        >
                          <Input
                            disabled={!hasMedicalReport}
                            placeholder="如：3个月内同型半胱氨酸降至 10 μmol/L 以下"
                          />
                        </Form.Item>
                      </Col>
                      <Col span={12}>
                        <Form.Item
                          label="健康焦点 (当前首要干预重心)"
                          name="healthFocus"
                          rules={[{ required: true, message: '请输入健康焦点' }]}
                        >
                          <Input
                            disabled={!hasMedicalReport}
                            placeholder="如：心脑血管健康管理、血管内皮保护"
                          />
                        </Form.Item>
                      </Col>
                    </Row>
                  </Card>

                  <Card size="small" title="6. 医生专业建议与三阶段落地规划" style={{ marginBottom: 12 }}>
                    <Row gutter={12}>
                      <Col span={12}>
                        <Form.Item
                          label="检查项目"
                          name="checkItem"
                          rules={[{ required: true, message: '请输入检查项目' }]}
                        >
                          <TextArea
                            rows={2}
                            maxLength={83}
                            showCount
                            disabled={!hasMedicalReport}
                            placeholder="颈动脉超声、心电图、生化全套、血常规检查..."
                          />
                        </Form.Item>
                      </Col>
                      <Col span={12}>
                        <Form.Item
                          label="复测项目"
                          name="retestItem"
                          rules={[{ required: true, message: '请输入复测项目' }]}
                        >
                          <TextArea
                            rows={2}
                            maxLength={40}
                            showCount
                            disabled={!hasMedicalReport}
                            placeholder="第30天复测同型半胱氨酸、血压血糖动态监测..."
                          />
                        </Form.Item>
                      </Col>
                    </Row>
                    <Divider style={{ margin: '10px 0' }} />
                    {STAGE_FIELDS.map(f => (
                      <Form.Item
                        key={f.name}
                        label={f.label}
                        name={f.name}
                        rules={[{ required: true, message: f.reqMsg }]}
                      >
                        <TextArea
                          rows={3}
                          maxLength={f.maxLength}
                          showCount
                          disabled={!hasMedicalReport}
                          placeholder={f.placeholder}
                        />
                      </Form.Item>
                    ))}
                  </Card>

                  <Card size="small" title="7. 审核医师配置">
                    <Row gutter={12}>
                      <Col span={12}>
                        <Form.Item
                          label="指定审核医师"
                          name="doctorId"
                          rules={[{ required: true, message: '请选择审核医师' }]}
                        >
                          <Select
                            placeholder="请选择审核医师"
                            options={doctorOptions}
                            showSearch
                            optionFilterProp="label"
                          />
                        </Form.Item>
                      </Col>
                    </Row>
                  </Card>
                </Form>
              </div>
            </div>

            <div
              style={{
                flex: layoutMode === 'form' ? '0 0 0px' : layoutMode === 'preview' ? '1 1 100%' : '1 1 48%',
                display: layoutMode === 'form' ? 'none' : 'flex',
                flexDirection: 'column',
                height: '100%',
                overflow: 'hidden',
                borderRadius: 4,
                border: '1px solid #d9d9d9',
                background: '#f5f5f5',
                minWidth: 0,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '6px 12px',
                  background: '#fafafa',
                  borderBottom: '1px solid #e8e8e8',
                  flexShrink: 0,
                }}
              >
                <Space size="middle">
                  <Space size="small">
                    <FilePdfOutlined style={{ color: '#ff4d4f', fontSize: 16 }} />
                    <span style={{ fontWeight: 600, fontSize: 13 }}>方案 PDF 效果实时对照</span>
                  </Space>
                  {doctorUrl && originalUrl && (
                    <Segmented
                      size="small"
                      value={previewVersion}
                      onChange={val => setPreviewVersion(val as any)}
                      options={[
                        { label: '医师修改版', value: 'doctor' },
                        { label: '初版方案', value: 'original' },
                      ]}
                    />
                  )}
                </Space>
                <Space size="small">
                  {localStatus?.exists ? (
                    <Tag color="success" icon={<CheckCircleOutlined />}>
                      本地已归档
                    </Tag>
                  ) : (
                    <Tag color="default">未下载本地</Tag>
                  )}
                  {localStatus?.exists && (
                    <Tooltip title="在 Windows 资源管理器中打开客户方案目录">
                      <Button
                        size="small"
                        type="link"
                        icon={<FolderOpenOutlined />}
                        onClick={handleOpenFolder}
                        style={{ padding: 0 }}
                      >
                        定位
                      </Button>
                    </Tooltip>
                  )}
                </Space>
              </div>

              <div style={{ flex: 1, height: '100%', overflow: 'hidden', position: 'relative' }}>
                {activePdfUrl ? (
                  <PdfViewer
                    fileUrl={localStatus?.exists && localStatus.localPath ? localStatus.localPath : activePdfUrl}
                    watermarkText={`仅供内部健管对照 · ${custName}`}
                    height="100%"
                  />
                ) : (
                  <div
                    style={{
                      height: '100%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: '#fff',
                    }}
                  >
                    <Empty
                      description={
                        isAsyncProcessing ? (
                          <span>
                            <Spin size="small" style={{ marginRight: 8 }} />
                            该方案目前正由系统后台异步排版重生成中，预计需要 30 秒，完成后刷新列表即可查看最新 PDF...
                          </span>
                        ) : (
                          '该健管方案暂未生成可预览的 PDF 附件文件'
                        )
                      }
                    />
                  </div>
                )}
              </div>
            </div>
          </div>
        </Spin>
      </Modal>

      <Modal
        title={isAnyiCustomer ? '选择安颐健康体检报告' : '选择客户体检报告'}
        open={reportPickerVisible}
        onCancel={() => setReportPickerVisible(false)}
        footer={null}
        width={760}
        zIndex={1060}
      >
        {isAnyiCustomer && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12 }}
            message="安颐健康客户仅显示通过安颐入口上传的有效体检报告"
          />
        )}
        <Table
          size="small"
          loading={reportPickerLoading}
          dataSource={availableReports}
          rowKey={record => String(record.reportId ?? record.id ?? Math.random())}
          pagination={{ pageSize: 6 }}
          locale={{
            emptyText: (
              <Empty
                description={isAnyiCustomer ? '该客户暂无安颐入口上传的体检报告' : '该客户暂无已上传的体检报告'}
              />
            ),
          }}
          columns={[
            {
              title: '报告编号',
              key: 'reportId',
              width: 140,
              render: (_: unknown, record: MedicalReport) => (
                <Space size={4}>
                  <span>{record.reportId ?? record.id ?? '-'}</span>
                  {record.anyiHealth && <Tag color="warning">安颐健康</Tag>}
                </Space>
              ),
            },
            ...reportColumns.slice(1),
            {
              title: '操作',
              key: 'action',
              width: 90,
              align: 'center',
              render: (_: unknown, record: MedicalReport) => (
                <Button type="primary" size="small" onClick={() => handleSelectReport(record)}>
                  选择
                </Button>
              ),
            },
          ]}
        />
      </Modal>
    </>
  )
}
