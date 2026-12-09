export const API_BASE_URL =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL) ||
  (typeof import.meta !== 'undefined' && import.meta.env?.PROD
    ? 'https://admin.lianhaojiankang.com'
    : 'http://test.admin.lianhaojiankang.com')

export const STORAGE_KEYS = {
  AUTH_TOKEN: 'auth_token',
  USER_INFO: 'user_info',
  REMEMBERED_USERNAME: 'telemedicine_remembered_username',
  PATIENT_CACHE: 'patient_cache',
} as const
