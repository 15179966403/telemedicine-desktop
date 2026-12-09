import type {
  Patient,
  PatientQuery,
  PatientList,
  CustomerRecord,
  CustomerQueryParams,
  CustomerPageResult,
  ServiceRecord,
  ServiceRecordQueryParams,
  ServiceRecordPageResult,
  AppointmentRecord,
  AppointmentQueryParams,
  MedicalReport,
  AddCustomerReportParams,
  QuestionnaireRecord,
  QuestionnaireDetailResult,
  QuestionnaireQueryParams,
  QuestionnaireAnswerItem,
  HealthSchemeRecord,
  HealthSchemeQueryParams,
  HealthSchemeDetail,
  AuditHealthSchemeParams,
} from '@/types'
import { PatientCacheService } from './patientCacheService'
import { API_BASE_URL, STORAGE_KEYS } from '@/utils/constants'
import { useAuthStore } from '@/stores/authStore'
import { StorageService } from '@/utils/storage'

const LOCAL_APPOINTMENTS_KEY = 'telemedicine_doctor_local_appointments'

function stripEmptyFields(params: Record<string, any>): Record<string, any> {
  const payload: Record<string, any> = {}
  for (const [key, value] of Object.entries(params)) {
    if (value !== '' && value !== undefined && value !== null) {
      payload[key] = value
    }
  }
  return payload
}

function isSuccessCode(code: unknown): boolean {
  return code === 200 || code === '200' || code === undefined
}

export class PatientService {
  private static instance: PatientService
  private cacheService = PatientCacheService.getInstance()

  static getInstance(): PatientService {
    if (!PatientService.instance) {
      PatientService.instance = new PatientService()
    }
    return PatientService.instance
  }

  private getToken(): string {
    const localToken =
      typeof window !== 'undefined' ? localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN) || '' : ''
    return localToken || useAuthStore.getState().token || ''
  }

  private getAuthHeaders(json = true): Record<string, string> {
    const headers: Record<string, string> = {}
    if (json) headers['Content-Type'] = 'application/json;charset=utf-8'
    const token = this.getToken()
    if (token) headers['Authorization'] = `Bearer ${token}`
    return headers
  }

  private async postJson(path: string, body: Record<string, any>): Promise<Response> {
    return fetch(`${API_BASE_URL}${path}`, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: JSON.stringify(body),
    })
  }

  private async fetchPageRows<T>(
    path: string,
    params: Record<string, any>
  ): Promise<{ rows: T[]; total: number }> {
    try {
      const res = await this.postJson(path, stripEmptyFields(params))
      if (res.ok) {
        const data = await res.json()
        if (isSuccessCode(data.code)) {
          const rows: T[] = data.rows || data.data || []
          return { rows, total: data.total || rows.length }
        }
      }
    } catch {
      // return empty fallback
    }
    return { rows: [], total: 0 }
  }

  async fetchCustomerList(
    params: CustomerQueryParams = { pageNum: 1, pageSize: 20 }
  ): Promise<CustomerPageResult> {
    try {
      const res = await this.postJson('/admin/peCustomer/pageQueryList', stripEmptyFields(params))
      if (res.ok) {
        const data = await res.json()
        if (isSuccessCode(data.code)) {
          const rows = data.rows || data.data || []
          const result: CustomerPageResult = {
            code: 200,
            msg: data.msg || 'success',
            rows,
            total: data.total || rows.length,
          }
          this.cacheService.cacheCustomerList(params, result).catch(() => {})
          return result
        }
      }
      const cached = await this.cacheService.getCachedCustomerList(params)
      if (cached) return cached
      throw new Error(`获取客户列表失败: HTTP ${res.status}`)
    } catch (error) {
      const cached = await this.cacheService.getCachedCustomerList(params)
      if (cached) return cached
      throw error instanceof Error ? error : new Error('获取客户列表失败')
    }
  }

  async fetchServiceRecordList(
    params: ServiceRecordQueryParams = { pageNum: 1, pageSize: 20 }
  ): Promise<ServiceRecordPageResult> {
    try {
      const payload = stripEmptyFields(params)
      if (payload.status !== undefined && !Array.isArray(payload.status)) {
        payload.status = [payload.status]
      }
      const res = await this.postJson('/admin/peServiceRecord/pageList', payload)
      if (res.ok) {
        const data = await res.json()
        if (isSuccessCode(data.code)) {
          const rows: ServiceRecord[] = data.rows || data.data || []
          const result: ServiceRecordPageResult = {
            code: 200,
            msg: data.msg || 'success',
            rows,
            total: data.total || rows.length,
          }
          this.cacheService.cacheServiceRecordList(params, result).catch(() => {})
          return result
        }
      }
      const cached = await this.cacheService.getCachedServiceRecordList(params)
      if (cached) return this.filterLocalServiceRecords(cached, params)
      throw new Error(`获取服务记录列表失败: HTTP ${res.status}`)
    } catch (error) {
      const cached = await this.cacheService.getCachedServiceRecordList(params)
      if (cached) return this.filterLocalServiceRecords(cached, params)
      throw error instanceof Error ? error : new Error('获取服务记录失败')
    }
  }

  private filterLocalServiceRecords(
    data: ServiceRecordPageResult,
    params: ServiceRecordQueryParams
  ): ServiceRecordPageResult {
    let rows = [...data.rows]
    if (params.status !== undefined) {
      const statusArr = Array.isArray(params.status) ? params.status : [params.status]
      if (statusArr.length > 0) rows = rows.filter(r => statusArr.includes(r.status))
    }
    if (params.isSelect === 1) {
      rows = rows.filter(r => {
        const days = Number(r.remainingDays)
        return r.status === 3 && !isNaN(days) && days >= 0 && days <= 30
      })
    }
    if (params.userName) {
      const name = params.userName.toLowerCase()
      rows = rows.filter(r => r.userName?.toLowerCase().includes(name))
    }
    if (params.mobile) rows = rows.filter(r => r.mobile?.includes(params.mobile!))
    if (params.codeType !== undefined && params.codeType !== '') {
      rows = rows.filter(r => String(r.codeType) === String(params.codeType))
    }
    if (params.recordsType !== undefined && params.recordsType !== '') {
      rows = rows.filter(r => String(r.recordsType) === String(params.recordsType))
    }
    return { code: 200, rows, total: rows.length }
  }

  async fetchCustomerProfile(params: {
    id?: string | number
    customerId?: string | number
    mobile?: string
  }): Promise<{ customer: CustomerRecord | null; reservations: AppointmentRecord[] }> {
    try {
      const queryPayload = stripEmptyFields({ pageNum: 1, pageSize: 10, ...params })
      const [customerRes, reservationRes] = await Promise.allSettled([
        this.postJson('/admin/peCustomer/pageQueryList', queryPayload).then(r => r.json()),
        params.mobile
          ? this.postJson('/admin/peReservationRecords/pageQueryList', {
              mobile: params.mobile,
              pageNum: 1,
              pageSize: 50,
            }).then(r => r.json())
          : Promise.resolve({ rows: [] }),
      ])

      let customer: CustomerRecord | null =
        customerRes.status === 'fulfilled' &&
        customerRes.value?.code === 200 &&
        customerRes.value?.rows?.length > 0
          ? customerRes.value.rows[0]
          : null

      const reservations: AppointmentRecord[] =
        reservationRes.status === 'fulfilled' &&
        reservationRes.value?.code === 200 &&
        reservationRes.value?.rows
          ? reservationRes.value.rows
          : []

      if (customer && customer.id != null) {
        this.cacheService.cacheCustomerDetail(customer.id, customer).catch(() => {})
      } else if (!customer && params.id != null) {
        customer = await this.cacheService.getCachedCustomerDetail(params.id)
      }
      return { customer, reservations }
    } catch (error) {
      if (params.id != null) {
        const cached = await this.cacheService.getCachedCustomerDetail(params.id)
        if (cached) return { customer: cached, reservations: [] }
      }
      throw error instanceof Error ? error : new Error('获取客户详情失败')
    }
  }

  async fetchCustomerReports(
    customerId: string | number,
    extraParams?: { anyiHealth?: number }
  ): Promise<MedicalReport[]> {
    if (!customerId || customerId === 'undefined' || customerId === 'null') return []
    const payload: Record<string, any> = { customerId, pageNum: 1, pageSize: 999 }
    if (extraParams?.anyiHealth !== undefined) payload.anyiHealth = extraParams.anyiHealth
    const { rows } = await this.fetchPageRows<MedicalReport>('/admin/peCustomer/reportPageList', payload)
    return rows
  }

  private async uploadMultipartFile(path: string, formData: FormData, fallbackMsg: string): Promise<string> {
    const res = await fetch(`${API_BASE_URL}${path}`, {
      method: 'POST',
      headers: this.getAuthHeaders(false),
      body: formData,
    })
    if (!res.ok) throw new Error(`${fallbackMsg}: HTTP ${res.status}`)
    const data = await res.json()
    if (data.code === 200 || data.code === '200') {
      const url = data.data?.url || data.url || data.fileName
      if (url) return url
    }
    throw new Error(data.msg || fallbackMsg)
  }

  async uploadReportAttachment(file: File): Promise<string> {
    const formData = new FormData()
    formData.append('file', file)
    return this.uploadMultipartFile('/common/upload', formData, '文件上传未返回有效地址')
  }

  async addCustomerReport(payload: AddCustomerReportParams): Promise<{ code: number; msg?: string }> {
    const res = await this.postJson('/admin/pe/addMedical', {
      customerId: payload.customerId,
      fileUrls: payload.fileUrls,
      reportName: payload.reportName || '体检报告',
      reportTime: payload.reportTime,
      medicalOrg: payload.medicalOrg,
      reportType: payload.reportType ?? 1,
      templateId: payload.templateId || '',
      alias: payload.alias || payload.reportName || '体检报告',
      associatRecord: payload.associatRecord ?? 0,
    })
    if (!res.ok) throw new Error(`新增报告接口响应异常: HTTP ${res.status}`)
    const data = await res.json()
    if (data.code === 200 || data.code === '200') return data
    throw new Error(data.msg || '保存体检报告失败')
  }

  async fetchReservationList(
    params: AppointmentQueryParams = { pageNum: 1, pageSize: 50 }
  ): Promise<{ rows: AppointmentRecord[]; total: number }> {
    return this.fetchPageRows<AppointmentRecord>('/admin/peReservationRecords/pageQueryList', params)
  }

  async getLocalAppointments(): Promise<AppointmentRecord[]> {
    try {
      return ((await StorageService.getItem(LOCAL_APPOINTMENTS_KEY)) as AppointmentRecord[]) || []
    } catch {
      return []
    }
  }

  async saveLocalAppointment(record: Partial<AppointmentRecord>): Promise<AppointmentRecord> {
    const existing = await this.getLocalAppointments()
    const now = new Date().toISOString()
    const rawId = record.id != null ? record.id : `local_${Date.now()}`

    const newRecord: AppointmentRecord = {
      userName: record.userName || '客户',
      mobile: record.mobile || '',
      reservationDate: record.reservationDate || now.split('T')[0],
      startTime: record.startTime || '09:00',
      endTime: record.endTime || '09:30',
      reservationType: record.reservationType || 3,
      reservationTypeName: record.reservationTypeName || '随访复查',
      status: record.status ?? 0,
      doctorName: record.doctorName || '当前医生',
      remarks: record.remarks || '',
      isLocal: true,
      syncStatus: 'local_only',
      createdAt: record.createdAt || now,
      updatedAt: now,
      id: rawId,
      customerId: record.customerId,
    }

    const index = existing.findIndex(item => item.id === newRecord.id)
    const updated =
      index >= 0
        ? existing.map((item, idx) => (idx === index ? { ...item, ...newRecord } : item))
        : [newRecord, ...existing]

    await StorageService.setItem(LOCAL_APPOINTMENTS_KEY, updated)
    return newRecord
  }

  async deleteLocalAppointment(id: string | number): Promise<void> {
    const existing = await this.getLocalAppointments()
    await StorageService.setItem(
      LOCAL_APPOINTMENTS_KEY,
      existing.filter(item => item.id !== id)
    )
  }

  async getCombinedAppointments(
    params: AppointmentQueryParams = { pageNum: 1, pageSize: 100 }
  ): Promise<{ rows: AppointmentRecord[]; total: number }> {
    try {
      const [remoteRes, localList] = await Promise.all([
        this.fetchReservationList(params),
        this.getLocalAppointments(),
      ])
      const filteredLocal = params.reservationDate
        ? localList.filter(item => item.reservationDate === params.reservationDate)
        : localList
      const combined = [...filteredLocal, ...remoteRes.rows]
      return { rows: combined, total: combined.length }
    } catch {
      const localList = await this.getLocalAppointments()
      return { rows: localList, total: localList.length }
    }
  }

  private mapCustomerToPatient(item: CustomerRecord): Patient {
    return {
      id: item.id,
      customerId: item.customerId,
      name: item.customerName || (item as any).userName || (item as any).name || '客户',
      age: Number(item.age) || 0,
      gender: item.gender === 1 || item.gender === '1' ? 'male' : 'female',
      phone: item.mobile || (item as any).phone || '',
      idCard: item.idCardNo,
      tags: [
        ...(item.abTag ? item.abTag.split(',') : []),
        ...(item.chTag ? item.chTag.split(',') : []),
      ].filter(Boolean),
      vipName: item.vipName,
      companyName: item.companyName,
      subCompanyName: item.subCompanyName,
      ownerPhysicianName: item.ownerPhysicianName,
      ownerCsName: item.ownerCsName,
      medicalHistory: [],
      createdAt: item.createTime ? new Date(item.createTime) : new Date(),
      updatedAt: item.updateTime ? new Date(item.updateTime) : new Date(),
    }
  }

  async getPatientList(query: PatientQuery = { page: 1, pageSize: 20 }): Promise<PatientList> {
    try {
      const kw = query.keyword ? query.keyword.trim() : ''
      const isDigitsOnly = kw && /^\d+$/.test(kw)
      const res = await this.fetchCustomerList({
        pageNum: query.page,
        pageSize: query.pageSize,
        customerName: query.customerName || (!isDigitsOnly && kw ? kw : undefined),
        mobile: query.mobile || (isDigitsOnly && kw ? kw : undefined),
      })
      const patients = res.rows.map(item => this.mapCustomerToPatient(item))
      return { patients, total: res.total, page: query.page, pageSize: query.pageSize }
    } catch {
      return { patients: [], total: 0, page: 1, pageSize: 20 }
    }
  }

  async getPatientDetail(patientId: string | number): Promise<Patient> {
    const { customer } = await this.fetchCustomerProfile({ id: patientId })
    if (!customer) throw new Error('未找到患者档案')
    return this.mapCustomerToPatient(customer)
  }

  async fetchCustomerQuestionnaires(
    params: QuestionnaireQueryParams
  ): Promise<{ rows: QuestionnaireRecord[]; total: number }> {
    return this.fetchPageRows<QuestionnaireRecord>('/admin/peQuestionnaireInfo/pageQueryList', {
      pageNum: 1,
      pageSize: 50,
      ...params,
    })
  }

  async fetchQuestionnaireDetail(id: string | number): Promise<QuestionnaireDetailResult> {
    const res = await this.postJson('/admin/peQuestionnaireInfo/details', { id })
    if (!res.ok) throw new Error(`获取问卷详情失败: HTTP ${res.status}`)
    const data = await res.json()
    if (!isSuccessCode(data.code)) throw new Error(data.msg || '获取问卷详情失败')

    const rawData = data.data || data
    const answerMap = new Map<string | number, any>()

    for (const item of rawData.lineDetailsVos || []) {
      const key = item.questionnaireTitleId ?? item.id
      if (item.questionType == 3) {
        answerMap.set(key, { ...item })
        continue
      }
      const firstAnswer = item.answerResponseVos?.[0]
      let answerLabel = firstAnswer?.answerLabel || ''
      if (item.questionAnswer) {
        answerLabel = answerLabel ? `${answerLabel}-${item.questionAnswer}` : item.questionAnswer
      }
      const existing = answerMap.get(key)
      if (existing) {
        existing.answerResponseVos?.push({ ...firstAnswer, answerLabel })
      } else {
        answerMap.set(key, {
          ...item,
          answerResponseVos: firstAnswer ? [{ ...firstAnswer, answerLabel }] : [],
        })
      }
    }

    const answerList: QuestionnaireAnswerItem[] = Array.from(answerMap.values()).map((item: any) => {
      let questionAnswer = item.questionAnswer || ''
      if (item.questionType != 3 && item.answerResponseVos?.length) {
        questionAnswer = item.answerResponseVos
          .map((c: any) => c.answerLabel)
          .filter(Boolean)
          .join('，')
      }
      return {
        id: item.id,
        questionnaireTitleId: item.questionnaireTitleId,
        questionName: item.titleResponseVo?.questionName || item.questionName || '未命名问题',
        questionAnswer: questionAnswer || '未作答',
        questionType: item.questionType,
      }
    })

    return { ...rawData, id: rawData.id ?? id, answerList }
  }

  async exportQuestionnaireExcel(id: string | number, defaultFileName?: string): Promise<void> {
    const res = await this.postJson('/admin/peQuestionnaireInfo/export', {
      id,
      questionCode: 'customerSatisfactionSurvey',
    })
    if (!res.ok) throw new Error(`导出接口异常: HTTP ${res.status}`)

    const contentDisposition =
      res.headers.get('Content-Disposition') || res.headers.get('content-disposition')
    let fileName = defaultFileName || `健康生活问卷_${id}.xlsx`
    if (contentDisposition) {
      const utf8Match = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i)
      const asciiMatch = contentDisposition.match(/filename="?([^";]+)"?/i)
      if (utf8Match?.[1]) fileName = decodeURIComponent(utf8Match[1])
      else if (asciiMatch?.[1]) fileName = decodeURIComponent(asciiMatch[1])
    }

    const blob = await res.blob()
    const urlBlob = window.URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = urlBlob
    link.download = fileName
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    window.URL.revokeObjectURL(urlBlob)
  }

  async fetchHealthSchemeList(
    params: HealthSchemeQueryParams
  ): Promise<{ rows: HealthSchemeRecord[]; total: number }> {
    return this.fetchPageRows<HealthSchemeRecord>(
      '/admin/customerHealthSchemeRecord/pageQueryList',
      { pageNum: 1, pageSize: 20, ...params }
    )
  }

  async fetchHealthSchemeDetail(healthSchemeRecordId: string | number): Promise<HealthSchemeDetail> {
    const res = await this.postJson('/admin/customerHealthSchemeInfo/detail', {
      healthSchemeRecordId,
    })
    if (!res.ok) throw new Error(`获取方案详情接口异常: HTTP ${res.status}`)
    const data = await res.json()
    if (data.data) return data.data
    throw new Error(data.msg || '获取健管方案详情失败')
  }

  async updateHealthSchemeRecord(
    payload: HealthSchemeDetail
  ): Promise<{ code: number; msg?: string }> {
    const res = await this.postJson(
      '/admin/customerHealthSchemeRecord/updateHealthSchemeRecord',
      payload as Record<string, any>
    )
    if (!res.ok) throw new Error(`更新方案接口异常: HTTP ${res.status}`)
    const data = await res.json()
    if (data.code === 200 || data.code === '200') return data
    throw new Error(data.msg || '更新健管方案失败')
  }

  async auditHealthSchemeRecord(
    params: AuditHealthSchemeParams
  ): Promise<{ code: number; msg?: string }> {
    const res = await this.postJson('/admin/customerHealthSchemeRecord/auditStatus', params)
    if (!res.ok) throw new Error(`审核健管方案接口异常: HTTP ${res.status}`)
    const data = await res.json()
    if (data.code === 200 || data.code === '200') return data
    throw new Error(data.msg || '审核健管方案失败')
  }

  async uploadHealthSchemeFile(file: File): Promise<string> {
    const formData = new FormData()
    formData.append('file', file)
    formData.append('bucketName', 'healthScheme')
    return this.uploadMultipartFile(
      '/common/public/uploadV2',
      formData,
      '上传方案文件未返回有效地址'
    )
  }

  async recordHealthSchemeDownload(id: string | number): Promise<void> {
    try {
      await fetch(`${API_BASE_URL}/admin/customerHealthSchemeRecord/updateDownload/${id}`, {
        method: 'GET',
        headers: this.getAuthHeaders(),
      })
    } catch {
      // ignore download counter failure
    }
  }

  async fetchStaffByRole(
    roleKey: string = '医师'
  ): Promise<Array<{ value: string | number; label: string }>> {
    try {
      const res = await this.postJson('/system/user/listWithRoleKey', { tenantId: 0, roleKey })
      if (res.ok) {
        const data = await res.json()
        const list = data.rows || data.data
        if (data.code === 200 && Array.isArray(list)) {
          return list.map((item: any) => ({
            value: item.userId ?? item.id,
            label: item.trueName || item.nickName || item.userName || '未知人员',
          }))
        }
      }
    } catch {
      // ignore
    }
    return []
  }
}

export const patientService = PatientService.getInstance()
