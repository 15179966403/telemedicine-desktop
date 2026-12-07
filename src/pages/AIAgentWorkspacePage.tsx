// AI 个人智能体工作台主页面 (AIAgentWorkspacePage)
import React, { useState, useEffect } from 'react'
import {
  Layout,
  Input,
  List,
  Avatar,
  Tag,
  Typography,
  Space,
  Button,
  Drawer,
  Table,
  Badge,
  Empty,
} from 'antd'
import {
  UserOutlined,
  PhoneOutlined,
  SearchOutlined,
  RobotOutlined,
  SettingOutlined,
  ScheduleOutlined,
  HistoryOutlined,
  BulbOutlined,
  ScanOutlined,
} from '@ant-design/icons'
import { BackButton } from '@/components/BackButton'
import { useAIAgentStore } from '@/stores/aiAgentStore'
import { patientService } from '@/services/patientService'
import { AgentChatInterface } from '@/components/AIAgent/AgentChatInterface'
import { HealthSchemeGenerator } from '@/components/AIAgent/HealthSchemeGenerator'
import { ReportAnalysisDrawer } from '@/components/AIAgent/ReportAnalysisDrawer'
import { SystemSettingsModal } from '@/components/AIAgent/SystemSettingsModal'
import type { Patient } from '@/types'

const { Header, Sider, Content } = Layout
const { Title, Text, Paragraph } = Typography

export const AIAgentWorkspacePage: React.FC = () => {
  const {
    currentPatient,
    currentSession,
    toolAudits,
    isGenerating,
    checkApiKeyStatus,
    setCurrentPatient,
    refreshToolAudits,
  } = useAIAgentStore()

  const [patients, setPatients] = useState<Patient[]>([])
  const [searchName, setSearchName] = useState('')
  const [searchPhone, setSearchPhone] = useState('')
  const [loadingPatients, setLoadingPatients] = useState(false)

  // 弹窗与抽屉控制
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [reportDrawerOpen, setReportDrawerOpen] = useState(false)
  const [schemeDrawerOpen, setSchemeDrawerOpen] = useState(false)
  const [auditDrawerOpen, setAuditDrawerOpen] = useState(false)

  // 加载客户列表 (支持姓名与手机号独立条件检索)
  const loadPatients = async (name?: string, phone?: string) => {
    setLoadingPatients(true)
    try {
      const res = await patientService.getPatientList({
        customerName: name ? name.trim() : undefined,
        mobile: phone ? phone.trim() : undefined,
        page: 1,
        pageSize: 50,
      })
      // 查不到就是查不到：不用示范数据顶替，也不替医生默认选中哪位客户
      setPatients(res.patients || [])
    } catch (e) {
      console.warn('Failed to load patient list:', e)
      setPatients([])
    } finally {
      setLoadingPatients(false)
    }
  }

  const handleSearch = () => {
    loadPatients(searchName, searchPhone)
  }

  const handleReset = () => {
    setSearchName('')
    setSearchPhone('')
    loadPatients('', '')
  }

  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.scrollTo(0, 0)
    }
    checkApiKeyStatus()
    loadPatients()
  }, [])

  const filteredPatients = patients.filter((p) => {
    if (!p) return false
    const nameMatch = !searchName.trim() || (p.name || '').toLowerCase().includes(searchName.trim().toLowerCase())
    const phoneMatch = !searchPhone.trim() || (p.phone || '').includes(searchPhone.trim())
    return nameMatch && phoneMatch
  })

  return (
    <Layout style={{ height: '100vh', width: '100vw', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
      {/* 顶部导航 */}
      <Header
        style={{
          background: '#fff',
          padding: '0 20px',
          boxShadow: '0 1px 4px rgba(0,0,0,0.08)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          zIndex: 10,
          height: 56,
          lineHeight: '56px',
          flexShrink: 0,
        }}
      >
        <Space size="middle">
          <BackButton to="/workspace" />
          <Space>
            <RobotOutlined style={{ fontSize: 22, color: '#1890ff' }} />
            <Title level={4} style={{ margin: 0 }}>
              AI 智能工作台（Person Agent Hub）
            </Title>
          </Space>
        </Space>

        <Space size="middle">
          <Button
            type="primary"
            ghost
            icon={<ScanOutlined />}
            disabled={!currentPatient}
            onClick={() => setReportDrawerOpen(true)}
          >
            体检报告解读
          </Button>
          <Button
            icon={<ScheduleOutlined />}
            disabled={!currentPatient}
            onClick={() => setSchemeDrawerOpen(true)}
          >
            健管随访方案
          </Button>
          <Button
            icon={<HistoryOutlined />}
            onClick={() => {
              refreshToolAudits()
              setAuditDrawerOpen(true)
            }}
          >
            工具审计日志
          </Button>
          <Button
            type="text"
            icon={<SettingOutlined />}
            onClick={() => setSettingsOpen(true)}
          >
            系统设置
          </Button>
        </Space>
      </Header>

      <Layout style={{ flex: 1, height: 'calc(100vh - 56px)', overflow: 'hidden' }}>
        {/* 左侧栏：客户选择与专属摘要板 */}
        <Sider
          width={320}
          theme="light"
          style={{
            borderRight: '1px solid #e8e8e8',
            height: 'calc(100vh - 56px)',
            overflow: 'hidden',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
            <div style={{ padding: '14px 14px 8px', flexShrink: 0, borderBottom: '1px solid #f0f0f0' }}>
              <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                <Input
                  prefix={<UserOutlined style={{ color: '#bfbfbf', fontSize: 12 }} />}
                  placeholder="客户姓名"
                  value={searchName}
                  onChange={(e) => setSearchName(e.target.value)}
                  onPressEnter={handleSearch}
                  allowClear
                  size="small"
                  style={{ borderRadius: 4, flex: 1 }}
                />
                <Input
                  prefix={<PhoneOutlined style={{ color: '#bfbfbf', fontSize: 12 }} />}
                  placeholder="手机号"
                  value={searchPhone}
                  onChange={(e) => setSearchPhone(e.target.value)}
                  onPressEnter={handleSearch}
                  allowClear
                  size="small"
                  style={{ borderRadius: 4, flex: 1.2 }}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  共 {filteredPatients.length} 位客户
                  {isGenerating && ' · 回答完成前不能切换客户'}
                </Text>
                <Space size={6}>
                  <Button size="small" onClick={handleReset}>
                    重置
                  </Button>
                  <Button
                    size="small"
                    type="primary"
                    icon={<SearchOutlined />}
                    onClick={handleSearch}
                    loading={loadingPatients}
                  >
                    查询
                  </Button>
                </Space>
              </div>
            </div>

            {/* 客户列表 */}
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '0 12px 12px' }}>
              <List
                loading={loadingPatients}
                dataSource={filteredPatients}
                locale={{
                  emptyText: (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description="没有查询到客户。可以换个姓名或手机号再查；离线时请联网后重试。"
                    />
                  ),
                }}
                renderItem={(item) => {
                  const isSelected = String(currentPatient?.id) === String(item.id)
                  // AI 回答期间切换客户会打断回答，也容易把两位客户的对话看混，先锁住
                  const isLocked = isGenerating && !isSelected
                  return (
                    <List.Item
                      key={item.id}
                      onClick={isLocked ? undefined : () => setCurrentPatient(item)}
                      style={{
                        padding: '12px',
                        borderRadius: 8,
                        marginBottom: 8,
                        cursor: isLocked ? 'not-allowed' : 'pointer',
                        opacity: isLocked ? 0.55 : 1,
                        background: isSelected ? '#e6f7ff' : '#ffffff',
                        border: isSelected ? '1px solid #91d5ff' : '1px solid #f0f0f0',
                        transition: 'all 0.2s',
                      }}
                    >
                      <List.Item.Meta
                        avatar={
                          <Avatar
                            style={{
                              backgroundColor: isSelected ? '#1890ff' : '#87d068',
                            }}
                            icon={<UserOutlined />}
                          />
                        }
                        title={
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <Text strong style={{ color: isSelected ? '#1890ff' : '#262626' }}>
                              {item.name || '未命名客户'}
                            </Text>
                            <Text type="secondary" style={{ fontSize: 12 }}>
                              {item.age ? `${item.age}岁` : ''} {item.gender === 'male' ? '男' : item.gender === 'female' ? '女' : ''}
                            </Text>
                          </div>
                        }
                        description={
                          <div style={{ marginTop: 4 }}>
                            {item.phone && (
                              <div
                                style={{
                                  fontSize: 12,
                                  color: '#595959',
                                  fontFamily: 'Consolas, monospace',
                                  marginBottom: 4,
                                }}
                              >
                                <PhoneOutlined style={{ marginRight: 4, color: '#8c8c8c', fontSize: 11 }} />
                                {item.phone}
                              </div>
                            )}
                            {(item.tags && item.tags.length > 0) ? (
                              <Space size={[0, 4]} wrap>
                                {item.tags.slice(0, 3).map((tag, idx) => (
                                  <Tag key={idx} color="cyan" style={{ fontSize: 11, lineHeight: '18px', padding: '0 4px' }}>
                                    {tag}
                                  </Tag>
                                ))}
                              </Space>
                            ) : (
                              <Text type="secondary" style={{ fontSize: 12 }}>暂无慢病标签</Text>
                            )}
                          </div>
                        }
                      />
                    </List.Item>
                  )
                }}
              />
            </div>

            {/* 客户专属记忆状态卡片 */}
            {currentPatient && (
              <div
                style={{
                  flexShrink: 0,
                  padding: '12px 16px',
                  borderTop: '1px solid #e8e8e8',
                  background: '#fafafa',
                  maxHeight: 180,
                  overflowY: 'auto',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                  <BulbOutlined style={{ color: '#fa8c16' }} />
                  <Text strong style={{ fontSize: 13 }}>
                    客户健康演变摘要 (Rolling Summary)
                  </Text>
                </div>
                <Paragraph
                  style={{
                    fontSize: 12,
                    color: '#595959',
                    margin: 0,
                    lineHeight: 1.5,
                    whiteSpace: 'pre-wrap',
                  }}
                >
                  {currentSession?.rolling_summary ||
                    '暂无滚动提炼摘要。随着多轮对话积累，系统将自动异步提取主诉与既往干预结论并在此沉淀。'}
                </Paragraph>
              </div>
            )}
          </div>
        </Sider>

        {/* 中栏：主对话交互区域 */}
        <Content style={{ height: 'calc(100vh - 56px)', overflow: 'hidden' }}>
          <AgentChatInterface
            onOpenSettings={() => setSettingsOpen(true)}
            onOpenReportAnalysis={() => setReportDrawerOpen(true)}
          />
        </Content>
      </Layout>

      {/* 弹窗与抽屉 */}
      <SystemSettingsModal visible={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <ReportAnalysisDrawer
        visible={reportDrawerOpen}
        onClose={() => setReportDrawerOpen(false)}
        patient={currentPatient}
        onOpenSettings={() => setSettingsOpen(true)}
      />
      <HealthSchemeGenerator visible={schemeDrawerOpen} onClose={() => setSchemeDrawerOpen(false)} />

      {/* 工具审计日志抽屉 */}
      <Drawer
        title="本地工具调用与人机审核审计日志"
        placement="right"
        width={650}
        open={auditDrawerOpen}
        onClose={() => setAuditDrawerOpen(false)}
      >
        <Table
          size="small"
          rowKey="id"
          dataSource={toolAudits}
          pagination={{ pageSize: 10 }}
          columns={[
            {
              title: '触发时间',
              dataIndex: 'created_at',
              key: 'created_at',
              width: 140,
              render: (t) => <Text style={{ fontSize: 12 }}>{t ? new Date(t).toLocaleString() : '-'}</Text>,
            },
            {
              title: '指令名称',
              dataIndex: 'tool_name',
              key: 'tool_name',
              render: (name) => <Tag color="blue">{name}</Tag>,
            },
            {
              title: '安全等级',
              dataIndex: 'security_level',
              key: 'security_level',
              width: 90,
              render: (lvl) => (
                <Tag color={lvl === 'L3' ? 'error' : lvl === 'L2' ? 'warning' : 'green'}>
                  {lvl}
                </Tag>
              ),
            },
            {
              title: '审核动作',
              dataIndex: 'user_action',
              key: 'user_action',
              width: 100,
              render: (act) => {
                if (act === 'confirmed') return <Badge status="success" text="医生核准" />
                if (act === 'rejected') return <Badge status="error" text="医生取消" />
                return <Badge status="default" text="自动放行" />
              },
            },
            {
              title: '执行结果',
              dataIndex: 'execution_result',
              key: 'execution_result',
              ellipsis: true,
            },
          ]}
        />
      </Drawer>
    </Layout>
  )
}

export default AIAgentWorkspacePage
