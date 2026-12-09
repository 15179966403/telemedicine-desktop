import { invoke } from '@tauri-apps/api/core'
import type { LoginCredentials, AuthResult, User, CaptchaResult } from '@/types'
import { API_BASE_URL, STORAGE_KEYS } from '@/utils/constants'

const EIGHT_HOURS_MS = 8 * 60 * 60 * 1000

export class AuthService {
  private static instance: AuthService

  static getInstance(): AuthService {
    if (!AuthService.instance) {
      AuthService.instance = new AuthService()
    }
    return AuthService.instance
  }

  async getCaptchaImage(): Promise<CaptchaResult> {
    const res = await fetch(`${API_BASE_URL}/captchaImage`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json;charset=utf-8' },
    })
    if (!res.ok) throw new Error(`获取验证码失败: HTTP ${res.status}`)
    const data = await res.json()
    if (data.code !== 200 && data.code !== undefined) {
      throw new Error(data.msg || '获取验证码失败')
    }
    return { code: data.code, msg: data.msg, img: data.img, uuid: data.uuid }
  }

  async login(credentials: LoginCredentials): Promise<AuthResult> {
    try {
      if (credentials.type === 'password') {
        if (this.checkMockCredentials(credentials) && !credentials.code) {
          return this.getMockAuthResult(credentials)
        }
        return await this.loginWithRealApi(credentials)
      }

      if (import.meta.env.DEV && this.checkMockCredentials(credentials)) {
        return this.getMockAuthResult(credentials)
      }

      const result = await invoke<{
        token: string
        user: {
          id: string
          username: string
          name: string
          role: string
          department?: string
          title?: string
        }
        expires_at: string
      }>('auth_login', { credentials })

      return {
        success: true,
        token: result.token,
        user: {
          id: result.user.id,
          username: result.user.username,
          name: result.user.name,
          phone: '',
          department: result.user.department || '',
          title: result.user.title || '',
          licenseNumber: '',
          auditStatus: 'approved',
          createdAt: new Date(),
          lastLogin: new Date(),
        },
        expiresAt: new Date(result.expires_at),
      }
    } catch (error) {
      throw error instanceof Error
        ? error
        : new Error('登录失败，请检查网络连接或联系管理员')
    }
  }

  private async loginWithRealApi(credentials: LoginCredentials): Promise<AuthResult> {
    const response = await fetch(`${API_BASE_URL}/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json;charset=utf-8' },
      body: JSON.stringify({
        username: credentials.username?.trim(),
        password: credentials.password,
        code: credentials.code?.trim(),
        uuid: credentials.uuid,
      }),
    })
    if (!response.ok) throw new Error(`登录请求失败: HTTP ${response.status}`)

    const resData = await response.json()
    if (resData.code !== 200) {
      throw new Error(resData.msg || '登录失败，请检查账号密码或验证码')
    }
    if (!resData.token) throw new Error('登录成功但未返回有效令牌')

    const currentUser = await this.getCurrentUser(resData.token)
    const expiresAt = new Date(Date.now() + EIGHT_HOURS_MS)
    this.persistSession(resData.token, currentUser, expiresAt)

    return { success: true, token: resData.token, user: currentUser, expiresAt }
  }

  async getCurrentUser(token: string): Promise<User> {
    const response = await fetch(`${API_BASE_URL}/admin/getInfo`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json;charset=utf-8',
        Authorization: `Bearer ${token}`,
      },
    })
    if (!response.ok) {
      throw new Error(`获取用户信息接口响应异常: HTTP ${response.status}`)
    }
    const res = await response.json()
    if (res.code !== 200) throw new Error(res.msg || '获取用户信息失败')

    const sysUser = res.user || {}
    const roles: string[] = res.roles || []
    const permissions: string[] = res.permissions || []

    // 保持原始字段格式，遵循项目约束：所有名为 id 或符合 xxxxId 形式的字段保持原始格式
    const rawId =
      sysUser.userId != null
        ? sysUser.userId
        : sysUser.id != null
          ? sysUser.id
          : 'user-0'

    return {
      id: rawId,
      userId: sysUser.userId,
      tenantId: sysUser.tenantId,
      deptId: sysUser.deptId,
      username: sysUser.userName || '',
      name: sysUser.trueName || sysUser.nickName || sysUser.userName || '用户',
      trueName: sysUser.trueName,
      phone: sysUser.phonenumber || '',
      phonenumber: sysUser.phonenumber,
      email: sysUser.email || '',
      avatar: sysUser.avatar || '',
      department: sysUser.dept?.deptName || '',
      title: sysUser.title || (roles.length > 0 ? roles.join(', ') : '系统用户'),
      roles,
      permissions,
      auditStatus: 'approved',
      createdAt: sysUser.createTime ? new Date(sysUser.createTime) : new Date(),
      lastLogin: new Date(),
    }
  }

  private persistSession(token: string, user: User, expiresAt: Date): void {
    if (typeof window !== 'undefined') {
      localStorage.setItem(STORAGE_KEYS.AUTH_TOKEN, token)
      localStorage.setItem(STORAGE_KEYS.USER_INFO, JSON.stringify(user))
    }
    if (typeof window !== 'undefined' && '__TAURI__' in window) {
      invoke('auth_save_session', {
        token,
        user: {
          id: user.id,
          userId: user.userId,
          username: user.username,
          name: user.name,
          role: user.roles?.[0] || 'doctor',
          department: user.department,
          title: user.title,
        },
        expiresAt: expiresAt.toISOString(),
      }).catch(() => {})
    }
  }

  private checkMockCredentials(credentials: LoginCredentials): boolean {
    if (credentials.type === 'password') {
      return credentials.username === 'test' && credentials.password === 'test123'
    }
    if (credentials.type === 'sms') {
      return credentials.phone === '13800138000' && credentials.smsCode === '123456'
    }
    if (credentials.type === 'realname') {
      return credentials.idCard === '110101199001011234'
    }
    return false
  }

  private getMockAuthResult(credentials: LoginCredentials): AuthResult {
    const mockUser: User = {
      id: 'mock-user-1',
      username: credentials.username || 'test',
      name: '测试医生',
      phone: credentials.phone || '13800138000',
      department: '内科',
      title: '主治医师',
      licenseNumber: 'DOC123456',
      auditStatus: 'approved',
      createdAt: new Date(),
      lastLogin: new Date(),
    }
    const expiresAt = new Date(Date.now() + EIGHT_HOURS_MS)
    const token = 'mock-token-' + Date.now()
    this.persistSession(token, mockUser, expiresAt)
    return { success: true, token, user: mockUser, expiresAt }
  }

  async logout(): Promise<void> {
    try {
      const token =
        typeof window !== 'undefined' ? localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN) : null
      if (token && !token.startsWith('mock-token-')) {
        await fetch(`${API_BASE_URL}/logout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json;charset=utf-8',
            Authorization: `Bearer ${token}`,
          },
        }).catch(() => {})
      }
      if (typeof window !== 'undefined' && '__TAURI__' in window) {
        await invoke('auth_logout', { token })
      }
    } finally {
      if (typeof window !== 'undefined') {
        localStorage.removeItem(STORAGE_KEYS.AUTH_TOKEN)
        localStorage.removeItem(STORAGE_KEYS.USER_INFO)
      }
    }
  }

  async refreshToken(currentToken: string): Promise<string> {
    try {
      if (typeof window !== 'undefined' && '__TAURI__' in window) {
        return await invoke<string>('auth_refresh_token', { currentToken })
      }
      return currentToken
    } catch {
      throw new Error('会话已过期，请重新登录')
    }
  }

  async validateSession(token: string): Promise<boolean> {
    try {
      if (!token) return false
      if (token.startsWith('mock-token-')) return true
      const response = await fetch(`${API_BASE_URL}/admin/getInfo`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      })
      if (response.ok) {
        const res = await response.json()
        return res.code === 200
      }
      return false
    } catch {
      return false
    }
  }
}
