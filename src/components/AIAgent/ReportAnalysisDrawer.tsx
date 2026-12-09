// 体检报告 AI 识别与解读抽屉（支持客户档案抽屉与 AI 工作台双入口共用，支持单份解读与多份联合解读）
//
// 流程：
// 1. 选择“单份解读”或“多份联合解读”（可随时点击“查看报告原件”核对图片/PDF）
// 2. 按附件顺序调用 DeepSeek OCR 接口并持久化到本地 SQLite，已识别附件在单份/多份间完全复用，失败支持仅重试失败附件
// 3. 可点击“放大核对与修正”打开左原件右可视化表格分屏弹窗，逐份校对并保存至本地 SQLite
// 4. 医生填写补充要求后主动触发解读（默认启用深度思考，末尾不附带提示语；同一报告组合重新生成覆盖保存）
// 5. 在多行文本域或“对照原件审改”弹窗中核对修改，保存至本地 SQLite，并一键复制微信友好纯文本发群
import React, { useState, useEffect, useRef, useMemo, useCallback, Suspense, lazy } from 'react'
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
  Checkbox,
  Segmented,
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
  DeleteOutlined,
  HistoryOutlined,
  FileTextOutlined,
  TableOutlined,
  MessageOutlined,
} from '@ant-design/icons'
import { patientService } from '@/services/patientService'
import { aiService, DEFAULT_MODEL } from '@/services/ai/aiService'
import {
  buildMultiReportInterpretationMessages,
  buildMultiReportOcrSections,
  buildMultiReportTitle,
  buildReportInterpretationMessages,
  buildReportSetKey,
  sortReportsChronologically,
  type MultiReportInterpretationItem,
} from '@/services/ai/reportInterpretation'
import {
  buildMultiReportComparisonMessages,
  parseMultiReportComparisonJson,
} from '@/services/ai/reportComparison'
import { MultiReportComparisonView } from './MultiReportComparisonView'
import { MedicalReportPreviewModal } from '@/components/MedicalReportPreviewModal'

const OcrVerifyModal = lazy(() =>
  import('./OcrVerifyModal').then((m) => ({ default: m.OcrVerifyModal }))
)
const InterpretationVerifyModal = lazy(() =>
  import('./InterpretationVerifyModal').then((m) => ({ default: m.InterpretationVerifyModal }))
)
import { API_BASE_URL } from '@/utils/constants'
import { normalizeReportFileUrls, resolveRemoteFileUrl } from '@/utils/helpers'
import type {
  CustomerRecord,
  MedicalReport,
  MultiReportSnapshotItem,
  Patient,
  ReportAiDetail,
  ReportAiRecord,
  ReportMultiInterpretation,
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
  /** 预设多份联合解读的报告编号列表（从客户档案多选后点击“多份联合 AI 解读”传入） */
  initialReportIds?: Array<string | number> | null
  /** 默认进入模式；传入 >= 2 份 initialReportIds 时自动切为 multi */
  initialMode?: 'single' | 'multi'
  /** 打开 AI 系统设置（用于未配置 API Key 时快速跳转） */
  onOpenSettings?: () => void
}

const QUICK_REQUIREMENTS = [
  '重点解读异常指标与潜在风险',
  '补充日常饮食、作息与运动建议',
  '明确需要复查的项目、时间与就诊科室',
  '语气更通俗亲切，少用专业缩写',
]

const MULTI_QUICK_REQUIREMENTS = [
  '重点对比历年异常指标变化趋势（升高/好转/新发）',
  '合并多份专项检查综合分析，避免重复罗列',
  '梳理需持续随访与近期复查的优先事项',
  '语气更通俗亲切，少用专业缩写',
]

/** 多份勾选软提醒阈值（不设硬上限，超过时温和提醒解读会偏慢） */
const MULTI_SLOW_REPORT_COUNT_THRESHOLD = 4
const MULTI_SLOW_CHAR_COUNT_THRESHOLD = 25000

function getReportKey(report: MedicalReport): string {
  return String(report.reportId ?? report.id ?? '')
}

function resolveAttachmentUrls(report: MedicalReport | null): string[] {
  if (!report) return []
  return normalizeReportFileUrls(report.fileUrls).map((url) =>
    resolveRemoteFileUrl(url, API_BASE_URL)
  )
}

function parseReportIdsJson(raw?: string | null): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed.map((id) => String(id).trim()).filter(Boolean)
    }
  } catch {
    // ignore malformed json
  }
  return []
}

export const ReportAnalysisDrawer: React.FC<ReportAnalysisDrawerProps> = ({
  visible,
  onClose,
  patient,
  customer,
  reports: passedReports,
  initialReportId,
  initialReportIds,
  initialMode,
  onOpenSettings,
}) => {
  const rawPatientId = customer?.id ?? customer?.customerId ?? patient?.id ?? ''
  const patientIdStr =
    rawPatientId !== '' && rawPatientId !== null && rawPatientId !== undefined
      ? String(rawPatientId)
      : ''
  const customerName = customer?.customerName || patient?.name || '客户'

  const [mode, setMode] = useState<'single' | 'multi'>('single')
  const [reports, setReports] = useState<MedicalReport[]>([])
  const [loadingReports, setLoadingReports] = useState(false)
  const [summaryMap, setSummaryMap] = useState<Record<string, ReportAiRecord>>({})
  const [selectedReportId, setSelectedReportId] = useState<string>('')

  // 单份模式：当前选中报告的本地详情与编辑态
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

  // 多份联合模式：已勾选报告集合、各报告详情缓存、历史联合记录与编辑态
  const [multiSelectedIds, setMultiSelectedIds] = useState<string[]>([])
  const [multiDetailsMap, setMultiDetailsMap] = useState<Record<string, ReportAiDetail>>({})
  const multiDetailsMapRef = useRef<Record<string, ReportAiDetail>>({})
  const [loadingMultiDetails, setLoadingMultiDetails] = useState(false)
  const [multiHistoryList, setMultiHistoryList] = useState<ReportMultiInterpretation[]>([])
  const [multiCustomPrompt, setMultiCustomPrompt] = useState('')
  const [multiInterpretationText, setMultiInterpretationText] = useState('')
  const [multiInterpretationDirty, setMultiInterpretationDirty] = useState(false)
  const [multiReasoningContent, setMultiReasoningContent] = useState('')
  const [multiInterpretationModel, setMultiInterpretationModel] = useState<string>('')
  const [multiInterpretationUpdatedAt, setMultiInterpretationUpdatedAt] = useState<string | null>(
    null
  )
  // 多份联合模式独立 Tab：微信客户解读 vs 医生指标对比（独立触发、独立缓存）
  const [multiRightTab, setMultiRightTab] = useState<'interpretation' | 'comparison'>(
    'interpretation'
  )
  const [multiComparisonJson, setMultiComparisonJson] = useState('')
  const [multiComparisonReasoning, setMultiComparisonReasoning] = useState('')
  const [multiComparisonModel, setMultiComparisonModel] = useState('')
  const [multiComparisonUpdatedAt, setMultiComparisonUpdatedAt] = useState<string | null>(null)

  // 运行状态
  const [isApiKeyConfigured, setIsApiKeyConfigured] = useState<boolean>(true)
  const [isRecognizing, setIsRecognizing] = useState(false)
  const [recognizingIndex, setRecognizingIndex] = useState<number | null>(null)
  const [recognizingReportId, setRecognizingReportId] = useState<string | null>(null)
  const [ocrProgress, setOcrProgress] = useState<{
    current: number
    total: number
    label?: string
  } | null>(null)
  const stopOcrRef = useRef(false)

  const [isGenerating, setIsGenerating] = useState(false)
  const activeStreamRequestRef = useRef<string | null>(null)
  const stopStreamCleanupRef = useRef<(() => void) | null>(null)
  const [isGeneratingComparison, setIsGeneratingComparison] = useState(false)
  const activeComparisonRequestRef = useRef<string | null>(null)
  const stopComparisonCleanupRef = useRef<(() => void) | null>(null)
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isAnyGenerating = isGenerating || isGeneratingComparison

  // 查看原件弹窗 & 宽屏对照校对弹窗（支持单份与多份下按目标报告独立打开）
  const [previewVisible, setPreviewVisible] = useState(false)
  const [previewTargetReportId, setPreviewTargetReportId] = useState<string | null>(null)
  const [verifyVisible, setVerifyVisible] = useState(false)
  const [verifyTargetReportId, setVerifyTargetReportId] = useState<string | null>(null)
  const [verifyInitialIndex, setVerifyInitialIndex] = useState(0)
  const [interpretVerifyVisible, setInterpretVerifyVisible] = useState(false)

  useEffect(() => {
    multiDetailsMapRef.current = multiDetailsMap
  }, [multiDetailsMap])

  const selectedReport = useMemo(
    () => reports.find((item) => getReportKey(item) === selectedReportId) || null,
    [reports, selectedReportId]
  )

  const selectedAttachmentUrls = useMemo(
    () => resolveAttachmentUrls(selectedReport),
    [selectedReport]
  )

  // 多份模式下按时间线排序后的已选报告列表
  const multiSelectedReports = useMemo(() => {
    const idSet = new Set(multiSelectedIds)
    const matched = reports.filter((item) => idSet.has(getReportKey(item)))
    return sortReportsChronologically(matched)
  }, [reports, multiSelectedIds])

  const multiOrderedIds = useMemo(
    () => multiSelectedReports.map((item) => getReportKey(item)).filter(Boolean),
    [multiSelectedReports]
  )

  const currentMultiSetKey = useMemo(
    () => (multiOrderedIds.length >= 2 ? buildReportSetKey(multiOrderedIds) : ''),
    [multiOrderedIds]
  )

  // 汇总每份已选报告的 OCR 状态与正文
  const multiReportEntries = useMemo(() => {
    return multiSelectedReports.map((report) => {
      const repId = getReportKey(report)
      const detail = multiDetailsMap[repId]
      const summary = summaryMap[repId]
      const atts = detail?.attachments || []
      const urls = resolveAttachmentUrls(report)
      const text = (detail?.record?.ocr_combined_text ?? summary?.ocr_combined_text ?? '').trim()
      const totalAtts = atts.length > 0 ? atts.length : urls.length
      const completedAtts = atts.filter((a) => a.status === 'completed').length
      const failedAtts = atts.filter((a) => a.status === 'failed').length
      const pendingAtts = atts.filter((a) => a.status === 'pending').length
      const ocrStatus = detail?.record?.ocr_status ?? summary?.ocr_status ?? 'pending'
      return {
        report,
        reportId: repId,
        attachments: atts,
        totalAtts,
        completedAtts,
        failedAtts,
        pendingAtts,
        ocrStatus,
        ocrText: text,
      }
    })
  }, [multiSelectedReports, multiDetailsMap, summaryMap])

  const multiOcrStats = useMemo(() => {
    let totalAtts = 0
    let completedAtts = 0
    let failedAtts = 0
    let pendingAtts = 0
    let readyReportCount = 0
    let missingTextCount = 0
    let totalChars = 0

    for (const entry of multiReportEntries) {
      totalAtts += entry.totalAtts
      completedAtts += entry.completedAtts
      failedAtts += entry.failedAtts
      pendingAtts += entry.pendingAtts
      if (entry.ocrText) {
        readyReportCount++
        totalChars += entry.ocrText.length
      } else {
        missingTextCount++
      }
    }

    return {
      totalAtts,
      completedAtts,
      failedAtts,
      pendingAtts,
      readyReportCount,
      missingTextCount,
      totalChars,
    }
  }, [multiReportEntries])

  const multiCombinedOcrPreview = useMemo(() => {
    const items: MultiReportInterpretationItem[] = multiReportEntries.map((e) => ({
      report: e.report,
      ocrText: e.ocrText,
    }))
    return buildMultiReportOcrSections(items)
  }, [multiReportEntries])

  const showSlowMultiHint =
    mode === 'multi' &&
    (multiSelectedReports.length >= MULTI_SLOW_REPORT_COUNT_THRESHOLD ||
      multiOcrStats.totalChars >= MULTI_SLOW_CHAR_COUNT_THRESHOLD)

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

  const refreshMultiHistory = useCallback(async (): Promise<ReportMultiInterpretation[]> => {
    if (!patientIdStr || typeof aiService.listMultiReportInterpretations !== 'function') {
      return []
    }
    try {
      const list = await aiService.listMultiReportInterpretations(patientIdStr)
      setMultiHistoryList(list || [])
      return list || []
    } catch (err) {
      console.warn('Load multi-report interpretations failed:', err)
      return []
    }
  }, [patientIdStr])

  const applyMultiRecordState = useCallback((rec?: ReportMultiInterpretation | null) => {
    setMultiCustomPrompt(rec?.custom_prompt || '')
    setMultiInterpretationText(rec?.interpretation_text || '')
    setMultiInterpretationDirty(false)
    setMultiReasoningContent(rec?.reasoning_content || '')
    setMultiInterpretationModel(rec?.interpretation_model || '')
    setMultiInterpretationUpdatedAt(rec?.interpretation_updated_at || null)
    setMultiComparisonJson(rec?.comparison_json || '')
    setMultiComparisonReasoning(rec?.comparison_reasoning || '')
    setMultiComparisonModel(rec?.comparison_model || '')
    setMultiComparisonUpdatedAt(rec?.comparison_updated_at || null)
  }, [])

  const applyMatchedMultiRecord = useCallback(
    (ids: string[], historyList: ReportMultiInterpretation[]) => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current)
        autoSaveTimerRef.current = null
      }
      if (ids.length < 2) {
        applyMultiRecordState(null)
        return
      }
      const setKey = buildReportSetKey(ids)
      applyMultiRecordState(historyList.find((item) => item.report_set_key === setKey) || null)
    },
    [applyMultiRecordState]
  )

  const ensureMultiReportDetails = useCallback(
    async (targetReports: MedicalReport[], force = false) => {
      if (!patientIdStr || targetReports.length === 0) return
      const pendingTargets = targetReports.filter((rep) => {
        const repId = getReportKey(rep)
        return Boolean(repId) && (force || !multiDetailsMapRef.current[repId])
      })
      if (pendingTargets.length === 0) return

      setLoadingMultiDetails(true)
      try {
        const updates: Record<string, ReportAiDetail> = {}
        for (const rep of pendingTargets) {
          const repId = getReportKey(rep)
          if (!repId) continue
          const urls = resolveAttachmentUrls(rep)
          const detail = await aiService.reconcileReportAttachments(repId, patientIdStr, urls)
          updates[repId] = detail
        }
        setMultiDetailsMap((prev) => {
          const next = { ...prev, ...updates }
          multiDetailsMapRef.current = next
          return next
        })
      } catch (err: unknown) {
        console.warn('Load multi report details failed:', err)
        message.error(
          `加载多份报告本地识别状态失败: ${err instanceof Error ? err.message : String(err)}`
        )
      } finally {
        setLoadingMultiDetails(false)
      }
    },
    [patientIdStr]
  )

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
        // 同步写入多份缓存，切换模式时立即可复用
        setMultiDetailsMap((prev) => {
          const next = { ...prev, [reportIdStr]: detail }
          multiDetailsMapRef.current = next
          return next
        })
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
        if (forceRemoteRefresh) {
          setMultiDetailsMap({})
          multiDetailsMapRef.current = {}
        }

        const [, historyList] = await Promise.all([refreshSummaries(), refreshMultiHistory()])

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

        // 判断是否由外部以多份联合解读模式打开
        const validInitialMultiIds = Array.from(
          new Set(
            (initialReportIds || [])
              .map((id) => String(id).trim())
              .filter((id) => id && list.some((r) => getReportKey(r) === id))
          )
        )

        if (!forceRemoteRefresh && (initialMode === 'multi' || validInitialMultiIds.length >= 2)) {
          const nextMultiIds =
            validInitialMultiIds.length > 0
              ? validInitialMultiIds
              : nextId && resolveAttachmentUrls(target).length > 0
                ? [nextId]
                : []
          setMode('multi')
          setMultiSelectedIds(nextMultiIds)
          const selectedReps = list.filter((r) => nextMultiIds.includes(getReportKey(r)))
          await ensureMultiReportDetails(selectedReps, false)
          applyMatchedMultiRecord(nextMultiIds, historyList)
        } else if (!forceRemoteRefresh) {
          setMode('single')
          setMultiSelectedIds([])
          applyMatchedMultiRecord([], historyList)
        } else if (mode === 'multi' && multiSelectedIds.length > 0) {
          const validCurrent = multiSelectedIds.filter((id) =>
            list.some((r) => getReportKey(r) === id)
          )
          setMultiSelectedIds(validCurrent)
          const selectedReps = list.filter((r) => validCurrent.includes(getReportKey(r)))
          await ensureMultiReportDetails(selectedReps, true)
          applyMatchedMultiRecord(validCurrent, historyList)
        }
      } catch (err: unknown) {
        console.error('Failed to load reports in ReportAnalysisDrawer:', err)
        message.error(
          `加载体检报告列表失败: ${err instanceof Error ? err.message : String(err)}`
        )
      } finally {
        setLoadingReports(false)
      }
    },
    [
      patientIdStr,
      rawPatientId,
      passedReports,
      initialReportId,
      initialReportIds,
      initialMode,
      selectedReportId,
      mode,
      multiSelectedIds,
      refreshSummaries,
      refreshMultiHistory,
      loadReportDetail,
      ensureMultiReportDetails,
      applyMatchedMultiRecord,
    ]
  )

  const initialReportIdsKey = (initialReportIds || []).map((id) => String(id)).join(',')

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
      if (activeComparisonRequestRef.current) {
        aiService.abortStreamChat(activeComparisonRequestRef.current).catch(() => {})
        activeComparisonRequestRef.current = null
      }
      if (stopComparisonCleanupRef.current) {
        stopComparisonCleanupRef.current()
        stopComparisonCleanupRef.current = null
      }
      setIsGenerating(false)
      setIsGeneratingComparison(false)
      setIsRecognizing(false)
      setRecognizingIndex(null)
      setRecognizingReportId(null)
      setOcrProgress(null)
      setPreviewVisible(false)
      setPreviewTargetReportId(null)
      setVerifyVisible(false)
      setVerifyTargetReportId(null)
      setInterpretVerifyVisible(false)
    }
    // 仅在抽屉打开、客户变化或初始目标变化时初始化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, patientIdStr, initialReportId, initialReportIdsKey, initialMode])

  const handleModeChange = async (nextMode: 'single' | 'multi') => {
    if (isRecognizing || isAnyGenerating) {
      message.warning('当前正在识别或生成分析，请完成后再切换模式')
      return
    }
    if (nextMode === mode) return
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current)
      autoSaveTimerRef.current = null
    }
    setMode(nextMode)

    if (nextMode === 'multi') {
      let nextIds = multiSelectedIds.filter((id) => reports.some((r) => getReportKey(r) === id))
      if (nextIds.length === 0 && selectedReport && resolveAttachmentUrls(selectedReport).length > 0) {
        nextIds = [getReportKey(selectedReport)]
      }
      setMultiSelectedIds(nextIds)
      const targetReps = reports.filter((r) => nextIds.includes(getReportKey(r)))
      await ensureMultiReportDetails(targetReps, false)
      applyMatchedMultiRecord(nextIds, multiHistoryList)
    } else if (selectedReport) {
      await loadReportDetail(selectedReport)
    }
  }

  const handleSelectReport = async (report: MedicalReport) => {
    if (isRecognizing || isAnyGenerating) {
      message.warning('当前正在识别或生成分析，请完成后再切换报告')
      return
    }
    const nextId = getReportKey(report)
    if (nextId === selectedReportId) return
    setSelectedReportId(nextId)
    await loadReportDetail(report)
  }

  const handleToggleMultiReport = async (report: MedicalReport) => {
    if (isRecognizing || isAnyGenerating) {
      message.warning('当前正在识别或生成分析，请完成后再调整勾选')
      return
    }
    const repId = getReportKey(report)
    if (!repId) return
    const urls = resolveAttachmentUrls(report)
    const exists = multiSelectedIds.includes(repId)

    if (!exists && urls.length === 0) {
      message.warning('该报告暂无可识别的图片或 PDF 附件，无法勾选')
      return
    }

    const nextIds = exists
      ? multiSelectedIds.filter((id) => id !== repId)
      : [...multiSelectedIds, repId]
    setMultiSelectedIds(nextIds)

    if (!exists) {
      await ensureMultiReportDetails([report], false)
    }
    applyMatchedMultiRecord(nextIds, multiHistoryList)
  }

  const handleSelectAllMultiReports = async () => {
    if (isRecognizing || isAnyGenerating) return
    const eligible = reports.filter((r) => resolveAttachmentUrls(r).length > 0)
    const nextIds = eligible.map((r) => getReportKey(r)).filter(Boolean)
    setMultiSelectedIds(nextIds)
    await ensureMultiReportDetails(eligible, false)
    applyMatchedMultiRecord(nextIds, multiHistoryList)
  }

  const handleClearMultiSelection = () => {
    if (isRecognizing || isAnyGenerating) return
    setMultiSelectedIds([])
    applyMatchedMultiRecord([], multiHistoryList)
  }

  const handleSelectMultiHistory = async (record: ReportMultiInterpretation) => {
    if (isRecognizing || isAnyGenerating) {
      message.warning('当前正在识别或生成分析，请完成后再切换历史记录')
      return
    }
    const parsedIds = parseReportIdsJson(record.report_ids_json)
    const availableIds = parsedIds.filter((id) => reports.some((r) => getReportKey(r) === id))
    if (availableIds.length < parsedIds.length) {
      message.warning('该历史组合中有部分报告已不在当前列表中，仅为您加载仍存在的报告')
    }
    setMultiSelectedIds(availableIds)
    const targetReps = reports.filter((r) => availableIds.includes(getReportKey(r)))
    await ensureMultiReportDetails(targetReps, false)
    applyMultiRecordState(record)
  }

  const handleDeleteMultiHistory = async (record: ReportMultiInterpretation) => {
    if (isRecognizing || isAnyGenerating) return
    try {
      await aiService.deleteMultiReportInterpretation(record.id)
      const nextList = await refreshMultiHistory()
      if (record.report_set_key === currentMultiSetKey) {
        applyMatchedMultiRecord(multiOrderedIds, nextList)
      }
      message.success('已删除该条联合解读记录')
    } catch (err: unknown) {
      message.error(`删除记录失败: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // 统计当前单份报告附件识别情况
  const ocrStats = useMemo(() => {
    const total = attachments.length
    const completed = attachments.filter((a) => a.status === 'completed').length
    const failed = attachments.filter((a) => a.status === 'failed').length
    const pending = attachments.filter((a) => a.status === 'pending').length
    return { total, completed, failed, pending }
  }, [attachments])

  const executeOcrQueue = async (
    queue: Array<{ report: MedicalReport; reportId: string; attachment: ReportOcrAttachment }>,
    isMulti: boolean
  ) => {
    stopOcrRef.current = false
    setIsRecognizing(true)
    setOcrProgress({ current: 0, total: queue.length })

    const savedMetaIds = new Set<string>()
    let successCount = 0
    let failCount = 0

    try {
      for (let i = 0; i < queue.length; i++) {
        if (stopOcrRef.current) break

        const { report, reportId, attachment } = queue[i]
        const repName = report.reportName || report.alias || '体检报告'
        setRecognizingReportId(reportId)
        setRecognizingIndex(attachment.attachment_index)
        setOcrProgress({
          current: i + 1,
          total: queue.length,
          label: isMulti ? `${repName} · 附件 ${attachment.attachment_index + 1}` : undefined,
        })

        if (!savedMetaIds.has(reportId)) {
          savedMetaIds.add(reportId)
          await aiService
            .saveReportAiRecord({
              report_id: reportId,
              patient_id: patientIdStr,
              report_name: repName,
              report_time: report.reportTime || report.uploadTime || null,
              medical_org: report.medicalOrg || null,
            })
            .catch(() => {})
        }

        try {
          const updated = await aiService.recognizeReportAttachment({
            reportId,
            patientId: patientIdStr,
            attachmentIndex: attachment.attachment_index,
            fileUrl: attachment.file_url,
            purpose: 'rich_layout_recognition',
          })

          if (updated.status === 'completed') successCount++
          else failCount++

          const latest = await aiService.getReportAiDetail(reportId)
          setMultiDetailsMap((prev) => {
            const next = { ...prev, [reportId]: latest }
            multiDetailsMapRef.current = next
            return next
          })
          if (reportId === selectedReportId) {
            setAttachments(latest.attachments || [])
            setOcrText(latest.record?.ocr_combined_text || '')
          }
          await refreshSummaries()
        } catch (err: unknown) {
          failCount++
          const reason = err instanceof Error ? err.message : String(err)
          message.error(
            isMulti
              ? `${repName} 附件 ${attachment.attachment_index + 1} 识别异常: ${reason}`
              : `第 ${attachment.attachment_index + 1} 个附件识别异常: ${reason}`
          )
          if (reason.includes('未配置')) break
        }
      }

      if (stopOcrRef.current) {
        message.info(`已停止识别，本次已完成 ${successCount} 个附件并已存入本地数据库`)
      } else if (failCount === 0) {
        message.success(
          isMulti
            ? `所选报告共 ${successCount} 个待识别附件已全部完成`
            : `全部 ${successCount} 个附件识别完成，已缓存到本地数据库`
        )
      } else {
        message.warning(
          `识别完成：成功 ${successCount} 个，失败 ${failCount} 个，可点击“仅重试失败附件”继续`
        )
      }
    } finally {
      setIsRecognizing(false)
      setRecognizingIndex(null)
      setRecognizingReportId(null)
      setOcrProgress(null)
    }
  }

  const runOcrSequence = async (ocrMode: 'pending_or_failed' | 'failed_only' | 'all') => {
    if (!selectedReport || !patientIdStr) return
    const keyReady = await aiService.getApiKeyStatus()
    setIsApiKeyConfigured(keyReady)
    if (!keyReady) {
      message.warning('请先在“系统设置”中配置有效的 DeepSeek API Key')
      return
    }
    const reportIdStr = getReportKey(selectedReport)
    if (!reportIdStr) return

    const targets = attachments
      .filter((a) =>
        ocrMode === 'all'
          ? true
          : ocrMode === 'failed_only'
            ? a.status === 'failed'
            : a.status === 'pending' || a.status === 'failed'
      )
      .sort((a, b) => a.attachment_index - b.attachment_index)

    if (targets.length === 0) {
      message.info('当前没有需要识别的附件')
      return
    }
    await executeOcrQueue(
      targets.map((att) => ({ report: selectedReport, reportId: reportIdStr, attachment: att })),
      false
    )
  }

  const runMultiOcrSequence = async (ocrMode: 'pending_or_failed' | 'failed_only') => {
    if (!patientIdStr || multiSelectedReports.length === 0) return
    const keyReady = await aiService.getApiKeyStatus()
    setIsApiKeyConfigured(keyReady)
    if (!keyReady) {
      message.warning('请先在“系统设置”中配置有效的 DeepSeek API Key')
      return
    }
    await ensureMultiReportDetails(multiSelectedReports, false)

    const queue: Array<{ report: MedicalReport; reportId: string; attachment: ReportOcrAttachment }> = []
    for (const rep of multiSelectedReports) {
      const repId = getReportKey(rep)
      if (!repId) continue
      const atts = (multiDetailsMapRef.current[repId]?.attachments || [])
        .slice()
        .sort((a, b) => a.attachment_index - b.attachment_index)
      for (const att of atts) {
        if (
          (ocrMode === 'failed_only' && att.status === 'failed') ||
          (ocrMode === 'pending_or_failed' && (att.status === 'pending' || att.status === 'failed'))
        ) {
          queue.push({ report: rep, reportId: repId, attachment: att })
        }
      }
    }

    if (queue.length === 0) {
      message.info('所选报告的附件均已完成识别，可直接生成联合解读')
      return
    }
    await executeOcrQueue(queue, true)
  }

  const handleStopOcr = () => {
    stopOcrRef.current = true
    message.info('正在等待当前附件完成后停止...')
  }

  const openPreviewForReport = (report: MedicalReport | null) => {
    if (!report) return
    setPreviewTargetReportId(getReportKey(report))
    setPreviewVisible(true)
  }

  const openVerifyModal = async (index = 0, targetReport?: MedicalReport | null) => {
    const target = targetReport || selectedReport
    if (!target) return
    const targetId = getReportKey(target)
    if (targetId && !multiDetailsMapRef.current[targetId]) {
      await ensureMultiReportDetails([target], false)
    }
    setVerifyTargetReportId(targetId)
    setVerifyInitialIndex(index)
    setVerifyVisible(true)
  }

  const previewModalReport = useMemo(() => {
    if (previewTargetReportId) {
      return reports.find((r) => getReportKey(r) === previewTargetReportId) || selectedReport
    }
    return selectedReport
  }, [previewTargetReportId, reports, selectedReport])

  const verifyModalReport = useMemo(() => {
    if (verifyTargetReportId) {
      return reports.find((r) => getReportKey(r) === verifyTargetReportId) || selectedReport
    }
    return selectedReport
  }, [verifyTargetReportId, reports, selectedReport])

  const verifyModalAttachments = useMemo(() => {
    const targetId = verifyModalReport ? getReportKey(verifyModalReport) : ''
    if (targetId && multiDetailsMap[targetId]) {
      return multiDetailsMap[targetId].attachments || []
    }
    return targetId === selectedReportId ? attachments : []
  }, [verifyModalReport, multiDetailsMap, selectedReportId, attachments])

  const verifyModalOcrText = useMemo(() => {
    const targetId = verifyModalReport ? getReportKey(verifyModalReport) : ''
    if (targetId && multiDetailsMap[targetId]) {
      return multiDetailsMap[targetId].record?.ocr_combined_text || ''
    }
    return targetId === selectedReportId ? ocrText : summaryMap[targetId]?.ocr_combined_text || ''
  }, [verifyModalReport, multiDetailsMap, selectedReportId, ocrText, summaryMap])

  const handleSaveOcrAttachment = async (
    attachment: ReportOcrAttachment,
    updatedText: string
  ) => {
    const targetRep = verifyModalReport
    if (!targetRep || !patientIdStr) return
    const reportIdStr = getReportKey(targetRep)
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
        report_name: targetRep.reportName || targetRep.alias || '体检报告',
        report_time: targetRep.reportTime || targetRep.uploadTime || null,
        medical_org: targetRep.medicalOrg || null,
      })

      const latest = await aiService.getReportAiDetail(reportIdStr)
      setMultiDetailsMap((prev) => {
        const next = { ...prev, [reportIdStr]: latest }
        multiDetailsMapRef.current = next
        return next
      })
      if (reportIdStr === selectedReportId) {
        setAttachments(latest.attachments || [])
        setOcrText(latest.record?.ocr_combined_text || '')
      }
      await refreshSummaries()
      message.success(`附件 ${attachment.attachment_index + 1} 识别结果已保存`)
    } catch (err: unknown) {
      message.error(
        `保存附件校对结果失败: ${err instanceof Error ? err.message : String(err)}`
      )
      throw err
    } finally {
      setSavingRecord(false)
    }
  }

  const handleSaveOcrCombinedText = async (updatedText: string) => {
    const targetRep = verifyModalReport
    if (!targetRep || !patientIdStr) return
    const reportIdStr = getReportKey(targetRep)
    setSavingRecord(true)
    try {
      const saved = await aiService.saveReportAiRecord({
        report_id: reportIdStr,
        patient_id: patientIdStr,
        report_name: targetRep.reportName || targetRep.alias || '体检报告',
        report_time: targetRep.reportTime || targetRep.uploadTime || null,
        medical_org: targetRep.medicalOrg || null,
        ocr_combined_text: updatedText,
        ocr_updated_at: new Date().toISOString(),
      })
      setMultiDetailsMap((prev) => {
        const existing = prev[reportIdStr]
        const next = {
          ...prev,
          [reportIdStr]: {
            record: saved,
            attachments: existing?.attachments || [],
          },
        }
        multiDetailsMapRef.current = next
        return next
      })
      if (reportIdStr === selectedReportId) {
        setOcrText(updatedText)
      }
      await refreshSummaries()
      message.success('识别文本已保存')
    } catch (err: unknown) {
      message.error(`保存识别文本失败: ${err instanceof Error ? err.message : String(err)}`)
      throw err
    } finally {
      setSavingRecord(false)
    }
  }

  // 单份模式保存解读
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

  // 多份联合模式保存解读（同一报告组合覆盖保存）
  const persistMultiInterpretation = useCallback(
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
      if (!patientIdStr || multiSelectedReports.length < 2) return false
      const orderedIds = multiSelectedReports.map((r) => getReportKey(r)).filter(Boolean)
      if (orderedIds.length < 2) return false

      setSavingRecord(true)
      try {
        const now = opts?.updatedAt || new Date().toISOString()
        const snapshots: MultiReportSnapshotItem[] = multiSelectedReports.map((r) => ({
          report_id: getReportKey(r),
          report_name: r.reportName || r.alias || '体检报告',
          report_time: r.reportTime || r.uploadTime || null,
          medical_org: r.medicalOrg || null,
        }))
        const saved = await aiService.saveMultiReportInterpretation({
          patient_id: patientIdStr,
          report_ids: orderedIds,
          reports_snapshot_json: JSON.stringify(snapshots),
          title: buildMultiReportTitle(multiSelectedReports),
          custom_prompt: opts?.prompt !== undefined ? opts.prompt : multiCustomPrompt,
          interpretation_text: textToSave,
          reasoning_content:
            opts?.reasoning !== undefined ? opts.reasoning : multiReasoningContent,
          interpretation_model: opts?.model || multiInterpretationModel || DEFAULT_MODEL,
          interpretation_updated_at: now,
        })
        setMultiInterpretationDirty(false)
        setMultiInterpretationUpdatedAt(saved.interpretation_updated_at || now)
        await refreshMultiHistory()
        if (!opts?.silent) {
          message.success('多份联合解读已覆盖保存至本地数据库')
        }
        return true
      } catch (err: unknown) {
        message.error(`保存联合解读失败: ${err instanceof Error ? err.message : String(err)}`)
        return false
      } finally {
        setSavingRecord(false)
      }
    },
    [
      patientIdStr,
      multiSelectedReports,
      multiCustomPrompt,
      multiReasoningContent,
      multiInterpretationModel,
      refreshMultiHistory,
    ]
  )

  // 多份联合模式独立保存医生指标对比缓存（不影响微信客户版解读）
  const persistMultiComparison = useCallback(
    async (
      comparisonJsonToSave: string,
      opts?: {
        reasoning?: string
        model?: string
        updatedAt?: string
        silent?: boolean
      }
    ): Promise<boolean> => {
      if (!patientIdStr || multiSelectedReports.length < 2) return false
      const orderedIds = multiSelectedReports.map((r) => getReportKey(r)).filter(Boolean)
      if (orderedIds.length < 2) return false

      try {
        const now = opts?.updatedAt || new Date().toISOString()
        const snapshots: MultiReportSnapshotItem[] = multiSelectedReports.map((r) => ({
          report_id: getReportKey(r),
          report_name: r.reportName || r.alias || '体检报告',
          report_time: r.reportTime || r.uploadTime || null,
          medical_org: r.medicalOrg || null,
        }))
        const saved = await aiService.saveMultiReportInterpretation({
          patient_id: patientIdStr,
          report_ids: orderedIds,
          reports_snapshot_json: JSON.stringify(snapshots),
          title: buildMultiReportTitle(multiSelectedReports),
          comparison_json: comparisonJsonToSave,
          comparison_reasoning:
            opts?.reasoning !== undefined ? opts.reasoning : multiComparisonReasoning,
          comparison_model: opts?.model || multiComparisonModel || DEFAULT_MODEL,
          comparison_updated_at: now,
        })
        setMultiComparisonUpdatedAt(saved.comparison_updated_at || now)
        await refreshMultiHistory()
        if (!opts?.silent) {
          message.success('医生指标对比表已缓存至本地数据库')
        }
        return true
      } catch (err: unknown) {
        message.error(`保存指标对比缓存失败: ${err instanceof Error ? err.message : String(err)}`)
        return false
      }
    },
    [
      patientIdStr,
      multiSelectedReports,
      multiComparisonReasoning,
      multiComparisonModel,
      refreshMultiHistory,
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
      if (mode === 'multi') {
        const ok = await persistMultiInterpretation(nextText, opts)
        if (ok) {
          setMultiInterpretationText(nextText)
        }
        return ok
      }
      const ok = await persistInterpretation(nextText, opts)
      if (ok) {
        setInterpretationText(nextText)
      }
      return ok
    },
    [mode, persistInterpretation, persistMultiInterpretation]
  )

  // 文本域手动修改后的自动防抖保存
  const handleInterpretationChange = (val: string) => {
    if (mode === 'multi') {
      setMultiInterpretationText(val)
      setMultiInterpretationDirty(true)
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current)
      }
      if (multiSelectedReports.length >= 2) {
        autoSaveTimerRef.current = setTimeout(() => {
          persistMultiInterpretation(val, { silent: true })
        }, 900)
      }
      return
    }

    setInterpretationText(val)
    setInterpretationDirty(true)
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current)
    }
    autoSaveTimerRef.current = setTimeout(() => {
      persistInterpretation(val, { silent: true })
    }, 900)
  }

  const executeInterpretationStream = async (opts: {
    requestId: string
    sessionId: string
    messages: Array<{ role: string; content: string }>
    promptText: string
    setContent: (val: string) => void
    setReasoning: (val: string) => void
    setModel: (val: string) => void
    clearDirty: () => void
    persistFn: (
      text: string,
      extra: { reasoning: string; model: string; prompt: string; silent: boolean }
    ) => Promise<any>
    doneToast: string
    errPrefix: string
  }) => {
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

    const config = await aiService.getAIConfig()
    const currentModel = config.model || DEFAULT_MODEL

    activeStreamRequestRef.current = opts.requestId
    setIsGenerating(true)
    opts.setContent('')
    opts.setReasoning('')
    opts.setModel(currentModel)
    opts.clearDirty()

    let contentAcc = ''
    let reasoningAcc = ''
    let rafId: number | null = null

    const flushFrame = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId)
        rafId = null
      }
      opts.setReasoning(reasoningAcc)
      opts.setContent(contentAcc)
    }

    const scheduleFrame = () => {
      if (rafId !== null) return
      rafId = requestAnimationFrame(() => {
        rafId = null
        if (activeStreamRequestRef.current === opts.requestId) {
          opts.setReasoning(reasoningAcc)
          opts.setContent(contentAcc)
        }
      })
    }

    try {
      const cleanup = await aiService.startStreamChat(
        {
          requestId: opts.requestId,
          sessionId: opts.sessionId,
          messages: opts.messages,
          temperature: 0.3,
          thinking: { type: 'enabled' },
        },
        (chunk) => {
          if (activeStreamRequestRef.current !== opts.requestId) return

          let dirty = false
          if (chunk.delta_reasoning) {
            reasoningAcc += chunk.delta_reasoning
            dirty = true
          }
          if (chunk.delta_content) {
            contentAcc += chunk.delta_content
            dirty = true
          }
          if (dirty && !chunk.done && !chunk.error) {
            scheduleFrame()
          }

          if (chunk.error) {
            flushFrame()
            setIsGenerating(false)
            activeStreamRequestRef.current = null
            stopStreamCleanupRef.current = null
            if (contentAcc.trim()) {
              opts.persistFn(contentAcc, {
                reasoning: reasoningAcc,
                model: currentModel,
                prompt: opts.promptText,
                silent: true,
              })
            }
            if (!chunk.error.includes('已中止')) {
              message.error(`${opts.errPrefix}失败: ${chunk.error}`)
            } else {
              message.info('已停止生成')
            }
            return
          }

          if (chunk.done) {
            flushFrame()
            setIsGenerating(false)
            activeStreamRequestRef.current = null
            stopStreamCleanupRef.current = null
            const finalText = contentAcc.trim()
            opts.setContent(finalText)
            opts
              .persistFn(finalText, {
                reasoning: reasoningAcc.trim(),
                model: currentModel,
                prompt: opts.promptText,
                silent: true,
              })
              .then(() => message.success(opts.doneToast))
          }
        }
      )
      stopStreamCleanupRef.current = cleanup
    } catch (err: unknown) {
      if (rafId !== null) cancelAnimationFrame(rafId)
      setIsGenerating(false)
      activeStreamRequestRef.current = null
      message.error(`发起${opts.errPrefix}请求失败: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleGenerateInterpretation = async () => {
    if (!selectedReport || !patientIdStr) return
    if (!ocrText.trim()) {
      message.warning('请先识别体检报告内容，再生成解读')
      return
    }
    const reportIdStr = getReportKey(selectedReport)
    await executeInterpretationStream({
      requestId: `report_interp_${reportIdStr}_${Date.now()}`,
      sessionId: `report_${reportIdStr}`,
      messages: buildReportInterpretationMessages({
        patient,
        customer,
        report: selectedReport,
        ocrText,
        customPrompt,
      }),
      promptText: customPrompt,
      setContent: setInterpretationText,
      setReasoning: setReasoningContent,
      setModel: setInterpretationModel,
      clearDirty: () => setInterpretationDirty(false),
      persistFn: persistInterpretation,
      doneToast: '体检报告解读生成完成，已保存至本地数据库',
      errPrefix: '解读',
    })
  }

  // 多份联合模式生成解读报告（同一组合覆盖保存）
  const handleGenerateMultiInterpretation = async () => {
    if (!patientIdStr) return
    if (multiSelectedReports.length < 2) {
      message.warning('请至少勾选 2 份同一客户的体检报告进行联合解读')
      return
    }
    const readyItems: MultiReportInterpretationItem[] = multiReportEntries
      .filter((entry) => entry.ocrText.length > 0)
      .map((entry) => ({ report: entry.report, ocrText: entry.ocrText }))

    if (readyItems.length < 2) {
      message.warning('至少需要 2 份已识别正文的报告才能联合解读，请先点击“一键识别待处理附件”')
      return
    }

    await executeInterpretationStream({
      requestId: `multi_report_interp_${patientIdStr}_${Date.now()}`,
      sessionId: `multi_report_${patientIdStr}`,
      messages: buildMultiReportInterpretationMessages({
        patient,
        customer,
        reports: readyItems,
        customPrompt: multiCustomPrompt,
      }),
      promptText: multiCustomPrompt,
      setContent: setMultiInterpretationText,
      setReasoning: setMultiReasoningContent,
      setModel: setMultiInterpretationModel,
      clearDirty: () => setMultiInterpretationDirty(false),
      persistFn: persistMultiInterpretation,
      doneToast: '多份体检报告联合解读生成完成，已保存至本地数据库',
      errPrefix: '联合解读',
    })
  }

  // 多份联合模式独立生成「医生指标对比」结构化表格（仅在多份模式下触发，独立缓存）
  const handleGenerateMultiComparison = async () => {
    if (!patientIdStr) return
    if (multiSelectedReports.length < 2) {
      message.warning('请至少勾选 2 份同一客户的体检报告进行指标对比')
      return
    }
    const readyItems: MultiReportInterpretationItem[] = multiReportEntries
      .filter((entry) => entry.ocrText.length > 0)
      .map((entry) => ({ report: entry.report, ocrText: entry.ocrText }))

    if (readyItems.length < 2) {
      message.warning('至少需要 2 份已识别正文的报告才能生成指标对比，请先完成 OCR 识别')
      return
    }

    const keyReady = await aiService.getApiKeyStatus()
    setIsApiKeyConfigured(keyReady)
    if (!keyReady) {
      message.warning('请先在“系统设置”中配置有效的 DeepSeek API Key')
      return
    }

    const config = await aiService.getAIConfig()
    const currentModel = config.model || DEFAULT_MODEL
    const requestId = `multi_report_compare_${patientIdStr}_${Date.now()}`
    const prevCachedJson = multiComparisonJson

    activeComparisonRequestRef.current = requestId
    setIsGeneratingComparison(true)
    setMultiComparisonReasoning('')
    setMultiComparisonModel(currentModel)

    let contentAcc = ''
    let reasoningAcc = ''
    let rafId: number | null = null

    const flushReasoning = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId)
        rafId = null
      }
      setMultiComparisonReasoning(reasoningAcc)
    }

    const scheduleReasoning = () => {
      if (rafId !== null) return
      rafId = requestAnimationFrame(() => {
        rafId = null
        if (activeComparisonRequestRef.current === requestId) {
          setMultiComparisonReasoning(reasoningAcc)
        }
      })
    }

    try {
      const cleanup = await aiService.startStreamChat(
        {
          requestId,
          sessionId: `multi_compare_${patientIdStr}`,
          messages: buildMultiReportComparisonMessages({
            patient,
            customer,
            reports: readyItems,
          }),
          temperature: 0.1,
          thinking: { type: 'enabled' },
        },
        (chunk) => {
          if (activeComparisonRequestRef.current !== requestId) return

          if (chunk.delta_reasoning) {
            reasoningAcc += chunk.delta_reasoning
            if (!chunk.done && !chunk.error) {
              scheduleReasoning()
            }
          }
          if (chunk.delta_content) {
            contentAcc += chunk.delta_content
          }

          if (chunk.error) {
            flushReasoning()
            setIsGeneratingComparison(false)
            activeComparisonRequestRef.current = null
            stopComparisonCleanupRef.current = null
            if (!chunk.error.includes('已中止')) {
              message.error(`指标对比生成失败: ${chunk.error}`)
            } else {
              message.info('已停止生成指标对比表')
            }
            return
          }

          if (chunk.done) {
            flushReasoning()
            setIsGeneratingComparison(false)
            activeComparisonRequestRef.current = null
            stopComparisonCleanupRef.current = null

            const finalRaw = contentAcc.trim()
            if (!finalRaw) {
              setMultiComparisonJson(prevCachedJson)
              message.warning('模型未返回指标对比结果，请重试')
              return
            }

            const parsed = parseMultiReportComparisonJson(
              finalRaw,
              readyItems.map((i) => i.report)
            )
            if (parsed.ok) {
              const normalizedJson = JSON.stringify(parsed.data)
              setMultiComparisonJson(normalizedJson)
              persistMultiComparison(normalizedJson, {
                reasoning: reasoningAcc.trim(),
                model: currentModel,
                silent: true,
              }).then(() => message.success('医生指标对比表生成完成，已缓存至本地'))
            } else {
              // 解析失败时不覆盖已有本地缓存，但在界面展示原始错误和重试按钮
              setMultiComparisonJson(finalRaw)
              message.warning(`指标对比表解析失败，可点击重试：${parsed.error}`)
            }
          }
        }
      )
      stopComparisonCleanupRef.current = cleanup
    } catch (err: unknown) {
      if (rafId !== null) cancelAnimationFrame(rafId)
      setIsGeneratingComparison(false)
      activeComparisonRequestRef.current = null
      message.error(`发起指标对比请求失败: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleStopComparison = async () => {
    const reqId = activeComparisonRequestRef.current
    if (reqId) {
      await aiService.abortStreamChat(reqId).catch(() => {})
    }
    if (stopComparisonCleanupRef.current) {
      stopComparisonCleanupRef.current()
      stopComparisonCleanupRef.current = null
    }
    activeComparisonRequestRef.current = null
    setIsGeneratingComparison(false)
    message.info('已停止生成指标对比表')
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
    if (mode === 'multi') {
      if (multiInterpretationText.trim() && multiSelectedReports.length >= 2) {
        await persistMultiInterpretation(multiInterpretationText, { silent: true })
      }
    } else if (interpretationText.trim()) {
      await persistInterpretation(interpretationText, { silent: true })
    }
    message.info('已停止生成')
  }

  const activeInterpretationText =
    mode === 'multi' ? multiInterpretationText : interpretationText
  const activeInterpretationDirty =
    mode === 'multi' ? multiInterpretationDirty : interpretationDirty
  const activeReasoningContent = mode === 'multi' ? multiReasoningContent : reasoningContent
  const activeInterpretationModel =
    mode === 'multi' ? multiInterpretationModel : interpretationModel
  const activeInterpretationUpdatedAt =
    mode === 'multi' ? multiInterpretationUpdatedAt : interpretationUpdatedAt

  const handleCopyForWeChat = async () => {
    const text = activeInterpretationText.trim()
    if (!text) {
      message.warning('当前没有可复制的解读内容')
      return
    }
    if (activeInterpretationDirty) {
      if (mode === 'multi') {
        await persistMultiInterpretation(multiInterpretationText, { silent: true })
      } else {
        await persistInterpretation(interpretationText, { silent: true })
      }
    }
    await navigator.clipboard.writeText(text)
    message.success('已复制解读文本，可直接粘贴到微信群发送')
  }

  const appendQuickRequirement = (snippet: string) => {
    const updater = (prev: string) => {
      const trimmed = prev.trim()
      if (!trimmed) return snippet
      if (trimmed.includes(snippet)) return prev
      return `${trimmed}；${snippet}`
    }
    if (mode === 'multi') {
      setMultiCustomPrompt(updater)
    } else {
      setCustomPrompt(updater)
    }
  }

  return (
    <>
      <Drawer
        title={
          <Space>
            <ScanOutlined style={{ color: '#1677ff' }} />
            <span>体检报告 AI 识别与解读 - {customerName}</span>
            <Tag color="blue">{DEFAULT_MODEL} · 默认深度思考</Tag>
            {mode === 'multi' && (
              <Tag color="purple">多份联合解读（已选 {multiSelectedReports.length} 份）</Tag>
            )}
          </Space>
        }
        placement="right"
        width={mode === 'multi' && multiRightTab === 'comparison' ? 'min(1320px, 96vw)' : 'min(1180px, 95vw)'}
        open={visible}
        onClose={onClose}
        maskClosable={!isRecognizing && !isAnyGenerating}
        extra={
          <Space>
            {mode === 'single' && selectedReport && (
              <Button
                size="small"
                icon={<EyeOutlined />}
                disabled={selectedAttachmentUrls.length === 0}
                onClick={() => openPreviewForReport(selectedReport)}
              >
                查看报告原件
              </Button>
            )}
            <Button
              size="small"
              icon={<ReloadOutlined spin={loadingReports} />}
              disabled={isRecognizing || isAnyGenerating}
              onClick={() => fetchReportsAndInit(true)}
            >
              刷新列表
            </Button>
          </Space>
        }
        styles={{
          body: { padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 14 },
        }}
      >
        {!isApiKeyConfigured && (
          <Alert
            type="warning"
            showIcon
            message="尚未配置 DeepSeek API Key"
            description="调用 DeepSeek OCR 识别和生成解读报告前，请先在系统设置里填写有效的 API Key。"
            action={
              onOpenSettings ? (
                <Button
                  size="small"
                  type="primary"
                  icon={<KeyOutlined />}
                  onClick={onOpenSettings}
                >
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
              gridTemplateColumns:
                mode === 'multi' && multiRightTab === 'comparison'
                  ? '250px minmax(310px, 0.85fr) minmax(480px, 1.55fr)'
                  : '268px minmax(350px, 1fr) minmax(380px, 1.15fr)',
              gap: 16,
              flex: 1,
              minHeight: 0,
              height: 'calc(100vh - 120px)',
            }}
          >
            {/* 左栏：模式切换 + 客户体检报告列表 + （联合模式）历史联合解读 */}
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
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <Segmented
                  block
                  size="small"
                  value={mode}
                  disabled={isRecognizing || isAnyGenerating}
                  onChange={(val) => handleModeChange(val as 'single' | 'multi')}
                  options={[
                    { label: '单份解读', value: 'single' },
                    {
                      label:
                        multiHistoryList.length > 0
                          ? `多份联合 (${multiHistoryList.length})`
                          : '多份联合',
                      value: 'multi',
                    },
                  ]}
                />

                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <Text strong style={{ fontSize: 13 }}>
                    {mode === 'multi'
                      ? `已勾选 ${multiSelectedReports.length} / ${reports.length} 份`
                      : `报告列表（共 ${reports.length} 份）`}
                  </Text>
                  {mode === 'multi' && (
                    <Space size={4}>
                      <Button
                        type="link"
                        size="small"
                        style={{ padding: '0 2px', height: 20, fontSize: 12 }}
                        disabled={isRecognizing || isAnyGenerating}
                        onClick={handleSelectAllMultiReports}
                      >
                        全选
                      </Button>
                      <Button
                        type="link"
                        size="small"
                        style={{ padding: '0 2px', height: 20, fontSize: 12 }}
                        disabled={isRecognizing || isAnyGenerating || multiSelectedIds.length === 0}
                        onClick={handleClearMultiSelection}
                      >
                        清空
                      </Button>
                    </Space>
                  )}
                </div>
              </div>

              <div style={{ flex: 1, overflowY: 'auto', padding: 8, minHeight: 0 }}>
                <List
                  dataSource={reports}
                  renderItem={(item) => {
                    const repId = getReportKey(item)
                    const isSingleSelected = mode === 'single' && repId === selectedReportId
                    const isMultiChecked = mode === 'multi' && multiSelectedIds.includes(repId)
                    const urls = resolveAttachmentUrls(item)
                    const summary = summaryMap[repId]
                    const hasInterpretation = Boolean(summary?.interpretation_text?.trim())
                    const ocrState = summary?.ocr_status
                    const disabledInMulti = mode === 'multi' && urls.length === 0

                    return (
                      <div
                        key={repId}
                        onClick={() =>
                          mode === 'multi'
                            ? handleToggleMultiReport(item)
                            : handleSelectReport(item)
                        }
                        style={{
                          padding: '10px 12px',
                          marginBottom: 8,
                          borderRadius: 8,
                          cursor:
                            isRecognizing || isAnyGenerating || disabledInMulti
                              ? 'not-allowed'
                              : 'pointer',
                          opacity: disabledInMulti ? 0.55 : 1,
                          background: isSingleSelected || isMultiChecked ? '#e6f4ff' : '#fff',
                          border:
                            isSingleSelected || isMultiChecked
                              ? '1px solid #69b1ff'
                              : '1px solid #f0f0f0',
                          transition: 'all 0.15s',
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            gap: 8,
                            marginBottom: 4,
                          }}
                        >
                          {mode === 'multi' && (
                            <Checkbox
                              checked={isMultiChecked}
                              disabled={isRecognizing || isAnyGenerating || disabledInMulti}
                              onClick={(e) => e.stopPropagation()}
                              onChange={() => handleToggleMultiReport(item)}
                              style={{ marginTop: 2 }}
                            />
                          )}
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div
                              style={{
                                fontWeight: 600,
                                fontSize: 13,
                                color: '#1f2937',
                                marginBottom: 3,
                                wordBreak: 'break-word',
                              }}
                            >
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
                        </div>
                      </div>
                    )
                  }}
                />
              </div>

              {/* 多份模式：已保存的联合解读组合历史 */}
              {mode === 'multi' && (
                <div
                  style={{
                    borderTop: '1px solid #e5e7eb',
                    background: '#fff',
                    borderRadius: '0 0 8px 8px',
                    padding: '8px 10px',
                    maxHeight: 190,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    flexShrink: 0,
                  }}
                >
                  <Space size={6}>
                    <HistoryOutlined style={{ color: '#722ed1' }} />
                    <Text strong style={{ fontSize: 12 }}>
                      已保存的联合解读 ({multiHistoryList.length})
                    </Text>
                  </Space>
                  {multiHistoryList.length === 0 ? (
                    <Text type="secondary" style={{ fontSize: 11 }}>
                      勾选 2 份及以上报告生成后，将自动保存在这里方便回看
                    </Text>
                  ) : (
                    <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {multiHistoryList.map((rec) => {
                        const isActive = rec.report_set_key === currentMultiSetKey
                        const count = parseReportIdsJson(rec.report_ids_json).length
                        return (
                          <div
                            key={rec.id}
                            onClick={() => handleSelectMultiHistory(rec)}
                            style={{
                              padding: '6px 8px',
                              borderRadius: 6,
                              cursor: isRecognizing || isAnyGenerating ? 'not-allowed' : 'pointer',
                              background: isActive ? '#f9f0ff' : '#fafafa',
                              border: isActive ? '1px solid #d3adf7' : '1px solid #f0f0f0',
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: 6,
                            }}
                          >
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <Text
                                ellipsis={{ tooltip: rec.title || `联合解读（${count}份）` }}
                                strong={isActive}
                                style={{ display: 'block', fontSize: 12, color: '#1f2937' }}
                              >
                                {rec.title || `联合解读（${count}份）`}
                              </Text>
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 4,
                                  flexWrap: 'wrap',
                                  marginTop: 2,
                                }}
                              >
                                {rec.interpretation_text?.trim() && (
                                  <Tag color="green" style={{ margin: 0, fontSize: 10, lineHeight: '15px', padding: '0 4px' }}>
                                    解读
                                  </Tag>
                                )}
                                {rec.comparison_json?.trim() && (
                                  <Tag color="blue" style={{ margin: 0, fontSize: 10, lineHeight: '15px', padding: '0 4px' }}>
                                    对比表
                                  </Tag>
                                )}
                                {(rec.interpretation_updated_at || rec.comparison_updated_at) && (
                                  <Text type="secondary" style={{ fontSize: 10 }}>
                                    {new Date(
                                      rec.interpretation_updated_at || rec.comparison_updated_at!
                                    ).toLocaleString()}
                                  </Text>
                                )}
                              </div>
                            </div>
                            <Popconfirm
                              title="确定删除这条联合记录？"
                              description="仅删除本地联合解读与指标对比缓存，不影响各份报告的 OCR 识别缓存。"
                              okText="删除"
                              cancelText="取消"
                              okButtonProps={{ danger: true }}
                              onConfirm={(e) => {
                                e?.stopPropagation()
                                handleDeleteMultiHistory(rec)
                              }}
                              onCancel={(e) => e?.stopPropagation()}
                            >
                              <Button
                                type="text"
                                size="small"
                                danger
                                icon={<DeleteOutlined />}
                                disabled={isRecognizing || isAnyGenerating}
                                onClick={(e) => e.stopPropagation()}
                                style={{ flexShrink: 0 }}
                              />
                            </Popconfirm>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* 中栏：单份模式 OR 多份联合模式 */}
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
              {mode === 'single' ? (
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
                        onClick={() => openPreviewForReport(selectedReport)}
                      >
                        查看报告原件
                      </Button>
                    </div>

                    {/* 附件状态清单 */}
                    {attachments.length === 0 ? (
                      <Alert
                        type="info"
                        showIcon
                        message="该份报告没有可识别的图片或 PDF 附件"
                      />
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
                          const isPdf = (att.file_name || att.file_url)
                            .toLowerCase()
                            .includes('.pdf')
                          const isCurrent =
                            isRecognizing &&
                            recognizingReportId === att.report_id &&
                            recognizingIndex === att.attachment_index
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
                                  <Tag
                                    icon={<CheckCircleOutlined />}
                                    color="success"
                                    style={{ margin: 0 }}
                                  >
                                    已识别{att.page_count > 0 ? ` · ${att.page_count}页` : ''}
                                  </Tag>
                                ) : att.status === 'failed' ? (
                                  <Tooltip title={att.error_message || '识别失败'}>
                                    <Tag
                                      icon={<CloseCircleOutlined />}
                                      color="error"
                                      style={{ margin: 0 }}
                                    >
                                      失败（可重试）
                                    </Tag>
                                  </Tooltip>
                                ) : (
                                  <Tag
                                    icon={<ClockCircleOutlined />}
                                    color="default"
                                    style={{ margin: 0 }}
                                  >
                                    待识别
                                  </Tag>
                                )}
                                {!isRecognizing && !isGenerating && (
                                  <Button
                                    type="link"
                                    size="small"
                                    style={{ padding: '0 4px', height: 20, fontSize: 12 }}
                                    onClick={() =>
                                      openVerifyModal(att.attachment_index, selectedReport)
                                    }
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
                          {(ocrStats.pending > 0 ||
                            (ocrStats.completed === 0 && ocrStats.total > 0)) && (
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
                          完成 OCR
                          识别后，可打开左右分屏窗口，边看报告原件边可视化核对与修改指标表格。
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
                          openVerifyModal(
                            firstDone ? firstDone.attachment_index : 0,
                            selectedReport
                          )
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

                      <div
                        style={{
                          marginTop: 10,
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                        }}
                      >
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
              ) : (
                /* 多份联合解读中栏 */
                <Spin spinning={loadingMultiDetails}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div>
                      <Text strong style={{ fontSize: 14 }}>
                        第一步：确认联合报告清单与 OCR 状态
                      </Text>
                      <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>
                        在左侧勾选同一客户的多份报告（按体检日期自动排序），已识别内容直接复用
                      </div>
                    </div>

                    {showSlowMultiHint && (
                      <Alert
                        type="info"
                        showIcon
                        message="勾选报告数量或内容较多，解读耗时可能偏长"
                        description={`当前已勾选 ${multiSelectedReports.length} 份报告（已识别约 ${multiOcrStats.totalChars} 字），AI 深度思考与多份对比推理需要更长时间，请耐心等待。`}
                      />
                    )}

                    {multiSelectedReports.length < 2 ? (
                      <Alert
                        type="info"
                        showIcon
                        message="请在左侧至少勾选 2 份体检报告"
                        description="支持历年体检纵向对比（观察指标升高/好转趋势），也支持同阶段多份专项检查合并解读。"
                      />
                    ) : null}

                    {/* 已选报告清单 */}
                    {multiReportEntries.length > 0 && (
                      <div
                        style={{
                          border: '1px solid #f0f0f0',
                          borderRadius: 6,
                          padding: '8px 10px',
                          background: '#fafafa',
                          maxHeight: 230,
                          overflowY: 'auto',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8,
                        }}
                      >
                        {multiReportEntries.map((entry, idx) => {
                          const isCurrentRep =
                            isRecognizing && recognizingReportId === entry.reportId
                          return (
                            <div
                              key={entry.reportId}
                              style={{
                                background: '#fff',
                                border: '1px solid #e5e7eb',
                                borderRadius: 6,
                                padding: '8px 10px',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 6,
                              }}
                            >
                              <div
                                style={{
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  alignItems: 'flex-start',
                                  gap: 8,
                                }}
                              >
                                <div style={{ minWidth: 0, flex: 1 }}>
                                  <Space size={6} wrap>
                                    <Tag color="blue" style={{ margin: 0, fontSize: 11 }}>
                                      报告 {idx + 1}
                                    </Tag>
                                    <Text strong style={{ fontSize: 12 }}>
                                      {entry.report.reportName || entry.report.alias || '体检报告'}
                                    </Text>
                                  </Space>
                                  <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>
                                    日期：{entry.report.reportTime || entry.report.uploadTime || '未注明'} ·
                                    机构：{entry.report.medicalOrg || '未注明'}
                                  </div>
                                </div>

                                <Space size={4} style={{ flexShrink: 0 }}>
                                  {isCurrentRep ? (
                                    <Tag color="processing" style={{ margin: 0, fontSize: 11 }}>
                                      识别中...
                                    </Tag>
                                  ) : entry.ocrStatus === 'completed' ||
                                    (entry.totalAtts > 0 &&
                                      entry.completedAtts === entry.totalAtts) ? (
                                    <Tag
                                      icon={<CheckCircleOutlined />}
                                      color="success"
                                      style={{ margin: 0, fontSize: 11 }}
                                    >
                                      已就绪
                                    </Tag>
                                  ) : entry.failedAtts > 0 ? (
                                    <Tag
                                      icon={<CloseCircleOutlined />}
                                      color="error"
                                      style={{ margin: 0, fontSize: 11 }}
                                    >
                                      失败 {entry.failedAtts}
                                    </Tag>
                                  ) : entry.ocrText ? (
                                    <Tag color="warning" style={{ margin: 0, fontSize: 11 }}>
                                      部分识别 ({entry.completedAtts}/{entry.totalAtts})
                                    </Tag>
                                  ) : (
                                    <Tag
                                      icon={<ClockCircleOutlined />}
                                      color="default"
                                      style={{ margin: 0, fontSize: 11 }}
                                    >
                                      待识别
                                    </Tag>
                                  )}
                                </Space>
                              </div>

                              <div
                                style={{
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  alignItems: 'center',
                                  gap: 8,
                                  flexWrap: 'wrap',
                                }}
                              >
                                <Text type="secondary" style={{ fontSize: 11 }}>
                                  <FileTextOutlined style={{ marginRight: 4 }} />
                                  {entry.ocrText
                                    ? `已识别正文 ${entry.ocrText.length} 字`
                                    : `共 ${entry.totalAtts} 个附件，尚未识别`}
                                </Text>
                                <Space size={4}>
                                  <Button
                                    type="link"
                                    size="small"
                                    style={{ padding: '0 4px', height: 20, fontSize: 12 }}
                                    disabled={entry.totalAtts === 0}
                                    onClick={() => openPreviewForReport(entry.report)}
                                  >
                                    查看原件
                                  </Button>
                                  <Button
                                    type="link"
                                    size="small"
                                    style={{ padding: '0 4px', height: 20, fontSize: 12 }}
                                    disabled={
                                      isRecognizing ||
                                      isAnyGenerating ||
                                      (entry.totalAtts === 0 && !entry.ocrText)
                                    }
                                    onClick={() => openVerifyModal(0, entry.report)}
                                  >
                                    校对 OCR
                                  </Button>
                                </Space>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}

                    {/* 多份批量 OCR 进度与操作 */}
                    {ocrProgress && (
                      <div>
                        {ocrProgress.label && (
                          <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                            正在识别：{ocrProgress.label}
                          </Text>
                        )}
                        <Progress
                          percent={Math.round((ocrProgress.current / ocrProgress.total) * 100)}
                          size="small"
                          status="active"
                          format={() => `${ocrProgress.current}/${ocrProgress.total}`}
                        />
                      </div>
                    )}

                    {multiSelectedReports.length > 0 && (
                      <Space wrap>
                        {!isRecognizing ? (
                          <>
                            {(multiOcrStats.pendingAtts > 0 || multiOcrStats.failedAtts > 0) && (
                              <Button
                                type={multiOcrStats.readyReportCount < 2 ? 'primary' : 'default'}
                                icon={<ScanOutlined />}
                                disabled={isAnyGenerating}
                                onClick={() => runMultiOcrSequence('pending_or_failed')}
                              >
                                一键识别待处理附件 (
                                {multiOcrStats.pendingAtts + multiOcrStats.failedAtts})
                              </Button>
                            )}
                            {multiOcrStats.failedAtts > 0 && (
                              <Button
                                type="primary"
                                danger
                                icon={<RedoOutlined />}
                                disabled={isAnyGenerating}
                                onClick={() => runMultiOcrSequence('failed_only')}
                              >
                                仅重试失败附件 ({multiOcrStats.failedAtts})
                              </Button>
                            )}
                          </>
                        ) : (
                          <Button danger icon={<StopOutlined />} onClick={handleStopOcr}>
                            停止识别
                          </Button>
                        )}
                      </Space>
                    )}

                    {multiSelectedReports.length >= 2 && multiOcrStats.missingTextCount > 0 && (
                      <Alert
                        type="warning"
                        showIcon
                        message={`尚有 ${multiOcrStats.missingTextCount} 份已勾选报告未完成 OCR 识别`}
                        description={
                          multiOcrStats.readyReportCount < 2
                            ? '至少需要 2 份具备识别正文的报告才能发起联合解读，请先点击上方“一键识别待处理附件”。'
                            : '建议先补齐识别以纳入全部报告；若直接生成，未识别的报告内容将不会被纳入分析。'
                        }
                      />
                    )}

                    {/* 第二步：医生补充要求与生成联合解读 */}
                    <div style={{ borderTop: '1px solid #f0f0f0', paddingTop: 12 }}>
                      <Space size={6} style={{ marginBottom: 2 }}>
                        <Text strong style={{ fontSize: 14 }}>
                          第二步：填写补充要求并生成联合解读
                        </Text>
                        {multiOcrStats.totalChars > 0 && (
                          <Tag color="cyan" style={{ margin: 0, fontSize: 11 }}>
                            已就绪 {multiOcrStats.readyReportCount}/{multiSelectedReports.length} 份 · 共{' '}
                            {multiOcrStats.totalChars} 字
                          </Tag>
                        )}
                      </Space>
                      <div style={{ fontSize: 12, color: '#64748b', margin: '4px 0 8px' }}>
                        支持历年趋势对比与多份检查综合分析，同一报告组合重新生成将覆盖当前版本
                      </div>

                      <Space size={[4, 6]} wrap style={{ marginBottom: 8 }}>
                        {MULTI_QUICK_REQUIREMENTS.map((snippet) => (
                          <Tag
                            key={snippet}
                            color="purple"
                            style={{ cursor: 'pointer', margin: 0 }}
                            onClick={() => appendQuickRequirement(snippet)}
                          >
                            + {snippet}
                          </Tag>
                        ))}
                      </Space>

                      <TextArea
                        rows={3}
                        value={multiCustomPrompt}
                        onChange={(e) => setMultiCustomPrompt(e.target.value)}
                        placeholder="选填：输入您对本次联合解读的特别要求（例如：重点对比近两年血脂和甲状腺结节大小变化，提醒是否需要内分泌科复查）"
                        disabled={isGenerating}
                      />

                      <div
                        style={{
                          marginTop: 10,
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 8,
                        }}
                      >
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          相同报告组合再次生成将覆盖保存
                        </Text>
                        {!isGenerating ? (
                          <Button
                            type="primary"
                            icon={<ThunderboltOutlined />}
                            disabled={
                              multiSelectedReports.length < 2 ||
                              multiOcrStats.readyReportCount < 2 ||
                              isRecognizing ||
                              isGeneratingComparison
                            }
                            onClick={() => {
                              setMultiRightTab('interpretation')
                              handleGenerateMultiInterpretation()
                            }}
                          >
                            {multiInterpretationText.trim()
                              ? '重新生成联合解读'
                              : '生成联合解读报告'}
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
              )}
            </div>

            {/* 右栏：单份仅展示微信解读；多份模式支持「微信客户解读」与「医生指标对比」独立 Tab 切换 */}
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
              {mode === 'multi' && (
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 8,
                    paddingBottom: 8,
                    borderBottom: '1px solid #f0f0f0',
                  }}
                >
                  <Segmented
                    value={multiRightTab}
                    onChange={(val) => setMultiRightTab(val as 'interpretation' | 'comparison')}
                    options={[
                      {
                        value: 'interpretation',
                        label: (
                          <Space size={6}>
                            <MessageOutlined />
                            <span>微信客户解读</span>
                            {multiInterpretationText.trim() && (
                              <Tag color="green" style={{ margin: 0, fontSize: 10, lineHeight: '16px', padding: '0 4px' }}>
                                已缓存
                              </Tag>
                            )}
                          </Space>
                        ),
                      },
                      {
                        value: 'comparison',
                        label: (
                          <Space size={6}>
                            <TableOutlined />
                            <span>医生指标对比</span>
                            {multiComparisonJson.trim() && (
                              <Tag color="blue" style={{ margin: 0, fontSize: 10, lineHeight: '16px', padding: '0 4px' }}>
                                已缓存
                              </Tag>
                            )}
                          </Space>
                        ),
                      },
                    ]}
                  />
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    两个视图独立生成与缓存，互不覆盖
                  </Text>
                </div>
              )}

              {mode === 'multi' && multiRightTab === 'comparison' ? (
                <MultiReportComparisonView
                  reports={multiSelectedReports}
                  readyReportCount={multiOcrStats.readyReportCount}
                  comparisonJson={multiComparisonJson}
                  reasoningContent={multiComparisonReasoning}
                  modelName={multiComparisonModel}
                  updatedAt={multiComparisonUpdatedAt}
                  isGenerating={isGeneratingComparison}
                  disabledGenerate={
                    multiSelectedReports.length < 2 ||
                    multiOcrStats.readyReportCount < 2 ||
                    isRecognizing ||
                    isGenerating
                  }
                  onGenerate={handleGenerateMultiComparison}
                  onStop={handleStopComparison}
                />
              ) : (
                <>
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
                        {mode === 'multi'
                          ? '多份联合解读编辑（微信群发送版）'
                          : '解读报告编辑（微信群发送版）'}
                      </Text>
                      <div style={{ fontSize: 12, color: '#64748b' }}>
                        {isGenerating
                          ? mode === 'multi'
                            ? '正在跨多份报告深度思考推演并生成纯文本联合解读...'
                            : '正在启用深度思考推演并生成纯文本解读...'
                          : activeInterpretationUpdatedAt
                            ? `本地已保存 · 更新于 ${new Date(activeInterpretationUpdatedAt).toLocaleString()}`
                            : '生成后可直接在此修改换行，确认无误后一键复制发微信'}
                      </div>
                    </div>
                    <Space>
                      <Button
                        icon={<SplitCellsOutlined />}
                        disabled={isGenerating || !activeInterpretationText.trim()}
                        onClick={openInterpretVerifyModal}
                      >
                        对照原件审改
                      </Button>
                      <Button
                        icon={<SaveOutlined />}
                        loading={savingRecord}
                        disabled={
                          isGenerating ||
                          !activeInterpretationDirty ||
                          (mode === 'multi' && multiSelectedReports.length < 2)
                        }
                        onClick={() =>
                          mode === 'multi'
                            ? persistMultiInterpretation(multiInterpretationText)
                            : persistInterpretation(interpretationText)
                        }
                      >
                        保存修改
                      </Button>
                      <Button
                        type="primary"
                        icon={<CopyOutlined />}
                        disabled={isGenerating || !activeInterpretationText.trim()}
                        onClick={handleCopyForWeChat}
                      >
                        一键复制微信文本
                      </Button>
                    </Space>
                  </div>

                  {(activeReasoningContent || isGenerating) && (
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
                                {isGenerating && !activeInterpretationText
                                  ? mode === 'multi'
                                    ? 'AI 正在跨多份报告深度对比分析中...'
                                    : 'AI 正在深度思考分析指标中...'
                                  : '深度思考推理过程'}
                              </span>
                              {activeInterpretationModel && (
                                <Tag color="purple" style={{ margin: 0, fontSize: 11 }}>
                                  {activeInterpretationModel}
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
                              {activeReasoningContent || '正在进行临床推理...'}
                            </div>
                          ),
                        },
                      ]}
                    />
                  )}

                  <TextArea
                    value={activeInterpretationText}
                    onChange={(e) => handleInterpretationChange(e.target.value)}
                    readOnly={isGenerating}
                    placeholder={
                      mode === 'multi'
                        ? '生成后的多份体检报告联合解读将呈现在这里（支持直接修改与换行排版），末尾不会附带多余提示语。确认后点击右上角“一键复制微信文本”即可直接发群。'
                        : '生成后的体检报告解读将呈现在这里（支持直接修改与换行排版），末尾不会附带多余提示语。确认后点击右上角“一键复制微信文本”即可直接发群。'
                    }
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
                </>
              )}
            </div>
          </div>
        )}
      </Drawer>

      {/* 查看报告原件（复用项目现有的纯内存安全阅览与防拍照水印弹窗） */}
      <MedicalReportPreviewModal
        visible={previewVisible}
        report={previewModalReport}
        onClose={() => {
          setPreviewVisible(false)
          setPreviewTargetReportId(null)
        }}
        zIndex={1200}
      />

      {/* OCR 宽屏分屏对照校对弹窗（按需异步加载 TipTap 编辑器） */}
      {verifyVisible && (
        <Suspense fallback={null}>
          <OcrVerifyModal
            visible={verifyVisible}
            report={verifyModalReport}
            attachments={verifyModalAttachments}
            combinedOcrText={verifyModalOcrText}
            saving={savingRecord}
            initialAttachmentIndex={verifyInitialIndex}
            onSaveAttachment={handleSaveOcrAttachment}
            onSaveCombinedText={handleSaveOcrCombinedText}
            onClose={() => {
              setVerifyVisible(false)
              setVerifyTargetReportId(null)
            }}
            zIndex={1220}
          />
        </Suspense>
      )}

      {/* AI 解读对照原件审改弹窗 */}
      {interpretVerifyVisible && (
        <Suspense fallback={null}>
          <InterpretationVerifyModal
            visible={interpretVerifyVisible}
            report={mode === 'multi' ? multiSelectedReports[0] || null : selectedReport}
            reports={mode === 'multi' ? multiSelectedReports : undefined}
            titleSubtitle={
              mode === 'multi' ? buildMultiReportTitle(multiSelectedReports) : undefined
            }
            interpretationText={activeInterpretationText}
            reasoningContent={activeReasoningContent}
            ocrText={mode === 'multi' ? multiCombinedOcrPreview : ocrText}
            interpretationModel={activeInterpretationModel}
            interpretationUpdatedAt={activeInterpretationUpdatedAt}
            hasUnsavedChanges={activeInterpretationDirty}
            saving={savingRecord}
            onSave={handleSaveInterpretationFromModal}
            onClose={() => setInterpretVerifyVisible(false)}
            zIndex={1220}
          />
        </Suspense>
      )}
    </>
  )
}
