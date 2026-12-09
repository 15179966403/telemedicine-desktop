import { usePatientStore } from '@/stores/patientStore'

export function usePatients() {
  const store = usePatientStore()

  return {
    activeTab: store.activeTab,
    setActiveTab: store.setActiveTab,

    customers: store.customers,
    customerTotal: store.customerTotal,
    customerLoading: store.customerLoading,
    customerParams: store.customerParams,
    setCustomerParams: store.setCustomerParams,
    fetchCustomers: store.fetchCustomers,
    selectedCustomer: store.selectedCustomer,
    selectCustomer: store.selectCustomer,
    customerDrawerVisible: store.customerDrawerVisible,
    openCustomerDrawer: store.openCustomerDrawer,
    closeCustomerDrawer: store.closeCustomerDrawer,

    serviceRecords: store.serviceRecords,
    serviceTotal: store.serviceTotal,
    serviceLoading: store.serviceLoading,
    serviceParams: store.serviceParams,
    setServiceParams: store.setServiceParams,
    fetchServiceRecords: store.fetchServiceRecords,

    appointments: store.appointments,
    appointmentTotal: store.appointmentTotal,
    appointmentLoading: store.appointmentLoading,
    selectedDate: store.selectedDate,
    setSelectedDate: store.setSelectedDate,
    fetchAppointments: store.fetchAppointments,
    saveAppointment: store.saveAppointment,
    deleteAppointment: store.deleteAppointment,
    appointmentModalVisible: store.appointmentModalVisible,
    editingAppointment: store.editingAppointment,
    openAppointmentModal: store.openAppointmentModal,
    closeAppointmentModal: store.closeAppointmentModal,

    loading: store.loading,
    error: store.error,
    clearError: store.clearError,
  }
}
