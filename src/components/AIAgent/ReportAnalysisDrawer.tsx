// 体检报告 AI 识别与解读抽屉（支持客户档案抽屉与 AI 工作台双入口共用）
//
// 流程：
// 1. 选择客户的体检报告（可随时点击“查看报告原件”核对图片/PDF）
// 2. 按附件顺序调用 DeepSeek OCR 接口并持久化到本地 SQLite，失败支持仅重试失败附件
// 3. 可点击“放大核对与修正”打开左原件右可视化表格分屏弹窗，逐份校对并保存至本地 SQLite
// 4. 医生填写补充要求后主动触发解读（默认启用深度思考，末尾不附带提示语）
// 5. 在多行文本域中核对修改，覆盖保存至本地 SQLite，并一键复制微信友好纯文本发群
import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import {
  Drawer,
  List,
  Tag,
  Space,
  Typography,
  Empty,
  Spin,
  Button,
  Input,
  Alert,
  Collapse,
  Popconfirm,
  Tooltip,
  Progress,
  message,
} from 'antd'
import {
  FilePdfOutlined,
  FileImageOutlined,
  ReloadOutlined,
  EyeOutlined,
  ScanOutlined,
  ThunderboltOutlined,
  CopyOutlined,
  SaveOutlined,
  StopOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  ClockCircleOutlined,
  BulbOutlined,
  KeyOutlined,
  RedoOutlined,
  SplitCellsOutlined,
} from '@ant-design/icons'
import { patientService } from '@/services/patientService'
import { aiService, DEFAULT_MODEL } from '@/services/ai/aiService'
import { buildReportInterpretationMessages } from '@/services/ai/reportInterpretation'
import { MedicalReportPreviewModal } from '@/components/MedicalReportPreviewModal'
import { OcrVerifyModal } from './OcrVerifyModal'
import { InterpretationVerifyModal } from './InterpretationVerifyModal'
import { API_BASE_URL } from '@/utils/constants'
import { normalizeReportFileUrls, resolveRemoteFileUrl } from '@/utils/helpers'
import type {
  CustomerRecord,
  MedicalReport,
  Patient,
  ReportAiDetail,
  ReportAiRecord,
  ReportOcrAttachment,
} from '@/types'

const { Text } = Typography
const { TextArea } = Input

export interface ReportAnalysisDrawerProps {
  visible: boolean
  onClose: () => void
  patient?: Patient | null
  customer?: CustomerRecord | null
  /** 若调用方已拉取报告列表可直接传入；否则抽屉内部按客户 ID 拉取 */
  reports?: MedicalReport[]
  /** 指定默认定位的报告编号（从客户档案某行点击“AI 解读”传入） */
  initialReportId?: string | number | null
  /** 打开 AI 系统设置（用于未配置 API Key 时快速跳转） */
  onOpenSettings?: () => void
}

const QUICK_REQUIREMENTS = [
  '重点解读异常指标与潜在风险',
  '补充日常饮食、作息与运动建议',
  '明确需要复查的项目、时间与就诊科室',
  '语气更通俗亲切，少用专业缩写',
]

function getReportKey(report: MedicalReport): string {
  return String(report.reportId ?? report.id ?? '')
}

function resolveAttachmentUrls(report: MedicalReport | null): string[] {
  if (!report) return []
  return normalizeReportFileUrls(report.fileUrls).map((url) =>
    resolveRemoteFileUrl(url, API_BASE_URL)
  )
}

export const ReportAnalysisDrawer: React.FC<ReportAnalysisDrawerProps> = ({
  visible,
  onClose,
  patient,
  customer,
  reports: passedReports,
  initialReportId,
  onOpenSettings,
}) => {
  const rawPatientId = customer?.id ?? customer?.customerId ?? patient?.id ?? ''
  const patientIdStr = rawPatientId !== '' && rawPatientId !== null && rawPatientId !== undefined
    ? String(rawPatientId)
    : ''
  const customerName = customer?.customerName || patient?.name || '客户'

  const [reports, setReports] = useState<MedicalReport[]>([])
  const [loadingReports, setLoadingReports] = useState(false)
  const [summaryMap, setSummaryMap] = useState<Record<string, ReportAiRecord>>({})
  const [selectedReportId, setSelectedReportId] = useState<string>('')

  // 当前选中报告的本地详情与编辑态
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [attachments, setAttachments] = useState<ReportOcrAttachment[]>([])
  const [ocrText, setOcrText] = useState('')
  const [customPrompt, setCustomPrompt] = useState('')
  const [interpretationText, setInterpretationText] = useState('')
  const [interpretationDirty, setInterpretationDirty] = useState(false)
  const [reasoningContent, setReasoningContent] = useState('')
  const [interpretationModel, setInterpretationModel] = useState<string>('')
  const [interpretationUpdatedAt, setInterpretationUpdatedAt] = useState<string | null>(null)
  const [savingRecord, setSavingRecord] = useState(false)

  // 运行状态
  const [isApiKeyConfigured, setIsApiKeyConfigured] = useState<boolean>(true)
  const [isRecognizing, setIsRecognizing] = useState(false)
  const [recognizingIndex, setRecognizingIndex] = useState<number | null>(null)
  const [ocrProgress, setOcrProgress] = useState<{ current: number; total: number } | null>(null)
  const stopOcrRef = useRef(false)

  const [isGenerating, setIsGenerating] = useState(false)
  const activeStreamRequestRef = useRef<string | null>(null)
  const stopStreamCleanupRef = useRef<(() => void) | null>(null)
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 查看原件弹窗 & 宽屏对照校对弹窗
  const [previewVisible, setPreviewVisible] = useState(false)
  const [verifyVisible, setVerifyVisible] = useState(false)
  const [verifyInitialIndex, setVerifyInitialIndex] = useState(0)
  const [interpretVerifyVisible, setInterpretVerifyVisible] = useState(false)

  const selectedReport = useMemo(
    () => reports.find((item) => getReportKey(item) === selectedReportId) || null,
    [reports, selectedReportId]
  )

  const selectedAttachmentUrls = useMemo(
    () => resolveAttachmentUrls(selectedReport),
    [selectedReport]
  )

  const refreshSummaries = useCallback(async () => {
    if (!patientIdStr) return
    try {
      const list = await aiService.listReportAiSummaries(patientIdStr)
      const map: Record<string, ReportAiRecord> = {}
      for (const rec of list) {
        map[rec.report_id] = rec
      }
      setSummaryMap(map)
    } catch (err) {
      console.warn('Load report AI summaries failed:', err)
    }
  }, [patientIdStr])

  const loadReportDetail = useCallback(
    async (report: MedicalReport | null) => {
      if (!report || !patientIdStr) {
        setAttachments([])
        setOcrText('')
        setCustomPrompt('')
        setInterpretationText('')
        setInterpretationDirty(false)
        setReasoningContent('')
        setInterpretationModel('')
        setInterpretationUpdatedAt(null)
        return
      }

      const reportIdStr = getReportKey(report)
      if (!reportIdStr) return

      setLoadingDetail(true)
      try {
        const urls = resolveAttachmentUrls(report)
        const detail: ReportAiDetail = await aiService.reconcileReportAttachments(
          reportIdStr,
          patientIdStr,
          urls
        )
        setAttachments(detail.attachments || [])
        setOcrText(detail.record?.ocr_combined_text || '')
        setCustomPrompt(detail.record?.custom_prompt || '')
        setInterpretationText(detail.record?.interpretation_text || '')
        setInterpretationDirty(false)
        setReasoningContent(detail.record?.reasoning_content || '')
        setInterpretationModel(detail.record?.interpretation_model || '')
        setInterpretationUpdatedAt(detail.record?.interpretation_updated_at || null)
      } catch (err: unknown) {
        console.warn('Load report AI detail failed:', err)
        message.error(`读取本地识别缓存失败: ${err instanceof Error ? err.message : String(err)}`)
      } finally {
        setLoadingDetail(false)
      }
    },
    [patientIdStr]
  )

  const fetchReportsAndInit = useCallback(
    async (forceRemoteRefresh = false) => {
      if (!patientIdStr) return
      setLoadingReports(true)
      try {
        const keyReady = await aiService.getApiKeyStatus()
        setIsApiKeyConfigured(keyReady)

        let list: MedicalReport[] = []
        if (!forceRemoteRefresh && passedReports && passedReports.length > 0) {
          list = passedReports
        } else {
          list = await patientService.fetchCustomerReports(rawPatientId)
        }
        setReports(list)
        await refreshSummaries()

        const preferredId =
          initialReportId !== undefined && initialReportId !== null && initialReportId !== ''
            ? String(initialReportId)
            : ''

        let nextId = ''
        if (preferredId && list.some((r) => getReportKey(r) === preferredId)) {
          nextId = preferredId
        } else if (selectedReportId && list.some((r) => getReportKey(r) === selectedReportId)) {
          nextId = selectedReportId
        } else if (list.length > 0) {
          nextId = getReportKey(list[0])
        }

        setSelectedReportId(nextId)
        const target = list.find((r) => getReportKey(r) === nextId) || null
        await loadReportDetail(target)
      } catch (err: unknown) {
        console.error('Failed to load reports in ReportAnalysisDrawer:', err)
        message.error(`加载体检报告列表失败: ${err instanceof Error ? err.message : String(err)}`)
      } finally {
        setLoadingReports(false)
      }
    },
    [
      patientIdStr,
      rawPatientId,
      passedReports,
      initialReportId,
      selectedReportId,
      refreshSummaries,
      loadReportDetail,
    ]
  )

  useEffect(() => {
    if (visible && patientIdStr) {
      fetchReportsAndInit(false)
    }
    if (!visible) {
      // 关闭抽屉时清理进行中的流式监听与定时器
      stopOcrRef.current = true
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current)
        autoSaveTimerRef.current = null
      }
      if (activeStreamRequestRef.current) {
        aiService.abortStreamChat(activeStreamRequestRef.current).catch(() => {})
        activeStreamRequestRef.current = null
      }
      if (stopStreamCleanupRef.current) {
        stopStreamCleanupRef.current()
        stopStreamCleanupRef.current = null
      }
      setIsGenerating(false)
      setIsRecognizing(false)
      setRecognizingIndex(null)
      setOcrProgress(null)
      setVerifyVisible(false)
      setInterpretVerifyVisible(false)
    }
    // 仅在抽屉打开、客户变化或目标报告变化时初始化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, patientIdStr, initialReportId])

  const handleSelectReport = async (report: MedicalReport) => {
    if (isRecognizing || isGenerating) {
      message.warning('当前正在识别或生成解读，请完成后再切换报告')
      return
    }
    const nextId = getReportKey(report)
    if (nextId === selectedReportId) return
    setSelectedReportId(nextId)
    await loadReportDetail(report)
  }

  // 统计当前报告附件识别情况
  const ocrStats = useMemo(() => {
    const total = attachments.length
    const completed = attachments.filter((a) => a.status === 'completed').length
    const failed = attachments.filter((a) => a.status === 'failed').length
    const pending = attachments.filter((a) => a.status === 'pending').length
    return { total, completed, failed, pending }
  }, [attachments])

  // 顺序识别指定附件列表
  const runOcrSequence = async (mode: 'pending_or_failed' | 'failed_only' | 'all') => {
    if (!selectedReport || !patientIdStr) return
    const keyReady = await aiService.getApiKeyStatus()
    setIsApiKeyConfigured(keyReady)
    if (!keyReady) {
      message.warning('请先在“系统设置”中配置有效的 DeepSeek API Key')
      return
    }

    const reportIdStr = getReportKey(selectedReport)
    if (!reportIdStr) return

    let targets: ReportOcrAttachment[] = []
    if (mode === 'all') {
      targets = attachments.slice()
    } else if (mode === 'failed_only') {
      targets = attachments.filter((a) => a.status === 'failed')
    } else {
      targets = attachments.filter((a) => a.status === 'pending' || a.status === 'failed')
    }

    targets.sort((a, b) => a.attachment_index - b.attachment_index)
    if (targets.length === 0) {
      message.info('当前没有需要识别的附件')
      return
    }

    stopOcrRef.current = false
    setIsRecognizing(true)
    setOcrProgress({ current: 0, total: targets.length })

    // 先保存报告元信息，确保汇总列表有完整名称与日期
    await aiService
      .saveReportAiRecord({
        report_id: reportIdStr,
        patient_id: patientIdStr,
        report_name: selectedReport.reportName || selectedReport.alias || '体检报告',
        report_time: selectedReport.reportTime || selectedReport.uploadTime || null,
        medical_org: selectedReport.medicalOrg || null,
      })
      .catch(() => {})

    let successCount = 0
    let failCount = 0

    try {
      for (let i = 0; i < targets.length; i++) {
        if (stopOcrRef.current) break

        const att = targets[i]
        setRecognizingIndex(att.attachment_index)
        setOcrProgress({ current: i + 1, total: targets.length })

        try {
          const updated = await aiService.recognizeReportAttachment({
            reportId: reportIdStr,
            patientId: patientIdStr,
            attachmentIndex: att.attachment_index,
            fileUrl: att.file_url,
            purpose: 'rich_layout_recognition',
          })

          if (updated.status === 'completed') {
            successCount++
          } else {
            failCount++
          }

          const latest = await aiService.getReportAiDetail(reportIdStr)
          setAttachments(latest.attachments || [])
          setOcrText(latest.record?.ocr_combined_text || '')
          await refreshSummaries()
        } catch (err: unknown) {
          failCount++
          const reason = err instanceof Error ? err.message : String(err)
          message.error(`第 ${att.attachment_index + 1} 个附件识别异常: ${reason}`)
          if (reason.includes('未配置')) {
            break
          }
        }
      }

      if (stopOcrRef.current) {
        message.info(`已停止识别，本次已完成 ${successCount} 个附件并已存入本地数据库`)
      } else if (failCount === 0) {
        message.success(`全部 ${successCount} 个附件识别完成，已缓存到本地数据库`)
      } else {
        message.warning(
          `识别完成：成功 ${successCount} 个，失败 ${failCount} 个，可点击“仅重试失败附件”继续`
        )
      }
    } finally {
      setIsRecognizing(false)
      setRecognizingIndex(null)
      setOcrProgress(null)
    }
  }

  const handleStopOcr = () => {
    stopOcrRef.current = true
    message.info('正在等待当前附件完成后停止...')
  }

  const openVerifyModal = (index = 0) => {
    setVerifyInitialIndex(index)
    setVerifyVisible(true)
  }

  const handleSaveOcrAttachment = async (
    attachment: ReportOcrAttachment,
    updatedText: string
  ) => {
    if (!selectedReport || !patientIdStr) return
    const reportIdStr = getReportKey(selectedReport)
    if (!reportIdStr) return
    setSavingRecord(true)
    try {
      const nextStatus =
        updatedText.trim() || attachment.status === 'completed'
          ? 'completed'
          : attachment.status

      await aiService.saveReportOcrAttachment({
        report_id: reportIdStr,
        patient_id: patientIdStr,
        attachment_index: attachment.attachment_index,
        file_url: attachment.file_url,
        file_name: attachment.file_name,
        status: nextStatus,
        ocr_text: updatedText,
        page_count: attachment.page_count > 0 ? attachment.page_count : 1,
        error_message: nextStatus === 'completed' ? null : attachment.error_message ?? null,
      })

      await aiService.saveReportAiRecord({
        report_id: reportIdStr,
        patient_id: patientIdStr,
        report_name: selectedReport.reportName || selectedReport.alias || '体检报告',
        report_time: selectedReport.reportTime || selectedReport.uploadTime || null,
        medical_org: selectedReport.medicalOrg || null,
      })

      const latest = await aiService.getReportAiDetail(reportIdStr)
      setAttachments(latest.attachments || [])
      setOcrText(latest.record?.ocr_combined_text || '')
      await refreshSummaries()
      message.success(`附件 ${attachment.attachment_index + 1} 识别结果已保存`)
    } catch (err: unknown) {
      message.error(`保存附件校对结果失败: ${err instanceof Error ? err.message : String(err)}`)
      throw err
    } finally {
      setSavingRecord(false)
    }
  }

  const handleSaveOcrCombinedText = async (updatedText: string) => {
    if (!selectedReport || !patientIdStr) return
    const reportIdStr = getReportKey(selectedReport)
    setSavingRecord(true)
    try {
      await aiService.saveReportAiRecord({
        report_id: reportIdStr,
        patient_id: patientIdStr,
        report_name: selectedReport.reportName || selectedReport.alias || '体检报告',
        report_time: selectedReport.reportTime || selectedReport.uploadTime || null,
        medical_org: selectedReport.medicalOrg || null,
        ocr_combined_text: updatedText,
        ocr_updated_at: new Date().toISOString(),
      })
      setOcrText(updatedText)
      await refreshSummaries()
      message.success('识别文本已保存')
    } catch (err: unknown) {
      message.error(`保存识别文本失败: ${err instanceof Error ? err.message : String(err)}`)
      throw err
    } finally {
      setSavingRecord(false)
    }
  }

  const persistInterpretation = useCallback(
    async (
      textToSave: string,
      opts?: {
        reasoning?: string
        model?: string
        prompt?: string
        updatedAt?: string
        silent?: boolean
      }
    ): Promise<boolean> => {
      if (!selectedReport || !patientIdStr) return false
      const reportIdStr = getReportKey(selectedReport)
      if (!reportIdStr) return false

      setSavingRecord(true)
      try {
        const now = opts?.updatedAt || new Date().toISOString()
        const saved = await aiService.saveReportAiRecord({
          report_id: reportIdStr,
          patient_id: patientIdStr,
          report_name: selectedReport.reportName || selectedReport.alias || '体检报告',
          report_time: selectedReport.reportTime || selectedReport.uploadTime || null,
          medical_org: selectedReport.medicalOrg || null,
          custom_prompt: opts?.prompt !== undefined ? opts.prompt : customPrompt,
          interpretation_text: textToSave,
          reasoning_content: opts?.reasoning !== undefined ? opts.reasoning : reasoningContent,
          interpretation_model: opts?.model || interpretationModel || DEFAULT_MODEL,
          interpretation_updated_at: now,
        })
        setInterpretationDirty(false)
        setInterpretationUpdatedAt(saved.interpretation_updated_at || now)
        await refreshSummaries()
        if (!opts?.silent) {
          message.success('解读文本已保存至本地数据库')
        }
        return true
      } catch (err: unknown) {
        message.error(`保存解读文本失败: ${err instanceof Error ? err.message : String(err)}`)
        return false
      } finally {
        setSavingRecord(false)
      }
    },
    [
      selectedReport,
      patientIdStr,
      customPrompt,
      reasoningContent,
      interpretationModel,
      refreshSummaries,
    ]
  )

  const openInterpretVerifyModal = () => {
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current)
      autoSaveTimerRef.current = null
    }
    setInterpretVerifyVisible(true)
  }

  const handleSaveInterpretationFromModal = useCallback(
    async (nextText: string, opts?: { silent?: boolean }): Promise<boolean> => {
      const ok = await persistInterpretation(nextText, opts)
      if (ok) {
        setInterpretationText(nextText)
      }
      return ok
    },
    [persistInterpretation]
  )

  // 文本域手动修改后的自动防抖保存
  const handleInterpretationChange = (val: string) => {
    setInterpretationText(val)
    setInterpretationDirty(true)
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current)
    }
    autoSaveTimerRef.current = setTimeout(() => {
      persistInterpretation(val, { silent: true })
    }, 900)
  }

  // 生成解读报告（默认启用深度思考，末尾无提示语，直接覆盖保存）
  const handleGenerateInterpretation = async () => {
    if (!selectedReport || !patientIdStr) return
    if (!ocrText.trim()) {
      message.warning('请先识别体检报告内容，再生成解读')
      return
    }

    const keyReady = await aiService.getApiKeyStatus()
    setIsApiKeyConfigured(keyReady)
    if (!keyReady) {
      message.warning('请先在“系统设置”中配置有效的 DeepSeek API Key')
      return
    }

    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current)
      autoSaveTimerRef.current = null
    }

    const reportIdStr = getReportKey(selectedReport)
    const config = await aiService.getAIConfig()
    const currentModel = config.model || DEFAULT_MODEL

    const messages = buildReportInterpretationMessages({
      patient,
      customer,
      report: selectedReport,
      ocrText,
      customPrompt,
    })

    const requestId = `report_interp_${reportIdStr}_${Date.now()}`
    activeStreamRequestRef.current = requestId
    setIsGenerating(true)
    setInterpretationText('')
    setReasoningContent('')
    setInterpretationModel(currentModel)
    setInterpretationDirty(false)

    let contentAcc = ''
    let reasoningAcc = ''

    try {
      const cleanup = await aiService.startStreamChat(
        {
          requestId,
          sessionId: `report_${reportIdStr}`,
          messages,
          temperature: 0.3,
          thinking: { type: 'enabled' },
        },
        (chunk) => {
          if (activeStreamRequestRef.current !== requestId) return

          if (chunk.delta_reasoning) {
            reasoningAcc += chunk.delta_reasoning
            setReasoningContent(reasoningAcc)
          }
          if (chunk.delta_content) {
            contentAcc += chunk.delta_content
            setInterpretationText(contentAcc)
          }

          if (chunk.error) {
            setIsGenerating(false)
            activeStreamRequestRef.current = null
            stopStreamCleanupRef.current = null
            if (contentAcc.trim()) {
              persistInterpretation(contentAcc, {
                reasoning: reasoningAcc,
                model: currentModel,
                prompt: customPrompt,
                silent: true,
              })
            }
            if (!chunk.error.includes('已中止')) {
              message.error(`生成解读失败: ${chunk.error}`)
            } else {
              message.info('已停止生成')
            }
            return
          }

          if (chunk.done) {
            setIsGenerating(false)
            activeStreamRequestRef.current = null
            stopStreamCleanupRef.current = null
            const finalText = contentAcc.trim()
            setInterpretationText(finalText)
            persistInterpretation(finalText, {
              reasoning: reasoningAcc.trim(),
              model: currentModel,
              prompt: customPrompt,
              silent: true,
            }).then(() => {
              message.success('体检报告解读生成完成，已保存至本地数据库')
            })
          }
        }
      )
      stopStreamCleanupRef.current = cleanup
    } catch (err: unknown) {
      setIsGenerating(false)
      activeStreamRequestRef.current = null
      message.error(`发起解读请求失败: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleStopGeneration = async () => {
    const reqId = activeStreamRequestRef.current
    if (reqId) {
      await aiService.abortStreamChat(reqId).catch(() => {})
    }
    if (stopStreamCleanupRef.current) {
      stopStreamCleanupRef.current()
      stopStreamCleanupRef.current = null
    }
    activeStreamRequestRef.current = null
    setIsGenerating(false)
    if (interpretationText.trim()) {
      await persistInterpretation(interpretationText, { silent: true })
    }
    message.info('已停止生成')
  }

  const handleCopyForWeChat = async () => {
    const text = interpretationText.trim()
    if (!text) {
      message.warning('当前没有可复制的解读内容')
      return
    }
    if (interpretationDirty) {
      await persistInterpretation(interpretationText, { silent: true })
    }
    await navigator.clipboard.writeText(text)
    message.success('已复制解读文本，可直接粘贴到微信群发送')
  }

  const appendQuickRequirement = (snippet: string) => {
    setCustomPrompt((prev) => {
      const trimmed = prev.trim()
      if (!trimmed) return snippet
      if (trimmed.includes(snippet)) return prev
      return `${trimmed}；${snippet}`
    })
  }

  return (
    <>
      <Drawer
        title={
          <Space>
            <ScanOutlined style={{ color: '#1677ff' }} />
            <span>体检报告 AI 识别与解读 - {customerName}</span>
            <Tag color="blue">{DEFAULT_MODEL} · 默认深度思考</Tag>
          </Space>
        }
        placement="right"
        width="min(1140px, 94vw)"
        open={visible}
        onClose={onClose}
        maskClosable={!isRecognizing && !isGenerating}
        extra={
          <Space>
            {selectedReport && (
              <Button
                size="small"
                icon={<EyeOutlined />}
                disabled={selectedAttachmentUrls.length === 0}
                onClick={() => setPreviewVisible(true)}
              >
                查看报告原件
              </Button>
            )}
            <Button
              size="small"
              icon={<ReloadOutlined spin={loadingReports} />}
              disabled={isRecognizing || isGenerating}
              onClick={() => fetchReportsAndInit(true)}
            >
              刷新列表
            </Button>
          </Space>
        }
        styles={{ body: { padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 14 } }}
      >
        {!isApiKeyConfigured && (
          <Alert
            type="warning"
            showIcon
            message="尚未配置 DeepSeek API Key"
            description="调用 DeepSeek OCR 识别和生成解读报告前，请先在系统设置里填写有效的 API Key。"
            action={
              onOpenSettings ? (
                <Button size="small" type="primary" icon={<KeyOutlined />} onClick={onOpenSettings}>
                  去配置
                </Button>
              ) : undefined
            }
          />
        )}

        {loadingReports ? (
          <div style={{ textAlign: 'center', padding: 60 }}>
            <Spin tip="正在加载客户体检报告..." />
          </div>
        ) : reports.length === 0 ? (
          <Empty description="该客户暂无已上传的体检报告" style={{ marginTop: 60 }} />
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '250px minmax(340px, 1fr) minmax(380px, 1.15fr)',
              gap: 16,
              flex: 1,
              minHeight: 0,
              height: 'calc(100vh - 120px)',
            }}
          >
            {/* 左栏：客户体检报告列表 */}
            <div
              style={{
                border: '1px solid #f0f0f0',
                borderRadius: 8,
                background: '#fafafa',
                display: 'flex',
                flexDirection: 'column',
                minHeight: 0,
              }}
            >
              <div
                style={{
                  padding: '10px 12px',
                  borderBottom: '1px solid #f0f0f0',
                  background: '#fff',
                  borderRadius: '8px 8px 0 0',
                }}
              >
                <Text strong style={{ fontSize: 13 }}>
                  报告列表（共 {reports.length} 份）
                </Text>
              </div>
              <div style={{ flex: 1, overflowY: 'auto', padding: 8 }}>
                <List
                  dataSource={reports}
                  renderItem={(item) => {
                    const repId = getReportKey(item)
                    const isSelected = repId === selectedReportId
                    const urls = resolveAttachmentUrls(item)
                    const summary = summaryMap[repId]
                    const hasInterpretation = Boolean(summary?.interpretation_text?.trim())
                    const ocrState = summary?.ocr_status

                    return (
                      <div
                        key={repId}
                        onClick={() => handleSelectReport(item)}
                        style={{
                          padding: '10px 12px',
                          marginBottom: 8,
                          borderRadius: 8,
                          cursor: isRecognizing || isGenerating ? 'not-allowed' : 'pointer',
                          background: isSelected ? '#e6f4ff' : '#fff',
                          border: isSelected ? '1px solid #69b1ff' : '1px solid #f0f0f0',
                          transition: 'all 0.15s',
                        }}
                      >
                        <div style={{ fontWeight: 600, fontSize: 13, color: '#1f2937', marginBottom: 4 }}>
                          {item.reportName || item.alias || '体检报告'}
                        </div>
                        <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 2 }}>
                          机构：{item.medicalOrg || '未注明'}
                        </div>
                        <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 6 }}>
                          日期：{item.reportTime || item.uploadTime || '未知'}
                        </div>
                        <Space size={[4, 4]} wrap>
                          <Tag color="geekblue" style={{ margin: 0, fontSize: 11 }}>
                            {urls.length} 附件
                          </Tag>
                          {ocrState === 'completed' && (
                            <Tag color="cyan" style={{ margin: 0, fontSize: 11 }}>
                              已识别
                            </Tag>
                          )}
                          {ocrState === 'partial' && (
                            <Tag color="warning" style={{ margin: 0, fontSize: 11 }}>
                              部分识别
                            </Tag>
                          )}
                          {ocrState === 'failed' && (
                            <Tag color="error" style={{ margin: 0, fontSize: 11 }}>
                              识别失败
                            </Tag>
                          )}
                          {hasInterpretation && (
                            <Tag color="success" style={{ margin: 0, fontSize: 11 }}>
                              已解读
                            </Tag>
                          )}
                        </Space>
                      </div>
                    )
                  }}
                />
              </div>
            </div>

            {/* 中栏：第一步 OCR 识别 + 第二步 医生补充要求 */}
            <div
              style={{
                border: '1px solid #f0f0f0',
                borderRadius: 8,
                background: '#fff',
                padding: 14,
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
                minHeight: 0,
                overflowY: 'auto',
              }}
            >
              <Spin spinning={loadingDetail}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {/* 报告操作头 */}
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 8,
                    }}
                  >
                    <div>
                      <Text strong style={{ fontSize: 14 }}>
                        第一步：DeepSeek OCR 识别报告
                      </Text>
                      <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>
                        按附件顺序识别并存库，已成功附件不重复消耗额度
                      </div>
                    </div>
                    <Button
                      size="small"
                      icon={<EyeOutlined />}
                      disabled={selectedAttachmentUrls.length === 0}
                      onClick={() => setPreviewVisible(true)}
                    >
                      查看报告原件
                    </Button>
                  </div>

                  {/* 附件状态清单 */}
                  {attachments.length === 0 ? (
                    <Alert type="info" showIcon message="该份报告没有可识别的图片或 PDF 附件" />
                  ) : (
                    <div
                      style={{
                        border: '1px solid #f0f0f0',
                        borderRadius: 6,
                        padding: '8px 10px',
                        background: '#fafafa',
                        maxHeight: 168,
                        overflowY: 'auto',
                      }}
                    >
                      {attachments.map((att) => {
                        const isPdf = (att.file_name || att.file_url).toLowerCase().includes('.pdf')
                        const isCurrent = isRecognizing && recognizingIndex === att.attachment_index
                        return (
                          <div
                            key={`${att.report_id}_${att.attachment_index}`}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              padding: '4px 0',
                              borderBottom: '1px dashed #efefef',
                              gap: 8,
                            }}
                          >
                            <Space size={6} style={{ minWidth: 0 }}>
                              {isPdf ? (
                                <FilePdfOutlined style={{ color: '#ff4d4f' }} />
                              ) : (
                                <FileImageOutlined style={{ color: '#1677ff' }} />
                              )}
                              <Text ellipsis style={{ maxWidth: 170, fontSize: 12 }}>
                                附件 {att.attachment_index + 1}
                                {att.file_name ? ` (${att.file_name})` : ''}
                              </Text>
                            </Space>

                            <Space size={4} style={{ flexShrink: 0 }}>
                              {isCurrent ? (
                                <Tag color="processing" style={{ margin: 0 }}>
                                  识别中...
                                </Tag>
                              ) : att.status === 'completed' ? (
                                <Tag icon={<CheckCircleOutlined />} color="success" style={{ margin: 0 }}>
                                  已识别{att.page_count > 0 ? ` · ${att.page_count}页` : ''}
                                </Tag>
                              ) : att.status === 'failed' ? (
                                <Tooltip title={att.error_message || '识别失败'}>
                                  <Tag icon={<CloseCircleOutlined />} color="error" style={{ margin: 0 }}>
                                    失败（可重试）
                                  </Tag>
                                </Tooltip>
                              ) : (
                                <Tag icon={<ClockCircleOutlined />} color="default" style={{ margin: 0 }}>
                                  待识别
                                </Tag>
                              )}
                              {!isRecognizing && !isGenerating && (
                                <Button
                                  type="link"
                                  size="small"
                                  style={{ padding: '0 4px', height: 20, fontSize: 12 }}
                                  onClick={() => openVerifyModal(att.attachment_index)}
                                >
                                  校对
                                </Button>
                              )}
                            </Space>
                          </div>
                        )
                      })}
                    </div>
                  )}

                  {/* OCR 进度与按钮 */}
                  {ocrProgress && (
                    <Progress
                      percent={Math.round((ocrProgress.current / ocrProgress.total) * 100)}
                      size="small"
                      status="active"
                      format={() => `${ocrProgress.current}/${ocrProgress.total}`}
                    />
                  )}

                  <Space wrap>
                    {!isRecognizing ? (
                      <>
                        {(ocrStats.pending > 0 || (ocrStats.completed === 0 && ocrStats.total > 0)) && (
                          <Button
                            type={ocrStats.completed === 0 ? 'primary' : 'default'}
                            icon={<ScanOutlined />}
                            disabled={attachments.length === 0 || isGenerating}
                            onClick={() => runOcrSequence('pending_or_failed')}
                          >
                            {ocrStats.completed === 0 ? '开始识别报告' : '继续识别剩余附件'}
                          </Button>
                        )}
                        {ocrStats.failed > 0 && (
                          <Button
                            type="primary"
                            danger
                            icon={<RedoOutlined />}
                            disabled={isGenerating}
                            onClick={() => runOcrSequence('failed_only')}
                          >
                            仅重试失败附件 ({ocrStats.failed})
                          </Button>
                        )}
                        {ocrStats.completed > 0 && (
                          <Popconfirm
                            title="确定重新识别所有附件？"
                            description="所有附件将重新调用 DeepSeek OCR 接口并覆盖本地缓存。"
                            okText="确定重认"
                            cancelText="取消"
                            onConfirm={() => runOcrSequence('all')}
                          >
                            <Button
                              icon={<ReloadOutlined />}
                              disabled={attachments.length === 0 || isGenerating}
                            >
                              重新识别全部
                            </Button>
                          </Popconfirm>
                        )}
                      </>
                    ) : (
                      <Button danger icon={<StopOutlined />} onClick={handleStopOcr}>
                        停止识别
                      </Button>
                    )}
                  </Space>

                  {/* 识别正文概览与宽屏对照修正入口 */}
                  <div
                    style={{
                      border: '1px solid #e2e8f0',
                      borderRadius: 8,
                      padding: '10px 12px',
                      background: '#f8fafc',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                      }}
                    >
                      <Space size={6}>
                        <Text strong style={{ fontSize: 13 }}>
                          识别正文核对
                        </Text>
                        {ocrText.trim() ? (
                          <Tag color="success" style={{ margin: 0 }}>
                            {ocrText.trim().length} 字
                          </Tag>
                        ) : (
                          <Tag style={{ margin: 0 }}>暂无正文</Tag>
                        )}
                      </Space>
                    </div>

                    {ocrText.trim() ? (
                      <div
                        style={{
                          fontSize: 12,
                          lineHeight: 1.55,
                          color: '#475569',
                          background: '#fff',
                          border: '1px solid #e2e8f0',
                          borderRadius: 6,
                          padding: '6px 8px',
                          maxHeight: 68,
                          overflow: 'hidden',
                          display: '-webkit-box',
                          WebkitLineClamp: 3,
                          WebkitBoxOrient: 'vertical',
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-word',
                        }}
                      >
                        {ocrText.trim()}
                      </div>
                    ) : (
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        完成 OCR 识别后，可打开左右分屏窗口，边看报告原件边可视化核对与修改指标表格。
                      </Text>
                    )}

                    <Button
                      type="default"
                      block
                      icon={<SplitCellsOutlined />}
                      disabled={
                        isRecognizing ||
                        isGenerating ||
                        (attachments.length === 0 && !ocrText.trim())
                      }
                      onClick={() => {
                        const firstDone = attachments.find((a) => a.status === 'completed')
                        openVerifyModal(firstDone ? firstDone.attachment_index : 0)
                      }}
                    >
                      放大核对与修正（左原件右排版）
                    </Button>
                  </div>

                  {/* 第二步：医生补充要求与主动生成 */}
                  <div style={{ borderTop: '1px solid #f0f0f0', paddingTop: 12 }}>
                    <Text strong style={{ fontSize: 14 }}>
                      第二步：填写补充要求并生成解读
                    </Text>
                    <div style={{ fontSize: 12, color: '#64748b', margin: '4px 0 8px' }}>
                      面向微信群客户阅读，默认启用深度思考，生成后可直接在右侧编辑区修改
                    </div>

                    <Space size={[4, 6]} wrap style={{ marginBottom: 8 }}>
                      {QUICK_REQUIREMENTS.map((snippet) => (
                        <Tag
                          key={snippet}
                          color="blue"
                          style={{ cursor: 'pointer', margin: 0 }}
                          onClick={() => appendQuickRequirement(snippet)}
                        >
                          + {snippet}
                        </Tag>
                      ))}
                    </Space>

                    <TextArea
                      rows={3}
                      value={customPrompt}
                      onChange={(e) => setCustomPrompt(e.target.value)}
                      placeholder="选填：输入您对本次解读的特别要求（例如：客户近期血压偏高，重点解释血脂与血压风险，提醒两周后复查）"
                      disabled={isGenerating}
                    />

                    <div style={{ marginTop: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {ocrStats.failed > 0 && ocrText.trim()
                          ? '提示：当前有失败附件，也可先基于已识别部分生成，或先重试失败附件'
                          : '生成新解读将覆盖当前版本'}
                      </Text>
                      {!isGenerating ? (
                        <Button
                          type="primary"
                          icon={<ThunderboltOutlined />}
                          disabled={!ocrText.trim() || isRecognizing}
                          onClick={handleGenerateInterpretation}
                        >
                          {interpretationText.trim() ? '重新生成解读' : '生成解读报告'}
                        </Button>
                      ) : (
                        <Button danger icon={<StopOutlined />} onClick={handleStopGeneration}>
                          停止生成
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              </Spin>
            </div>

            {/* 右栏：深度思考过程 + 文本域修改 + 一键复制微信文本 */}
            <div
              style={{
                border: '1px solid #f0f0f0',
                borderRadius: 8,
                background: '#fff',
                padding: 14,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                minHeight: 0,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 8,
                }}
              >
                <div>
                  <Text strong style={{ fontSize: 14 }}>
                    解读报告编辑（微信群发送版）
                  </Text>
                  <div style={{ fontSize: 12, color: '#64748b' }}>
                    {isGenerating
                      ? '正在启用深度思考推演并生成纯文本解读...'
                      : interpretationUpdatedAt
                        ? `本地已保存 · 更新于 ${new Date(interpretationUpdatedAt).toLocaleString()}`
                        : '生成后可直接在此修改换行，确认无误后一键复制发微信'}
                  </div>
                </div>
                <Space>
                  <Button
                    icon={<SplitCellsOutlined />}
                    disabled={isGenerating || !interpretationText.trim()}
                    onClick={openInterpretVerifyModal}
                  >
                    对照原件审改
                  </Button>
                  <Button
                    icon={<SaveOutlined />}
                    loading={savingRecord}
                    disabled={isGenerating || !interpretationDirty}
                    onClick={() => persistInterpretation(interpretationText)}
                  >
                    保存修改
                  </Button>
                  <Button
                    type="primary"
                    icon={<CopyOutlined />}
                    disabled={isGenerating || !interpretationText.trim()}
                    onClick={handleCopyForWeChat}
                  >
                    一键复制微信文本
                  </Button>
                </Space>
              </div>

              {(reasoningContent || isGenerating) && (
                <Collapse
                  size="small"
                  defaultActiveKey={isGenerating ? ['reasoning'] : []}
                  items={[
                    {
                      key: 'reasoning',
                      label: (
                        <Space>
                          <BulbOutlined style={{ color: '#2f54eb' }} />
                          <span>
                            {isGenerating && !interpretationText
                              ? 'AI 正在深度思考分析指标中...'
                              : '深度思考推理过程'}
                          </span>
                          {interpretationModel && (
                            <Tag color="purple" style={{ margin: 0, fontSize: 11 }}>
                              {interpretationModel}
                            </Tag>
                          )}
                        </Space>
                      ),
                      children: (
                        <div
                          style={{
                            maxHeight: 150,
                            overflowY: 'auto',
                            whiteSpace: 'pre-wrap',
                            fontSize: 12,
                            lineHeight: 1.6,
                            color: '#475569',
                          }}
                        >
                          {reasoningContent || '正在进行临床推理...'}
                        </div>
                      ),
                    },
                  ]}
                />
              )}

              <TextArea
                value={interpretationText}
                onChange={(e) => handleInterpretationChange(e.target.value)}
                readOnly={isGenerating}
                placeholder="生成后的体检报告解读将呈现在这里（支持直接修改与换行排版），末尾不会附带多余提示语。确认后点击右上角“一键复制微信文本”即可直接发群。"
                style={{
                  flex: 1,
                  minHeight: 320,
                  resize: 'none',
                  fontSize: 14,
                  lineHeight: 1.75,
                  padding: '12px 14px',
                  background: isGenerating ? '#fafafa' : '#fff',
                }}
              />
            </div>
          </div>
        )}
      </Drawer>

      {/* 查看报告原件（复用项目现有的纯内存安全阅览与防拍照水印弹窗） */}
      <MedicalReportPreviewModal
        visible={previewVisible}
        report={selectedReport}
        onClose={() => setPreviewVisible(false)}
        zIndex={1200}
      />

      {/* OCR 宽屏分屏对照校对弹窗（左原件预览 + 右所见即所得表格/Markdown 编辑器） */}
      <OcrVerifyModal
        visible={verifyVisible}
        report={selectedReport}
        attachments={attachments}
        combinedOcrText={ocrText}
        saving={savingRecord}
        initialAttachmentIndex={verifyInitialIndex}
        onSaveAttachment={handleSaveOcrAttachment}
        onSaveCombinedText={handleSaveOcrCombinedText}
        onClose={() => setVerifyVisible(false)}
        zIndex={1220}
      />

      {/* AI 解读对照原件审改弹窗（左原件自由翻阅 + 右微信群纯文本编辑） */}
      <InterpretationVerifyModal
        visible={interpretVerifyVisible}
        report={selectedReport}
        interpretationText={interpretationText}
        reasoningContent={reasoningContent}
        ocrText={ocrText}
        interpretationModel={interpretationModel}
        interpretationUpdatedAt={interpretationUpdatedAt}
        hasUnsavedChanges={interpretationDirty}
        saving={savingRecord}
        onSave={handleSaveInterpretationFromModal}
        onClose={() => setInterpretVerifyVisible(false)}
        zIndex={1220}
      />
    </>
  )
}
