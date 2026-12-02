import React from 'react'
import { Modal, Button, Space, Tag, Typography } from 'antd'
import {
  FileProtectOutlined,
  SafetyCertificateOutlined,
  LockOutlined,
  CloseOutlined,
  DownloadOutlined,
  FolderOpenOutlined,
} from '@ant-design/icons'
import type { MedicalReport } from '@/types'
import type { ReportStatusResult } from '@/services'
import { ReportAttachmentViewer } from './ReportAttachmentViewer'

const { Text } = Typography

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
      <ReportAttachmentViewer
        visible={visible}
        report={report}
        reportStatus={reportStatus}
        isDownloading={isDownloading}
        onDownloadReport={onDownloadReport}
        onOpenLocalFile={onOpenLocalFile}
        height="76vh"
      />
    </Modal>
  )
}
