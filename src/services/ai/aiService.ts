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

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function writeJson(key: string, value: unknown): void {
  localStorage.setItem(key, JSON.stringify(value))
}

function readLegacyKey(key: string): string {
  try {
    return (localStorage.getItem(key) || '').trim()
  } catch {
    return ''
  }
}

function removeLegacyLocalConfig(): void {
  try {
    localStorage.removeItem(STORAGE_KEYS.API_KEY)
    localStorage.removeItem(STORAGE_KEYS.BASE_URL)
    localStorage.removeItem(STORAGE_KEYS.MODEL)
  } catch {
    // ignore
  }
}

function pickDefined<T>(incoming: T | undefined, prev: T | undefined, fallback: T): T {
  return incoming !== undefined ? incoming : prev ?? fallback
}

async function safeInvoke<T>(
  cmd: string,
  args: Record<string, any> = {},
  timeoutMs = 3500
): Promise<T> {
  if (!isTauriEnvironment()) {
    throw new Error(`Non-tauri environment: cannot invoke ${cmd}`)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`本地指令响应超时 (${cmd})，已自动保护并降级`)),
      timeoutMs
    )
  })
  try {
    return await Promise.race([invoke<T>(cmd, args), timeoutPromise])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export class AIService {
  private static instance: AIService
  private activeAbortControllers: Map<string, AbortController> = new Map()
  private persistenceDegraded = false

  static getInstance(): AIService {
    if (!AIService.instance) {
      AIService.instance = new AIService()
    }
    return AIService.instance
  }

  isPersistenceDegraded(): boolean {
    return this.persistenceDegraded
  }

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

  async getAIConfig(): Promise<AIConfigStatusDto> {
    if (isTauriEnvironment()) {
      await this.migrateLegacyLocalConfig()
      try {
        const cfg = await safeInvoke<AIConfigStatusDto>('ai_get_config', {}, 2000)
        return { ...cfg, model: normalizeModelName(cfg.model) }
      } catch {
        return { has_configured: false, base_url: DEFAULT_BASE_URL, model: DEFAULT_MODEL }
      }
    }
    return {
      has_configured: Boolean(readLegacyKey(STORAGE_KEYS.API_KEY)),
      base_url: readLegacyKey(STORAGE_KEYS.BASE_URL) || DEFAULT_BASE_URL,
      model: normalizeModelName(readLegacyKey(STORAGE_KEYS.MODEL)),
      key_protection: 'browser_storage',
    }
  }

  async getApiKeyStatus(): Promise<boolean> {
    return isTauriEnvironment()
      ? (await this.getAIConfig()).has_configured
      : Boolean(readLegacyKey(STORAGE_KEYS.API_KEY))
  }

  async clearApiKey(): Promise<void> {
    if (isTauriEnvironment()) await safeInvoke('ai_clear_api_key')
    removeLegacyLocalConfig()
  }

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
    } catch {
      // keep legacy key for next retry
    }
  }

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

    const effectiveKey = config.apiKey?.trim() || readLegacyKey(STORAGE_KEYS.API_KEY)
    const effectiveBaseUrl = (
      config.baseUrl?.trim() ||
      readLegacyKey(STORAGE_KEYS.BASE_URL) ||
      DEFAULT_BASE_URL
    ).replace(/\/+$/, '')
    const effectiveModel = normalizeModelName(config.model?.trim() || readLegacyKey(STORAGE_KEYS.MODEL))
    if (!effectiveKey) throw new Error('请先输入有效的 API Key 再进行测试')

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 10000)
    try {
      const response = await fetch(`${effectiveBaseUrl}/chat/completions`, {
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
        throw new Error(`接口验证失败 (HTTP ${response.status}): ${errorText || response.statusText}`)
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

  async getOrCreateSession(patientId: string | number, defaultTitle: string): Promise<AiSession> {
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
      } catch {
        this.persistenceDegraded = true
      }
    } else {
      this.persistenceDegraded = true
    }

    const cacheKey = `${STORAGE_KEYS.SESSIONS}_${pIdStr}`
    const cached = readJson<AiSession | null>(cacheKey, null)
    if (cached) return cached

    const now = new Date().toISOString()
    const newSession: AiSession = {
      id: `sess_${pIdStr}_${Date.now()}`,
      patient_id: pIdStr,
      title: defaultTitle,
      model: DEFAULT_MODEL,
      rolling_summary: null,
      system_prompt: null,
      created_at: now,
      updated_at: now,
    }
    writeJson(cacheKey, newSession)
    return newSession
  }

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
        if (String(err).includes('UNIQUE constraint failed')) continue
        return
      }
    }

    try {
      writeJson(sessionKey, { ...legacySession, id: session.id })
      localStorage.removeItem(messagesKey)
    } catch {
      // ignore
    }
  }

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
      } catch {
        this.persistenceDegraded = true
      }
    }
    return readJson<AiMessage[]>(`${STORAGE_KEYS.MESSAGES}_${sessionId}`, []).filter(
      m => !m.is_archived
    )
  }

  async getAllMessages(sessionId: string, page = 1, pageSize = 50): Promise<AiMessage[]> {
    if (isTauriEnvironment()) {
      try {
        return await safeInvoke<AiMessage[]>('ai_get_all_messages', {
          sessionId,
          session_id: sessionId,
          page,
          pageSize,
          page_size: pageSize,
        })
      } catch {
        // fallback to localStorage
      }
    }
    const all = readJson<AiMessage[]>(`${STORAGE_KEYS.MESSAGES}_${sessionId}`, [])
    const start = (page - 1) * pageSize
    return all.slice(start, start + pageSize)
  }

  async saveMessage(message: AiMessage): Promise<void> {
    if (isTauriEnvironment()) {
      try {
        await safeInvoke('ai_save_message', { message })
        this.persistenceDegraded = false
      } catch {
        this.persistenceDegraded = true
      }
    }
    const key = `${STORAGE_KEYS.MESSAGES}_${message.session_id}`
    const list = readJson<AiMessage[]>(key, [])
    const idx = list.findIndex(m => m.id === message.id)
    if (idx >= 0) list[idx] = message
    else list.push(message)
    writeJson(key, list)
  }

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
      } catch {
        // fallback
      }
    }
    if (!archiveBefore) return
    const key = `${STORAGE_KEYS.MESSAGES}_${sessionId}`
    const list = readJson<AiMessage[]>(key, [])
    if (list.length > 0) {
      writeJson(
        key,
        list.map(m => (m.created_at < archiveBefore ? { ...m, is_archived: 1 } : m))
      )
    }
  }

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
        unlisten = await listen<StreamChunkPayload>('ai:chunk', event => {
          if (event.payload.request_id === params.requestId) {
            onChunk(event.payload)
            if (event.payload.done) cleanup()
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
        onChunk({
          request_id: params.requestId,
          done: true,
          error: err instanceof Error ? err.message : String(err),
        })
        return () => {}
      }
    }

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

    const requestBody: Record<string, any> = {
      model: config.model,
      messages: params.messages,
      stream: true,
    }
    if (params.tools?.length) requestBody.tools = params.tools
    if (params.temperature !== undefined) requestBody.temperature = params.temperature
    if (params.maxTokens !== undefined) requestBody.max_tokens = params.maxTokens
    if (params.thinking) requestBody.thinking = params.thinking

    fetch(`${config.base_url.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    })
      .then(async res => {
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
          onChunk({ request_id: params.requestId, done: true, error: '无法获取响应流 Reader' })
          return
        }

        const decoder = new TextDecoder('utf-8')
        let buffer = ''
        while (true) {
          const { done, value } = await reader.read()
          if (done) {
            onChunk({ request_id: params.requestId, done: true, error: null })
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
              onChunk({ request_id: params.requestId, done: true, error: null })
              return
            }
            try {
              const delta = JSON.parse(jsonStr).choices?.[0]?.delta
              if (delta) {
                onChunk({
                  request_id: params.requestId,
                  delta_content: delta.content || null,
                  delta_reasoning: delta.reasoning_content || null,
                  tool_calls: delta.tool_calls || null,
                  done: false,
                  error: null,
                })
              }
            } catch {}
          }
        }
      })
      .catch(err => {
        onChunk({
          request_id: params.requestId,
          done: true,
          error: err.name === 'AbortError' ? '已中止生成' : `流读取异常: ${err.message}`,
        })
      })
      .finally(() => {
        this.activeAbortControllers.delete(params.requestId)
      })

    return () => {
      controller.abort()
      this.activeAbortControllers.delete(params.requestId)
    }
  }

  async abortStreamChat(requestId: string): Promise<void> {
    const controller = this.activeAbortControllers.get(requestId)
    if (controller) {
      controller.abort()
      this.activeAbortControllers.delete(requestId)
    }
    if (isTauriEnvironment()) {
      await safeInvoke('ai_abort_generation', { requestId, request_id: requestId }).catch(() => {})
    }
  }

  async logToolAudit(audit: AiToolAuditRecord): Promise<void> {
    if (isTauriEnvironment()) {
      await safeInvoke('ai_log_tool_audit', { audit }).catch(() => {})
    }
    const key = `${STORAGE_KEYS.AUDITS}_${audit.session_id}`
    const list = readJson<AiToolAuditRecord[]>(key, [])
    list.unshift(audit)
    writeJson(key, list.slice(0, 50))
  }

  async getToolAudits(sessionId: string): Promise<AiToolAuditRecord[]> {
    if (isTauriEnvironment()) {
      try {
        return await safeInvoke<AiToolAuditRecord[]>('ai_get_tool_audits', {
          sessionId,
          session_id: sessionId,
          limit: 20,
        })
      } catch {
        // fallback
      }
    }
    return readJson<AiToolAuditRecord[]>(`${STORAGE_KEYS.AUDITS}_${sessionId}`, [])
  }

  private getAuthToken(): string | undefined {
    try {
      const fromStorage = localStorage.getItem(APP_STORAGE_KEYS.AUTH_TOKEN)
      if (fromStorage) return fromStorage
    } catch {}
    try {
      return useAuthStore.getState().token || undefined
    } catch {
      return undefined
    }
  }

  async getReportAiDetail(reportId: string): Promise<ReportAiDetail> {
    if (isTauriEnvironment()) {
      return safeInvoke<ReportAiDetail>(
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
    return { record: records[reportId] || null, attachments: allAtts[reportId] || [] }
  }

  async listReportAiSummaries(patientId: string): Promise<ReportAiRecord[]> {
    if (isTauriEnvironment()) {
      return safeInvoke<ReportAiRecord[]>(
        'ai_list_report_ai_summaries',
        { patientId, patient_id: patientId },
        5000
      ).catch(() => [])
    }
    const records = readJson<Record<string, ReportAiRecord>>(STORAGE_KEYS.REPORT_RECORDS, {})
    return Object.values(records).filter(item => item.patient_id === patientId)
  }

  async reconcileReportAttachments(
    reportId: string,
    patientId: string,
    fileUrls: string[]
  ): Promise<ReportAiDetail> {
    if (isTauriEnvironment()) {
      return safeInvoke<ReportAiDetail>(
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
      const matched = prev.find(p => p.attachment_index === idx && p.file_url === url)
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
    writeJson(STORAGE_KEYS.REPORT_ATTACHMENTS, allAtts)
    const records = readJson<Record<string, ReportAiRecord>>(STORAGE_KEYS.REPORT_RECORDS, {})
    return { record: records[reportId] || null, attachments: next }
  }

  async recognizeReportAttachment(params: {
    reportId: string
    patientId: string
    attachmentIndex: number
    fileUrl: string
    purpose?: 'rich_layout_recognition' | 'text_recognition'
  }): Promise<ReportOcrAttachment> {
    if (isTauriEnvironment()) {
      return safeInvoke<ReportOcrAttachment>(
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

  async saveReportOcrAttachment(input: SaveReportOcrAttachmentInput): Promise<ReportOcrAttachment> {
    if (isTauriEnvironment()) {
      return safeInvoke<ReportOcrAttachment>('ai_save_report_ocr_attachment', { input }, 5000)
    }

    const allAtts = readJson<Record<string, ReportOcrAttachment[]>>(
      STORAGE_KEYS.REPORT_ATTACHMENTS,
      {}
    )
    const now = new Date().toISOString()
    const list = (allAtts[input.report_id] || []).slice()
    const existingIdx = list.findIndex(item => item.attachment_index === input.attachment_index)
    const prevAtt = existingIdx >= 0 ? list[existingIdx] : undefined

    const saved: ReportOcrAttachment = {
      id: prevAtt?.id || `att_${input.report_id}_${input.attachment_index}`,
      report_id: input.report_id,
      patient_id: input.patient_id,
      attachment_index: input.attachment_index,
      file_url: input.file_url,
      file_name: input.file_name ?? prevAtt?.file_name ?? null,
      status: input.status,
      ocr_text: input.status === 'completed' ? input.ocr_text ?? null : prevAtt?.ocr_text ?? null,
      page_count: input.status === 'completed' ? input.page_count : prevAtt?.page_count ?? 0,
      error_message: input.error_message ?? null,
      updated_at: now,
    }

    if (existingIdx >= 0) list[existingIdx] = saved
    else list.push(saved)
    list.sort((a, b) => a.attachment_index - b.attachment_index)
    allAtts[input.report_id] = list
    writeJson(STORAGE_KEYS.REPORT_ATTACHMENTS, allAtts)

    const completedCount = list.filter(a => a.status === 'completed').length
    const failedCount = list.filter(a => a.status === 'failed').length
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
      return safeInvoke<ReportAiRecord>('ai_save_report_ai_record', { input }, 5000)
    }

    const records = readJson<Record<string, ReportAiRecord>>(STORAGE_KEYS.REPORT_RECORDS, {})
    const now = new Date().toISOString()
    const prev = records[input.report_id]
    const merged: ReportAiRecord = {
      report_id: input.report_id,
      patient_id: input.patient_id,
      report_name: pickDefined(input.report_name, prev?.report_name, null),
      report_time: pickDefined(input.report_time, prev?.report_time, null),
      medical_org: pickDefined(input.medical_org, prev?.medical_org, null),
      ocr_combined_text: pickDefined(input.ocr_combined_text, prev?.ocr_combined_text, null),
      ocr_status: input.ocr_status ?? prev?.ocr_status ?? 'pending',
      ocr_updated_at: pickDefined(input.ocr_updated_at, prev?.ocr_updated_at, null),
      custom_prompt: pickDefined(input.custom_prompt, prev?.custom_prompt, null),
      interpretation_text: pickDefined(input.interpretation_text, prev?.interpretation_text, null),
      reasoning_content: pickDefined(input.reasoning_content, prev?.reasoning_content, null),
      interpretation_model: pickDefined(input.interpretation_model, prev?.interpretation_model, null),
      interpretation_updated_at: pickDefined(
        input.interpretation_updated_at,
        prev?.interpretation_updated_at,
        null
      ),
      created_at: prev?.created_at ?? now,
      updated_at: now,
    }
    records[input.report_id] = merged
    writeJson(STORAGE_KEYS.REPORT_RECORDS, records)
    return merged
  }

  async listMultiReportInterpretations(patientId: string): Promise<ReportMultiInterpretation[]> {
    if (isTauriEnvironment()) {
      return safeInvoke<ReportMultiInterpretation[]>(
        'ai_list_multi_report_interpretations',
        { patientId, patient_id: patientId },
        5000
      ).catch(() => [])
    }
    return readJson<ReportMultiInterpretation[]>(
      STORAGE_KEYS.REPORT_MULTI_INTERPRETATIONS,
      []
    )
      .filter(item => item.patient_id === patientId)
      .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))
  }

  async saveMultiReportInterpretation(
    input: SaveReportMultiInterpretationInput
  ): Promise<ReportMultiInterpretation> {
    if (isTauriEnvironment()) {
      return safeInvoke<ReportMultiInterpretation>(
        'ai_save_multi_report_interpretation',
        { input },
        5000
      )
    }

    const orderedIds = Array.from(
      new Set(input.report_ids.map(id => String(id).trim()).filter(Boolean))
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
      item => item.patient_id === input.patient_id && item.report_set_key === reportSetKey
    )
    const prev = existingIdx >= 0 ? all[existingIdx] : undefined

    const merged: ReportMultiInterpretation = {
      id: prev?.id || `multi_${input.patient_id}_${Date.now()}`,
      patient_id: input.patient_id,
      report_ids_json: JSON.stringify(orderedIds),
      report_set_key: reportSetKey,
      reports_snapshot_json: pickDefined(
        input.reports_snapshot_json,
        prev?.reports_snapshot_json,
        null
      ),
      title: pickDefined(input.title, prev?.title, null),
      custom_prompt: pickDefined(input.custom_prompt, prev?.custom_prompt, null),
      interpretation_text: pickDefined(input.interpretation_text, prev?.interpretation_text, null),
      reasoning_content: pickDefined(input.reasoning_content, prev?.reasoning_content, null),
      interpretation_model: pickDefined(
        input.interpretation_model,
        prev?.interpretation_model,
        null
      ),
      interpretation_updated_at: pickDefined(
        input.interpretation_updated_at,
        prev?.interpretation_updated_at,
        null
      ),
      comparison_json: pickDefined(input.comparison_json, prev?.comparison_json, null),
      comparison_reasoning: pickDefined(
        input.comparison_reasoning,
        prev?.comparison_reasoning,
        null
      ),
      comparison_model: pickDefined(input.comparison_model, prev?.comparison_model, null),
      comparison_updated_at: pickDefined(
        input.comparison_updated_at,
        prev?.comparison_updated_at,
        null
      ),
      created_at: prev?.created_at ?? now,
      updated_at: now,
    }

    if (existingIdx >= 0) all[existingIdx] = merged
    else all.unshift(merged)
    writeJson(STORAGE_KEYS.REPORT_MULTI_INTERPRETATIONS, all)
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
    writeJson(
      STORAGE_KEYS.REPORT_MULTI_INTERPRETATIONS,
      all.filter(item => item.id !== id)
    )
  }
}

export const aiService = AIService.getInstance()
