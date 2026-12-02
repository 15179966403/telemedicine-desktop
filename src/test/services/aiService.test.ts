import { describe, it, expect, vi, beforeEach } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { AIService } from '@/services/ai/aiService'
import type { AiMessage, AiSession } from '@/types'

const mockedInvoke = vi.mocked(invoke)

const SESSION_KEY = 'ai_sessions_cache_234'
const MESSAGES_KEY = 'ai_messages_cache_sess_234_1'

function databaseSession(): AiSession {
  return {
    id: 'db-session-1',
    patient_id: '234',
    title: '张三 的专属健康助理',
    model: 'deepseek-flash',
    created_at: '2026-11-25T01:00:00.000Z',
    updated_at: '2026-11-25T01:00:00.000Z',
  }
}

function legacyMessages(): AiMessage[] {
  return [
    {
      id: 'msg-u1',
      session_id: 'sess_234_1',
      role: 'user',
      content: '这个客户有哪些体检报告？',
      is_archived: 0,
      tokens_estimate: 8,
      created_at: '2026-11-13T08:05:00.000Z',
    },
    {
      id: 'msg-a1',
      session_id: 'sess_234_1',
      role: 'assistant',
      content: '共有 2 份报告。',
      is_archived: 0,
      tokens_estimate: 6,
      created_at: '2026-11-13T08:05:05.000Z',
    },
  ]
}

/** 用一个普通的 Map 模拟 localStorage（测试环境里的 localStorage 只是一组空桩） */
let store: Map<string, string>

beforeEach(() => {
  store = new Map()
  mockedInvoke.mockReset()
  vi.mocked(window.localStorage.getItem).mockImplementation((key: string) => store.get(key) ?? null)
  vi.mocked(window.localStorage.setItem).mockImplementation((key: string, value: string) => {
    store.set(key, value)
  })
  vi.mocked(window.localStorage.removeItem).mockImplementation((key: string) => {
    store.delete(key)
  })
})

function savedMessages(): AiMessage[] {
  return mockedInvoke.mock.calls
    .filter(([cmd]) => cmd === 'ai_save_message')
    .map(([, args]) => (args as { message: AiMessage }).message)
}

describe('AIService：对话记录的保存位置', () => {
  it('会话能写进数据库时不算降级', async () => {
    mockedInvoke.mockResolvedValue(databaseSession())
    const service = new AIService()

    const session = await service.getOrCreateSession('234', '标题')

    expect(session.id).toBe('db-session-1')
    expect(service.isPersistenceDegraded()).toBe(false)
  })

  it('数据库里创建不了会话时退回 localStorage，并标记为降级', async () => {
    mockedInvoke.mockRejectedValue('FOREIGN KEY constraint failed')
    const service = new AIService()

    const session = await service.getOrCreateSession('234', '标题')

    expect(session.id).toMatch(/^sess_234_/)
    expect(service.isPersistenceDegraded()).toBe(true)
    // 之后再打开这位客户，沿用同一个本地会话
    expect((await service.getOrCreateSession('234', '标题')).id).toBe(session.id)
    expect(JSON.parse(store.get(SESSION_KEY) ?? '{}').id).toBe(session.id)
  })

  it('消息保存失败时标记为降级，恢复后清除标记', async () => {
    const service = new AIService()
    const message = legacyMessages()[0]

    mockedInvoke.mockRejectedValueOnce('FOREIGN KEY constraint failed')
    await service.saveMessage(message)
    expect(service.isPersistenceDegraded()).toBe(true)

    mockedInvoke.mockResolvedValue(undefined)
    await service.saveMessage(message)
    expect(service.isPersistenceDegraded()).toBe(false)
  })

  it('读取历史失败时标记为降级', async () => {
    mockedInvoke.mockRejectedValue('本地指令响应超时')
    const service = new AIService()

    expect(await service.getActiveMessages('db-session-1')).toEqual([])
    expect(service.isPersistenceDegraded()).toBe(true)
  })
})

describe('AIService：把降级期间的旧对话搬进数据库', () => {
  function seedLegacyHistory() {
    store.set(
      SESSION_KEY,
      JSON.stringify({ ...databaseSession(), id: 'sess_234_1', title: '旧的本地会话' })
    )
    store.set(MESSAGES_KEY, JSON.stringify(legacyMessages()))
  }

  beforeEach(() => {
    mockedInvoke.mockImplementation(async (cmd) => {
      if (cmd === 'ai_get_or_create_session') return databaseSession()
      if (cmd === 'ai_save_message') return null
      throw new Error(`unexpected command: ${cmd}`)
    })
  })

  it('第一次拿到数据库会话时，把 localStorage 里的旧对话搬进去', async () => {
    seedLegacyHistory()
    const service = new AIService()

    await service.getOrCreateSession('234', '标题')

    expect(savedMessages().map((message) => [message.id, message.session_id])).toEqual([
      ['msg-u1', 'db-session-1'],
      ['msg-a1', 'db-session-1'],
    ])
    // 缓存指向数据库里的会话，旧的消息缓存已删除，不再占用 localStorage
    expect(JSON.parse(store.get(SESSION_KEY) ?? '{}')).toMatchObject({
      id: 'db-session-1',
      title: '旧的本地会话',
    })
    expect(store.has(MESSAGES_KEY)).toBe(false)

    // 下次不再搬迁
    await service.getOrCreateSession('234', '标题')
    expect(savedMessages()).toHaveLength(2)
  })

  it('搬迁中途失败时保留旧缓存，下次接着搬；已经搬过的按成功处理', async () => {
    seedLegacyHistory()
    let failSecond = true
    mockedInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'ai_get_or_create_session') return databaseSession()
      if (cmd === 'ai_save_message') {
        const message = (args as { message: AiMessage }).message
        if (message.id === 'msg-a1' && failSecond) throw new Error('本地指令响应超时')
        if (message.id === 'msg-u1' && !failSecond) {
          // 第一次已经存过，重复导入时数据库报唯一约束错误
          throw new Error('UNIQUE constraint failed: ai_messages.id')
        }
        return null
      }
      throw new Error(`unexpected command: ${cmd}`)
    })
    const service = new AIService()

    await service.getOrCreateSession('234', '标题')

    // 两条都要搬才算完成，所以缓存保持原样
    expect(savedMessages().map((message) => message.id)).toEqual(['msg-u1', 'msg-a1'])
    expect(JSON.parse(store.get(SESSION_KEY) ?? '{}').id).toBe('sess_234_1')
    expect(store.has(MESSAGES_KEY)).toBe(true)

    failSecond = false
    await service.getOrCreateSession('234', '标题')

    expect(JSON.parse(store.get(SESSION_KEY) ?? '{}').id).toBe('db-session-1')
    expect(store.has(MESSAGES_KEY)).toBe(false)
  })

  it('没有旧对话时不做任何搬迁', async () => {
    const service = new AIService()

    await service.getOrCreateSession('234', '标题')

    expect(savedMessages()).toHaveLength(0)
    expect(store.size).toBe(0)
  })
})

describe('AIService：单附件 OCR 校对保存', () => {
  it('调用 ai_save_report_ocr_attachment 保存单个附件结果并保持字段原始格式', async () => {
    const expected = {
      id: 'att-0',
      report_id: 'rep-1',
      patient_id: 'pat-1',
      attachment_index: 0,
      file_url: 'https://example.com/a.jpg',
      file_name: 'a.jpg',
      status: 'completed' as const,
      ocr_text: '| 项目 | 结果 |\n| --- | --- |\n| ALT | 41 |',
      page_count: 1,
      error_message: null,
      updated_at: '2026-12-02T08:00:00Z',
    }
    mockedInvoke.mockResolvedValueOnce(expected)

    const service = new AIService()
    const input = {
      report_id: 'rep-1',
      patient_id: 'pat-1',
      attachment_index: 0,
      file_url: 'https://example.com/a.jpg',
      file_name: 'a.jpg',
      status: 'completed' as const,
      ocr_text: '| 项目 | 结果 |\n| --- | --- |\n| ALT | 41 |',
      page_count: 1,
      error_message: null,
    }

    const result = await service.saveReportOcrAttachment(input)

    expect(mockedInvoke).toHaveBeenCalledWith('ai_save_report_ocr_attachment', { input })
    expect(result).toEqual(expected)
    expect(result.report_id).toBe('rep-1')
    expect(result.patient_id).toBe('pat-1')
  })
})
