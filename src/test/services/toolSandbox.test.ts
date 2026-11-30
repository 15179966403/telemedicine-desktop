import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { PendingToolConfirmation } from '@/types'

const mocks = vi.hoisted(() => ({
  getPatientDetail: vi.fn(),
  fetchCustomerReports: vi.fn(),
  fetchServiceRecordList: vi.fn(),
  updatePatientTags: vi.fn(),
  downloadBatchFiles: vi.fn(),
  logToolAudit: vi.fn(),
}))

vi.mock('@/services/patientService', () => ({
  patientService: {
    getPatientDetail: mocks.getPatientDetail,
    fetchCustomerReports: mocks.fetchCustomerReports,
    fetchServiceRecordList: mocks.fetchServiceRecordList,
    updatePatientTags: mocks.updatePatientTags,
  },
}))

vi.mock('@/services/reportFileService', () => ({
  reportFileService: { downloadBatchFiles: mocks.downloadBatchFiles },
}))

vi.mock('@/services/ai/aiService', () => ({
  aiService: { logToolAudit: mocks.logToolAudit },
}))

import { ToolSandbox } from '@/services/ai/toolSandbox'
import { AGENT_TOOLS } from '@/services/ai/toolRegistry'

type ToolResult = Record<string, any>

function parse(result: string): ToolResult {
  return JSON.parse(result) as ToolResult
}

const customer = { id: '234', name: '张三', phone: '13800000000' }

const report = {
  id: 'r1',
  reportId: 'r1',
  reportName: '2025年度体检报告',
  reportTime: '2025-05-18',
  medicalOrg: '美年大健康',
  fileUrls: ['https://files.example.com/a.png', 'https://files.example.com/b.pdf'],
}

describe('toolSandbox', () => {
  let sandbox: ToolSandbox
  let doctorAllows: boolean
  let confirmations: PendingToolConfirmation[]

  beforeEach(() => {
    Object.values(mocks).forEach((mock) => mock.mockReset())
    sandbox = new ToolSandbox()
    doctorAllows = true
    confirmations = []
    // 沙箱等待的是 confirmation.resolve()，处理函数的返回值不参与判断
    sandbox.setConfirmationHandler((confirmation) => {
      confirmations.push(confirmation)
      confirmation.resolve(doctorAllows)
      return Promise.resolve(doctorAllows)
    })
  })

  const download = (args: Record<string, unknown> = { reportId: 'r1' }) =>
    sandbox.executeToolCall(
      'sess-1',
      'call-1',
      'download_medical_report',
      JSON.stringify(args),
      customer
    )

  describe('download_medical_report', () => {
    it('按报告编号从报告列表里查出附件再下载，成功时如实报告', async () => {
      mocks.fetchCustomerReports.mockResolvedValue([report])
      mocks.downloadBatchFiles.mockResolvedValue([
        { success: true, url: 'a', localPath: 'D:\\报告库\\张三\\a.png', fileName: 'a.png', fileSize: 1 },
        { success: true, url: 'b', localPath: 'D:\\报告库\\张三\\b.pdf', fileName: 'b.pdf', fileSize: 1 },
      ])

      const result = parse(await download())

      expect(result.status).toBe('success')
      expect(result.message).toBe('体检报告「2025年度体检报告」的 2 个附件已全部下载到本地')
      expect(result.localPaths).toEqual(['D:\\报告库\\张三\\a.png', 'D:\\报告库\\张三\\b.pdf'])
      // 客户和报告信息都由工具层从当前客户、报告列表里取，不依赖模型转述
      expect(mocks.downloadBatchFiles).toHaveBeenCalledWith({
        customerId: '234',
        customerName: '张三',
        mobile: '13800000000',
        reportId: 'r1',
        reportDate: '2025-05-18',
        medicalOrg: '美年大健康',
        fileUrls: report.fileUrls,
      })
      // 下载属于 L2 操作：执行前记录了医生的确认
      expect(mocks.logToolAudit).toHaveBeenCalledWith(
        expect.objectContaining({ tool_name: 'download_medical_report', user_action: 'confirmed' })
      )
    })

    it('部分附件失败时返回失败，并说明成功和失败的数量', async () => {
      mocks.fetchCustomerReports.mockResolvedValue([report])
      mocks.downloadBatchFiles.mockResolvedValue([
        { success: true, url: 'a', localPath: 'D:\\报告库\\a.png', fileName: 'a.png', fileSize: 1 },
        {
          success: false,
          url: 'b',
          localPath: 'D:\\报告库\\b.pdf',
          fileName: 'b.pdf',
          fileSize: 0,
          error: 'HTTP 状态码: 404',
        },
      ])

      const result = parse(await download())

      expect(result.status).toBe('error')
      expect(result.message).toBe(
        '体检报告「2025年度体检报告」共 2 个附件，1 个下载失败（HTTP 状态码: 404），1 个已保存到本地'
      )
      expect(result).not.toHaveProperty('localPaths')
    })

    it('下载出错时返回失败，不再编造本地路径', async () => {
      mocks.fetchCustomerReports.mockResolvedValue([report])
      mocks.downloadBatchFiles.mockRejectedValue(new Error('磁盘不可写'))

      const result = parse(await download())

      expect(result.status).toBe('error')
      expect(result.message).toBe('下载体检报告失败: 磁盘不可写')
      expect(JSON.stringify(result)).not.toContain('TelemedData')
    })

    it('找不到对应报告时不下载', async () => {
      mocks.fetchCustomerReports.mockResolvedValue([report])

      const result = parse(await download({ reportId: 'r9' }))

      expect(result).toEqual({ status: 'error', message: '没有找到编号为 r9 的体检报告' })
      expect(mocks.downloadBatchFiles).not.toHaveBeenCalled()
    })

    it('报告没有附件时不下载', async () => {
      mocks.fetchCustomerReports.mockResolvedValue([{ ...report, fileUrls: [] }])

      const result = parse(await download())

      expect(result.status).toBe('error')
      expect(result.message).toContain('没有可下载的附件')
      expect(mocks.downloadBatchFiles).not.toHaveBeenCalled()
    })

    it('模型没有给报告编号时不下载', async () => {
      const result = parse(await download({}))

      expect(result.status).toBe('error')
      expect(result.message).toContain('缺少报告编号')
      expect(mocks.fetchCustomerReports).not.toHaveBeenCalled()
    })

    it('医生拒绝后不下载，并记录拒绝', async () => {
      doctorAllows = false
      mocks.fetchCustomerReports.mockResolvedValue([report])

      const result = parse(await download())

      expect(result.status).toBe('cancelled_by_user')
      expect(mocks.downloadBatchFiles).not.toHaveBeenCalled()
      expect(mocks.logToolAudit).toHaveBeenCalledWith(
        expect.objectContaining({ user_action: 'rejected' })
      )
      expect(confirmations).toHaveLength(1)
      expect(confirmations[0].title).toContain('下载体检报告')
      // 确认卡片上显示作用客户，医生才能核对
      expect(confirmations[0].customerName).toBe('张三')
    })
  })

  describe('示范数据已移除', () => {
    it('客户编号以 demo_ 开头也不会返回编造的体检报告，照常查后台', async () => {
      mocks.fetchCustomerReports.mockResolvedValue([])

      const result = parse(
        await sandbox.executeToolCall('sess-1', 'c', 'list_patient_reports', '{}', { id: 'demo_101', name: 'x' })
      )

      expect(mocks.fetchCustomerReports).toHaveBeenCalledWith('demo_101')
      expect(result).toEqual({ status: 'success', data: [], message: '该客户在系统中暂无体检报告记录' })
    })

    it('客户编号以 demo_ 开头也不会返回编造的服务记录，照常查后台', async () => {
      mocks.fetchServiceRecordList.mockResolvedValue({ code: 200, rows: [], total: 0 })

      const result = parse(
        await sandbox.executeToolCall('sess-1', 'c', 'list_service_records', '{}', {
          id: 'demo_101',
          name: '示范',
          phone: '13900000000',
        })
      )

      expect(result).toEqual({ status: 'success', data: [], message: '该客户暂无服务记录' })
      expect(JSON.stringify(result)).not.toContain('李主任')
    })

    it('客户编号以 demo_ 开头也照常查后台档案', async () => {
      mocks.getPatientDetail.mockRejectedValue(new Error('网络错误'))

      await sandbox.executeToolCall('sess-1', 'c', 'get_patient_profile', '{}', { id: 'demo_101', name: '示范' })

      expect(mocks.getPatientDetail).toHaveBeenCalledWith('demo_101')
    })
  })

  describe('没有客户信息时不查询', () => {
    it('服务记录缺少姓名和手机号时不查询，避免把所有客户的记录都取回来', async () => {
      const result = parse(await sandbox.executeToolCall('sess-1', 'c', 'list_service_records', '{}'))

      expect(result).toEqual({ status: 'error', message: '缺少客户姓名或手机号，无法查询服务记录' })
      expect(mocks.fetchServiceRecordList).not.toHaveBeenCalled()
    })

    it('有手机号时按手机号和姓名查询', async () => {
      mocks.fetchServiceRecordList.mockResolvedValue({ code: 200, rows: [], total: 0 })

      const result = parse(
        await sandbox.executeToolCall('sess-1', 'c', 'list_service_records', '{}', customer)
      )

      expect(result.status).toBe('success')
      expect(mocks.fetchServiceRecordList).toHaveBeenCalledWith(
        expect.objectContaining({ mobile: '13800000000', userName: '张三' })
      )
    })
  })

  describe('get_patient_profile', () => {
    it('后台查不到时退回本地档案，档案里没有的字段留空', async () => {
      mocks.getPatientDetail.mockRejectedValue(new Error('网络错误'))

      const result = parse(
        await sandbox.executeToolCall('sess-1', 'call-2', 'get_patient_profile', '{}', {
          id: '234',
          name: '张三',
          tags: ['高血压'],
        })
      )

      expect(result.status).toBe('success')
      expect(result.data).toMatchObject({ id: '234', name: '张三', tags: ['高血压'] })
      expect(result.data.vipName).toBeUndefined()
      expect(result.data.companyName).toBeUndefined()
      expect(result.data.ownerPhysicianName).toBeUndefined()
      expect(JSON.stringify(result)).not.toMatch(/标准VIP|健康管理客户|主治医生/)
    })

    it('既查不到后台、也没有本地档案时返回失败', async () => {
      mocks.getPatientDetail.mockRejectedValue(new Error('网络错误'))

      const result = parse(await sandbox.executeToolCall('sess-1', 'call-2', 'get_patient_profile', '{}'))

      expect(result.status).toBe('error')
      expect(result.message).toContain('未找到客户')
    })
  })

  describe('工具注册表', () => {
    it('修改客户标签的工具已经下线，模型再调用时按未知工具处理', async () => {
      expect(AGENT_TOOLS.map((tool) => tool.name)).toEqual([
        'get_patient_profile',
        'list_patient_reports',
        'list_service_records',
        'download_medical_report',
      ])

      const result = parse(
        await sandbox.executeToolCall('sess-1', 'call-3', 'update_patient_tags', '{"tags":["糖尿病"]}')
      )

      expect(result.error).toContain('未知指令工具')
      expect(mocks.updatePatientTags).not.toHaveBeenCalled()
    })
  })
})
