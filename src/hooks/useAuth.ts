import { useCallback, useEffect } from 'react'
import { useAuthStore } from '@/stores/authStore'
import type { LoginCredentials } from '@/types'

export function useAuth() {
  const {
    isAuthenticated,
    user,
    token,
    sessionExpires,
    loading,
    error,
    login: storeLogin,
    logout: storeLogout,
    refreshSession,
    checkSession,
    clearError,
  } = useAuthStore()

  const login = useCallback(
    async (credentials: LoginCredentials) => {
      await storeLogin(credentials)
    },
    [storeLogin]
  )

  const logout = useCallback(async () => {
    await storeLogout()
  }, [storeLogout])

  const validateSession = useCallback(async () => {
    try {
      return await checkSession()
    } catch {
      return false
    }
  }, [checkSession])

  const refreshToken = useCallback(async () => {
    if (!token) return
    await refreshSession()
  }, [token, refreshSession])

  const isSessionExpiring = useCallback(() => {
    if (!sessionExpires) return false
    const timeUntilExpiry = new Date(sessionExpires).getTime() - Date.now()
    return timeUntilExpiry < 5 * 60 * 1000 && timeUntilExpiry > 0
  }, [sessionExpires])

  const isSessionExpired = useCallback(() => {
    if (!sessionExpires) return false
    return Date.now() > new Date(sessionExpires).getTime()
  }, [sessionExpires])

  useEffect(() => {
    if (!isAuthenticated || !token) return
    if (isSessionExpired()) {
      logout()
      return
    }
    if (isSessionExpiring()) {
      refreshToken().catch(() => logout())
    }
    const interval = setInterval(() => {
      if (isSessionExpired()) {
        logout()
      } else if (isSessionExpiring()) {
        refreshToken().catch(() => logout())
      }
    }, 60 * 1000)
    return () => clearInterval(interval)
  }, [isAuthenticated, token, isSessionExpired, isSessionExpiring, refreshToken, logout])

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && isAuthenticated && token) {
        validateSession().catch(() => logout())
      }
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange)
  }, [isAuthenticated, token, validateSession, logout])

  return {
    isAuthenticated,
    user,
    token,
    sessionExpires,
    loading,
    error,
    login,
    logout,
    validateSession,
    refreshToken,
    clearError,
    isSessionExpiring,
    isSessionExpired,
  }
}
