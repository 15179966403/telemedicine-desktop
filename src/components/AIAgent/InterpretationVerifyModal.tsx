import React, { useState, useEffect, useCallback, useMemo } from 'react'
import {
  Modal,
  Button,
  Space,
  Tag,
  Typography,
  Input,
  Collapse,
  Select,
  message,
} from 'antd'
import {
  SplitCellsOutlined,
  SaveOutlined,
  CopyOutlined,
  CloseOutlined,
  UndoOutlined,
  BulbOutlined,
  FileTextOutlined,
} from '@ant-design/icons'
import type { MedicalReport } from '@/types'
import { ReportAttachmentViewer } from '@/components/MedicalReportPreviewModal'

const { Text } = Typography
const { TextArea } = Input

export interface InterpretationVerifyModalProps {
  visible: boolean
  report: MedicalReport | null
  /** 多份联合解读时传入参与解读的全部报告列表，允许左侧自由切换报告原件对照 */
  reports?: MedicalReport[]
  /** 可选自定义标题副标题（多份联合解读时可展示组合名称） */
  titleSubtitle?: string
  interpretationText: string
  reasoningContent?: string
  ocrText?: string
  interpretationModel?: string
  interpretationUpdatedAt?: string | null
  hasUnsavedChanges?: boolean
  saving?: boolean
  onSave: (updatedText: string, opts?: { silent?: boolean }) => Promise<boolean | void>
  onClose: () => void
  zIndex?: number
}

export const InterpretationVerifyModal: React.FC<InterpretationVerifyModalProps> = ({
  visible,
  report,
  reports,
  titleSubtitle,
  interpretationText,
  reasoningContent = '',
  ocrText = '',
  interpretationModel = '',
  interpretationUpdatedAt = null,
  hasUnsavedChanges = false,
  saving = false,
  onSave,
  onClose,
  zIndex = 1220,
}) => {
  const [draftText, setDraftText] = useState('')
  const [baselineText, setBaselineText] = useState('')
  const [initialPendingSave, setInitialPendingSave] = useState(false)
  const [copying, setCopying] = useState(false)
  const [activeReportIndex, setActiveReportIndex] = useState(0)

  const reportList = useMemo<MedicalReport[]>(() => {
    if (reports && reports.length > 0) return reports
    return report ? [report] : []
  }, [reports, report])

  const isMultiMode = reportList.length > 1
  const activeReport = reportList[Math.min(activeReportIndex, Math.max(0, reportList.length - 1))] || report

  const reportKey = useMemo(() => {
    if (isMultiMode) {
      return reportList
        .map((r) => String(r.reportId ?? r.id ?? ''))
        .filter(Boolean)
        .join('|')
    }
    return String(report?.reportId ?? report?.id ?? '')
  }, [isMultiMode, reportList, report])

  // 每次打开弹窗或切换目标报告/组合时同步最新解读草稿，并复位左侧选中的第一份报告
  useEffect(() => {
    if (!visible) return
    setDraftText(interpretationText || '')
    setBaselineText(interpretationText || '')
    setInitialPendingSave(hasUnsavedChanges)
    setActiveReportIndex(0)
  }, [visible, reportKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const isDirty = initialPendingSave || draftText !== baselineText
  const isBusy = saving || copying

  const handleReset = () => {
    setDraftText(baselineText)
  }

  const handleSaveOnly = useCallback(async () => {
    const ok = await onSave(draftText, { silent: false })
    if (ok !== false) {
      setBaselineText(draftText)
      setInitialPendingSave(false)
    }
  }, [onSave, draftText])

  const handleSaveAndCopy = useCallback(async () => {
    const trimmed = draftText.trim()
    if (!trimmed) {
      message.warning('当前没有可复制的解读内容')
      return
    }
    setCopying(true)
    try {
      const savedDuringAction = isDirty
      if (savedDuringAction) {
        const ok = await onSave(draftText, { silent: true })
        if (ok === false) return
        setBaselineText(draftText)
        setInitialPendingSave(false)
      }
      await navigator.clipboard.writeText(trimmed)
      message.success(
        savedDuringAction
          ? '已保存修改并复制微信文本，可直接粘贴到微信群发送'
          : '已复制微信文本，可直接粘贴到微信群发送'
      )
    } catch (err: unknown) {
      message.error(`复制文本失败: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setCopying(false)
    }
  }, [draftText, isDirty, onSave])

  const handleAttemptClose = () => {
    if (isBusy) return
    if (!isDirty) {
      onClose()
      return
    }
    Modal.confirm({
      title: '尚有未保存的解读修改',
      content: '当前解读报告存在未保存的修改，确定放弃修改并关闭吗？',
      okText: '放弃修改并关闭',
      okType: 'danger',
      cancelText: '继续审改',
      zIndex: zIndex + 10,
      onOk: () => {
        onClose()
      },
    })
  }

  const collapseItems = [
    reasoningContent.trim()
      ? {
          key: 'reasoning',
          label: (
            <Space size={6}>
              <BulbOutlined style={{ color: '#2f54eb' }} />
              <span>AI 深度思考推理过程（参考）</span>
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
              {reasoningContent}
            </div>
          ),
        }
      : null,
    ocrText.trim()
      ? {
          key: 'ocr-ref',
          label: (
            <Space size={6}>
              <FileTextOutlined style={{ color: '#0284c7' }} />
              <span>已识别 OCR 原文（图片模糊时可辅助核对数值）</span>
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
                color: '#334155',
              }}
            >
              {ocrText}
            </div>
          ),
        }
      : null,
  ].filter(Boolean) as NonNullable<React.ComponentProps<typeof Collapse>['items']>

  return (
    <Modal
      title={
        <Space size={10} wrap>
          <SplitCellsOutlined style={{ color: '#52c41a', fontSize: 18 }} />
          <span style={{ fontWeight: 600, fontSize: 16 }}>
            {isMultiMode ? '多份报告联合解读对照审改' : 'AI 解读对照原件审改'}
          </span>
          <span style={{ color: '#64748b', fontSize: 13 }}>
            - {titleSubtitle || (isMultiMode ? `共 ${reportList.length} 份报告` : report?.reportName || report?.alias || '体检报告')}
          </span>
          <Tag color="green" style={{ margin: 0 }}>
            {isMultiMode
              ? '左：多份报告原件自由切换 · 右：联合解读纯文本所见即所得'
              : '左：报告原件自由翻阅 · 右：微信纯文本所见即所得'}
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
              左侧切换各页报告原件时，右侧始终保持当前整份解读；确认后可一键保存并复制发微信群。
            </Text>
            {isDirty && (
              <Tag color="warning" style={{ margin: 0 }}>
                有未保存修改
              </Tag>
            )}
          </Space>

          <Space>
            {isDirty && (
              <Button
                icon={<UndoOutlined />}
                disabled={isBusy}
                onClick={handleReset}
              >
                还原修改
              </Button>
            )}
            <Button
              icon={<SaveOutlined />}
              loading={saving && !copying}
              disabled={!isDirty || isBusy}
              onClick={handleSaveOnly}
            >
              保存修改
            </Button>
            <Button
              type="primary"
              icon={<CopyOutlined />}
              loading={copying}
              disabled={!draftText.trim() || isBusy}
              onClick={handleSaveAndCopy}
            >
              {isDirty ? '保存并一键复制微信文本' : '一键复制微信文本'}
            </Button>
            <Button
              icon={<CloseOutlined />}
              disabled={isBusy}
              onClick={handleAttemptClose}
            >
              关闭
            </Button>
          </Space>
        </div>
      }
    >
      <div
        style={{
          height: '78vh',
          display: 'grid',
          gridTemplateColumns: 'minmax(380px, 47%) minmax(420px, 53%)',
          gap: 10,
          padding: 10,
        }}
      >
        {/* 左侧：独立原件阅读器（允许自由切换多附件/PDF翻页/放大旋转，不影响右侧解读） */}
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
              {isMultiMode
                ? '多份报告原件对照（切换报告不影响右侧解读）'
                : '报告原件自由对照（独立翻页不影响右侧解读）'}
            </Text>
            <Tag color="cyan" style={{ margin: 0, fontSize: 11 }}>
              支持多附件切换与缩放
            </Tag>
          </div>
          {isMultiMode && (
            <div
              style={{
                padding: '6px 12px',
                background: '#fff',
                borderBottom: '1px solid #e2e8f0',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flexShrink: 0,
                flexWrap: 'wrap',
              }}
            >
              <Text type="secondary" style={{ fontSize: 12, flexShrink: 0 }}>
                切换原件：
              </Text>
              <Select
                size="small"
                value={Math.min(activeReportIndex, reportList.length - 1)}
                style={{ minWidth: 200, maxWidth: 280 }}
                onChange={(val) => setActiveReportIndex(val)}
                options={reportList.map((item, idx) => {
                  const name = item.reportName || item.alias || `体检报告 ${idx + 1}`
                  const dt = item.reportTime || item.uploadTime || ''
                  return {
                    value: idx,
                    label: dt ? `报告 ${idx + 1} · ${dt} · ${name}` : `报告 ${idx + 1} · ${name}`,
                  }
                })}
              />
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  overflowX: 'auto',
                  flex: 1,
                  minWidth: 0,
                  padding: '2px 0',
                }}
              >
                {reportList.map((item, idx) => {
                  const isActive = idx === Math.min(activeReportIndex, reportList.length - 1)
                  const name = item.reportName || item.alias || `报告 ${idx + 1}`
                  const dt = item.reportTime || item.uploadTime || ''
                  return (
                    <Button
                      key={String(item.reportId ?? item.id ?? idx)}
                      size="small"
                      type={isActive ? 'primary' : 'default'}
                      onClick={() => setActiveReportIndex(idx)}
                      style={{ flexShrink: 0, fontSize: 12, borderRadius: 12 }}
                    >
                      {dt ? `${idx + 1}. ${dt}` : `${idx + 1}. ${name}`}
                    </Button>
                  )
                })}
              </div>
            </div>
          )}
          <div style={{ flex: 1, minHeight: 0 }}>
            <ReportAttachmentViewer
              visible={visible}
              report={activeReport}
              showAttachmentBar={true}
              enableArrowNavigation={false}
              height="100%"
            />
          </div>
        </div>

        {/* 右侧：微信群纯文本解读审改区 */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            minHeight: 0,
            minWidth: 0,
            background: '#fff',
            borderRadius: 8,
            border: '1px solid #e2e8f0',
            padding: 12,
            gap: 10,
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
            <Space size={8} wrap>
              <Text strong style={{ fontSize: 14 }}>
                解读报告编辑（微信群发送版）
              </Text>
              {isDirty ? (
                <Tag color="warning" style={{ margin: 0 }}>
                  待保存修改
                </Tag>
              ) : (
                <Tag color="success" style={{ margin: 0 }}>
                  已保存
                </Tag>
              )}
              {interpretationUpdatedAt && !isDirty && (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  更新于 {new Date(interpretationUpdatedAt).toLocaleString()}
                </Text>
              )}
            </Space>

            <Text type="secondary" style={{ fontSize: 12 }}>
              {draftText.trim().length} 字
            </Text>
          </div>

          {collapseItems.length > 0 && (
            <Collapse
              size="small"
              items={collapseItems}
              style={{ flexShrink: 0 }}
            />
          )}

          <TextArea
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            disabled={isBusy}
            placeholder="AI 生成的体检报告解读将在此展示（纯文本换行排版），您可一边核对左侧报告原件一边直接修改。"
            style={{
              flex: 1,
              minHeight: 0,
              resize: 'none',
              fontSize: 14,
              lineHeight: 1.8,
              padding: '12px 14px',
            }}
          />
        </div>
      </div>
    </Modal>
  )
}
