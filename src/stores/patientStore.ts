import { create } from 'zustand'
import type {
  CustomerRecord,
  CustomerQueryParams,
  ServiceRecord,
  ServiceRecordQueryParams,
  AppointmentRecord,
  AppointmentQueryParams,
} from '@/types'
import { PatientService } from '@/services/patientService'

export type PatientTabKey = 'customerList' | 'serviceExpiration' | 'calendar' | 'schemes'

interface PatientState {
  activeTab: PatientTabKey
  customers: CustomerRecord[]
  customerTotal: number
  customerLoading: boolean
  customerParams: CustomerQueryParams

  serviceRecords: ServiceRecord[]
  serviceTotal: number
  serviceLoading: boolean
  serviceParams: ServiceRecordQueryParams

  appointments: AppointmentRecord[]
  appointmentTotal: number
  appointmentLoading: boolean
  selectedDate: string
  appointmentModalVisible: boolean
  editingAppointment: AppointmentRecord | null

  selectedCustomer: CustomerRecord | null
  customerDrawerVisible: boolean

  loading: boolean
  error: string | null
}

interface PatientActions {
  setActiveTab: (tab: PatientTabKey) => void
  setCustomerParams: (params: Partial<CustomerQueryParams>) => void
  fetchCustomers: (overrideParams?: Partial<CustomerQueryParams>) => Promise<void>
  selectCustomer: (customer: CustomerRecord | null) => void
  openCustomerDrawer: (customer: CustomerRecord) => void
  closeCustomerDrawer: () => void

  setServiceParams: (params: Partial<ServiceRecordQueryParams>) => void
  fetchServiceRecords: (overrideParams?: Partial<ServiceRecordQueryParams>) => Promise<void>

  setSelectedDate: (date: string) => void
  fetchAppointments: (params?: AppointmentQueryParams) => Promise<void>
  saveAppointment: (appt: Partial<AppointmentRecord>) => Promise<void>
  deleteAppointment: (id: string | number) => Promise<void>
  openAppointmentModal: (appt?: AppointmentRecord | null) => void
  closeAppointmentModal: () => void
  clearError: () => void
}

function mergeQuery<T extends Record<string, any>>(current: T, override?: Partial<T>): T {
  const next = { ...current, ...override }
  if (override) {
    for (const [key, value] of Object.entries(override)) {
      if (value === undefined) delete next[key]
    }
  }
  return next
}

export const usePatientStore = create<PatientState & PatientActions>((set, get) => {
  const patientService = PatientService.getInstance()

  return {
    activeTab: 'customerList',

    customers: [],
    customerTotal: 0,
    customerLoading: false,
    customerParams: { pageNum: 1, pageSize: 20, customerName: '', mobile: '' },

    serviceRecords: [],
    serviceTotal: 0,
    serviceLoading: false,
    serviceParams: { pageNum: 1, pageSize: 20, userName: '', mobile: '', status: [2, 3] },

    appointments: [],
    appointmentTotal: 0,
    appointmentLoading: false,
    selectedDate: new Date().toISOString().split('T')[0],
    appointmentModalVisible: false,
    editingAppointment: null,

    selectedCustomer: null,
    customerDrawerVisible: false,

    loading: false,
    error: null,

    setActiveTab: tab => set({ activeTab: tab }),

    setCustomerParams: params =>
      set({ customerParams: { ...get().customerParams, ...params } }),

    fetchCustomers: async overrideParams => {
      const query = mergeQuery(get().customerParams, overrideParams)
      set({ customerLoading: true, error: null, customerParams: query })
      try {
        const res = await patientService.fetchCustomerList(query)
        set({
          customers: res.rows || [],
          customerTotal: res.total || 0,
          customerLoading: false,
        })
      } catch (err) {
        set({
          customerLoading: false,
          error: err instanceof Error ? err.message : '获取客户列表失败',
        })
      }
    },

    selectCustomer: customer => set({ selectedCustomer: customer }),
    openCustomerDrawer: customer => set({ selectedCustomer: customer, customerDrawerVisible: true }),
    closeCustomerDrawer: () => set({ customerDrawerVisible: false }),

    setServiceParams: params =>
      set({ serviceParams: { ...get().serviceParams, ...params } }),

    fetchServiceRecords: async overrideParams => {
      const query = mergeQuery(get().serviceParams, overrideParams)
      set({ serviceLoading: true, error: null, serviceParams: query })
      try {
        const res = await patientService.fetchServiceRecordList(query)
        set({
          serviceRecords: res.rows || [],
          serviceTotal: res.total || 0,
          serviceLoading: false,
        })
      } catch (err) {
        set({
          serviceLoading: false,
          error: err instanceof Error ? err.message : '获取服务记录失败',
        })
      }
    },

    setSelectedDate: date => set({ selectedDate: date }),

    fetchAppointments: async params => {
      const query = {
        pageNum: 1,
        pageSize: 100,
        reservationDate: get().selectedDate,
        ...params,
      }
      set({ appointmentLoading: true })
      try {
        const res = await patientService.getCombinedAppointments(query)
        set({
          appointments: res.rows || [],
          appointmentTotal: res.total || 0,
          appointmentLoading: false,
        })
      } catch (err) {
        set({
          appointmentLoading: false,
          error: err instanceof Error ? err.message : '获取预约列表失败',
        })
      }
    },

    saveAppointment: async appt => {
      try {
        await patientService.saveLocalAppointment(appt)
        await get().fetchAppointments()
      } catch (err) {
        set({ error: err instanceof Error ? err.message : '保存预约失败' })
        throw err
      }
    },

    deleteAppointment: async id => {
      try {
        await patientService.deleteLocalAppointment(id)
        await get().fetchAppointments()
      } catch (err) {
        set({ error: err instanceof Error ? err.message : '删除预约失败' })
        throw err
      }
    },

    openAppointmentModal: appt =>
      set({ appointmentModalVisible: true, editingAppointment: appt || null }),

    closeAppointmentModal: () =>
      set({ appointmentModalVisible: false, editingAppointment: null }),

    clearError: () => set({ error: null }),
  }
})
