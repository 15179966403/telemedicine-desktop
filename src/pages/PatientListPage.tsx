import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import {
  Layout,
  Card,
  Input,
  Button,
  Table,
  Tag,
  Space,
  Avatar,
  Typography,
  Select,
  Row,
  Col,
  Statistic,
  Tabs,
  Radio,
  Badge,
  message,
} from 'antd'
import {
  SearchOutlined,
  UserOutlined,
  ReloadOutlined,
  CalendarOutlined,
  TeamOutlined,
  HeartOutlined,
  ClockCircleOutlined,
  PhoneOutlined,
  FileTextOutlined,
  BellOutlined,
  FolderOpenOutlined,
  SolutionOutlined,
} from '@ant-design/icons'
import { BackButton } from '@/components/BackButton'
import { PatientDetailDrawer } from '@/components/PatientDetailDrawer'
import { AppointmentCalendar } from '@/components/AppointmentCalendar'
import { AppointmentModal } from '@/components/AppointmentModal'
import { ReportStorageSettingModal } from '@/components/ReportStorageSettingModal'
import {
  AuditHealthSchemeModal,
  EditHealthSchemeModal,
  HealthSchemePreviewModal,
  canDoctorOperateScheme,
  downloadAndArchiveScheme,
  openSchemeLocalFolder,
  renderSchemeAuditTag,
} from '@/components/HealthScheme'
import { usePatients, useAuth } from '@/hooks'
import { DictService, DictItem, PatientService } from '@/services'
import type {
  CustomerRecord,
  ServiceRecord,
  HealthSchemeRecord,
  HealthSchemeQueryParams,
} from '@/types'
import type { ColumnsType } from 'antd/es/table'
import dayjs from 'dayjs'
import './PatientListPage.css'

const { Header, Content } = Layout
const { Title, Text } = Typography
const { Option } = Select

function resolveServiceFilterParams(statusKey: string) {
  if (statusKey === 'in_service') return { status: [3] as number[], isSelect: undefined }
  if (statusKey === 'expiring_soon') return { status: [3] as number[], isSelect: 1 }
  if (statusKey === 'wait_service') return { status: [2] as number[], isSelect: undefined }
  if (statusKey === 'ended') return { status: [4] as number[], isSelect: undefined }
  return { status: undefined, isSelect: undefined }
}

export const PatientListPage: React.FC = () => {
  const { user } = useAuth()
  const {
    activeTab,
    setActiveTab,
    customers,
    customerTotal,
    customerLoading,
    customerParams,
    fetchCustomers,
    selectedCustomer,
    customerDrawerVisible,
    openCustomerDrawer,
    closeCustomerDrawer,
    serviceRecords,
    serviceTotal,
    serviceLoading,
    serviceParams,
    fetchServiceRecords,
    appointments,
    appointmentLoading,
    selectedDate,
    setSelectedDate,
    fetchAppointments,
    saveAppointment,
    deleteAppointment,
    appointmentModalVisible,
    editingAppointment,
    openAppointmentModal,
    closeAppointmentModal,
  } = usePatients()

  const [customerSearchName, setCustomerSearchName] = useState('')
  const [customerSearchMobile, setCustomerSearchMobile] = useState('')
  const [customerSearchGender, setCustomerSearchGender] = useState<number | undefined>(undefined)

  const [serviceSearchUser, setServiceSearchUser] = useState('')
  const [serviceSearchMobile, setServiceSearchMobile] = useState('')
  const [serviceStatusFilter, setServiceStatusFilter] = useState<string>('all')
  const [serviceSearchCodeType, setServiceSearchCodeType] = useState<string | undefined>(undefined)
  const [serviceSearchRecordsType, setServiceSearchRecordsType] = useState<string | undefined>(undefined)

  const [codeTypeOptions, setCodeTypeOptions] = useState<DictItem[]>([])
  const [recordsTypeOptions, setRecordsTypeOptions] = useState<DictItem[]>([])

  const [globalStats, setGlobalStats] = useState({
    totalCustomers: 0,
    inServiceCount: 0,
    expiringSoonCount: 0,
  })
  const [statsLoading, setStatsLoading] = useState(false)
  const [presetCustomerForAppt, setPresetCustomerForAppt] = useState<CustomerRecord | null>(null)
  const [storageModalVisible, setStorageModalVisible] = useState(false)

  const [globalSchemes, setGlobalSchemes] = useState<HealthSchemeRecord[]>([])
  const [globalSchemeTotal, setGlobalSchemeTotal] = useState(0)
  const [globalSchemeLoading, setGlobalSchemeLoading] = useState(false)
  const [schemePageNum, setSchemePageNum] = useState(1)
  const [schemePageSize, setSchemePageSize] = useState(20)
  const [schemeSearchCustomerName, setSchemeSearchCustomerName] = useState('')
  const [schemeSearchMobile, setSchemeSearchMobile] = useState('')
  const [schemeSearchAuditStatus, setSchemeSearchAuditStatus] = useState<string>('all')
  const [schemeSearchRecordsType, setSchemeSearchRecordsType] = useState<string>('all')

  const [globalSchemePreview, setGlobalSchemePreview] = useState<HealthSchemeRecord | null>(null)
  const [globalSchemeEdit, setGlobalSchemeEdit] = useState<HealthSchemeRecord | null>(null)
  const [globalSchemeAudit, setGlobalSchemeAudit] = useState<HealthSchemeRecord | null>(null)
  const [globalPreviewVisible, setGlobalPreviewVisible] = useState(false)
  const [globalEditVisible, setGlobalEditVisible] = useState(false)
  const [globalAuditVisible, setGlobalAuditVisible] = useState(false)
  const [globalDownloadingSchemeId, setGlobalDownloadingSchemeId] = useState<string | number | null>(null)

  const loadedTabsRef = useRef<Set<string>>(new Set())

  const fetchGlobalSchemes = useCallback(
    async (overrideParams?: HealthSchemeQueryParams) => {
      setGlobalSchemeLoading(true)
      try {
        const params: HealthSchemeQueryParams = {
          pageNum: overrideParams?.pageNum ?? schemePageNum,
          pageSize: overrideParams?.pageSize ?? schemePageSize,
          customerName: overrideParams?.customerName ?? (schemeSearchCustomerName || undefined),
          mobile: overrideParams?.mobile ?? (schemeSearchMobile || undefined),
        }
        const activeStatus =
          overrideParams?.auditStatus !== undefined ? overrideParams.auditStatus : schemeSearchAuditStatus
        if (activeStatus && activeStatus !== 'all') params.auditStatus = activeStatus

        const activeRecordsType =
          overrideParams?.recordsType !== undefined ? overrideParams.recordsType : schemeSearchRecordsType
        if (activeRecordsType && activeRecordsType !== 'all') params.recordsType = activeRecordsType

        const res = await PatientService.getInstance().fetchHealthSchemeList(params)
        setGlobalSchemes(res.rows || [])
        setGlobalSchemeTotal(res.total || 0)
      } catch {
        setGlobalSchemes([])
      } finally {
        setGlobalSchemeLoading(false)
      }
    },
    [
      schemePageNum,
      schemePageSize,
      schemeSearchCustomerName,
      schemeSearchMobile,
      schemeSearchAuditStatus,
      schemeSearchRecordsType,
    ]
  )

  const handleSchemeSearch = () => {
    setSchemePageNum(1)
    fetchGlobalSchemes({ pageNum: 1 })
  }

  const handleSchemeReset = () => {
    setSchemeSearchCustomerName('')
    setSchemeSearchMobile('')
    setSchemeSearchAuditStatus('all')
    setSchemeSearchRecordsType('all')
    setSchemePageNum(1)
    fetchGlobalSchemes({
      pageNum: 1,
      customerName: undefined,
      mobile: undefined,
      auditStatus: undefined,
      recordsType: undefined,
    })
  }

  const bumpGlobalSchemeDownload = (schemeId: string | number) => {
    setGlobalSchemes(prev =>
      prev.map(item =>
        item.id === schemeId ? { ...item, doctorDownload: (item.doctorDownload || 0) + 1 } : item
      )
    )
  }

  const handleDownloadGlobalScheme = async (record: HealthSchemeRecord) => {
    if (!record.doctorFileUrl && !record.fileUrl) {
      message.warning('该方案暂无有效 PDF 附件文件')
      return
    }
    try {
      setGlobalDownloadingSchemeId(record.id)
      await downloadAndArchiveScheme(record)
      if (record.id) bumpGlobalSchemeDownload(record.id)
      message.success('方案已保存至客户专属文件夹，并记录系统下载计数')
    } catch (err) {
      message.error(`下载失败: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setGlobalDownloadingSchemeId(null)
    }
  }

  const handleOpenGlobalSchemeFolder = async (record: HealthSchemeRecord) => {
    try {
      await openSchemeLocalFolder(record)
    } catch {
      message.error('定位方案文件夹失败')
    }
  }

  const fetchGlobalStats = useCallback(async () => {
    setStatsLoading(true)
    const patientService = PatientService.getInstance()
    try {
      const [custRes, inServiceRes, expiringRes] = await Promise.allSettled([
        patientService.fetchCustomerList({ pageNum: 1, pageSize: 1 }),
        patientService.fetchServiceRecordList({ pageNum: 1, pageSize: 1, status: [3] }),
        patientService.fetchServiceRecordList({ pageNum: 1, pageSize: 1, status: [3], isSelect: 1 }),
      ])
      setGlobalStats(prev => ({
        totalCustomers:
          (custRes.status === 'fulfilled' ? custRes.value?.total : 0) || prev.totalCustomers,
        inServiceCount:
          (inServiceRes.status === 'fulfilled' ? inServiceRes.value?.total : 0) || prev.inServiceCount,
        expiringSoonCount:
          (expiringRes.status === 'fulfilled' ? expiringRes.value?.total : 0) || prev.expiringSoonCount,
      }))
    } finally {
      setStatsLoading(false)
    }
  }, [])

  // 首屏仅拉取全局统计、字典与今日预约计数，其余列表 Tab 按激活状态按需懒加载
  useEffect(() => {
    fetchGlobalStats()
    fetchAppointments()
    loadedTabsRef.current.add('calendar')

    const dictService = DictService.getInstance()
    Promise.all([dictService.getDicts('service_type'), dictService.getDicts('bank_service_label')])
      .then(([codes, records]) => {
        setCodeTypeOptions(codes)
        setRecordsTypeOptions(records.filter(item => item.dictValue !== '1'))
      })
      .catch(() => {})
  }, [fetchGlobalStats, fetchAppointments])

  useEffect(() => {
    if (loadedTabsRef.current.has(activeTab)) return
    loadedTabsRef.current.add(activeTab)
    if (activeTab === 'customerList') fetchCustomers({ pageNum: 1, pageSize: 20 })
    else if (activeTab === 'serviceExpiration') fetchServiceRecords({ pageNum: 1, pageSize: 20 })
    else if (activeTab === 'schemes') fetchGlobalSchemes({ pageNum: 1, pageSize: 20 })
  }, [activeTab, fetchCustomers, fetchServiceRecords, fetchGlobalSchemes])

  const todayApptsCount = useMemo(() => {
    const todayStr = dayjs().format('YYYY-MM-DD')
    return appointments.filter(a => a.reservationDate === todayStr && a.status !== 2).length
  }, [appointments])

  const handleRefreshAll = () => {
    fetchGlobalStats()
    if (activeTab === 'customerList') fetchCustomers()
    else if (activeTab === 'serviceExpiration') fetchServiceRecords()
    else if (activeTab === 'schemes') fetchGlobalSchemes()
    else fetchAppointments()
    message.success('已刷新最新数据')
  }

  const handleCustomerQuery = () => {
    fetchCustomers({
      pageNum: 1,
      customerName: customerSearchName.trim(),
      mobile: customerSearchMobile.trim(),
      gender: customerSearchGender,
    })
  }

  const handleCustomerReset = () => {
    setCustomerSearchName('')
    setCustomerSearchMobile('')
    setCustomerSearchGender(undefined)
    fetchCustomers({ pageNum: 1, customerName: '', mobile: '', gender: undefined })
  }

  const triggerServiceFetch = (statusKey: string) => {
    const { status, isSelect } = resolveServiceFilterParams(statusKey)
    fetchServiceRecords({
      pageNum: 1,
      status,
      isSelect,
      remainingDays: undefined,
      userName: serviceSearchUser.trim(),
      mobile: serviceSearchMobile.trim(),
      codeType: serviceSearchCodeType,
      recordsType: serviceSearchRecordsType,
    })
  }

  const handleServiceStatusChange = (statusKey: string) => {
    setServiceStatusFilter(statusKey)
    triggerServiceFetch(statusKey)
  }

  const handleServiceReset = () => {
    setServiceSearchUser('')
    setServiceSearchMobile('')
    setServiceSearchCodeType(undefined)
    setServiceSearchRecordsType(undefined)
    setServiceStatusFilter('all')
    fetchServiceRecords({
      pageNum: 1,
      status: undefined,
      isSelect: undefined,
      remainingDays: undefined,
      userName: '',
      mobile: '',
      codeType: undefined,
      recordsType: undefined,
    })
  }

  const handleOpenQuickReminder = (record: CustomerRecord) => {
    setPresetCustomerForAppt(record)
    openAppointmentModal(null)
  }

  const handleViewCustomerByMobile = (mobile: string, userName: string) => {
    const existing = customers.find(c => c.mobile === mobile)
    openCustomerDrawer(existing || { id: `mock_${mobile}`, customerName: userName, mobile })
  }

  const openCustomerFromServiceRecord = (record: ServiceRecord) => {
    const matchedCustomer = record.mobile ? customers.find(c => c.mobile === record.mobile) : undefined
    if (matchedCustomer) {
      openCustomerDrawer(matchedCustomer)
      return
    }
    const rawCustomerId = record.customerId
    openCustomerDrawer({
      id: rawCustomerId ?? '',
      customerId: rawCustomerId,
      customerName: record.userName,
      mobile: record.mobile,
      gender: record.gender,
      age: record.age,
      topCompanyName: record.topCompanyName,
      subCompanyName: record.subCompanyName,
      ownerPhysicianName: record.ownerPhysicianName,
    })
  }

  const customerColumns: ColumnsType<CustomerRecord> = [
    {
      title: '客户名称',
      dataIndex: 'customerName',
      key: 'customerName',
      width: 130,
      render: (text, record) => (
        <span className="customer-name-link" onClick={() => openCustomerDrawer(record)}>
          {text || '未知客户'}
        </span>
      ),
    },
    {
      title: '性别/年龄',
      key: 'genderAge',
      width: 110,
      render: (_, record) => {
        const gender =
          record.gender === 1 || record.gender === '1'
            ? '男'
            : record.gender === 2 || record.gender === '2'
              ? '女'
              : '-'
        return (
          <span>
            {gender} / {record.age ? `${record.age}岁` : '-'}
          </span>
        )
      },
    },
    {
      title: '手机号码',
      dataIndex: 'mobile',
      key: 'mobile',
      width: 150,
      render: text => <span style={{ fontFamily: 'Consolas, monospace', fontSize: 13 }}>{text || '-'}</span>,
    },
    {
      title: '建档时间',
      dataIndex: 'createTime',
      key: 'createTime',
      width: 170,
      render: text => text || '-',
    },
    {
      title: '操作',
      key: 'action',
      width: 180,
      fixed: 'right',
      render: (_, record) => (
        <Space size="small">
          <Button type="link" size="small" icon={<FileTextOutlined />} onClick={() => openCustomerDrawer(record)}>
            查看档案
          </Button>
          <Button
            type="primary"
            ghost
            size="small"
            icon={<BellOutlined />}
            onClick={() => handleOpenQuickReminder(record)}
          >
            快速设置提醒
          </Button>
        </Space>
      ),
    },
  ]

  const serviceColumns: ColumnsType<ServiceRecord> = [
    {
      title: '客户名称',
      dataIndex: 'userName',
      key: 'userName',
      width: 110,
      render: (text, record) => (
        <span className="customer-name-link" onClick={() => openCustomerFromServiceRecord(record)}>
          {text || '未知客户'}
        </span>
      ),
    },
    {
      title: '联系方式',
      dataIndex: 'mobile',
      key: 'mobile',
      width: 130,
      render: text => <span style={{ fontFamily: 'Consolas, monospace', fontSize: 13 }}>{text || '-'}</span>,
    },
    {
      title: '进群时间 / 群名',
      dataIndex: 'joinGroupTime',
      key: 'joinGroupTime',
      width: 195,
      render: (joinGroupTime, record) => (
        <div style={{ fontSize: 12, lineHeight: 1.5 }}>
          <div style={{ color: joinGroupTime ? '#1f1f1f' : '#8c8c8c', fontWeight: joinGroupTime ? 500 : 400 }}>
            {joinGroupTime || (record.joinGroupFlag === 1 ? '已进群（未录时间）' : '未进群')}
          </div>
          {record.groupChatName && (
            <div
              style={{
                color: '#8c8c8c',
                fontSize: 11,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                maxWidth: 175,
              }}
              title={record.groupChatName}
            >
              群：{record.groupChatName}
            </div>
          )}
        </div>
      ),
    },
    {
      title: '服务状态',
      dataIndex: 'status',
      key: 'status',
      width: 95,
      render: status => {
        if (status === 2) return <Badge status="warning" text="待服务" />
        if (status === 3) return <Badge status="success" text="服务中" />
        if (status === 4) return <Badge status="default" text="服务结束" />
        return <Badge status="default" text="未知" />
      },
    },
    {
      title: '服务类型',
      key: 'codeType',
      width: 200,
      render: (_, record) => {
        const typeLabel = DictService.getInstance().getCodeTypeLabel(record.codeType, codeTypeOptions)
        return (
          <div style={{ lineHeight: 1.4 }}>
            <div style={{ fontWeight: 600, color: '#1f1f1f', fontSize: 13 }}>{typeLabel}</div>
            {record.itemCodeName && (
              <div style={{ color: '#1677ff', fontSize: 11 }}>项目: {record.itemCodeName}</div>
            )}
            {record.recordsNumber && (
              <div style={{ color: '#8c8c8c', fontSize: 11, fontFamily: 'monospace' }}>
                单号: {record.recordsNumber}
              </div>
            )}
          </div>
        )
      },
    },
    {
      title: '服务周期',
      key: 'servicePeriod',
      width: 195,
      render: (_, record) => {
        const fmt = (val?: string) => (!val ? '-' : val.split(' ')[0])
        return (
          <div style={{ fontSize: 12, color: '#595959', whiteSpace: 'nowrap' }}>
            <span>{fmt(record.serviceStartTime)}</span>
            <span style={{ margin: '0 4px', color: '#bfbfbf' }}>至</span>
            <span>{fmt(record.serviceEndTime)}</span>
          </div>
        )
      },
    },
    {
      title: '建联 / 方案',
      key: 'connectScheme',
      width: 125,
      render: (_, record) => (
        <Space direction="vertical" size={2}>
          <Tag
            bordered={false}
            color={record.joinGroupFlag === 1 ? 'blue' : 'default'}
            style={{ margin: 0, fontSize: 11, borderRadius: 4 }}
          >
            {record.joinGroupFlag === 1 ? '企微已建联' : '未建联'}
          </Tag>
          <Tag
            bordered={false}
            color={record.generateStatus === 1 || record.generateStatus === 2 ? 'green' : 'orange'}
            style={{ margin: 0, fontSize: 11, borderRadius: 4 }}
          >
            {record.generateStatus === 1 || record.generateStatus === 2 ? '方案已生成' : '方案未生成'}
          </Tag>
        </Space>
      ),
    },
    {
      title: '操作',
      key: 'action',
      width: 180,
      fixed: 'right',
      render: (_, record) => (
        <Space size="middle">
          <Button
            type="link"
            size="small"
            style={{ padding: 0 }}
            onClick={() => openCustomerFromServiceRecord(record)}
          >
            档案
          </Button>
          <Button
            type="primary"
            ghost
            size="small"
            icon={<BellOutlined />}
            onClick={() =>
              handleOpenQuickReminder({
                id: record.customerId ?? '',
                customerId: record.customerId,
                customerName: record.userName,
                mobile: record.mobile,
              })
            }
          >
            快速设置提醒
          </Button>
        </Space>
      ),
    },
  ]

  const schemeCustomerFromRecord = (rec: HealthSchemeRecord | null) =>
    rec
      ? {
          customerName: rec.customerName || rec.userName,
          mobile: rec.mobile,
          id: rec.customerId || rec.id,
        }
      : null

  return (
    <div className="patient-manage-page">
      <Header className="patient-header">
        <Space size="middle">
          <BackButton />
          <Title level={4} style={{ margin: 0, color: '#1890ff' }}>
            患者与服务管理中心
          </Title>
        </Space>
        <Space size="middle">
          <Space>
            <Avatar size="small" icon={<UserOutlined />} style={{ backgroundColor: '#1890ff' }} />
            <Text strong>{user?.name || '医生'}</Text>
            {user?.department && <Tag color="blue">{user.department}</Tag>}
          </Space>
          <Button icon={<FolderOpenOutlined />} onClick={() => setStorageModalVisible(true)}>
            文件存储与清理
          </Button>
          <Button icon={<ReloadOutlined />} onClick={handleRefreshAll}>
            刷新数据
          </Button>
        </Space>
      </Header>

      <Content className="patient-content">
        <Row gutter={[16, 16]}>
          <Col xs={12} sm={6}>
            <Card className="stat-card" size="small">
              <Statistic
                title="管理的客户档案总数"
                value={globalStats.totalCustomers || customerTotal}
                loading={statsLoading}
                prefix={<TeamOutlined style={{ color: '#1890ff', marginRight: 8 }} />}
                valueStyle={{ color: '#1890ff', fontWeight: 600 }}
              />
            </Card>
          </Col>
          <Col xs={12} sm={6}>
            <Card className="stat-card" size="small">
              <Statistic
                title="服务进行中客户"
                value={globalStats.inServiceCount}
                loading={statsLoading}
                prefix={<HeartOutlined style={{ color: '#52c41a', marginRight: 8 }} />}
                valueStyle={{ color: '#52c41a', fontWeight: 600 }}
              />
            </Card>
          </Col>
          <Col xs={12} sm={6}>
            <Card className="stat-card" size="small">
              <Statistic
                title="30天内到期服务"
                value={globalStats.expiringSoonCount}
                loading={statsLoading}
                prefix={<ClockCircleOutlined style={{ color: '#fa8c16', marginRight: 8 }} />}
                valueStyle={{
                  color: globalStats.expiringSoonCount > 0 ? '#fa8c16' : '#999',
                  fontWeight: 600,
                }}
                suffix={
                  globalStats.expiringSoonCount > 0 ? (
                    <Tag color="warning" className="stat-tag-warning">
                      需续期沟通
                    </Tag>
                  ) : null
                }
              />
            </Card>
          </Col>
          <Col xs={12} sm={6}>
            <Card className="stat-card" size="small">
              <Statistic
                title="今日预约随访日程"
                value={todayApptsCount}
                prefix={<CalendarOutlined style={{ color: '#722ed1', marginRight: 8 }} />}
                valueStyle={{ color: '#722ed1', fontWeight: 600 }}
              />
            </Card>
          </Col>
        </Row>

        <Card className="main-tabs-card" bordered={false}>
          <Tabs
            activeKey={activeTab}
            onChange={key => setActiveTab(key as any)}
            size="large"
            items={[
              {
                key: 'customerList',
                label: (
                  <span>
                    <TeamOutlined />
                    客户档案列表 ({globalStats.totalCustomers || customerTotal})
                  </span>
                ),
                children: (
                  <div>
                    <div className="search-toolbar">
                      <Row gutter={[16, 12]} align="middle">
                        <Col xs={24} sm={8} md={6}>
                          <Input
                            placeholder="搜索客户姓名"
                            value={customerSearchName}
                            onChange={e => setCustomerSearchName(e.target.value)}
                            onPressEnter={handleCustomerQuery}
                            prefix={<SearchOutlined style={{ color: '#bfbfbf' }} />}
                            allowClear
                          />
                        </Col>
                        <Col xs={24} sm={8} md={6}>
                          <Input
                            placeholder="搜索手机号码"
                            value={customerSearchMobile}
                            onChange={e => setCustomerSearchMobile(e.target.value)}
                            onPressEnter={handleCustomerQuery}
                            prefix={<PhoneOutlined style={{ color: '#bfbfbf' }} />}
                            allowClear
                          />
                        </Col>
                        <Col xs={12} sm={8} md={4}>
                          <Select
                            placeholder="选择性别"
                            style={{ width: '100%' }}
                            value={customerSearchGender}
                            onChange={setCustomerSearchGender}
                            allowClear
                          >
                            <Option value={1}>男</Option>
                            <Option value={2}>女</Option>
                          </Select>
                        </Col>
                        <Col xs={24} sm={12} md={8}>
                          <Space>
                            <Button type="primary" icon={<SearchOutlined />} onClick={handleCustomerQuery}>
                              查询
                            </Button>
                            <Button onClick={handleCustomerReset}>重置</Button>
                          </Space>
                        </Col>
                      </Row>
                    </div>
                    <Table
                      size="middle"
                      columns={customerColumns}
                      dataSource={customers}
                      rowKey={record => String(record.id ?? record.customerId ?? record.mobile)}
                      loading={customerLoading}
                      scroll={{ x: 820 }}
                      pagination={{
                        current: customerParams.pageNum || 1,
                        pageSize: customerParams.pageSize || 20,
                        total: customerTotal,
                        showSizeChanger: true,
                        pageSizeOptions: ['10', '20', '50', '100'],
                        showQuickJumper: true,
                        showTotal: total => `共 ${total} 位客户`,
                        onChange: (page, pageSize) => fetchCustomers({ pageNum: page, pageSize }),
                      }}
                    />
                  </div>
                ),
              },
              {
                key: 'serviceExpiration',
                label: (
                  <span>
                    <ClockCircleOutlined />
                    服务记录与到期提醒
                  </span>
                ),
                children: (
                  <div>
                    <div className="search-toolbar">
                      <div style={{ marginBottom: 12 }}>
                        <Radio.Group
                          value={serviceStatusFilter}
                          onChange={e => handleServiceStatusChange(e.target.value)}
                          buttonStyle="solid"
                        >
                          <Radio.Button value="all">全部记录</Radio.Button>
                          <Radio.Button value="in_service">服务中</Radio.Button>
                          <Radio.Button value="expiring_soon">
                            即将到期 (≤30天)
                            {globalStats.expiringSoonCount > 0 && (
                              <span
                                style={{
                                  marginLeft: 6,
                                  padding: '1px 6px',
                                  fontSize: 11,
                                  borderRadius: 10,
                                  backgroundColor: '#ff4d4f',
                                  color: '#fff',
                                  fontWeight: 600,
                                }}
                              >
                                {globalStats.expiringSoonCount}
                              </span>
                            )}
                          </Radio.Button>
                          <Radio.Button value="wait_service">待服务</Radio.Button>
                          <Radio.Button value="ended">服务结束</Radio.Button>
                        </Radio.Group>
                      </div>
                      <Row gutter={[12, 12]} align="middle">
                        <Col xs={24} sm={12} md={5}>
                          <Input
                            placeholder="搜索客户姓名"
                            value={serviceSearchUser}
                            onChange={e => setServiceSearchUser(e.target.value)}
                            onPressEnter={() => triggerServiceFetch(serviceStatusFilter)}
                            prefix={<SearchOutlined style={{ color: '#bfbfbf' }} />}
                            allowClear
                          />
                        </Col>
                        <Col xs={24} sm={12} md={5}>
                          <Input
                            placeholder="搜索客户手机号"
                            value={serviceSearchMobile}
                            onChange={e => setServiceSearchMobile(e.target.value)}
                            onPressEnter={() => triggerServiceFetch(serviceStatusFilter)}
                            prefix={<PhoneOutlined style={{ color: '#bfbfbf' }} />}
                            allowClear
                          />
                        </Col>
                        <Col xs={12} sm={8} md={4}>
                          <Select
                            placeholder="服务类型"
                            style={{ width: '100%' }}
                            value={serviceSearchCodeType}
                            onChange={setServiceSearchCodeType}
                            allowClear
                          >
                            {codeTypeOptions.map(item => (
                              <Option key={item.dictValue} value={item.dictValue}>
                                {item.dictLabel}
                              </Option>
                            ))}
                          </Select>
                        </Col>
                        <Col xs={12} sm={8} md={4}>
                          <Select
                            placeholder="客户标识"
                            style={{ width: '100%' }}
                            value={serviceSearchRecordsType}
                            onChange={setServiceSearchRecordsType}
                            allowClear
                          >
                            {recordsTypeOptions.map(item => (
                              <Option key={item.dictValue} value={item.dictValue}>
                                {item.dictLabel}
                              </Option>
                            ))}
                          </Select>
                        </Col>
                        <Col xs={24} sm={8} md={6}>
                          <Space>
                            <Button
                              type="primary"
                              icon={<SearchOutlined />}
                              onClick={() => triggerServiceFetch(serviceStatusFilter)}
                            >
                              查询
                            </Button>
                            <Button onClick={handleServiceReset}>重置</Button>
                          </Space>
                        </Col>
                      </Row>
                    </div>
                    <Table
                      size="middle"
                      columns={serviceColumns}
                      dataSource={serviceRecords}
                      rowKey={record => String(record.id ?? record.recordsNumber ?? record.mobile)}
                      loading={serviceLoading}
                      scroll={{ x: 1240 }}
                      pagination={{
                        current: serviceParams.pageNum || 1,
                        pageSize: serviceParams.pageSize || 20,
                        total: serviceTotal,
                        showSizeChanger: true,
                        pageSizeOptions: ['10', '20', '50', '100'],
                        showQuickJumper: true,
                        showTotal: total => `共 ${total} 条服务记录`,
                        onChange: (page, pageSize) => fetchServiceRecords({ pageNum: page, pageSize }),
                      }}
                    />
                  </div>
                ),
              },
              {
                key: 'calendar',
                label: (
                  <span>
                    <CalendarOutlined />
                    随访与预约日历 (工作便签)
                  </span>
                ),
                children: (
                  <AppointmentCalendar
                    appointments={appointments}
                    selectedDate={selectedDate}
                    loading={appointmentLoading}
                    onSelectDate={date => {
                      setSelectedDate(date)
                      fetchAppointments({ reservationDate: date })
                    }}
                    onAddAppointment={() => {
                      setPresetCustomerForAppt(null)
                      openAppointmentModal(null)
                    }}
                    onEditAppointment={openAppointmentModal}
                    onDeleteAppointment={id => {
                      deleteAppointment(id).then(() => message.success('已删除随访预约记录'))
                    }}
                    onStatusChange={(record, newStatus) => {
                      saveAppointment({ ...record, status: newStatus }).then(() =>
                        message.success('已标记完成')
                      )
                    }}
                    onRefresh={() => fetchAppointments()}
                    onViewCustomerDetail={handleViewCustomerByMobile}
                  />
                ),
              },
              {
                key: 'schemes',
                label: (
                  <span>
                    <SolutionOutlined />
                    健管方案管理 ({globalSchemeTotal})
                  </span>
                ),
                children: (
                  <div>
                    <div className="search-toolbar">
                      <Row gutter={[16, 12]} align="middle">
                        <Col xs={24} sm={8} md={6}>
                          <Input
                            placeholder="搜索客户姓名"
                            value={schemeSearchCustomerName}
                            onChange={e => setSchemeSearchCustomerName(e.target.value)}
                            onPressEnter={handleSchemeSearch}
                            prefix={<SearchOutlined style={{ color: '#bfbfbf' }} />}
                            allowClear
                          />
                        </Col>
                        <Col xs={24} sm={8} md={6}>
                          <Input
                            placeholder="搜索联系方式"
                            value={schemeSearchMobile}
                            onChange={e => setSchemeSearchMobile(e.target.value)}
                            onPressEnter={handleSchemeSearch}
                            prefix={<PhoneOutlined style={{ color: '#bfbfbf' }} />}
                            allowClear
                          />
                        </Col>
                        <Col xs={12} sm={8} md={4}>
                          <Select
                            placeholder="审核状态"
                            style={{ width: '100%' }}
                            value={schemeSearchAuditStatus}
                            onChange={val => {
                              setSchemeSearchAuditStatus(val)
                              fetchGlobalSchemes({ auditStatus: val, pageNum: 1 })
                            }}
                            options={[
                              { label: '全部状态', value: 'all' },
                              { label: '待审核', value: '0' },
                              { label: '营养师通过', value: '1' },
                              { label: '营养师驳回', value: '2' },
                              { label: '医师通过', value: '3' },
                              { label: '医师驳回', value: '4' },
                              { label: '数据不全', value: '5' },
                            ]}
                          />
                        </Col>
                        <Col xs={12} sm={8} md={4}>
                          <Select
                            placeholder="客户标识"
                            style={{ width: '100%' }}
                            value={schemeSearchRecordsType}
                            onChange={val => {
                              setSchemeSearchRecordsType(val)
                              fetchGlobalSchemes({ recordsType: val, pageNum: 1 })
                            }}
                            options={[
                              { label: '全部标识', value: 'all' },
                              { label: '三好卡', value: '0' },
                              { label: '安颐健康', value: '6' },
                            ]}
                          />
                        </Col>
                        <Col xs={24} sm={8} md={4}>
                          <Space>
                            <Button type="primary" icon={<SearchOutlined />} onClick={handleSchemeSearch}>
                              查询
                            </Button>
                            <Button onClick={handleSchemeReset}>重置</Button>
                          </Space>
                        </Col>
                      </Row>
                    </div>

                    <Table
                      dataSource={globalSchemes}
                      rowKey={record => String(record.id)}
                      loading={globalSchemeLoading}
                      pagination={{
                        current: schemePageNum,
                        pageSize: schemePageSize,
                        total: globalSchemeTotal,
                        showSizeChanger: true,
                        pageSizeOptions: ['10', '20', '50'],
                        showTotal: total => `共 ${total} 份方案`,
                        onChange: (page, size) => {
                          setSchemePageNum(page)
                          setSchemePageSize(size)
                          fetchGlobalSchemes({ pageNum: page, pageSize: size })
                        },
                      }}
                      size="middle"
                      className="customers-table"
                      columns={[
                        {
                          title: '客户标识',
                          dataIndex: 'recordsType',
                          key: 'recordsType',
                          width: 95,
                          align: 'center',
                          render: (type: number) => (
                            <Tag color={type === 6 ? 'volcano' : 'blue'}>
                              {type === 6 ? '安颐健康' : '三好卡'}
                            </Tag>
                          ),
                        },
                        {
                          title: '用户姓名',
                          dataIndex: 'customerName',
                          key: 'customerName',
                          width: 120,
                          render: (name: string, record: HealthSchemeRecord) => (
                            <span style={{ fontWeight: 500 }}>{name || record.userName || '-'}</span>
                          ),
                        },
                        {
                          title: '联系方式',
                          dataIndex: 'mobile',
                          key: 'mobile',
                          width: 130,
                          render: (mobile: string) => mobile || '-',
                        },
                        {
                          title: '服务类型',
                          dataIndex: 'codeType',
                          key: 'codeType',
                          width: 130,
                          render: (codeType: any) => {
                            const matched = codeTypeOptions.find(
                              item => String(item.dictValue) === String(codeType)
                            )
                            return matched ? matched.dictLabel : (codeType ?? '-')
                          },
                        },
                        {
                          title: '激活时间',
                          dataIndex: 'activationTime',
                          key: 'activationTime',
                          width: 160,
                          render: (time: string) => time || '-',
                        },
                        {
                          title: '审核状态',
                          dataIndex: 'auditStatus',
                          key: 'auditStatus',
                          width: 110,
                          align: 'center',
                          render: (status: number) => renderSchemeAuditTag(status),
                        },
                        {
                          title: '审核医师',
                          dataIndex: 'doctorName',
                          key: 'doctorName',
                          width: 100,
                          render: (name: string, record: HealthSchemeRecord) =>
                            name || record.ownerPhysicianName || '-',
                        },
                        {
                          title: '下载次数',
                          dataIndex: 'doctorDownload',
                          key: 'doctorDownload',
                          width: 90,
                          align: 'center',
                          render: (count: number) => (
                            <Badge
                              count={count || 0}
                              overflowCount={999}
                              style={{ backgroundColor: (count || 0) > 0 ? '#52c41a' : '#bfbfbf' }}
                            />
                          ),
                        },
                        {
                          title: '医师审核时间',
                          dataIndex: 'doctorAuditTime',
                          key: 'doctorAuditTime',
                          width: 160,
                          render: (time: string) => time || '-',
                        },
                        {
                          title: '创建时间',
                          dataIndex: 'createTime',
                          key: 'createTime',
                          width: 160,
                          render: (time: string) => time || '-',
                        },
                        {
                          title: '操作',
                          key: 'action',
                          width: 280,
                          fixed: 'right',
                          align: 'center',
                          render: (_: any, record: HealthSchemeRecord) => {
                            const allowDoctorAction = canDoctorOperateScheme(record.auditStatus)
                            return (
                              <Space size="small" wrap>
                                <Button
                                  type="link"
                                  size="small"
                                  style={{ padding: 0 }}
                                  onClick={() => {
                                    const name = record.customerName || record.userName || '未知客户'
                                    if (record.mobile) {
                                      handleViewCustomerByMobile(record.mobile, name)
                                    } else {
                                      openCustomerDrawer({
                                        id: record.customerId ?? '',
                                        customerId: record.customerId,
                                        customerName: name,
                                        mobile: '',
                                        ownerPhysicianName: record.ownerPhysicianName || record.doctorName,
                                      })
                                    }
                                  }}
                                >
                                  档案
                                </Button>
                                <Button
                                  type="link"
                                  size="small"
                                  style={{ padding: 0 }}
                                  onClick={() => {
                                    setGlobalSchemePreview(record)
                                    setGlobalPreviewVisible(true)
                                  }}
                                >
                                  预览
                                </Button>
                                {allowDoctorAction && (
                                  <Button
                                    type="link"
                                    size="small"
                                    style={{ padding: 0 }}
                                    onClick={() => {
                                      setGlobalSchemeAudit(record)
                                      setGlobalAuditVisible(true)
                                    }}
                                  >
                                    医师审核
                                  </Button>
                                )}
                                {allowDoctorAction && (
                                  <Button
                                    type="link"
                                    size="small"
                                    style={{ padding: 0 }}
                                    disabled={record.async === 1}
                                    onClick={() => {
                                      setGlobalSchemeEdit(record)
                                      setGlobalEditVisible(true)
                                    }}
                                  >
                                    快速修改
                                  </Button>
                                )}
                                <Button
                                  type="link"
                                  size="small"
                                  style={{ padding: 0 }}
                                  loading={globalDownloadingSchemeId === record.id}
                                  onClick={() => handleDownloadGlobalScheme(record)}
                                >
                                  下载发客户
                                </Button>
                                <Button
                                  type="link"
                                  size="small"
                                  style={{ padding: 0 }}
                                  onClick={() => handleOpenGlobalSchemeFolder(record)}
                                >
                                  定位
                                </Button>
                              </Space>
                            )
                          },
                        },
                      ]}
                    />
                  </div>
                ),
              },
            ]}
          />
        </Card>
      </Content>

      <HealthSchemePreviewModal
        visible={globalPreviewVisible}
        schemeRecord={globalSchemePreview}
        customer={schemeCustomerFromRecord(globalSchemePreview)}
        onClose={() => {
          setGlobalPreviewVisible(false)
          setGlobalSchemePreview(null)
        }}
        onEdit={record => {
          setGlobalPreviewVisible(false)
          setGlobalSchemeEdit(record)
          setGlobalEditVisible(true)
        }}
        onDownloadSuccess={bumpGlobalSchemeDownload}
      />

      <AuditHealthSchemeModal
        visible={globalAuditVisible}
        schemeRecord={globalSchemeAudit}
        onClose={() => {
          setGlobalAuditVisible(false)
          setGlobalSchemeAudit(null)
        }}
        onSuccess={() => fetchGlobalSchemes()}
      />

      <EditHealthSchemeModal
        visible={globalEditVisible}
        schemeRecord={globalSchemeEdit}
        customer={schemeCustomerFromRecord(globalSchemeEdit)}
        onClose={() => {
          setGlobalEditVisible(false)
          setGlobalSchemeEdit(null)
        }}
        onSuccess={() => fetchGlobalSchemes()}
        onDownloadSuccess={bumpGlobalSchemeDownload}
      />

      <PatientDetailDrawer
        customer={selectedCustomer}
        visible={customerDrawerVisible}
        onClose={closeCustomerDrawer}
        onScheduleAppointment={handleOpenQuickReminder}
      />

      <AppointmentModal
        visible={appointmentModalVisible}
        initialData={editingAppointment}
        presetCustomer={presetCustomerForAppt}
        defaultDate={selectedDate}
        onClose={() => {
          closeAppointmentModal()
          setPresetCustomerForAppt(null)
        }}
        onSave={async payload => {
          await saveAppointment(payload)
        }}
      />

      <ReportStorageSettingModal
        visible={storageModalVisible}
        onClose={() => setStorageModalVisible(false)}
      />
    </div>
  )
}

export default PatientListPage
