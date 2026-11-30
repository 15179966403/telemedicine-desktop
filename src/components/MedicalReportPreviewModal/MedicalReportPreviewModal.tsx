import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import {
  Modal,
  Watermark,
  Button,
  Space,
  Tag,
  Typography,
  Empty,
  Select,
  Tooltip,
  Spin,
  Alert,
} from 'antd'
import {
  FileProtectOutlined,
  SafetyCertificateOutlined,
  FilePdfOutlined,
  FileImageOutlined,
  ZoomInOutlined,
  ZoomOutOutlined,
  RotateRightOutlined,
  ReloadOutlined,
  LockOutlined,
  CloseOutlined,
  LeftOutlined,
  RightOutlined,
  DownloadOutlined,
  FolderOpenOutlined,
  ExportOutlined,
} from '@ant-design/icons'
import type { MedicalReport } from '@/types'
import { reportFileService, type ReportStatusResult } from '@/services'
import { useAuthStore } from '@/stores/authStore'
import { PdfViewer } from '@/components/PdfViewer'
import { API_BASE_URL } from '@/utils/constants'
import {
  detectBinaryFileKind,
  guessImageMimeFromUrl,
  isLocalFileSystemPath,
  normalizeReportFileUrls,
  resolveRemoteFileUrl,
} from '@/utils/helpers'

const { Text } = Typography

function extractFileExtensionLabel(url: string): string {
  const cleanPath = (url || '').split('#')[0].split('?')[0]
  if (/^data:([^;,]+)/i.test(cleanPath)) {
    const mime = cleanPath.match(/^data:image\/([a-z0-9+.-]+)/i)?.[1]
    return mime ? mime.toUpperCase() : '图片'
  }
  const fileName = cleanPath.split('/').pop() || cleanPath.split('\\').pop() || ''
  const dotIdx = fileName.lastIndexOf('.')
  if (dotIdx > 0 && dotIdx < fileName.length - 1) {
    const ext = fileName.slice(dotIdx + 1).toUpperCase()
    if (/^[A-Z0-9]{1,8}$/.test(ext)) {
      return ext
    }
  }
  return '文件'
}

export interface MedicalReportPreviewModalProps {
  visible: boolean
  report: MedicalReport | null
  onClose: () => void
  onDownloadReport?: (report: MedicalReport) => void
  onOpenReportFolder?: (report: MedicalReport) => void
  onOpenLocalFile?: (localPath: string) => void
  reportStatus?: ReportStatusResult | null
  isDownloading?: boolean
  isLocallyDownloaded?: boolean
  zIndex?: number
}

export const MedicalReportPreviewModal: React.FC<MedicalReportPreviewModalProps> = ({
  visible,
  report,
  onClose,
  onDownloadReport,
  onOpenReportFolder,
  onOpenLocalFile,
  reportStatus,
  isDownloading,
  isLocallyDownloaded,
  zIndex,
}) => {
  const [activeUrlIndex, setActiveUrlIndex] = useState(0)
  const [imageScale, setImageScale] = useState(1)
  const [imageRotation, setImageRotation] = useState(0)
  const [imageBlobUrl, setImageBlobUrl] = useState<string | null>(null)
  const [imageLoading, setImageLoading] = useState(false)
  const [imageError, setImageError] = useState<string | null>(null)
  const [probeState, setProbeState] = useState<{
    status: 'idle' | 'loading' | 'pdf' | 'image' | 'unsupported' | 'error'
    pdfBytes?: Uint8Array
    imageUrl?: string
    error?: string
  }>({ status: 'idle' })
  const [reloadSeed, setReloadSeed] = useState(0)
  const itemRefs = useRef<(HTMLElement | null)[]>([])

  const currentUser = useAuthStore(state => state.user)

  // 提取并规范化所有报告文件 URL（兼容数组、逗号拼接字符串与嵌套逗号字符串数组）
  const rawFileUrls = useMemo(() => {
    return normalizeReportFileUrls(report?.fileUrls)
  }, [report])

  const fileUrls = useMemo(() => {
    return rawFileUrls.map(url => resolveRemoteFileUrl(url, API_BASE_URL))
  }, [rawFileUrls])

  // 重置状态
  useEffect(() => {
    if (visible) {
      setActiveUrlIndex(0)
      setImageScale(1)
      setImageRotation(0)
    }
  }, [visible, report])

  // 键盘快捷键拦截（屏蔽 Ctrl+S 保存与 Ctrl+P 打印，同时支持左右方向键快捷翻页切换附件）
  useEffect(() => {
    if (!visible) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'p')) {
        e.preventDefault()
        e.stopPropagation()
      } else if (e.key === 'ArrowLeft') {
        setActiveUrlIndex(prev => {
          if (prev > 0) {
            setImageScale(1)
            setImageRotation(0)
            return prev - 1
          }
          return prev
        })
      } else if (e.key === 'ArrowRight') {
        setActiveUrlIndex(prev => {
          if (prev < fileUrls.length - 1) {
            setImageScale(1)
            setImageRotation(0)
            return prev + 1
          }
          return prev
        })
      }
    }

    window.addEventListener('keydown', handleKeyDown, true)
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [visible, fileUrls.length])

  // 当选中的附件变更时，自动平滑横向滚动，确保高亮项居中可见（支持 19+ 份超多附件）
  useEffect(() => {
    if (itemRefs.current[activeUrlIndex]) {
      itemRefs.current[activeUrlIndex]?.scrollIntoView({
        behavior: 'smooth',
        inline: 'center',
        block: 'nearest',
      })
    }
  }, [activeUrlIndex])

  const activeRawUrl = rawFileUrls[activeUrlIndex] || ''
  const activeUrl = fileUrls[activeUrlIndex] || ''

  const matchedLocalPath = useMemo(() => {
    const files = reportStatus?.files || []
    const matched =
      files.find(
        f =>
          f.exists &&
          Boolean(f.localPath) &&
          (f.url === activeRawUrl || f.url === activeUrl)
      ) ||
      (files[activeUrlIndex]?.exists && files[activeUrlIndex]?.localPath
        ? files[activeUrlIndex]
        : undefined)
    return matched?.localPath || ''
  }, [reportStatus, activeRawUrl, activeUrl, activeUrlIndex])

  const activePreviewSource = matchedLocalPath || activeUrl

  // 判断是否为图片
  const isImageFile = useMemo(() => {
    const target = activePreviewSource || activeUrl
    if (!target) return false
    if (/^data:image\//i.test(target)) return true
    const cleanUrl = target.split('#')[0].split('?')[0].toLowerCase()
    const imageExtensions = ['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.svg', '.webp']
    return imageExtensions.some(ext => cleanUrl.endsWith(ext))
  }, [activePreviewSource, activeUrl])

  // 判断是否为 PDF
  const isPdfFile = useMemo(() => {
    const target = activePreviewSource || activeUrl
    if (!target) return false
    const cleanUrl = target.split('#')[0].split('?')[0].toLowerCase()
    return cleanUrl.endsWith('.pdf')
  }, [activePreviewSource, activeUrl])

  const loadImageViaBytes = useCallback(async (source: string) => {
    const bytes = await reportFileService.getReportFileBytes(source)
    const detected = detectBinaryFileKind(bytes)
    const mimeType = detected.mimeType || guessImageMimeFromUrl(source) || 'image/png'
    return URL.createObjectURL(new Blob([bytes], { type: mimeType }))
  }, [])

  // 图片加载与本地/跨域兜底
  useEffect(() => {
    let cancelled = false
    let createdObjectUrl: string | null = null

    setImageBlobUrl(null)
    setImageError(null)
    setImageLoading(false)

    if (!visible || !activePreviewSource || !isImageFile) {
      return
    }

    if (isLocalFileSystemPath(activePreviewSource)) {
      setImageLoading(true)
      loadImageViaBytes(activePreviewSource)
        .then(objUrl => {
          if (cancelled) {
            URL.revokeObjectURL(objUrl)
            return
          }
          createdObjectUrl = objUrl
          setImageBlobUrl(objUrl)
        })
        .catch((err: any) => {
          if (!cancelled) {
            setImageError(err?.message || '图片加载失败，请重试或使用外部打开')
          }
        })
        .finally(() => {
          if (!cancelled) {
            setImageLoading(false)
          }
        })
    }

    return () => {
      cancelled = true
      if (createdObjectUrl) {
        URL.revokeObjectURL(createdObjectUrl)
      }
    }
  }, [visible, activePreviewSource, isImageFile, reloadSeed, loadImageViaBytes])

  const handleImageTagError = useCallback(async () => {
    if (!activePreviewSource || imageBlobUrl || imageLoading) return
    try {
      setImageLoading(true)
      setImageError(null)
      const objUrl = await loadImageViaBytes(activePreviewSource)
      setImageBlobUrl(objUrl)
    } catch (err: any) {
      setImageError(err?.message || '图片加载失败，请尝试重新加载或外部打开')
    } finally {
      setImageLoading(false)
    }
  }, [activePreviewSource, imageBlobUrl, imageLoading, loadImageViaBytes])

  useEffect(() => {
    return () => {
      if (imageBlobUrl) {
        URL.revokeObjectURL(imageBlobUrl)
      }
    }
  }, [imageBlobUrl])

  // 无后缀 / 动态接口附件：通过后端安全读取二进制并根据魔数自动识别 PDF 或图片（禁止使用受 CSP 拦截的 iframe）
  useEffect(() => {
    let cancelled = false
    let createdObjectUrl: string | null = null

    if (!visible || !activePreviewSource || isPdfFile || isImageFile) {
      setProbeState({ status: 'idle' })
      return
    }

    setProbeState({ status: 'loading' })

    reportFileService
      .getReportFileBytes(activePreviewSource)
      .then((bytes: Uint8Array) => {
        if (cancelled) return
        const detected = detectBinaryFileKind(bytes)
        if (detected.kind === 'pdf') {
          setProbeState({ status: 'pdf', pdfBytes: bytes })
          return
        }
        if (detected.kind === 'image') {
          const objUrl = URL.createObjectURL(
            new Blob([bytes], { type: detected.mimeType || 'image/png' })
          )
          createdObjectUrl = objUrl
          setProbeState({ status: 'image', imageUrl: objUrl })
          return
        }
        setProbeState({ status: 'unsupported' })
      })
      .catch((err: any) => {
        if (!cancelled) {
          setProbeState({
            status: 'error',
            error: err?.message || '报告附件加载失败，请重试或使用浏览器打开',
          })
        }
      })

    return () => {
      cancelled = true
      if (createdObjectUrl) {
        URL.revokeObjectURL(createdObjectUrl)
      }
    }
  }, [visible, activePreviewSource, isPdfFile, isImageFile, reloadSeed])

  const handleOpenExternal = useCallback(() => {
    const target = matchedLocalPath || activeUrl
    if (!target) return
    if (matchedLocalPath && onOpenLocalFile) {
      onOpenLocalFile(matchedLocalPath)
      return
    }
    reportFileService.openExternalUrl(target).catch(() => {})
  }, [matchedLocalPath, activeUrl, onOpenLocalFile])

  const renderFallbackActions = useCallback(
    () => (
      <Space wrap>
        {matchedLocalPath && (
          <Button
            size="small"
            icon={<FolderOpenOutlined />}
            onClick={() =>
              onOpenLocalFile
                ? onOpenLocalFile(matchedLocalPath)
                : reportFileService.openLocalFile(matchedLocalPath)
            }
          >
            用系统默认程序打开
          </Button>
        )}
        {activeUrl && (
          <Button
            size="small"
            icon={<ExportOutlined />}
            onClick={handleOpenExternal}
          >
            在浏览器中打开
          </Button>
        )}
        {report && onDownloadReport && (
          <Button
            size="small"
            icon={<DownloadOutlined />}
            loading={isDownloading}
            onClick={() => onDownloadReport(report)}
          >
            下载归档至电脑
          </Button>
        )}
      </Space>
    ),
    [matchedLocalPath, activeUrl, report, isDownloading, onDownloadReport, onOpenLocalFile, handleOpenExternal]
  )

  // 生成防拍摄安全动态盲水印
  const watermarkText = useMemo(() => {
    const doctorName = currentUser?.name || currentUser?.username || '医生'
    const phone = currentUser?.phone || currentUser?.phonenumber || ''
    const phoneTail = phone.length >= 4 ? `尾号${phone.slice(-4)}` : ''
    const dateStr = new Date().toLocaleDateString()
    return [
      `${doctorName} ${phoneTail}`,
      `${dateStr} 内部诊阅`,
      '严禁拍照与外传',
    ]
  }, [currentUser])

  // 报告类型标签
  const getReportTypeTag = (type?: number | string) => {
    const num = Number(type)
    switch (num) {
      case 2:
        return <Tag color="blue">理化指标</Tag>
      case 3:
        return <Tag color="orange">免回复记录</Tag>
      default:
        return <Tag color="green">体检报告</Tag>
    }
  }

  return (
    <Modal
      title={
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingRight: 24 }}>
          <Space>
            <FileProtectOutlined style={{ color: '#52c41a', fontSize: 18 }} />
            <span style={{ fontWeight: 600, fontSize: 16 }}>
              体检报告在线预览
            </span>
            <span style={{ color: '#666', fontSize: 14 }}>
              - {report?.reportName || report?.alias || '体检报告原件'}
            </span>
            {getReportTypeTag(report?.reportType)}
            <Tag color="cyan" icon={<SafetyCertificateOutlined />}>
              纯内存安全阅览 · 动态防拍照水印
            </Tag>
          </Space>
        </div>
      }
      open={visible}
      onCancel={onClose}
      zIndex={zIndex}
      width={1020}
      style={{ top: 16 }}
      styles={{
        body: {
          padding: 0,
          background: '#f0f2f5',
          overflow: 'hidden',
          borderRadius: 8,
        },
      }}
      footer={[
        <div
          key="footer"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            width: '100%',
          }}
        >
          <Space size="middle">
            <Space size="small">
              <LockOutlined style={{ color: '#52c41a' }} />
              <Text type="secondary" style={{ fontSize: 12 }}>
                已添加防拍照溯源盲水印。查阅完毕关闭窗口即释放内存。
              </Text>
            </Space>

            {report && onDownloadReport && (
              <Button
                size="small"
                icon={<DownloadOutlined />}
                loading={isDownloading}
                onClick={() => onDownloadReport(report)}
              >
                {isLocallyDownloaded ? '重新归档至电脑' : '下载归档至电脑'}
              </Button>
            )}

            {report && isLocallyDownloaded && onOpenReportFolder && (
              <Button
                size="small"
                icon={<FolderOpenOutlined />}
                onClick={() => onOpenReportFolder(report)}
              >
                打开本地归档目录
              </Button>
            )}
          </Space>

          <Button type="primary" icon={<CloseOutlined />} onClick={onClose}>
            完成查阅并关闭
          </Button>
        </div>,
      ]}
    >
      <div style={{ display: 'flex', flexDirection: 'column', height: '76vh' }}>
        {/* 多附件切换导航栏（解决19+超多附件溢出，支持平滑横向滚动、左右按键翻页与下拉直达） */}
        {fileUrls.length > 1 && (
          <div
            style={{
              padding: '6px 12px',
              background: '#fff',
              borderBottom: '1px solid #e8e8e8',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              minWidth: 0,
            }}
          >
            {/* 左侧：翻页与快速跳转 */}
            <Space size={4} style={{ flexShrink: 0 }}>
              <Tooltip title="上一份附件 (或按键盘 ← 键)">
                <Button
                  size="small"
                  icon={<LeftOutlined />}
                  disabled={activeUrlIndex === 0}
                  onClick={() => {
                    setActiveUrlIndex(prev => Math.max(0, prev - 1))
                    setImageScale(1)
                    setImageRotation(0)
                  }}
                />
              </Tooltip>
              <Select
                size="small"
                value={activeUrlIndex}
                style={{ width: 145 }}
                onChange={val => {
                  setActiveUrlIndex(val)
                  setImageScale(1)
                  setImageRotation(0)
                }}
                options={fileUrls.map((url, idx) => {
                  const ext = extractFileExtensionLabel(url)
                  return {
                    value: idx,
                    label: `第 ${idx + 1}/${fileUrls.length} 份 (${ext})`,
                  }
                })}
              />
              <Tooltip title="下一份附件 (或按键盘 → 键)">
                <Button
                  size="small"
                  icon={<RightOutlined />}
                  disabled={activeUrlIndex >= fileUrls.length - 1}
                  onClick={() => {
                    setActiveUrlIndex(prev => Math.min(fileUrls.length - 1, prev + 1))
                    setImageScale(1)
                    setImageRotation(0)
                  }}
                />
              </Tooltip>
            </Space>

            {/* 中间：横向滚动附件药丸按钮列表（自适应 19+ 份超长附件列表） */}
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
              {fileUrls.map((url, idx) => {
                const ext = extractFileExtensionLabel(url)
                const isPdf = ext === 'PDF'
                const isActive = idx === activeUrlIndex

                return (
                  <Button
                    key={idx}
                    ref={el => {
                      itemRefs.current[idx] = el
                    }}
                    size="small"
                    type={isActive ? 'primary' : 'default'}
                    icon={
                      isPdf ? (
                        <FilePdfOutlined style={{ color: isActive ? '#fff' : '#ff4d4f' }} />
                      ) : (
                        <FileImageOutlined style={{ color: isActive ? '#fff' : '#1890ff' }} />
                      )
                    }
                    onClick={() => {
                      setActiveUrlIndex(idx)
                      setImageScale(1)
                      setImageRotation(0)
                    }}
                    style={{
                      flexShrink: 0,
                      fontWeight: isActive ? 600 : 400,
                      fontSize: 12,
                      borderRadius: 14,
                    }}
                  >
                    附件 {idx + 1} ({ext})
                  </Button>
                )
              })}
            </div>

            {/* 右侧：统计标签 */}
            <Tag color="blue" style={{ flexShrink: 0, margin: 0 }}>
              共 {fileUrls.length} 份
            </Tag>
          </div>
        )}

        {/* 报告主体内容区域（包裹合规水印） */}
        <Watermark
          content={watermarkText}
          gap={[100, 100]}
          font={{ color: 'rgba(0, 0, 0, 0.11)', fontSize: 14 }}
          style={{
            flex: 1,
            minHeight: 0,
            width: '100%',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <div
            style={{
              flex: 1,
              minHeight: 0,
              height: '100%',
              width: '100%',
              position: 'relative',
            }}
            onContextMenu={e => e.preventDefault()}
          >
            {fileUrls.length === 0 ? (
              <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#fff' }}>
                <Empty description="该体检报告记录未包含有效报告原件文件" />
              </div>
            ) : isPdfFile || probeState.status === 'pdf' ? (
              // 1. PDF 报告：通过 Mozilla PDF.js 内存解析渲染，支持无后缀魔数探测与本地已归档原件
              <div style={{ height: '100%', width: '100%', background: '#525659' }}>
                <PdfViewer
                  fileUrl={probeState.status === 'pdf' ? undefined : activePreviewSource}
                  fileData={probeState.status === 'pdf' ? probeState.pdfBytes : undefined}
                  title="体检报告阅读器"
                  fallbackActions={renderFallbackActions()}
                  height="100%"
                />
              </div>
            ) : isImageFile || probeState.status === 'image' ? (
              // 2. 图片报告/化验单照片：提供无极放大、缩小、旋转及后端二进制代理兜底
              <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: '#262626' }}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'center',
                    alignItems: 'center',
                    gap: 12,
                    padding: '8px 16px',
                    background: '#1f1f1f',
                    borderBottom: '1px solid #333',
                  }}
                >
                  <Tooltip title="放大 (+25%)">
                    <Button
                      size="small"
                      ghost
                      icon={<ZoomInOutlined />}
                      onClick={() => setImageScale(s => Math.min(s + 0.25, 3.5))}
                    >
                      放大
                    </Button>
                  </Tooltip>
                  <span style={{ color: '#fff', fontSize: 12, minWidth: 44, textAlign: 'center' }}>
                    {Math.round(imageScale * 100)}%
                  </span>
                  <Tooltip title="缩小 (-25%)">
                    <Button
                      size="small"
                      ghost
                      icon={<ZoomOutOutlined />}
                      onClick={() => setImageScale(s => Math.max(s - 0.25, 0.4))}
                    >
                      缩小
                    </Button>
                  </Tooltip>
                  <Tooltip title="顺时针旋转 90 度">
                    <Button
                      size="small"
                      ghost
                      icon={<RotateRightOutlined />}
                      onClick={() => setImageRotation(r => (r + 90) % 360)}
                    >
                      旋转
                    </Button>
                  </Tooltip>
                  <Tooltip title="恢复原始尺寸与角度">
                    <Button
                      size="small"
                      ghost
                      icon={<ReloadOutlined />}
                      onClick={() => {
                        setImageScale(1)
                        setImageRotation(0)
                      }}
                    >
                      重置
                    </Button>
                  </Tooltip>
                </div>

                <div
                  style={{
                    flex: 1,
                    minHeight: 0,
                    overflow: 'auto',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: 24,
                  }}
                >
                  {imageLoading ? (
                    <Spin tip="正在安全加载图片附件..." />
                  ) : imageError ? (
                    <Alert
                      type="error"
                      showIcon
                      message="图片报告加载失败"
                      description={imageError}
                      action={
                        <Space direction="vertical" size={8}>
                          <Button
                            size="small"
                            danger
                            icon={<ReloadOutlined />}
                            onClick={() => setReloadSeed(s => s + 1)}
                          >
                            重试加载
                          </Button>
                          {renderFallbackActions()}
                        </Space>
                      }
                    />
                  ) : (
                    (() => {
                      const imgSrc =
                        probeState.status === 'image'
                          ? probeState.imageUrl
                          : imageBlobUrl ||
                            (isLocalFileSystemPath(activePreviewSource) ? '' : activePreviewSource)
                      if (!imgSrc) {
                        return <Spin tip="正在准备图片资源..." />
                      }
                      return (
                        <img
                          src={imgSrc}
                          alt="体检报告附件"
                          draggable={false}
                          onContextMenu={e => e.preventDefault()}
                          onError={handleImageTagError}
                          style={{
                            maxWidth: '100%',
                            maxHeight: '100%',
                            transform: `scale(${imageScale}) rotate(${imageRotation}deg)`,
                            transition: 'transform 0.2s ease',
                            boxShadow: '0 4px 20px rgba(0,0,0,0.5)',
                            borderRadius: 4,
                            userSelect: 'none',
                          }}
                        />
                      )
                    })()
                  )}
                </div>
              </div>
            ) : probeState.status === 'loading' || probeState.status === 'idle' ? (
              <div
                style={{
                  height: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: '#fafafa',
                }}
              >
                <Spin size="large" tip="正在识别并安全加载报告原件..." />
              </div>
            ) : probeState.status === 'error' ? (
              <div
                style={{
                  height: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 32,
                  background: '#fff',
                }}
              >
                <Alert
                  type="error"
                  showIcon
                  message="报告原件加载失败"
                  description={probeState.error}
                  action={
                    <Space direction="vertical" size={8}>
                      <Button
                        size="small"
                        danger
                        icon={<ReloadOutlined />}
                        onClick={() => setReloadSeed(s => s + 1)}
                      >
                        重试加载
                      </Button>
                      {renderFallbackActions()}
                    </Space>
                  }
                />
              </div>
            ) : (
              // 3. 非 PDF/图片的通用附件：提示并提供系统程序/浏览器打开与本地归档选项（避免 iframe 白屏）
              <div
                style={{
                  height: '100%',
                  width: '100%',
                  background: '#fff',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 32,
                }}
              >
                <Alert
                  type="info"
                  showIcon
                  message="当前附件格式暂不支持内嵌预览"
                  description="该报告文件不是标准 PDF 或图片格式，您可以直接通过系统默认程序、浏览器查看，或下载归档至本地电脑后打开。"
                  action={
                    <Space direction="vertical" size={8}>
                      <Button
                        size="small"
                        icon={<ReloadOutlined />}
                        onClick={() => setReloadSeed(s => s + 1)}
                      >
                        重新识别
                      </Button>
                      {renderFallbackActions()}
                    </Space>
                  }
                />
              </div>
            )}
          </div>
        </Watermark>
      </div>
    </Modal>
  )
}
