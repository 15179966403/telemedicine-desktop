import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { AiSession, Patient, PendingToolConfirmation, StreamChunkPayload } from '@/types'

const mocks = vi.hoisted(() => ({
  getOrCreateSession: vi.fn(),
  getActiveMessages: vi.fn(),
  getToolAudits: vi.fn(),
  saveMessage: vi.fn(),
  isPersistenceDegraded: vi.fn(),
  getApiKeyStatus: vi.fn(),
  startStreamChat: vi.fn(),
  abortStreamChat: vi.fn(),
}))

const idempotency = vi.hoisted(() => ({
  generateHash: vi.fn(),
  checkOrInit: vi.fn(),
  complete: vi.fn(),
  fail: vi.fn(),
}))

const sandbox = vi.hoisted(() => ({
  setConfirmationHandler: vi.fn(),
  executeToolCall: vi.fn(),
}))

vi.mock('@/services/ai/aiService', () => ({
  aiService: mocks,
  DEFAULT_MODEL: 'deepseek-flash',
}))
vi.mock('@/services/ai/idempotencyService', () => ({ idempotencyService: idempotency }))
vi.mock('@/services/ai/toolSandbox', () => ({ toolSandbox: sandbox }))
vi.mock('@/services/ai/contextCompressor', () => ({
  contextCompressor: {
    estimateTokens: vi.fn(() => 1),
    buildModelMessages: vi.fn(() => []),
    shouldCompress: vi.fn(() => false),
    triggerBackgroundCompression: vi.fn(),
  },
}))
vi.mock('@/services/ai/toolRegistry', () => ({ getOpenAIToolsSchema: vi.fn(() => []) }))

import { useAIAgentStore } from '@/stores/aiAgentStore'

type ChunkHandler = (chunk: StreamChunkPayload) => void

/** 每一轮流式请求的请求编号 -> 推送分片的回调（测试里用它模拟模型返回） */
let streams: Map<string, ChunkHandler>

function patient(id: string, name: string): Patient {
  return { id, name } as unknown as Patient
}

function sessionFor(id: string, name: string): AiSession {
  return {
    id: `db-${id}`,
    patient_id: id,
    title: `${name} 的专属健康助理`,
    model: 'deepseek-flash',
    created_at: '2026-11-25T01:00:00.000Z',
    updated_at: '2026-11-25T01:00:00.000Z',
  }
}

async function selectPatient(id: string, name: string) {
  mocks.getOrCreateSession.mockResolvedValue(sessionFor(id, name))
  await useAIAgentStore.getState().setCurrentPatient(patient(id, name))
}

/** 轮询等待条件成立；不成立时给出明确错误，而不是让用例超时 */
async function until(condition: () => boolean, message: string, timeoutMs = 2000) {
  const started = Date.now()
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error(message)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** 发送一条消息，等第一轮流式请求登记好，返回发送过程的 Promise */
async function sendAndWaitForStream(text: string) {
  const sending = useAIAgentStore.getState().sendMessage(text)
  await until(() => streams.size === 1, '第一轮流式请求没有发起')
  // 用对象包一层：async 函数直接返回 Promise 的话，调用方会等到它完成，测试就没法先推进对话了
  return { sending }
}

function requestIdOfTurn(turn: number): string {
  const key = [...streams.keys()].find((item) => item.endsWith(`_turn${turn}`))
  if (!key) throw new Error(`no stream for turn ${turn}`)
  return key
}

/** 模拟模型说完一段话并结束这一轮 */
function finishTurnWithText(turn: number, content: string) {
  const key = requestIdOfTurn(turn)
  streams.get(key)!({ request_id: key, delta_content: content, done: false })
  streams.get(key)!({ request_id: key, delta_content: null, done: true })
}

/** 模拟模型要求调用一个工具并结束这一轮 */
function finishTurnWithToolCall(turn: number, name: string, args: string) {
  const key = requestIdOfTurn(turn)
  streams.get(key)!({
    request_id: key,
    delta_content: null,
    tool_calls: [{ index: 0, id: 'call-1', function: { name, arguments: args } }],
    done: false,
  })
  streams.get(key)!({ request_id: key, delta_content: null, done: true })
}

beforeEach(() => {
  streams = new Map()
  Object.values(mocks).forEach((mock) => mock.mockReset())
  Object.values(idempotency).forEach((mock) => mock.mockReset())
  sandbox.executeToolCall.mockReset()

  mocks.getActiveMessages.mockResolvedValue([])
  mocks.getToolAudits.mockResolvedValue([])
  mocks.isPersistenceDegraded.mockReturnValue(false)
  mocks.getApiKeyStatus.mockResolvedValue(true)
  mocks.saveMessage.mockResolvedValue(undefined)
  mocks.abortStreamChat.mockResolvedValue(undefined)
  mocks.startStreamChat.mockImplementation(async (params, onChunk: ChunkHandler) => {
    streams.set(params.requestId, onChunk)
    return () => {}
  })
  idempotency.generateHash.mockResolvedValue('hash-1')
  idempotency.checkOrInit.mockResolvedValue({ status: 'pending' })
  idempotency.complete.mockResolvedValue(undefined)
  idempotency.fail.mockResolvedValue(undefined)

  useAIAgentStore.setState({
    currentPatient: null,
    currentSession: null,
    activeMessages: [],
    toolAudits: [],
    loadingHistory: false,
    isGenerating: false,
    activeRequestId: null,
    streamingContent: '',
    streamingReasoning: '',
    pendingConfirmations: [],
    persistenceDegraded: false,
  })
})

describe('aiAgentStore：打开客户会话', () => {
  it('对话记录能存进数据库时，不是降级状态', async () => {
    mocks.isPersistenceDegraded.mockReturnValue(false)

    await selectPatient('A', '甲')

    expect(useAIAgentStore.getState()).toMatchObject({
      currentPatient: { id: 'A' },
      currentSession: { id: 'db-A' },
      loadingHistory: false,
      persistenceDegraded: false,
    })
  })

  it('对话只存在 localStorage 里时，状态标记为降级，界面据此提示', async () => {
    mocks.isPersistenceDegraded.mockReturnValue(true)

    await selectPatient('A', '甲')

    expect(useAIAgentStore.getState().persistenceDegraded).toBe(true)
  })

  it('会话创建彻底失败时也算降级', async () => {
    mocks.getOrCreateSession.mockRejectedValue(new Error('本地数据库不可用'))

    await useAIAgentStore.getState().setCurrentPatient(patient('A', '甲'))

    expect(useAIAgentStore.getState()).toMatchObject({
      currentSession: { id: 'sess_A', patient_id: 'A' },
      loadingHistory: false,
      persistenceDegraded: true,
    })
  })
})

describe('aiAgentStore：没有选定客户时', () => {
  it('不发起对话，只提示先选客户', async () => {
    await useAIAgentStore.getState().sendMessage('这个客户血压怎么样？')

    const state = useAIAgentStore.getState()
    expect(state.activeMessages.map((message) => message.content)).toEqual([
      '请先在左侧选择一位客户，再开始对话。',
    ])
    expect(mocks.getOrCreateSession).not.toHaveBeenCalled()
    expect(mocks.startStreamChat).not.toHaveBeenCalled()
    expect(mocks.saveMessage).not.toHaveBeenCalled()
  })
})

describe('aiAgentStore：回答进行中切换客户', () => {
  it('先停止上一位客户的回答，再加载新客户', async () => {
    await selectPatient('A', '甲')
    const { sending } = await sendAndWaitForStream('甲的问题')

    await selectPatient('B', '乙')

    expect(mocks.abortStreamChat).toHaveBeenCalledWith(expect.stringMatching(/^req_.*_turn0$/))
    // 先停止回答，然后才去加载乙客户的会话
    const stopOrder = mocks.abortStreamChat.mock.invocationCallOrder[0]
    const loadOrder = mocks.getOrCreateSession.mock.invocationCallOrder[1]
    expect(stopOrder).toBeLessThan(loadOrder)
    expect(useAIAgentStore.getState()).toMatchObject({
      currentPatient: { id: 'B' },
      currentSession: { id: 'db-B' },
      isGenerating: false,
    })

    finishTurnWithText(0, '这是给甲客户的回答')
    await sending
  })

  it('旧客户的回答晚到时，不会显示到新客户名下，但仍保存在旧客户的会话里', async () => {
    await selectPatient('A', '甲')
    const { sending } = await sendAndWaitForStream('甲的问题')
    await selectPatient('B', '乙')

    finishTurnWithText(0, '这是给甲客户的回答')
    await sending

    const state = useAIAgentStore.getState()
    expect(state.currentSession?.id).toBe('db-B')
    expect(state.activeMessages).toEqual([])
    expect(state.streamingContent).toBe('')
    expect(mocks.saveMessage).toHaveBeenCalledWith(
      expect.objectContaining({ session_id: 'db-A', content: '这是给甲客户的回答' })
    )
  })

  it('切换客户后不再执行旧客户的工具', async () => {
    await selectPatient('A', '甲')
    sandbox.executeToolCall.mockResolvedValue('{"status":"success"}')
    const { sending } = await sendAndWaitForStream('下载甲的报告')
    await selectPatient('B', '乙')

    finishTurnWithToolCall(0, 'download_medical_report', '{"reportId":"r1"}')
    await sending

    expect(sandbox.executeToolCall).not.toHaveBeenCalled()
    expect(useAIAgentStore.getState().activeMessages).toEqual([])
  })

  it('重复点击当前客户不做任何事，不会打断回答', async () => {
    await selectPatient('A', '甲')
    const { sending } = await sendAndWaitForStream('甲的问题')

    await useAIAgentStore.getState().setCurrentPatient(patient('A', '甲'))

    expect(mocks.abortStreamChat).not.toHaveBeenCalled()
    expect(mocks.getOrCreateSession).toHaveBeenCalledTimes(1)

    finishTurnWithText(0, '甲的回答')
    await sending
    expect(useAIAgentStore.getState().activeMessages.map((message) => message.content)).toEqual([
      '甲的问题',
      '甲的回答',
    ])
  })

  it('工具只作用于发起对话时的那位客户', async () => {
    await selectPatient('A', '甲')
    sandbox.executeToolCall.mockResolvedValue('{"status":"success"}')
    const { sending } = await sendAndWaitForStream('下载甲的报告')

    // 界面上的客户被别的代码改掉了，但会话还是甲客户的
    useAIAgentStore.setState({ currentPatient: patient('C', '丙') })

    finishTurnWithToolCall(0, 'download_medical_report', '{"reportId":"r1"}')
    await until(() => sandbox.executeToolCall.mock.calls.length === 1, '工具没有被执行')
    expect(sandbox.executeToolCall.mock.calls[0][4]).toMatchObject({ id: 'A', name: '甲' })

    finishTurnWithText(1, '已下载')
    await sending
  })
})

describe('aiAgentStore：停止生成', () => {
  it('等待医生确认的操作一并取消，避免智能体循环一直等', async () => {
    const resolve = vi.fn()
    useAIAgentStore.setState({
      isGenerating: true,
      activeRequestId: 'req_1_turn0',
      streamingContent: '写了一半',
      pendingConfirmations: [{ confirmationId: 'c1', resolve } as unknown as PendingToolConfirmation],
    })

    await useAIAgentStore.getState().abortGeneration()

    expect(mocks.abortStreamChat).toHaveBeenCalledWith('req_1_turn0')
    expect(resolve).toHaveBeenCalledWith(false)
    expect(useAIAgentStore.getState()).toMatchObject({
      isGenerating: false,
      activeRequestId: null,
      streamingContent: '',
      pendingConfirmations: [],
    })
  })
})
