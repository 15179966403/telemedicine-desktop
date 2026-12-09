import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import {
  Modal,
  Button,
  Space,
  Tag,
  Select,
  Tooltip,
  Typography,
  Alert,
  message,
} from 'antd'
import {
  LeftOutlined,
  RightOutlined,
  SaveOutlined,
  CloseOutlined,
  FilePdfOutlined,
  FileImageOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  ClockCircleOutlined,
  SplitCellsOutlined,
  UndoOutlined,
} from '@ant-design/icons'
import type { MedicalReport, ReportOcrAttachment } from '@/types'
import {
  ReportAttachmentViewer,
  extractFileExtensionLabel,
} from '@/components/MedicalReportPreviewModal'
import { API_BASE_URL } from '@/utils/constants'
import { normalizeReportFileUrls, resolveRemoteFileUrl } from '@/utils/helpers'
import { OcrMarkdownEditor } from './OcrMarkdownEditor'

const { Text } = Typography

export interface OcrVerifyModalProps {
  visible: boolean
  report: MedicalReport | null
  attachments: ReportOcrAttachment[]
  combinedOcrText: string
  saving?: boolean
  initialAttachmentIndex?: number
  onSaveAttachment: (attachment: ReportOcrAttachment, updatedText: string) => Promise<void>
  onSaveCombinedText?: (updatedText: string) => Promise<void>
  onClose: () => void
  zIndex?: number
}

function renderAttachmentStatusTag(status?: ReportOcrAttachment['status']) {
  if (status === 'completed') {
    return (
      <Tag color="success" icon={<CheckCircleOutlined />} style={{ margin: 0 }}>
        已识别
      </Tag>
    )
  }
  if (status === 'failed') {
    return (
      <Tag color="error" icon={<CloseCircleOutlined />} style={{ margin: 0 }}>
        识别失败
      </Tag>
    )
  }
  return (
    <Tag color="default" icon={<ClockCircleOutlined />} style={{ margin: 0 }}>
      待识别
    </Tag>
  )
}

export const OcrVerifyModal: React.FC<OcrVerifyModalProps> = ({
  visible,
  report,
  attachments,
  combinedOcrText,
  saving = false,
  initialAttachmentIndex = 0,
  onSaveAttachment,
  onSaveCombinedText,
  onClose,
  zIndex = 1220,
}) => {
  const [activeIndex, setActiveIndex] = useState(0)
  const [draftMap, setDraftMap] = useState<Record<number, string>>({})
  const [dirtyMap, setDirtyMap] = useState<Record<number, boolean>>({})
  const [combinedDraft, setCombinedDraft] = useState('')
  const [combinedDirty, setCombinedDirty] = useState(false)
  const [savingAll, setSavingAll] = useState(false)
  const pillRefs = useRef<(HTMLElement | null)[]>([])

  const resolvedUrls = useMemo(() => {
    return normalizeReportFileUrls(report?.fileUrls).map((url) =>
      resolveRemoteFileUrl(url, API_BASE_URL)
    )
  }, [report])

  const reportKey = String(report?.reportId ?? report?.id ?? '')
  const totalSlots = Math.max(attachments.length, resolvedUrls.length)
  const hasAttachmentSlots = totalSlots > 0

  // 归一化每一页附件条目（即使某些索引尚未入库，也补齐占位元数据以允许人工补充）
  const slotItems = useMemo<ReportOcrAttachment[]>(() => {
    if (!hasAttachmentSlots) return []
    const byIdx = new Map<number, ReportOcrAttachment>()
    for (const att of attachments) {
      byIdx.set(att.attachment_index, att)
    }
    return Array.from({ length: totalSlots }, (_, idx) => {
      const existing = byIdx.get(idx)
      if (existing) return existing
      const url = resolvedUrls[idx] || ''
      return {
        id: `att_${reportKey}_${idx}`,
        report_id: reportKey,
        patient_id: String(report?.patientId ?? ''),
        attachment_index: idx,
        file_url: url,
        file_name: url.split('?')[0].split('/').pop() || `attachment_${idx + 1}`,
        status: 'pending',
        ocr_text: '',
        page_count: 0,
        error_message: null,
        updated_at: '',
      }
    })
  }, [hasAttachmentSlots, totalSlots, attachments, resolvedUrls, reportKey, report])

  // 打开弹窗或切换报告时初始化草稿缓存
  useEffect(() => {
    if (!visible) return
    const nextDrafts: Record<number, string> = {}
    for (const item of slotItems) {
      nextDrafts[item.attachment_index] = item.ocr_text || ''
    }
    setDraftMap(nextDrafts)
    setDirtyMap({})
    setCombinedDraft(combinedOcrText || '')
    setCombinedDirty(false)
    const clampedInit =
      totalSlots > 0 ? Math.min(Math.max(0, initialAttachmentIndex), totalSlots - 1) : 0
    setActiveIndex(clampedInit)
  }, [visible, reportKey, initialAttachmentIndex]) // eslint-disable-line react-hooks/exhaustive-deps

  // 当同一报告底层附件数据更新（未修改中的附件）时同步最新文本
  useEffect(() => {
    if (!visible) return
    setDraftMap((prev) => {
      const next = { ...prev }
      for (const item of slotItems) {
        if (!dirtyMap[item.attachment_index]) {
          next[item.attachment_index] = item.ocr_text || ''
        }
      }
      return next
    })
  }, [visible, slotItems]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!visible || combinedDirty) return
    setCombinedDraft(combinedOcrText || '')
  }, [visible, combinedOcrText, combinedDirty])

  useEffect(() => {
    if (pillRefs.current[activeIndex]) {
      pillRefs.current[activeIndex]?.scrollIntoView?.({
        behavior: 'smooth',
        inline: 'center',
        block: 'nearest',
      })
    }
  }, [activeIndex])

  const currentAttachment = slotItems[activeIndex] || null
  const activeEditorValue = hasAttachmentSlots
    ? draftMap[activeIndex] ?? currentAttachment?.ocr_text ?? ''
    : combinedDraft

  const dirtyIndices = useMemo(
    () =>
      Object.entries(dirtyMap)
        .filter(([, isDirty]) => Boolean(isDirty))
        .map(([idx]) => Number(idx))
        .sort((a, b) => a - b),
    [dirtyMap]
  )
  const isCurrentDirty = hasAttachmentSlots ? Boolean(dirtyMap[activeIndex]) : combinedDirty
  const hasAnyDirty = hasAttachmentSlots ? dirtyIndices.length > 0 : combinedDirty
  const isBusy = saving || savingAll

  const handleEditorChange = useCallback(
    (nextMarkdown: string) => {
      if (!hasAttachmentSlots) {
        setCombinedDraft(nextMarkdown)
        setCombinedDirty(nextMarkdown !== (combinedOcrText || ''))
        return
      }
      const baseline = currentAttachment?.ocr_text || ''
      setDraftMap((prev) => ({ ...prev, [activeIndex]: nextMarkdown }))
      setDirtyMap((prev) => ({
        ...prev,
        [activeIndex]: nextMarkdown !== baseline,
      }))
    },
    [hasAttachmentSlots, activeIndex, currentAttachment, combinedOcrText]
  )

  const handleResetCurrent = () => {
    if (!hasAttachmentSlots) {
      setCombinedDraft(combinedOcrText || '')
      setCombinedDirty(false)
      return
    }
    const baseline = currentAttachment?.ocr_text || ''
    setDraftMap((prev) => ({ ...prev, [activeIndex]: baseline }))
    setDirtyMap((prev) => ({ ...prev, [activeIndex]: false }))
  }

  const handleSaveCurrent = async () => {
    if (!hasAttachmentSlots) {
      if (!onSaveCombinedText) return
      await onSaveCombinedText(combinedDraft)
      setCombinedDirty(false)
      return
    }
    if (!currentAttachment) return
    await onSaveAttachment(currentAttachment, draftMap[activeIndex] ?? '')
    setDirtyMap((prev) => ({ ...prev, [activeIndex]: false }))
  }

  const handleSaveAllAndClose = async () => {
    if (!hasAttachmentSlots) {
      if (combinedDirty && onSaveCombinedText) {
        setSavingAll(true)
        try {
          await onSaveCombinedText(combinedDraft)
          setCombinedDirty(false)
        } finally {
          setSavingAll(false)
        }
      }
      onClose()
      return
    }

    if (dirtyIndices.length === 0) {
      onClose()
      return
    }

    setSavingAll(true)
    try {
      for (const idx of dirtyIndices) {
        const target = slotItems.find((item) => item.attachment_index === idx)
        if (!target) continue
        await onSaveAttachment(target, draftMap[idx] ?? '')
        setDirtyMap((prev) => ({ ...prev, [idx]: false }))
      }
      message.success(`已保存 ${dirtyIndices.length} 份附件的识别校对结果`)
      onClose()
    } finally {
      setSavingAll(false)
    }
  }

  const handleAttemptClose = () => {
    if (isBusy) return
    if (!hasAnyDirty) {
      onClose()
      return
    }
    Modal.confirm({
      title: '尚有未保存的校对修改',
      content: hasAttachmentSlots
        ? `当前有 ${dirtyIndices.length} 份附件存在未保存修改，确定直接放弃并关闭吗？`
        : '当前识别正文存在未保存修改，确定直接放弃并关闭吗？',
      okText: '放弃修改并关闭',
      okType: 'danger',
      cancelText: '继续校对',
      zIndex: zIndex + 10,
      onOk: () => {
        onClose()
      },
    })
  }

  return (
    <Modal
      title={
        <Space size={10} wrap>
          <SplitCellsOutlined style={{ color: '#1677ff', fontSize: 18 }} />
          <span style={{ fontWeight: 600, fontSize: 16 }}>
            OCR 识别结果对照核对与表格校对
          </span>
          <span style={{ color: '#64748b', fontSize: 13 }}>
            - {report?.reportName || report?.alias || '体检报告'}
          </span>
          <Tag color="blue" style={{ margin: 0 }}>
            左：报告原件 · 右：可视化排版校对
          </Tag>
        </Space>
      }
      open={visible}
      onCancel={handleAttemptClose}
      zIndex={zIndex}
      width="94vw"
      style={{ top: 16, maxWidth: 1680 }}
      destroyOnClose
      styles={{
        body: {
          padding: 0,
          background: '#f1f5f9',
          overflow: 'hidden',
          borderRadius: 8,
        },
      }}
      footer={
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <Space size={8}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              点击右侧表格单元格可直接修改数值或增删行列；保存后将自动同步用于后续 AI 报告解读。
            </Text>
            {hasAnyDirty && (
              <Tag color="warning" style={{ margin: 0 }}>
                {hasAttachmentSlots
                  ? `${dirtyIndices.length} 份附件待保存`
                  : '有未保存修改'}
              </Tag>
            )}
          </Space>

          <Space>
            {isCurrentDirty && (
              <Button
                icon={<UndoOutlined />}
                disabled={isBusy}
                onClick={handleResetCurrent}
              >
                还原当前页
              </Button>
            )}
            <Button
              icon={<SaveOutlined />}
              loading={saving && !savingAll}
              disabled={!isCurrentDirty || isBusy}
              onClick={handleSaveCurrent}
            >
              {hasAttachmentSlots ? '保存当前附件' : '保存修改'}
            </Button>
            {hasAnyDirty ? (
              <Button
                type="primary"
                icon={<SaveOutlined />}
                loading={savingAll}
                onClick={handleSaveAllAndClose}
              >
                保存全部并关闭
              </Button>
            ) : (
              <Button
                type="primary"
                icon={<CloseOutlined />}
                onClick={handleAttemptClose}
              >
                完成核对并关闭
              </Button>
            )}
          </Space>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', height: '78vh' }}>
        {/* 顶部统一附件切换栏（同时控制左侧原件与右侧 OCR 文本编辑器） */}
        {totalSlots > 1 && (
          <div
            style={{
              padding: '8px 14px',
              background: '#fff',
              borderBottom: '1px solid #e2e8f0',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              minWidth: 0,
            }}
          >
            <Space size={4} style={{ flexShrink: 0 }}>
              <Tooltip title="上一份附件">
                <Button
                  size="small"
                  icon={<LeftOutlined />}
                  disabled={activeIndex === 0}
                  onClick={() => setActiveIndex((prev) => Math.max(0, prev - 1))}
                />
              </Tooltip>
              <Select
                size="small"
                value={activeIndex}
                style={{ width: 175 }}
                onChange={(val) => setActiveIndex(val)}
                options={slotItems.map((att, idx) => {
                  const ext = extractFileExtensionLabel(att.file_url)
                  const dirtySuffix = dirtyMap[idx] ? ' · 未保存' : ''
                  return {
                    value: idx,
                    label: `附件 ${idx + 1}/${totalSlots} (${ext})${dirtySuffix}`,
                  }
                })}
              />
              <Tooltip title="下一份附件">
                <Button
                  size="small"
                  icon={<RightOutlined />}
                  disabled={activeIndex >= totalSlots - 1}
                  onClick={() =>
                    setActiveIndex((prev) => Math.min(totalSlots - 1, prev + 1))
                  }
                />
              </Tooltip>
            </Space>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                overflowX: 'auto',
                overflowY: 'hidden',
                flex: 1,
                minWidth: 0,
                padding: '2px 0',
                scrollbarWidth: 'thin',
              }}
            >
              {slotItems.map((att, idx) => {
                const ext = extractFileExtensionLabel(att.file_url)
                const isPdf = ext === 'PDF'
                const isActive = idx === activeIndex
                const isDirty = Boolean(dirtyMap[idx])
                const statusDotColor =
                  att.status === 'completed'
                    ? '#52c41a'
                    : att.status === 'failed'
                      ? '#ff4d4f'
                      : '#94a3b8'

                return (
                  <Button
                    key={att.id || idx}
                    ref={(el) => {
                      pillRefs.current[idx] = el
                    }}
                    size="small"
                    type={isActive ? 'primary' : 'default'}
                    icon={
                      isPdf ? (
                        <FilePdfOutlined
                          style={{ color: isActive ? '#fff' : '#ff4d4f' }}
                        />
                      ) : (
                        <FileImageOutlined
                          style={{ color: isActive ? '#fff' : '#1890ff' }}
                        />
                      )
                    }
                    onClick={() => setActiveIndex(idx)}
                    style={{
                      flexShrink: 0,
                      borderRadius: 14,
                      fontWeight: isActive ? 600 : 400,
                      fontSize: 12,
                    }}
                  >
                    <span>附件 {idx + 1}</span>
                    <span
                      title={`状态: ${att.status}`}
                      style={{
                        display: 'inline-block',
                        width: 7,
                        height: 7,
                        borderRadius: '50%',
                        background: isDirty ? '#faad14' : statusDotColor,
                        marginLeft: 6,
                        border: isActive ? '1px solid #fff' : 'none',
                      }}
                    />
                  </Button>
                )
              })}
            </div>

            <Tag color="blue" style={{ flexShrink: 0, margin: 0 }}>
              共 {totalSlots} 份 · 当前第 {activeIndex + 1} 份
            </Tag>
          </div>
        )}

        {/* 左右分屏主体：左原件右可视化校对 */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: 'grid',
            gridTemplateColumns: 'minmax(380px, 47%) minmax(420px, 53%)',
            gap: 10,
            padding: 10,
          }}
        >
          {/* 左侧：原件阅览 */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
              minWidth: 0,
              background: '#fff',
              borderRadius: 8,
              border: '1px solid #e2e8f0',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                padding: '7px 12px',
                background: '#f8fafc',
                borderBottom: '1px solid #e2e8f0',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexShrink: 0,
              }}
            >
              <Text strong style={{ fontSize: 13 }}>
                报告原件对照
                {currentAttachment?.file_name
                  ? ` · ${currentAttachment.file_name}`
                  : ''}
              </Text>
              <Tag color="cyan" style={{ margin: 0, fontSize: 11 }}>
                支持缩放与旋转
              </Tag>
            </div>
            <div style={{ flex: 1, minHeight: 0 }}>
              <ReportAttachmentViewer
                visible={visible}
                report={report}
                activeIndex={activeIndex}
                onActiveIndexChange={setActiveIndex}
                showAttachmentBar={false}
                enableArrowNavigation={false}
                height="100%"
              />
            </div>
          </div>

          {/* 右侧：Markdown 所见即所得表格校对 */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
              minWidth: 0,
              background: '#fff',
              borderRadius: 8,
              border: '1px solid #e2e8f0',
              padding: 10,
              gap: 8,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
                flexShrink: 0,
              }}
            >
              <Space size={6} wrap>
                <Text strong style={{ fontSize: 13 }}>
                  {hasAttachmentSlots
                    ? `附件 ${activeIndex + 1} 识别结果`
                    : '识别汇总正文'}
                </Text>
                {hasAttachmentSlots &&
                  renderAttachmentStatusTag(currentAttachment?.status)}
                {isCurrentDirty && (
                  <Tag color="warning" style={{ margin: 0 }}>
                    未保存修改
                  </Tag>
                )}
              </Space>

              <Text type="secondary" style={{ fontSize: 12 }}>
                {activeEditorValue.trim().length} 字
              </Text>
            </div>

            {currentAttachment?.status === 'failed' && (
              <Alert
                type="error"
                showIcon
                banner
                message={`该附件上次 OCR 识别失败：${
                  currentAttachment.error_message || '未知错误'
                }`}
                description="您可在抽屉重试识别，或对照左侧原件在此直接录入文本后保存。"
                style={{ borderRadius: 6, flexShrink: 0 }}
              />
            )}

            <div style={{ flex: 1, minHeight: 0 }}>
              <OcrMarkdownEditor
                value={activeEditorValue}
                documentKey={`${reportKey}:${hasAttachmentSlots ? activeIndex : 'combined'}`}
                readOnly={isBusy}
                onChange={handleEditorChange}
              />
            </div>
          </div>
        </div>
      </div>
    </Modal>
  )
}
