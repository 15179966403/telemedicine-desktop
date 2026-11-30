import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ToolConfirmationCard } from '@/components/AIAgent/ToolConfirmationCard'
import type { PendingToolConfirmation } from '@/types'

function confirmation(overrides: Partial<PendingToolConfirmation> = {}): PendingToolConfirmation {
  return {
    confirmationId: 'c1',
    sessionId: 's1',
    toolCallId: 't1',
    toolName: 'download_medical_report',
    securityLevel: 'L2',
    parameters: {},
    title: 'AI 请求下载体检报告',
    description: '下载报告',
    resolve: () => {},
    ...overrides,
  }
}

describe('ToolConfirmationCard', () => {
  it('显示这次操作作用于哪位客户，供医生核对', () => {
    render(<ToolConfirmationCard confirmation={confirmation({ customerName: '张三' })} onResolve={vi.fn()} />)

    expect(screen.getByText(/作用客户/)).toBeInTheDocument()
    expect(screen.getByText('张三')).toBeInTheDocument()
  })

  it('识别不出客户时明确提示，并建议拒绝', () => {
    render(<ToolConfirmationCard confirmation={confirmation()} onResolve={vi.fn()} />)

    expect(screen.getByText(/未能识别这次操作作用于哪位客户，建议拒绝/)).toBeInTheDocument()
  })

  it('点击按钮时把医生的决定传回去', () => {
    const onResolve = vi.fn()
    render(<ToolConfirmationCard confirmation={confirmation({ customerName: '张三' })} onResolve={onResolve} />)

    screen.getByRole('button', { name: /允许下载/ }).click()
    screen.getByRole('button', { name: /拒绝取消/ }).click()

    expect(onResolve.mock.calls).toEqual([[true], [false]])
  })
})
