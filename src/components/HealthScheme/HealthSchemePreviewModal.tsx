import React, { useState, useEffect, useCallback } from 'react'
import { Modal, Button, Space, Tag, Empty, message, Tooltip } from 'antd'
import {
  FilePdfOutlined,
  DownloadOutlined,
  EditOutlined,
  ExportOutlined,
  CheckCircleOutlined,
  SyncOutlined,
  FolderOpenOutlined,
} from '@ant-design/icons'
import type { HealthSchemeRecord } from '@/types'
import { ReportFileService, SchemeStatusResult } from '@/services/reportFileService'
import { PdfViewer } from '@/components/PdfViewer'
import {
  buildSchemeStorageParams,
  downloadAndArchiveScheme,
  openSchemeLocalFolder,
  renderSchemeAuditTag,
  type SchemeCustomerContext,
} from './schemeHelpers'

export interface HealthSchemePreviewModalProps {
  visible: boolean
  schemeRecord: HealthSchemeRecord | null
  customer?: SchemeCustomerContext | null
  onClose: () => void
  onEdit?: (record: HealthSchemeRecord) => void
  onDownloadSuccess?: (schemeId: string | number) => void
}

export const HealthSchemePreviewModal: React.FC<HealthSchemePreviewModalProps> = ({
  visible,
  schemeRecord,
  customer,
  onClose,
  onEdit,
  onDownloadSuccess,
}) => {
  const [downloading, setDownloading] = useState(false)
  const [localDownloadCount, setLocalDownloadCount] = useState<number | null>(null)
  const [localStatus, setLocalStatus] = useState<SchemeStatusResult | null>(null)

  const activePdfUrl = schemeRecord?.doctorFileUrl || schemeRecord?.fileUrl || ''
  const displayDownloadCount =
    localDownloadCount !== null ? localDownloadCount : schemeRecord?.doctorDownload || 0
  const custName =
    schemeRecord?.customerName || schemeRecord?.userName || customer?.customerName || '客户'

  const checkStatus = useCallback(async () => {
    if (!schemeRecord?.id) return
    try {
      const st = await ReportFileService.getInstance().checkSchemeStatus(
        buildSchemeStorageParams(schemeRecord, customer)
      )
      setLocalStatus(st)
    } catch {
      // ignore
    }
  }, [schemeRecord, customer])

  useEffect(() => {
    if (visible && schemeRecord) {
      checkStatus()
    } else {
      setLocalStatus(null)
      setLocalDownloadCount(null)
    }
  }, [visible, schemeRecord, checkStatus])

  const handleOpenFolder = async () => {
    if (!schemeRecord) return
    try {
      await openSchemeLocalFolder(schemeRecord, customer, localStatus)
    } catch {
      message.error('定位本地文件失败')
    }
  }

  const handleDownloadAndRecord = async () => {
    if (!schemeRecord || !activePdfUrl) {
      message.warning('该方案暂无有效 PDF 文件地址')
      return
    }
    try {
      setDownloading(true)
      await downloadAndArchiveScheme(schemeRecord, customer, activePdfUrl)
      if (schemeRecord.id) {
        setLocalDownloadCount((schemeRecord.doctorDownload || 0) + 1)
        onDownloadSuccess?.(schemeRecord.id)
      }
      await checkStatus()
      message.success('方案已保存至客户专属文件夹，并已记录系统下载计数！')
    } catch (err) {
      message.error(`下载失败: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setDownloading(false)
    }
  }

  const handleClose = () => {
    setLocalDownloadCount(null)
    onClose()
  }

  return (
    <Modal
      title={
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingRight: 24 }}>
          <Space>
            <FilePdfOutlined style={{ color: '#ff4d4f', fontSize: 18 }} />
            <span style={{ fontWeight: 600, fontSize: 16 }}>健管方案预览</span>
            <Tag color="blue">{custName}</Tag>
            {renderSchemeAuditTag(schemeRecord?.auditStatus, true)}
            {localStatus?.exists && (
              <Tag color="success">
                <CheckCircleOutlined /> 本地已就绪
              </Tag>
            )}
            <Tag color="purple">
              已下载: <b>{displayDownloadCount}</b> 次
            </Tag>
          </Space>
          <Space>
            {localStatus?.exists && (
              <Tooltip title="在 Windows 资源管理器中高亮定位该方案文件">
                <Button type="link" size="small" icon={<FolderOpenOutlined />} onClick={handleOpenFolder}>
                  定位文件
                </Button>
              </Tooltip>
            )}
            {activePdfUrl && (
              <Tooltip title="在独立浏览器窗口打开">
                <Button
                  type="link"
                  size="small"
                  icon={<ExportOutlined />}
                  onClick={() => window.open(activePdfUrl, '_blank')}
                >
                  外跳打开
                </Button>
              </Tooltip>
            )}
          </Space>
        </div>
      }
      open={visible}
      onCancel={handleClose}
      width={900}
      style={{ top: 20 }}
      styles={{ body: { padding: '8px 16px', background: '#f5f5f5' } }}
      footer={[
        <Button key="edit" icon={<EditOutlined />} onClick={() => schemeRecord && onEdit?.(schemeRecord)}>
          修改方案内容
        </Button>,
        localStatus?.exists && (
          <Button key="locate" icon={<FolderOpenOutlined />} onClick={handleOpenFolder}>
            打开本地方案目录
          </Button>
        ),
        <Button
          key="download"
          type="primary"
          icon={<DownloadOutlined />}
          loading={downloading}
          onClick={handleDownloadAndRecord}
        >
          {localStatus?.exists ? '重新归档并发送' : '下载 PDF 并发送给客户'}
        </Button>,
        <Button key="close" onClick={handleClose}>
          关闭
        </Button>,
      ]}
    >
      {activePdfUrl ? (
        <div style={{ height: '74vh', width: '100%', background: '#fff', borderRadius: 4, overflow: 'hidden' }}>
          <PdfViewer
            fileUrl={localStatus?.exists && localStatus.localPath ? localStatus.localPath : activePdfUrl}
            watermarkText={`仅供内部健管查阅 · ${custName}`}
            height="100%"
          />
        </div>
      ) : (
        <div style={{ height: '50vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#fff' }}>
          <Empty
            description={
              schemeRecord?.async === 1 ? (
                <span>
                  <SyncOutlined spin style={{ marginRight: 6, color: '#1890ff' }} />
                  该方案正由系统后台重新排版生成中，请等待约30秒后刷新查看...
                </span>
              ) : (
                '该健管方案暂未生成有效 PDF 附件文件'
              )
            }
          />
        </div>
      )}
    </Modal>
  )
}
