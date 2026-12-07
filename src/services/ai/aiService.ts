// AI 智能体前端服务层
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type {
  AiSession,
  AiMessage,
  StreamChunkPayload,
  AiToolAuditRecord,
  AIConfigDto,
  AIConfigStatusDto,
  ReportAiRecord,
  ReportAiDetail,
  ReportOcrAttachment,
  SaveReportAiRecordInput,
  SaveReportOcrAttachmentInput,
  ReportMultiInterpretation,
  SaveReportMultiInterpretationInput,
} from '@/types'
import { buildCombinedOcrText, buildReportSetKey } from './reportInterpretation'
import { API_BASE_URL, STORAGE_KEYS as APP_STORAGE_KEYS } from '@/utils/constants'
import { useAuthStore } from '@/stores/authStore'

const STORAGE_KEYS = {
  API_KEY: 'deepseek_api_key',
  BASE_URL: 'deepseek_base_url',
  MODEL: 'deepseek_model',
  SESSIONS: 'ai_sessions_cache',
  MESSAGES: 'ai_messages_cache',
  AUDITS: 'ai_audits_cache',
  REPORT_RECORDS: 'ai_report_records_cache',
  REPORT_ATTACHMENTS: 'ai_report_attachments_cache',
  REPORT_MULTI_INTERPRETATIONS: 'ai_report_multi_interpretations_cache',
}

export const DEFAULT_BASE_URL = 'https://api.deepseek.com/v1'
export const DEFAULT_MODEL = 'deepseek-flash'

const LEGACY_MODEL_ALIASES = new Set([
  'deepseek-chat',
  'deepseek-reasoner',
  'deepseek-4.1-flash',
])

export function normalizeModelName(model?: string | null): string {
  const trimmed = (model || '').trim()
  if (!trimmed || LEGACY_MODEL_ALIASES.has(trimmed.toLowerCase())) {
    return DEFAULT_MODEL
  }
  return trimmed
}

function isTauriEnvironment(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  )
}

/** 从 localStorage 读 JSON，读不到或格式不对时返回默认值 */
function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

/** 读旧版本留在 localStorage 里的 AI 配置。桌面端已经不再往这里写，只在升级迁移时读取。 */
function readLegacyKey(key: string): string {
  try {
    return (localStorage.getItem(key) || '').trim()
  } catch {
    return ''
  }
}

/** 删掉旧版本留在 localStorage 里的 AI 配置（其中有明文 API Key） */
function removeLegacyLocalConfig(): void {
  try {
    localStorage.removeItem(STORAGE_KEYS.API_KEY)
    localStorage.removeItem(STORAGE_KEYS.BASE_URL)
    localStorage.removeItem(STORAGE_KEYS.MODEL)
  } catch {
    // localStorage 不可用时没有可删的东西
  }
}

async function safeInvoke<T>(
  cmd: string,
  args: Record<string, any> = {},
  timeoutMs: number = 3500
): Promise<T> {
  if (!isTauriEnvironment()) {
    throw new Error(`Non-tauri environment: cannot invoke ${cmd}`)
  }

  const invokePromise = invoke<T>(cmd, args)
  const timeoutPromise = new Promise<never>((_, reject) => {
    setTimeout(
      () => reject(new Error(`本地指令响应超时 (${cmd})，已自动保护并降级`)),
      timeoutMs
    )
  })

  return Promise.race([invokePromise, timeoutPromise])
}

export class AIService {
  private static instance: AIService
  private activeAbortControllers: Map<string, AbortController> = new Map()
  /** 对话记录没能写进本地数据库、只存在 localStorage 里时为 true（界面上要提示医生） */
  private persistenceDegraded = false

  static getInstance(): AIService {
    if (!AIService.instance) {
      AIService.instance = new AIService()
    }
    return AIService.instance
  }

  /** 对话记录是否只保存在 localStorage 里（没有写进本地数据库） */
  isPersistenceDegraded(): boolean {
    return this.persistenceDegraded
  }

  /**
   * 保存 AI 配置（API Key、接口地址、模型）。
   *
   * 桌面端只存到本地数据库：API Key 由系统按账号加密保存，网页这边不再留明文副本。
   * 保存失败会抛出错误，不会悄悄改成只存在浏览器里。
   * 浏览器里直接调试时没有本地数据库，才使用 localStorage。
   */
  async saveAIConfig(config: AIConfigDto): Promise<void> {
    if (isTauriEnvironment()) {
      await safeInvoke('ai_save_config', {
        config: {
          api_key: config.apiKey?.trim(),
          base_url: config.baseUrl?.trim(),
          model: config.model?.trim(),
        },
      })
      removeLegacyLocalConfig()
      return
    }

    if (config.apiKey) localStorage.setItem(STORAGE_KEYS.API_KEY, config.apiKey.trim())
    if (config.baseUrl) {
      localStorage.setItem(STORAGE_KEYS.BASE_URL, config.baseUrl.trim().replace(/\/+$/, ''))
    }
    if (config.model) localStorage.setItem(STORAGE_KEYS.MODEL, normalizeModelName(config.model))
  }

  /**
   * 当前配置状态。桌面端以本地数据库为准。
   */
  async getAIConfig(): Promise<AIConfigStatusDto> {
    if (isTauriEnvironment()) {
      await this.migrateLegacyLocalConfig()
      try {
        const cfg = await safeInvoke<AIConfigStatusDto>('ai_get_config', {}, 2000)
        return {
          ...cfg,
          model: normalizeModelName(cfg.model),
        }
      } catch (err) {
        console.warn('Failed to read AI config:', err)
        // 读不到就按“未配置”处理，不能假装已经配置好
        return {
          has_configured: false,
          base_url: DEFAULT_BASE_URL,
          model: DEFAULT_MODEL,
        }
      }
    }

    return {
      has_configured: Boolean(readLegacyKey(STORAGE_KEYS.API_KEY)),
      base_url: readLegacyKey(STORAGE_KEYS.BASE_URL) || DEFAULT_BASE_URL,
      model: normalizeModelName(readLegacyKey(STORAGE_KEYS.MODEL)),
      key_protection: 'browser_storage',
    }
  }

  /**
   * 是否已经配置 API Key
   */
  async getApiKeyStatus(): Promise<boolean> {
    if (isTauriEnvironment()) {
      return (await this.getAIConfig()).has_configured
    }
    return Boolean(readLegacyKey(STORAGE_KEYS.API_KEY))
  }

  /**
   * 清除已保存的 API Key（换电脑、换账号或不再使用时）
   */
  async clearApiKey(): Promise<void> {
    if (isTauriEnvironment()) {
      await safeInvoke('ai_clear_api_key')
    }
    removeLegacyLocalConfig()
  }

  /**
   * 旧版本把 API Key 明文存在 localStorage 里。
   * 桌面端第一次运行时把它搬进本地数据库（由系统加密保存），然后删掉明文；
   * 数据库里已经有 Key 时不覆盖，只删除明文。
   */
  private async migrateLegacyLocalConfig(): Promise<void> {
    const legacyKey = readLegacyKey(STORAGE_KEYS.API_KEY)
    const legacyBaseUrl = readLegacyKey(STORAGE_KEYS.BASE_URL)
    const legacyModel = readLegacyKey(STORAGE_KEYS.MODEL)
    if (!legacyKey && !legacyBaseUrl && !legacyModel) return

    try {
      if (legacyKey) {
        const current = await safeInvoke<AIConfigStatusDto>('ai_get_config', {}, 2000)
        if (!current.has_configured) {
          await safeInvoke('ai_save_config', {
            config: {
              api_key: legacyKey,
              base_url: legacyBaseUrl || undefined,
              model: legacyModel || undefined,
            },
          })
        }
      }
      removeLegacyLocalConfig()
    } catch (err) {
      // 搬不过去就先留着，下次再试；总比把医生已经配好的 Key 弄丢好
      console.warn('Failed to migrate legacy AI config from localStorage:', err)
    }
  }

  /**
   * 测试接口连通性。桌面端由 Rust 端发起请求；没输入 Key 时使用已保存的那个。
   */
  async testConnection(config: AIConfigDto): Promise<string> {
    if (isTauriEnvironment()) {
      return safeInvoke<string>(
        'ai_test_connection',
        {
          config: {
            api_key: config.apiKey?.trim() || undefined,
            base_url: config.baseUrl?.trim(),
            model: config.model?.trim(),
          },
        },
        20000
      )
    }

    // 浏览器里直接调试：由页面直接请求接口
    const effectiveKey = config.apiKey?.trim() || readLegacyKey(STORAGE_KEYS.API_KEY)
    const effectiveBaseUrl = (
      config.baseUrl?.trim() ||
      readLegacyKey(STORAGE_KEYS.BASE_URL) ||
      DEFAULT_BASE_URL
    ).replace(/\/+$/, '')
    const effectiveModel = normalizeModelName(
      config.model?.trim() || readLegacyKey(STORAGE_KEYS.MODEL)
    )

    if (!effectiveKey) {
      throw new Error('请先输入有效的 API Key 再进行测试')
    }

    const endpoint = `${effectiveBaseUrl}/chat/completions`
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 10000)

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${effectiveKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: effectiveModel,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 5,
          stream: false,
        }),
        signal: controller.signal,
      })

      clearTimeout(timeoutId)

      if (!response.ok) {
        const errorText = await response.text().catch(() => '')
        throw new Error(
          `接口验证失败 (HTTP ${response.status}): ${errorText || response.statusText}`
        )
      }

      return `连接成功！接口响应正常 (HTTP 200)，模型 [${effectiveModel}] 验证通过。`
    } catch (err: any) {
      clearTimeout(timeoutId)
      if (err.name === 'AbortError') {
        throw new Error('连接请求超时 (超过 10 秒)，请检查网络连接或接口地址是否可达')
      }
      throw err
    }
  }

  /**
   * 获取或初始化客户的唯一持久 Session (1:1 绑定)
   */
  async getOrCreateSession(
    patientId: string | number,
    defaultTitle: string
  ): Promise<AiSession> {
    const pIdStr = String(patientId)

    if (isTauriEnvironment()) {
      try {
        const session = await safeInvoke<AiSession>('ai_get_or_create_session', {
          patientId: pIdStr,
          patient_id: pIdStr,
          defaultTitle,
          default_title: defaultTitle,
        })
        this.persistenceDegraded = false
        await this.importLegacyLocalHistory(pIdStr, session)
        return session
      } catch (err) {
        console.warn('Failed to invoke ai_get_or_create_session, using local cache:', err)
        this.persistenceDegraded = true
      }
    } else {
      // 浏览器里没有本地数据库，只能用 localStorage
      this.persistenceDegraded = true
    }

    // Web 缓存降级模式
    const cacheKey = `${STORAGE_KEYS.SESSIONS}_${pIdStr}`
    const cached = localStorage.getItem(cacheKey)
    if (cached) {
      try {
        return JSON.parse(cached)
      } catch {}
    }

    const newSession: AiSession = {
      id: `sess_${pIdStr}_${Date.now()}`,
      patient_id: pIdStr,
      title: defaultTitle,
      model: DEFAULT_MODEL,
      rolling_summary: null,
      system_prompt: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }
    localStorage.setItem(cacheKey, JSON.stringify(newSession))
    return newSession
  }

  /**
   * 把降级期间存在 localStorage 里的旧对话搬进数据库。
   *
   * 本地数据库里的会话创建曾经一直失败（会话表有一个指向空表的外键），对话只存在 localStorage 里。
   * 第一次拿到这位客户的数据库会话时，把旧对话搬进去，避免升级后看不到以前的记录。
   * 全部搬完才把缓存指向新的会话；中途失败则保持原样，下次打开这位客户时再试。
   */
  private async importLegacyLocalHistory(patientId: string, session: AiSession): Promise<void> {
    const sessionKey = `${STORAGE_KEYS.SESSIONS}_${patientId}`
    const legacySession = readJson<AiSession | null>(sessionKey, null)
    if (!legacySession?.id || legacySession.id === session.id) return

    const messagesKey = `${STORAGE_KEYS.MESSAGES}_${legacySession.id}`
    const legacyMessages = readJson<AiMessage[]>(messagesKey, [])
    for (const message of legacyMessages) {
      try {
        await safeInvoke('ai_save_message', { message: { ...message, session_id: session.id } })
      } catch (err) {
        // 上次搬迁中断时这条可能已经存过，重复导入会报唯一约束错误，按已搬迁处理
        if (String(err).includes('UNIQUE constraint failed')) continue
        console.warn(`Failed to import legacy message ${message.id} into SQLite:`, err)
        return
      }
    }

    try {
      localStorage.setItem(sessionKey, JSON.stringify({ ...legacySession, id: session.id }))
      localStorage.removeItem(messagesKey)
    } catch (err) {
      console.warn('Failed to update legacy AI session cache:', err)
    }
  }

  /**
   * 获取活跃未归档的消息
   */
  async getActiveMessages(sessionId: string): Promise<AiMessage[]> {
    if (isTauriEnvironment()) {
      try {
        const messages = await safeInvoke<AiMessage[]>('ai_get_active_messages', {
          sessionId,
          session_id: sessionId,
          limit: 60,
        })
        this.persistenceDegraded = false
        return messages
      } catch (err) {
        console.warn('Failed to get active messages via IPC:', err)
        this.persistenceDegraded = true
      }
    }

    const key = `${STORAGE_KEYS.MESSAGES}_${sessionId}`
    const cached = localStorage.getItem(key)
    if (cached) {
      try {
        const all: AiMessage[] = JSON.parse(cached)
        return all.filter((m) => !m.is_archived)
      } catch {}
    }
    return []
  }

  /**
   * 分页获取完整历史（含归档）
   */
  async getAllMessages(
    sessionId: string,
    page: number = 1,
    pageSize: number = 50
  ): Promise<AiMessage[]> {
    if (isTauriEnvironment()) {
      try {
        return await safeInvoke<AiMessage[]>('ai_get_all_messages', {
          sessionId,
          session_id: sessionId,
          page,
          pageSize,
          page_size: pageSize,
        })
      } catch (err) {
        console.warn('Failed to get all messages via IPC:', err)
      }
    }

    const key = `${STORAGE_KEYS.MESSAGES}_${sessionId}`
    const cached = localStorage.getItem(key)
    if (cached) {
      try {
        const all: AiMessage[] = JSON.parse(cached)
        const start = (page - 1) * pageSize
        return all.slice(start, start + pageSize)
      } catch {}
    }
    return []
  }

  /**
   * 保存单条消息到 SQLite / 缓存
   */
  async saveMessage(message: AiMessage): Promise<void> {
    if (isTauriEnvironment()) {
      try {
        await safeInvoke('ai_save_message', { message })
        this.persistenceDegraded = false
      } catch (err) {
        console.warn('Failed to save message via IPC:', err)
        this.persistenceDegraded = true
      }
    }

    // 同步更新本地缓存
    const key = `${STORAGE_KEYS.MESSAGES}_${message.session_id}`
    const cached = localStorage.getItem(key)
    let list: AiMessage[] = []
    if (cached) {
      try {
        list = JSON.parse(cached)
      } catch {}
    }
    const idx = list.findIndex((m) => m.id === message.id)
    if (idx >= 0) {
      list[idx] = message
    } else {
      list.push(message)
    }
    localStorage.setItem(key, JSON.stringify(list))
  }

  /**
   * 更新客户会话的滚动摘要
   */
  async updateRollingSummary(
    sessionId: string,
    summary: string,
    archiveBefore?: string
  ): Promise<void> {
    if (isTauriEnvironment()) {
      try {
        await safeInvoke('ai_update_rolling_summary', {
          sessionId,
          session_id: sessionId,
          summary,
          archiveBefore,
          archive_before: archiveBefore,
        })
      } catch (err) {
        console.warn('Failed to update rolling summary via IPC:', err)
      }
    }

    const key = `${STORAGE_KEYS.MESSAGES}_${sessionId}`
    const cached = localStorage.getItem(key)
    if (cached && archiveBefore) {
      try {
        const list: AiMessage[] = JSON.parse(cached)
        const updated = list.map((m) =>
          m.created_at < archiveBefore ? { ...m, is_archived: 1 } : m
        )
        localStorage.setItem(key, JSON.stringify(updated))
      } catch {}
    }
  }

  /**
   * 发起原生流式聊天请求 (方式 B，在 Web 模式下自动降级为浏览器 SSE 流)
   */
  async startStreamChat(
    params: {
      requestId: string
      sessionId: string
      messages: Array<{
        role: string
        content: string
        name?: string
        tool_call_id?: string
        reasoning_content?: string
      }>
      tools?: any[]
      temperature?: number
      maxTokens?: number
      thinking?: { type: 'enabled' | 'disabled' }
    },
    onChunk: (payload: StreamChunkPayload) => void
  ): Promise<() => void> {
    if (isTauriEnvironment()) {
      let unlisten: (() => void) | null = null
      let cleaned = false
      const cleanup = () => {
        if (!cleaned && unlisten) {
          cleaned = true
          unlisten()
          unlisten = null
        }
      }

      try {
        unlisten = await listen<StreamChunkPayload>('ai:chunk', (event) => {
          if (event.payload.request_id === params.requestId) {
            onChunk(event.payload)
            if (event.payload.done) {
              cleanup()
            }
          }
        })

        await safeInvoke('ai_chat_stream', {
          request: {
            request_id: params.requestId,
            session_id: params.sessionId,
            messages: params.messages,
            tools: params.tools,
            temperature: params.temperature,
            max_tokens: params.maxTokens,
            thinking: params.thinking,
          },
        })

        return cleanup
      } catch (err: any) {
        cleanup()
        // 桌面端只走原生通道：API Key 由系统加密保存，网页这边拿不到明文，不能再退回浏览器直连
        const reason = err instanceof Error ? err.message : String(err)
        console.warn('Tauri native stream chat failed:', reason)
        onChunk({
          request_id: params.requestId,
          done: true,
          error: reason,
        })
        return () => {}
      }
    }

    // 浏览器里直接调试：由页面直接请求接口
    const config = await this.getAIConfig()
    const apiKey = readLegacyKey(STORAGE_KEYS.API_KEY)
    if (!apiKey) {
      onChunk({
        request_id: params.requestId,
        done: true,
        error: '未配置 DeepSeek API Key，请在设置中配置',
      })
      return () => {}
    }

    const controller = new AbortController()
    this.activeAbortControllers.set(params.requestId, controller)

    const endpoint = `${config.base_url.replace(/\/+$/, '')}/chat/completions`

    const requestBody: any = {
      model: config.model,
      messages: params.messages,
      stream: true,
    }
    if (params.tools && params.tools.length > 0) {
      requestBody.tools = params.tools
    }
    if (params.temperature !== undefined) {
      requestBody.temperature = params.temperature
    }
    if (params.maxTokens !== undefined) {
      requestBody.max_tokens = params.maxTokens
    }
    if (params.thinking) {
      requestBody.thinking = params.thinking
    }

    fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          const errText = await res.text().catch(() => '')
          onChunk({
            request_id: params.requestId,
            done: true,
            error: `API 返回错误 (HTTP ${res.status}): ${errText}`,
          })
          return
        }

        const reader = res.body?.getReader()
        if (!reader) {
          onChunk({
            request_id: params.requestId,
            done: true,
            error: '无法获取响应流 Reader',
          })
          return
        }

        const decoder = new TextDecoder('utf-8')
        let buffer = ''

        while (true) {
          const { done, value } = await reader.read()
          if (done) {
            onChunk({
              request_id: params.requestId,
              done: true,
              error: null,
            })
            break
          }

          buffer += decoder.decode(value, { stream: true })
          const lines = buffer.split('\n')
          buffer = lines.pop() || ''

          for (const rawLine of lines) {
            const line = rawLine.trim()
            if (!line.startsWith('data:')) continue
            const jsonStr = line.replace(/^data:\s*/, '').trim()
            if (jsonStr === '[DONE]') {
              onChunk({
                request_id: params.requestId,
                done: true,
                error: null,
              })
              return
            }

            try {
              const parsed = JSON.parse(jsonStr)
              const choice = parsed.choices?.[0]
              if (choice?.delta) {
                onChunk({
                  request_id: params.requestId,
                  delta_content: choice.delta.content || null,
                  delta_reasoning: choice.delta.reasoning_content || null,
                  tool_calls: choice.delta.tool_calls || null,
                  done: false,
                  error: null,
                })
              }
            } catch {}
          }
        }
      })
      .catch((err) => {
        if (err.name === 'AbortError') {
          onChunk({
            request_id: params.requestId,
            done: true,
            error: '已中止生成',
          })
        } else {
          onChunk({
            request_id: params.requestId,
            done: true,
            error: `流读取异常: ${err.message}`,
          })
        }
      })
      .finally(() => {
        this.activeAbortControllers.delete(params.requestId)
      })

    return () => {
      controller.abort()
      this.activeAbortControllers.delete(params.requestId)
    }
  }

  /**
   * 中止当前流式生成
   */
  async abortStreamChat(requestId: string): Promise<void> {
    const controller = this.activeAbortControllers.get(requestId)
    if (controller) {
      controller.abort()
      this.activeAbortControllers.delete(requestId)
    }

    if (isTauriEnvironment()) {
      try {
        await safeInvoke('ai_abort_generation', {
          requestId,
          request_id: requestId,
        })
      } catch (error) {
        console.warn('Failed to abort stream via IPC:', error)
      }
    }
  }

  /**
   * 记录工具审计日志
   */
  async logToolAudit(audit: AiToolAuditRecord): Promise<void> {
    if (isTauriEnvironment()) {
      try {
        await safeInvoke('ai_log_tool_audit', { audit })
      } catch (error) {
        console.warn('Failed to log tool audit via IPC:', error)
      }
    }

    const key = `${STORAGE_KEYS.AUDITS}_${audit.session_id}`
    const cached = localStorage.getItem(key)
    let list: AiToolAuditRecord[] = []
    if (cached) {
      try {
        list = JSON.parse(cached)
      } catch {}
    }
    list.unshift(audit)
    localStorage.setItem(key, JSON.stringify(list.slice(0, 50)))
  }

  /**
   * 获取工具审计记录
   */
  async getToolAudits(sessionId: string): Promise<AiToolAuditRecord[]> {
    if (isTauriEnvironment()) {
      try {
        return await safeInvoke<AiToolAuditRecord[]>('ai_get_tool_audits', {
          sessionId,
          session_id: sessionId,
          limit: 20,
        })
      } catch (err) {
        console.warn('Failed to get tool audits via IPC:', err)
      }
    }

    const key = `${STORAGE_KEYS.AUDITS}_${sessionId}`
    const cached = localStorage.getItem(key)
    if (cached) {
      try {
        return JSON.parse(cached)
      } catch {}
    }
    return []
  }

  // -------------------------------------------------------------
  // 体检报告 DeepSeek OCR 识别与本地解读存储
  // -------------------------------------------------------------

  private getAuthToken(): string | undefined {
    try {
      const fromStorage = localStorage.getItem(APP_STORAGE_KEYS.AUTH_TOKEN)
      if (fromStorage) return fromStorage
    } catch {
      // ignore localStorage read errors
    }
    try {
      return useAuthStore.getState().token || undefined
    } catch {
      return undefined
    }
  }

  async getReportAiDetail(reportId: string): Promise<ReportAiDetail> {
    if (isTauriEnvironment()) {
      return await safeInvoke<ReportAiDetail>(
        'ai_get_report_ai_detail',
        { reportId, report_id: reportId },
        5000
      )
    }

    const records = readJson<Record<string, ReportAiRecord>>(STORAGE_KEYS.REPORT_RECORDS, {})
    const allAtts = readJson<Record<string, ReportOcrAttachment[]>>(
      STORAGE_KEYS.REPORT_ATTACHMENTS,
      {}
    )
    return {
      record: records[reportId] || null,
      attachments: allAtts[reportId] || [],
    }
  }

  async listReportAiSummaries(patientId: string): Promise<ReportAiRecord[]> {
    if (isTauriEnvironment()) {
      try {
        return await safeInvoke<ReportAiRecord[]>(
          'ai_list_report_ai_summaries',
          { patientId, patient_id: patientId },
          5000
        )
      } catch (err) {
        console.warn('Failed to list report AI summaries via IPC:', err)
        return []
      }
    }

    const records = readJson<Record<string, ReportAiRecord>>(STORAGE_KEYS.REPORT_RECORDS, {})
    return Object.values(records).filter((item) => item.patient_id === patientId)
  }

  async reconcileReportAttachments(
    reportId: string,
    patientId: string,
    fileUrls: string[]
  ): Promise<ReportAiDetail> {
    if (isTauriEnvironment()) {
      return await safeInvoke<ReportAiDetail>(
        'ai_reconcile_report_attachments',
        {
          reportId,
          report_id: reportId,
          patientId,
          patient_id: patientId,
          fileUrls,
          file_urls: fileUrls,
        },
        5000
      )
    }

    const allAtts = readJson<Record<string, ReportOcrAttachment[]>>(
      STORAGE_KEYS.REPORT_ATTACHMENTS,
      {}
    )
    const prev = allAtts[reportId] || []
    const now = new Date().toISOString()
    const next: ReportOcrAttachment[] = fileUrls.map((url, idx) => {
      const matched = prev.find((p) => p.attachment_index === idx && p.file_url === url)
      if (matched) return matched
      return {
        id: `att_${reportId}_${idx}`,
        report_id: reportId,
        patient_id: patientId,
        attachment_index: idx,
        file_url: url,
        file_name: url.split('?')[0].split('/').pop() || `attachment_${idx + 1}`,
        status: 'pending',
        ocr_text: null,
        page_count: 0,
        error_message: null,
        updated_at: now,
      }
    })
    allAtts[reportId] = next
    localStorage.setItem(STORAGE_KEYS.REPORT_ATTACHMENTS, JSON.stringify(allAtts))

    const records = readJson<Record<string, ReportAiRecord>>(STORAGE_KEYS.REPORT_RECORDS, {})
    return {
      record: records[reportId] || null,
      attachments: next,
    }
  }

  async recognizeReportAttachment(params: {
    reportId: string
    patientId: string
    attachmentIndex: number
    fileUrl: string
    purpose?: 'rich_layout_recognition' | 'text_recognition'
  }): Promise<ReportOcrAttachment> {
    if (isTauriEnvironment()) {
      return await safeInvoke<ReportOcrAttachment>(
        'ai_ocr_report_attachment',
        {
          request: {
            report_id: params.reportId,
            patient_id: params.patientId,
            attachment_index: params.attachmentIndex,
            file_url: params.fileUrl,
            purpose: params.purpose || 'rich_layout_recognition',
            auth_token: this.getAuthToken(),
            api_base_url: API_BASE_URL,
          },
        },
        210000
      )
    }

    throw new Error('当前为浏览器调试模式，DeepSeek OCR 接口需在桌面客户端环境下调用')
  }

  async saveReportOcrAttachment(
    input: SaveReportOcrAttachmentInput
  ): Promise<ReportOcrAttachment> {
    if (isTauriEnvironment()) {
      return await safeInvoke<ReportOcrAttachment>(
        'ai_save_report_ocr_attachment',
        { input },
        5000
      )
    }

    const allAtts = readJson<Record<string, ReportOcrAttachment[]>>(
      STORAGE_KEYS.REPORT_ATTACHMENTS,
      {}
    )
    const now = new Date().toISOString()
    const list = (allAtts[input.report_id] || []).slice()
    const existingIdx = list.findIndex(
      (item) => item.attachment_index === input.attachment_index
    )
    const prevAtt = existingIdx >= 0 ? list[existingIdx] : undefined

    const saved: ReportOcrAttachment = {
      id: prevAtt?.id || `att_${input.report_id}_${input.attachment_index}`,
      report_id: input.report_id,
      patient_id: input.patient_id,
      attachment_index: input.attachment_index,
      file_url: input.file_url,
      file_name: input.file_name ?? prevAtt?.file_name ?? null,
      status: input.status,
      ocr_text:
        input.status === 'completed'
          ? input.ocr_text ?? null
          : prevAtt?.ocr_text ?? null,
      page_count:
        input.status === 'completed'
          ? input.page_count
          : prevAtt?.page_count ?? 0,
      error_message: input.error_message ?? null,
      updated_at: now,
    }

    if (existingIdx >= 0) {
      list[existingIdx] = saved
    } else {
      list.push(saved)
    }
    list.sort((a, b) => a.attachment_index - b.attachment_index)
    allAtts[input.report_id] = list
    localStorage.setItem(STORAGE_KEYS.REPORT_ATTACHMENTS, JSON.stringify(allAtts))

    const completedCount = list.filter((a) => a.status === 'completed').length
    const failedCount = list.filter((a) => a.status === 'failed').length
    const ocrStatus =
      list.length === 0
        ? 'pending'
        : completedCount === list.length
          ? 'completed'
          : completedCount > 0
            ? 'partial'
            : failedCount > 0
              ? 'failed'
              : 'pending'

    await this.saveReportAiRecord({
      report_id: input.report_id,
      patient_id: input.patient_id,
      ocr_combined_text: buildCombinedOcrText(list),
      ocr_status: ocrStatus,
      ocr_updated_at: now,
    })

    return saved
  }

  async saveReportAiRecord(input: SaveReportAiRecordInput): Promise<ReportAiRecord> {
    if (isTauriEnvironment()) {
      return await safeInvoke<ReportAiRecord>(
        'ai_save_report_ai_record',
        { input },
        5000
      )
    }

    const records = readJson<Record<string, ReportAiRecord>>(STORAGE_KEYS.REPORT_RECORDS, {})
    const now = new Date().toISOString()
    const prev = records[input.report_id]
    const merged: ReportAiRecord = {
      report_id: input.report_id,
      patient_id: input.patient_id,
      report_name: input.report_name !== undefined ? input.report_name : prev?.report_name ?? null,
      report_time: input.report_time !== undefined ? input.report_time : prev?.report_time ?? null,
      medical_org: input.medical_org !== undefined ? input.medical_org : prev?.medical_org ?? null,
      ocr_combined_text:
        input.ocr_combined_text !== undefined
          ? input.ocr_combined_text
          : prev?.ocr_combined_text ?? null,
      ocr_status: input.ocr_status ?? prev?.ocr_status ?? 'pending',
      ocr_updated_at:
        input.ocr_updated_at !== undefined ? input.ocr_updated_at : prev?.ocr_updated_at ?? null,
      custom_prompt:
        input.custom_prompt !== undefined ? input.custom_prompt : prev?.custom_prompt ?? null,
      interpretation_text:
        input.interpretation_text !== undefined
          ? input.interpretation_text
          : prev?.interpretation_text ?? null,
      reasoning_content:
        input.reasoning_content !== undefined
          ? input.reasoning_content
          : prev?.reasoning_content ?? null,
      interpretation_model:
        input.interpretation_model !== undefined
          ? input.interpretation_model
          : prev?.interpretation_model ?? null,
      interpretation_updated_at:
        input.interpretation_updated_at !== undefined
          ? input.interpretation_updated_at
          : prev?.interpretation_updated_at ?? null,
      created_at: prev?.created_at ?? now,
      updated_at: now,
    }
    records[input.report_id] = merged
    localStorage.setItem(STORAGE_KEYS.REPORT_RECORDS, JSON.stringify(records))
    return merged
  }

  // -------------------------------------------------------------
  // 同一客户多份体检报告联合解读本地存储
  // -------------------------------------------------------------

  async listMultiReportInterpretations(patientId: string): Promise<ReportMultiInterpretation[]> {
    if (isTauriEnvironment()) {
      try {
        return await safeInvoke<ReportMultiInterpretation[]>(
          'ai_list_multi_report_interpretations',
          { patientId, patient_id: patientId },
          5000
        )
      } catch (err) {
        console.warn('Failed to list multi-report interpretations via IPC:', err)
        return []
      }
    }

    const all = readJson<ReportMultiInterpretation[]>(
      STORAGE_KEYS.REPORT_MULTI_INTERPRETATIONS,
      []
    )
    return all
      .filter((item) => item.patient_id === patientId)
      .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))
  }

  async saveMultiReportInterpretation(
    input: SaveReportMultiInterpretationInput
  ): Promise<ReportMultiInterpretation> {
    if (isTauriEnvironment()) {
      return await safeInvoke<ReportMultiInterpretation>(
        'ai_save_multi_report_interpretation',
        { input },
        5000
      )
    }

    const orderedIds = Array.from(
      new Set(input.report_ids.map((id) => String(id).trim()).filter(Boolean))
    )
    if (orderedIds.length < 2) {
      throw new Error('联合解读至少需要指定 2 份有效体检报告')
    }

    const reportSetKey = buildReportSetKey(orderedIds)
    const all = readJson<ReportMultiInterpretation[]>(
      STORAGE_KEYS.REPORT_MULTI_INTERPRETATIONS,
      []
    )
    const now = new Date().toISOString()
    const existingIdx = all.findIndex(
      (item) => item.patient_id === input.patient_id && item.report_set_key === reportSetKey
    )
    const prev = existingIdx >= 0 ? all[existingIdx] : undefined

    const merged: ReportMultiInterpretation = {
      id: prev?.id || `multi_${input.patient_id}_${Date.now()}`,
      patient_id: input.patient_id,
      report_ids_json: JSON.stringify(orderedIds),
      report_set_key: reportSetKey,
      reports_snapshot_json:
        input.reports_snapshot_json !== undefined
          ? input.reports_snapshot_json
          : prev?.reports_snapshot_json ?? null,
      title: input.title !== undefined ? input.title : prev?.title ?? null,
      custom_prompt:
        input.custom_prompt !== undefined ? input.custom_prompt : prev?.custom_prompt ?? null,
      interpretation_text:
        input.interpretation_text !== undefined
          ? input.interpretation_text
          : prev?.interpretation_text ?? null,
      reasoning_content:
        input.reasoning_content !== undefined
          ? input.reasoning_content
          : prev?.reasoning_content ?? null,
      interpretation_model:
        input.interpretation_model !== undefined
          ? input.interpretation_model
          : prev?.interpretation_model ?? null,
      interpretation_updated_at:
        input.interpretation_updated_at !== undefined
          ? input.interpretation_updated_at
          : prev?.interpretation_updated_at ?? null,
      created_at: prev?.created_at ?? now,
      updated_at: now,
    }

    if (existingIdx >= 0) {
      all[existingIdx] = merged
    } else {
      all.unshift(merged)
    }
    localStorage.setItem(STORAGE_KEYS.REPORT_MULTI_INTERPRETATIONS, JSON.stringify(all))
    return merged
  }

  async deleteMultiReportInterpretation(id: string): Promise<void> {
    if (isTauriEnvironment()) {
      await safeInvoke('ai_delete_multi_report_interpretation', { id }, 5000)
      return
    }

    const all = readJson<ReportMultiInterpretation[]>(
      STORAGE_KEYS.REPORT_MULTI_INTERPRETATIONS,
      []
    )
    const next = all.filter((item) => item.id !== id)
    localStorage.setItem(STORAGE_KEYS.REPORT_MULTI_INTERPRETATIONS, JSON.stringify(next))
  }
}

export const aiService = AIService.getInstance()
