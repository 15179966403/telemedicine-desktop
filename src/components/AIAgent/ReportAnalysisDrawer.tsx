// 客户的体检报告列表（原先带“一键 AI 深度解读”入口）
//
// AI 暂时读不到体检报告里的文字内容（报告是图片或 PDF，工具只能查到报告列表），
// 所以“体检报告解读”入口和 AI 解读按钮已经下线，避免模型在没有报告内容的情况下编造指标。
// 接入报告文字内容（OCR 文本或支持图片输入的模型）之后，再在这里恢复入口。
// 问题记录见 .antigravity/AI_AGENT_ISSUES_AND_IMPROVEMENTS.md 的 AI-02。
import React, { useState, useEffect } from 'react'
import { Drawer, List, Tag, Space, Typography, Empty, Spin, Button } from 'antd'
import { FilePdfOutlined, ReloadOutlined } from '@ant-design/icons'
import { patientService } from '@/services/patientService'
import { useAIAgentStore } from '@/stores/aiAgentStore'
import type { MedicalReport } from '@/types'

const { Text } = Typography

interface ReportAnalysisDrawerProps {
  visible: boolean
  onClose: () => void
}

export const ReportAnalysisDrawer: React.FC<ReportAnalysisDrawerProps> = ({
  visible,
  onClose,
}) => {
  const { currentPatient } = useAIAgentStore()
  const [reports, setReports] = useState<MedicalReport[]>([])
  const [loading, setLoading] = useState(false)

  const fetchReports = async () => {
    if (!currentPatient) return
    setLoading(true)
    try {
      const list = await patientService.fetchCustomerReports(currentPatient.id)
      setReports(list)
    } catch (e) {
      console.error('Failed to load reports:', e)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (visible && currentPatient) {
      fetchReports()
    }
  }, [visible, currentPatient])

  return (
    <Drawer
      title={
        <Space>
          <FilePdfOutlined style={{ color: '#ff4d4f' }} />
          <span>体检报告列表 - {currentPatient?.name || '客户'}</span>
        </Space>
      }
      placement="right"
      width={500}
      open={visible}
      onClose={onClose}
      extra={
        <Button size="small" icon={<ReloadOutlined />} onClick={fetchReports}>
          刷新报告
        </Button>
      }
    >
      {loading ? (
        <div style={{ textAlign: 'center', padding: 40 }}>
          <Spin tip="正在检索体检报告..." />
        </div>
      ) : reports.length === 0 ? (
        <Empty description="该客户暂未关联体检报告" />
      ) : (
        <List
          itemLayout="vertical"
          dataSource={reports}
          renderItem={(item, index) => (
            <List.Item
              key={item.reportId ?? item.id ?? index}
              style={{
                background: '#fafafa',
                borderRadius: 8,
                padding: '16px',
                marginBottom: 12,
                border: '1px solid #f0f0f0',
              }}
            >
              <List.Item.Meta
                avatar={<FilePdfOutlined style={{ fontSize: 28, color: '#ff4d4f' }} />}
                title={<Text strong>{item.reportName || item.alias || '体检报告'}</Text>}
                description={
                  <Space direction="vertical" size={2}>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      机构：{item.medicalOrg || '未知体检机构'}
                    </Text>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      日期：{item.reportTime || item.uploadTime || '未知日期'}
                    </Text>
                    <Tag color="blue">
                      {Array.isArray(item.fileUrls) ? `${item.fileUrls.length} 个附件` : '无附件'}
                    </Tag>
                  </Space>
                }
              />
            </List.Item>
          )}
        />
      )}
    </Drawer>
  )
}
