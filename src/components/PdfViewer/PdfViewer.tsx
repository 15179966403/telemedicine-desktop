import React, { useState, useEffect, useRef, useCallback } from 'react'
import { Spin, Button, Space, Tooltip, Tag, Alert, Watermark } from 'antd'
import {
  ZoomInOutlined,
  ZoomOutOutlined,
  RotateRightOutlined,
  ReloadOutlined,
  ColumnWidthOutlined,
  FilePdfOutlined,
} from '@ant-design/icons'
import * as pdfjsLib from 'pdfjs-dist'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { ReportFileService } from '@/services/reportFileService'

if (typeof window !== 'undefined') {
  pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl
}

export interface PdfViewerProps {
  fileUrl?: string
  fileData?: Uint8Array | null
  title?: string
  fallbackActions?: React.ReactNode
  watermarkText?: string | string[]
  height?: string | number
  className?: string
  style?: React.CSSProperties
}

interface PageItemProps {
  pdfDoc: PDFDocumentProxy
  pageNum: number
  scale: number
  rotation: number
  baseSize: { width: number; height: number }
  scrollRoot: HTMLDivElement | null
}

// 视口虚拟化单页渲染组件：仅渲染视口及上下 600px 缓冲区内的页面，离屏自动释放高分屏 Canvas 显存
const PdfPageItem: React.FC<PageItemProps> = React.memo(
  ({ pdfDoc, pageNum, scale, rotation, baseSize, scrollRoot }) => {
    const wrapperRef = useRef<HTMLDivElement | null>(null)
    const canvasRef = useRef<HTMLCanvasElement | null>(null)
    const renderTaskRef = useRef<any>(null)
    // 首屏前 2 页立即激活渲染，其余页面通过 IntersectionObserver 按需激活
    const [inViewport, setInViewport] = useState(() => pageNum <= 2)
    const [pageLoading, setPageLoading] = useState(false)
    const [pageError, setPageError] = useState<string | null>(null)
    const [retryToken, setRetryToken] = useState(0)

    const swapped = rotation % 180 !== 0
    const estWidth = Math.max(240, Math.floor((swapped ? baseSize.height : baseSize.width) * scale))
    const estHeight = Math.max(200, Math.floor((swapped ? baseSize.width : baseSize.height) * scale))
    const [boxSize, setBoxSize] = useState<{ width: number; height: number } | null>(null)

    useEffect(() => {
      setBoxSize(null)
    }, [pdfDoc, scale, rotation])

    useEffect(() => {
      const node = wrapperRef.current
      if (!node || typeof IntersectionObserver === 'undefined') {
        setInViewport(true)
        return
      }
      const observer = new IntersectionObserver(
        entries => {
          for (const entry of entries) {
            if (entry.target === node) {
              setInViewport(entry.isIntersecting)
            }
          }
        },
        {
          root: scrollRoot,
          rootMargin: '600px 0px',
          threshold: 0,
        }
      )
      observer.observe(node)
      return () => observer.disconnect()
    }, [scrollRoot])

    useEffect(() => {
      if (!inViewport) {
        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel()
          } catch {}
          renderTaskRef.current = null
        }
        if (canvasRef.current) {
          canvasRef.current.width = 0
          canvasRef.current.height = 0
        }
        return
      }

      let isCancelled = false

      const renderPage = async () => {
        try {
          setPageLoading(true)
          setPageError(null)
          const page: PDFPageProxy = await pdfDoc.getPage(pageNum)
          if (isCancelled || !canvasRef.current) return

          const canvas = canvasRef.current
          const context = canvas.getContext('2d', { alpha: false })
          if (!context) throw new Error('无法初始化 PDF 画布上下文')

          const effectiveRotation = (((page.rotate || 0) + rotation) % 360 + 360) % 360
          const viewport = page.getViewport({ scale, rotation: effectiveRotation })
          const cssW = Math.floor(viewport.width)
          const cssH = Math.floor(viewport.height)
          setBoxSize({ width: cssW, height: cssH })

          const dpr = window.devicePixelRatio || 1
          canvas.width = Math.floor(viewport.width * dpr)
          canvas.height = Math.floor(viewport.height * dpr)
          canvas.style.width = `${cssW}px`
          canvas.style.height = `${cssH}px`

          context.imageSmoothingEnabled = true
          context.imageSmoothingQuality = 'high'
          context.scale(dpr, dpr)

          if (renderTaskRef.current) {
            try {
              renderTaskRef.current.cancel()
            } catch {}
          }

          const task = page.render({ canvasContext: context, viewport })
          renderTaskRef.current = task
          await task.promise
          if (!isCancelled) setPageLoading(false)
        } catch (err: any) {
          if (isCancelled || err?.name === 'RenderingCancelledException') return
          setPageError(err?.message || `第 ${pageNum} 页渲染失败`)
          setPageLoading(false)
        }
      }

      renderPage()

      return () => {
        isCancelled = true
        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel()
          } catch {}
        }
      }
    }, [inViewport, pdfDoc, pageNum, scale, rotation, retryToken])

    const displayW = boxSize?.width ?? estWidth
    const displayH = boxSize?.height ?? estHeight

    return (
      <div
        ref={wrapperRef}
        style={{
          position: 'relative',
          marginBottom: 16,
          boxShadow: '0 4px 16px rgba(0, 0, 0, 0.15)',
          borderRadius: 4,
          overflow: 'hidden',
          background: '#fff',
          width: displayW,
          height: displayH,
          marginLeft: 'auto',
          marginRight: 'auto',
        }}
      >
        {inViewport ? (
          <canvas ref={canvasRef} style={{ display: 'block' }} />
        ) : null}

        {(pageLoading || !inViewport) && !pageError && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              background: inViewport ? 'rgba(255, 255, 255, 0.7)' : '#f8fafc',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              zIndex: 2,
            }}
          >
            {inViewport ? (
              <Spin size="small" />
            ) : (
              <span style={{ color: '#94a3b8', fontSize: 12 }}>第 {pageNum} 页</span>
            )}
          </div>
        )}

        {pageError && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              background: 'rgba(255, 255, 255, 0.96)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 16,
              gap: 8,
              zIndex: 3,
              textAlign: 'center',
            }}
          >
            <Alert
              type="warning"
              showIcon
              message={`第 ${pageNum} 页渲染失败`}
              description={pageError}
              action={
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  onClick={() => setRetryToken(prev => prev + 1)}
                >
                  重试本页
                </Button>
              }
            />
          </div>
        )}

        <div
          style={{
            position: 'absolute',
            bottom: 6,
            right: 10,
            background: 'rgba(0, 0, 0, 0.45)',
            color: '#fff',
            padding: '2px 8px',
            borderRadius: 10,
            fontSize: 11,
            pointerEvents: 'none',
          }}
        >
          第 {pageNum} 页
        </div>
      </div>
    )
  }
)

export const PdfViewer: React.FC<PdfViewerProps> = ({
  fileUrl,
  fileData,
  title = 'PDF 阅读器',
  fallbackActions,
  watermarkText,
  height = '100%',
  className,
  style,
}) => {
  const [loading, setLoading] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null)
  const [numPages, setNumPages] = useState<number>(0)
  const [baseSize, setBaseSize] = useState<{ width: number; height: number }>({
    width: 595,
    height: 842,
  })
  const [scale, setScale] = useState<number>(1.15)
  const [rotation, setRotation] = useState<number>(0)

  const containerRef = useRef<HTMLDivElement | null>(null)
  const loadSeqRef = useRef(0)
  const loadingTaskRef = useRef<any>(null)
  const pdfDocRef = useRef<PDFDocumentProxy | null>(null)
  const reportFileService = ReportFileService.getInstance()

  const loadPdf = useCallback(async () => {
    if (!fileUrl && !fileData) {
      loadSeqRef.current += 1
      if (pdfDocRef.current) {
        pdfDocRef.current.destroy().catch(() => {})
        pdfDocRef.current = null
      }
      setPdfDoc(null)
      setNumPages(0)
      setErrorMsg(null)
      return
    }

    const seq = ++loadSeqRef.current
    if (loadingTaskRef.current) {
      try {
        loadingTaskRef.current.destroy()
      } catch {}
      loadingTaskRef.current = null
    }

    try {
      setLoading(true)
      setErrorMsg(null)

      const bytes = fileData
        ? fileData
        : fileUrl
          ? await reportFileService.getPdfFileBytes(fileUrl)
          : null

      if (seq !== loadSeqRef.current || !bytes) return
      if (bytes.length === 0) throw new Error('未获取到有效的 PDF 数据流')

      const loadingTask = pdfjsLib.getDocument({
        data: new Uint8Array(bytes),
        cMapUrl: '/pdfjs/cmaps/',
        cMapPacked: true,
        standardFontDataUrl: '/pdfjs/standard_fonts/',
      })
      loadingTaskRef.current = loadingTask

      const doc = await loadingTask.promise
      if (seq !== loadSeqRef.current) {
        doc.destroy().catch(() => {})
        return
      }

      try {
        const firstPage = await doc.getPage(1)
        const vp = firstPage.getViewport({ scale: 1, rotation: firstPage.rotate || 0 })
        if (vp.width > 0 && vp.height > 0) {
          setBaseSize({ width: vp.width, height: vp.height })
        }
      } catch {
        // fallback A4 size
      }

      if (pdfDocRef.current && pdfDocRef.current !== doc) {
        pdfDocRef.current.destroy().catch(() => {})
      }
      pdfDocRef.current = doc
      setPdfDoc(doc)
      setNumPages(doc.numPages)
    } catch (err: any) {
      if (seq !== loadSeqRef.current) return
      setErrorMsg(err?.message || 'PDF 解析失败，请重试')
    } finally {
      if (seq === loadSeqRef.current) setLoading(false)
    }
  }, [fileUrl, fileData, reportFileService])

  useEffect(() => {
    loadPdf()
    return () => {
      loadSeqRef.current += 1
      if (loadingTaskRef.current) {
        try {
          loadingTaskRef.current.destroy()
        } catch {}
        loadingTaskRef.current = null
      }
      if (pdfDocRef.current) {
        pdfDocRef.current.destroy().catch(() => {})
        pdfDocRef.current = null
      }
    }
  }, [loadPdf])

  const handleFitWidth = async () => {
    if (!pdfDoc || !containerRef.current) return
    try {
      const page = await pdfDoc.getPage(1)
      const viewport = page.getViewport({ scale: 1, rotation })
      const containerWidth = containerRef.current.clientWidth - 48
      if (containerWidth > 0 && viewport.width > 0) {
        const fitScale = Number((containerWidth / viewport.width).toFixed(2))
        setScale(Math.max(0.5, Math.min(fitScale, 3.0)))
      }
    } catch {}
  }

  const docKey = pdfDoc?.fingerprints?.[0] || 'doc'

  const content = (
    <div
      ref={containerRef}
      style={{
        flex: 1,
        overflow: 'auto',
        background: '#525659',
        padding: '20px 16px',
        textAlign: 'center',
        position: 'relative',
      }}
    >
      {loading ? (
        <div
          style={{
            height: 360,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#fff',
          }}
        >
          <Spin size="large" />
          <div style={{ marginTop: 16, fontSize: 13, color: '#e6f7ff' }}>
            正在解析 PDF 文档，请稍候...
          </div>
        </div>
      ) : errorMsg ? (
        <div style={{ maxWidth: 500, margin: '60px auto' }}>
          <Alert
            type="error"
            showIcon
            message="PDF 预览失败"
            description={
              <div>
                <p style={{ margin: '4px 0' }}>{errorMsg}</p>
                <p style={{ margin: '4px 0', fontSize: 12, color: '#8c8c8c' }}>
                  提示：您可以点击下方重新尝试，或直接使用【在浏览器中打开】/【下载发客户】。
                </p>
              </div>
            }
            action={
              <Space direction="vertical" size={6}>
                <Button size="small" danger icon={<ReloadOutlined />} onClick={loadPdf}>
                  重试加载
                </Button>
                {fallbackActions}
              </Space>
            }
          />
        </div>
      ) : pdfDoc && numPages > 0 ? (
        <div style={{ display: 'inline-block' }}>
          {Array.from({ length: numPages }, (_, i) => i + 1).map(pageNum => (
            <PdfPageItem
              key={`${docKey}-p${pageNum}`}
              pdfDoc={pdfDoc}
              pageNum={pageNum}
              scale={scale}
              rotation={rotation}
              baseSize={baseSize}
              scrollRoot={containerRef.current}
            />
          ))}
        </div>
      ) : (
        <div style={{ color: '#fff', marginTop: 80 }}>暂无 PDF 数据</div>
      )}
    </div>
  )

  return (
    <div
      className={className}
      style={{
        display: 'flex',
        flexDirection: 'column',
        height,
        background: '#323639',
        borderRadius: 4,
        overflow: 'hidden',
        position: 'relative',
        ...style,
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '6px 14px',
          background: '#1f1f1f',
          borderBottom: '1px solid #383838',
          color: '#fff',
          zIndex: 10,
          flexShrink: 0,
        }}
      >
        <Space size="small">
          <FilePdfOutlined style={{ color: '#ff4d4f', fontSize: 16 }} />
          <span style={{ fontSize: 13, fontWeight: 500 }}>{title}</span>
          {numPages > 0 && (
            <Tag color="blue" style={{ margin: 0 }}>
              共 {numPages} 页
            </Tag>
          )}
        </Space>

        <Space size="middle">
          <Space.Compact size="small">
            <Tooltip title="缩小 (-15%)">
              <Button
                ghost
                icon={<ZoomOutOutlined />}
                disabled={scale <= 0.5 || !pdfDoc}
                onClick={() => setScale(prev => Math.max(Number((prev - 0.15).toFixed(2)), 0.5))}
              />
            </Tooltip>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '0 10px',
                color: '#fff',
                fontSize: 12,
                minWidth: 50,
                background: '#2b2b2b',
                userSelect: 'none',
              }}
            >
              {Math.round(scale * 100)}%
            </span>
            <Tooltip title="放大 (+15%)">
              <Button
                ghost
                icon={<ZoomInOutlined />}
                disabled={scale >= 3.0 || !pdfDoc}
                onClick={() => setScale(prev => Math.min(Number((prev + 0.15).toFixed(2)), 3.0))}
              />
            </Tooltip>
          </Space.Compact>

          <Tooltip title="适应窗口宽度">
            <Button
              size="small"
              ghost
              icon={<ColumnWidthOutlined />}
              disabled={!pdfDoc}
              onClick={handleFitWidth}
            >
              适应宽度
            </Button>
          </Tooltip>

          <Tooltip title="顺时针旋转 90 度">
            <Button
              size="small"
              ghost
              icon={<RotateRightOutlined />}
              disabled={!pdfDoc}
              onClick={() => setRotation(prev => (prev + 90) % 360)}
            >
              旋转
            </Button>
          </Tooltip>

          <Tooltip title="重置尺寸与方向">
            <Button
              size="small"
              ghost
              icon={<ReloadOutlined />}
              disabled={!pdfDoc}
              onClick={() => {
                setScale(1.15)
                setRotation(0)
              }}
            >
              重置
            </Button>
          </Tooltip>
        </Space>
      </div>

      {watermarkText ? (
        <Watermark
          content={watermarkText}
          gap={[100, 100]}
          font={{ color: 'rgba(0, 0, 0, 0.12)', fontSize: 14 }}
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            height: '100%',
            minHeight: 0,
          }}
        >
          {content}
        </Watermark>
      ) : (
        content
      )}
    </div>
  )
}
