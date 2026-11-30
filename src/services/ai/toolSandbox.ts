// AI 工具安全沙箱与人机协同执行器 (ToolSandbox)
import { AGENT_TOOLS } from './toolRegistry'
import { aiService } from './aiService'
import { patientService } from '@/services/patientService'
import { reportFileService } from '@/services/reportFileService'
import type { MedicalReport, PendingToolConfirmation } from '@/types'

type ConfirmationHandler = (confirmation: PendingToolConfirmation) => Promise<boolean>

export class ToolSandbox {
  private static instance: ToolSandbox
  private confirmationHandler?: ConfirmationHandler

  static getInstance(): ToolSandbox {
    if (!ToolSandbox.instance) {
      ToolSandbox.instance = new ToolSandbox()
    }
    return ToolSandbox.instance
  }

  /**
   * 注册前端人机确认回调处理器 (通常由 aiAgentStore 或 UI 注册)
   */
  setConfirmationHandler(handler: ConfirmationHandler) {
    this.confirmationHandler = handler
  }

  /**
   * 核心分发与执行逻辑
   */
  async executeToolCall(
    sessionId: string,
    toolCallId: string,
    toolName: string,
    rawArgs: string,
    fallbackPatient?: any
  ): Promise<string> {
    const toolDef = AGENT_TOOLS.find((t) => t.name === toolName)
    if (!toolDef) {
      return JSON.stringify({
        error: `未知指令工具: ${toolName}`,
      })
    }

    let parsedArgs: Record<string, any> = {}
    try {
      parsedArgs = JSON.parse(rawArgs || '{}')
    } catch {
      return JSON.stringify({
        error: '指令参数解析失败，非合法 JSON 格式',
      })
    }

    const { securityLevel } = toolDef

    // 1. 如果是 Level 2 或 Level 3，必须经过人机协同确认
    if (securityLevel === 'L2' || securityLevel === 'L3') {
      if (!this.confirmationHandler) {
        return JSON.stringify({
          status: 'rejected',
          error: '未连接人机交互确认通道，安全沙箱拦截执行',
        })
      }

      const confirmationId = `conf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
      // 确认卡片上要显示这次操作作用于哪位客户，医生才能核对
      const customerName =
        fallbackPatient?.name ||
        parsedArgs.patientInfo?.name ||
        parsedArgs.customerName ||
        parsedArgs.name ||
        ''
      let title = ''
      let description = ''

      if (toolName === 'download_medical_report') {
        title = 'AI 请求下载体检报告'
        description = `AI 请求把客户「${customerName || '未识别'}」的体检报告「${parsedArgs.reportName || parsedArgs.reportId}」下载到本地。此操作会产生网络流量。`
      } else {
        title = `AI 请求执行 ${toolName}`
        description = `参数: ${JSON.stringify(parsedArgs)}`
      }

      let allowed = false
      try {
        allowed = await new Promise<boolean>((resolve) => {
          this.confirmationHandler!({
            confirmationId,
            sessionId,
            toolCallId,
            toolName,
            securityLevel,
            parameters: parsedArgs,
            title,
            description,
            customerName: customerName || undefined,
            resolve,
          })
        })
      } catch (e) {
        allowed = false
      }

      if (!allowed) {
        // 记录审计日志：医生拒绝
        await aiService.logToolAudit({
          id: `audit_${Date.now()}`,
          session_id: sessionId,
          tool_name: toolName,
          security_level: securityLevel,
          parameters: JSON.stringify(parsedArgs),
          user_action: 'rejected',
          execution_result: '医生取消了该操作',
          created_at: new Date().toISOString(),
        })

        return JSON.stringify({
          status: 'cancelled_by_user',
          message: '医生审核后拒绝/取消了该指令的执行，请调整后续方案或询问医生具体意图。',
        })
      }

      // 医生已同意，记录审计
      await aiService.logToolAudit({
        id: `audit_${Date.now()}`,
        session_id: sessionId,
        tool_name: toolName,
        security_level: securityLevel,
        parameters: JSON.stringify(parsedArgs),
        user_action: 'confirmed',
        execution_result: '医生已核准执行',
        created_at: new Date().toISOString(),
      })
    } else {
      // Level 1: 自动放行审计
      await aiService.logToolAudit({
        id: `audit_${Date.now()}`,
        session_id: sessionId,
        tool_name: toolName,
        security_level: 'L1',
        parameters: JSON.stringify(parsedArgs),
        user_action: 'auto_allowed',
        execution_result: '安全只读自动放行',
        created_at: new Date().toISOString(),
      })
    }

    // 2. 真实业务调用分发
    try {
      const result = await this.invokeRealService(toolName, parsedArgs, fallbackPatient)
      return JSON.stringify(result)
    } catch (err: any) {
      return JSON.stringify({
        status: 'error',
        message: err.message || '工具底层调用执行失败',
      })
    }
  }

  /**
   * 调用本地各模块真实的 Service
   */
  private async invokeRealService(
    toolName: string,
    args: Record<string, any>,
    fallbackPatient?: any
  ): Promise<any> {
    // 逻辑层精准解析客户档案对象与各接口所需 ID
    const profile = args.patientInfo || {}
    // 在系统后台中：peCustomer 表主键为 id；体检报告 reportPageList 参数为 customerId（值等于 peCustomer.id）
    const realCustomerId =
      profile.id ||
      args.patientId ||
      args.id ||
      args.customerId ||
      profile.customerId ||
      fallbackPatient?.id

    const customerMobile =
      profile.phone ||
      args.mobile ||
      args.phone ||
      fallbackPatient?.phone

    const customerName =
      profile.name ||
      args.customerName ||
      args.name ||
      fallbackPatient?.name ||
      '客户'

    switch (toolName) {
      case 'get_patient_profile': {
        if (realCustomerId && String(realCustomerId).trim() !== '') {
          try {
            const detail = await patientService.getPatientDetail(realCustomerId)
            if (detail && detail.name) {
              return {
                status: 'success',
                data: detail,
              }
            }
          } catch {}
        }

        // 后台查询失败时，退回当前选中的客户档案。档案里没有的字段留空，不编造
        const p = fallbackPatient || profile
        if (p && p.name) {
          return {
            status: 'success',
            data: {
              id: p.id,
              customerId: p.customerId,
              name: p.name,
              age: p.age,
              gender: p.gender,
              phone: p.phone,
              tags: p.tags || [],
              vipName: p.vipName,
              companyName: p.companyName,
              ownerPhysicianName: p.ownerPhysicianName,
              medicalHistory: p.medicalHistory || [],
              notice: '后台档案查询失败，以上是本地已有的档案信息',
            },
          }
        }

        return {
          status: 'error',
          message: `未找到客户 ${realCustomerId || '未指定'} 的健康档案`,
        }
      }
      case 'list_patient_reports': {
        // 关键逻辑：查询体检报告必须使用客户的真实主键 ID (即 peCustomer.id)
        // 严禁发送空 customerId，避免后台全表返回他人报告导致手机号混淆
        if (!realCustomerId || String(realCustomerId).trim() === '' || realCustomerId === 'undefined') {
          return {
            status: 'success',
            data: [],
            message: '未指定有效客户 ID，未检索到体检报告',
          }
        }

        try {
          const reports = await patientService.fetchCustomerReports(realCustomerId)
          return {
            status: 'success',
            data: reports || [],
            message: reports && reports.length > 0
              ? `查询到 ${reports.length} 份体检报告`
              : '该客户在系统中暂无体检报告记录',
          }
        } catch (err: any) {
          return {
            status: 'error',
            message: `查询体检报告失败: ${err.message}`,
          }
        }
      }
      case 'list_service_records': {
        // 这个接口只能按姓名或手机号筛选。两个都没有时不查询，否则会把所有客户的服务记录都取回来
        const hasName = Boolean(customerName) && customerName !== '客户'
        if (!customerMobile && !hasName) {
          return { status: 'error', message: '缺少客户姓名或手机号，无法查询服务记录' }
        }

        try {
          const records = await patientService.fetchServiceRecordList({
            userName: customerName !== '客户' ? customerName : undefined,
            mobile: customerMobile || undefined,
            pageNum: 1,
            pageSize: 20,
          })
          const rows = records?.rows || []
          return {
            status: 'success',
            data: rows,
            message: rows.length > 0 ? `查询到 ${rows.length} 条服务记录` : '该客户暂无服务记录',
          }
        } catch (err: any) {
          return {
            status: 'error',
            message: `查询服务记录失败: ${err.message}`,
          }
        }
      }
      case 'download_medical_report': {
        if (!realCustomerId || String(realCustomerId).trim() === '') {
          return { status: 'error', message: '未指定有效客户，无法下载体检报告' }
        }
        const reportId = String(args.reportId ?? args.report_id ?? '').trim()
        if (!reportId) {
          return { status: 'error', message: '缺少报告编号，无法确定要下载哪份体检报告' }
        }

        // 附件地址只有报告列表里有：由工具层按报告编号查出来，不依赖模型转述
        let reports: MedicalReport[] = []
        try {
          reports = await patientService.fetchCustomerReports(realCustomerId)
        } catch (err: any) {
          return { status: 'error', message: `查询体检报告列表失败: ${err.message || err}` }
        }
        const report = reports.find((item) => String(item.reportId ?? item.id) === reportId)
        const reportName = report?.reportName || report?.alias || args.reportName || `报告 ${reportId}`
        if (!report) {
          return { status: 'error', message: `没有找到编号为 ${reportId} 的体检报告` }
        }
        const fileUrls = Array.isArray(report.fileUrls) ? report.fileUrls : []
        if (fileUrls.length === 0) {
          return { status: 'error', message: `体检报告「${reportName}」没有可下载的附件` }
        }

        try {
          const results = await reportFileService.downloadBatchFiles({
            customerId: realCustomerId,
            customerName,
            mobile: customerMobile || '',
            reportId,
            reportDate: report.reportTime || report.uploadTime,
            medicalOrg: report.medicalOrg,
            fileUrls,
          })
          const failed = results.filter((item) => !item.success)
          if (failed.length > 0) {
            return {
              status: 'error',
              message: `体检报告「${reportName}」共 ${fileUrls.length} 个附件，${failed.length} 个下载失败（${failed[0].error || '未知原因'}），${results.length - failed.length} 个已保存到本地`,
            }
          }
          return {
            status: 'success',
            message: `体检报告「${reportName}」的 ${results.length} 个附件已全部下载到本地`,
            localPaths: results.map((item) => item.localPath),
          }
        } catch (err: any) {
          return { status: 'error', message: `下载体检报告失败: ${err.message || err}` }
        }
      }
      default:
        return {
          status: 'error',
          message: `未找到执行器映射: ${toolName}`,
        }
    }
  }
}

export const toolSandbox = ToolSandbox.getInstance()
