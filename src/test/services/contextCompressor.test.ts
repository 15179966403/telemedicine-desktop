import { describe, it, expect } from 'vitest'
import { contextCompressor } from '@/services/ai/contextCompressor'
import { AGENT_TOOLS } from '@/services/ai/toolRegistry'

describe('系统提示里的约束', () => {
  const systemPrompt = String(contextCompressor.buildModelMessages(null, null, [])[0].content)

  it('读不到报告正文时要求如实说明，不编造指标', () => {
    expect(systemPrompt).toContain('读不到报告正文')
    expect(systemPrompt).toContain('不要推测或编造任何指标数值')
  })

  it('不再引导模型调用已经下线的“修改客户标签”工具', () => {
    expect(systemPrompt).not.toContain('修改客户标签')
    expect(AGENT_TOOLS.map((tool) => tool.name)).not.toContain('update_patient_tags')
  })
})
