// 多份体检报告「医生指标对比」只读结构化视图（按需生成、独立缓存，仅用于多份联合模式）
import React, { useMemo, useState } from 'react'
import {
  Alert,
  Button,
  Collapse,
  Empty,
  Space,
  Spin,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import {
  BulbOutlined,
  CheckCircleOutlined,
  ExclamationCircleOutlined,
  FallOutlined,
  QuestionCircleOutlined,
  RiseOutlined,
  StopOutlined,
  SwapOutlined,
  TableOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons'
import type {
  ComparisonMode,
  ComparisonReportColumn,
  ComparisonTrend,
  FindingComparisonRow,
  IndicatorComparisonRow,
  MedicalReport,
} from '@/types'
import { parseMultiReportComparisonJson } from '@/services/ai/reportComparison'

const { Text } = Typography

export interface MultiReportComparisonViewProps {
  reports: MedicalReport[]
  readyReportCount: number
  comparisonJson: string
  reasoningContent?: string
  modelName?: string
  updatedAt?: string | null
  isGenerating: boolean
  disabledGenerate: boolean
  onGenerate: () => void
  onStop: () => void
}

const MODE_BADGE_MAP: Record<ComparisonMode, { color: string; label: string }> = {
  longitudinal: { color: 'blue', label: '历年纵向趋势对比' },
  complementary: { color: 'cyan', label: '同阶段多份专项对照' },
  mixed: { color: 'purple', label: '纵向趋势 + 专项对照' },
}

const TREND_META: Record<
  ComparisonTrend,
  { color: string; icon?: React.ReactNode; defaultText: string }
> = {
  worsened: { color: 'error', icon: <RiseOutlined />, defaultText: '加重/升高' },
  new_abnormal: { color: 'magenta', icon: <ExclamationCircleOutlined />, defaultText: '新发异常' },
  fluctuating: { color: 'orange', icon: <SwapOutlined />, defaultText: '波动异常' },
  improved: { color: 'success', icon: <FallOutlined />, defaultText: '较前好转' },
  abnormal_only: { color: 'gold', icon: <ExclamationCircleOutlined />, defaultText: '单次异常' },
  check_needed: { color: 'purple', icon: <QuestionCircleOutlined />, defaultText: '需核对' },
  stable: { color: 'default', icon: <CheckCircleOutlined />, defaultText: '稳定' },
}

function renderCellValue(val: string | undefined) {
  const text = (val || '—').trim() || '—'
  if (text === '—' || text === '-') {
    return <span style={{ color: '#94a3b8' }}>—</span>
  }
  const isCheck = text.includes('需核对')
  const isHighOrPos = /[↑▲]|偏高|升高|阳性|\(\+\)|\+$/i.test(text)
  const isLow = /[↓▼]|偏低|降低/i.test(text)

  let color = '#0f172a'
  let fontWeight: number | undefined
  if (isCheck) {
    color = '#722ed1'
    fontWeight = 500
  } else if (isHighOrPos) {
    color = '#cf1322'
    fontWeight = 600
  } else if (isLow) {
    color = '#d46b08'
    fontWeight = 600
  }

  return (
    <span
      style={{
        color,
        fontWeight,
        fontVariantNumeric: 'tabular-nums',
        wordBreak: 'break-word',
      }}
    >
      {text}
    </span>
  )
}

function renderTrendTag(trend: ComparisonTrend, label?: string) {
  const meta = TREND_META[trend] || TREND_META.stable
  return (
    <Tag color={meta.color} icon={meta.icon} style={{ margin: 0, fontSize: 11 }}>
      {label || meta.defaultText}
    </Tag>
  )
}

function buildIndicatorColumns(
  reportCols: ComparisonReportColumn[]
): ColumnsType<IndicatorComparisonRow> {
  const cols: ColumnsType<IndicatorComparisonRow> = [
    {
      title: '指标 / 参考范围',
      key: 'indicator',
      fixed: 'left',
      width: 195,
      render: (_: unknown, row) => (
        <div>
          <div style={{ fontWeight: 600, fontSize: 13, color: '#0f172a', lineHeight: 1.35 }}>
            {row.indicator}
          </div>
          <div style={{ marginTop: 3, display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
            <Tag style={{ margin: 0, fontSize: 10, lineHeight: '16px', padding: '0 4px' }}>
              {row.category}
            </Tag>
            {(row.referenceRange || row.unit) && (
              <span style={{ fontSize: 11, color: '#64748b' }}>
                {[row.referenceRange ? `参考 ${row.referenceRange}` : '', row.unit]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            )}
          </div>
        </div>
      ),
    },
    ...reportCols.map((col) => ({
      title: (
        <Tooltip title={col.subLabel ? `${col.label}（${col.subLabel}）` : col.label}>
          <div style={{ lineHeight: 1.25 }}>
            <div style={{ fontWeight: 600, fontSize: 12 }}>{col.label}</div>
            {col.subLabel && (
              <div
                style={{
                  fontSize: 10,
                  fontWeight: 400,
                  color: '#64748b',
                  maxWidth: 130,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {col.subLabel}
              </div>
            )}
          </div>
        </Tooltip>
      ),
      key: col.key,
      width: 125,
      render: (_: unknown, row: IndicatorComparisonRow) => renderCellValue(row.values[col.key]),
    })),
    {
      title: '变化趋势与提示',
      key: 'trend',
      width: 195,
      render: (_: unknown, row) => (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div>{renderTrendTag(row.trend, row.trendLabel)}</div>
          {row.note && (
            <div style={{ fontSize: 11, color: '#475569', lineHeight: 1.45 }}>{row.note}</div>
          )}
        </div>
      ),
    },
  ]
  return cols
}

function buildFindingColumns(
  reportCols: ComparisonReportColumn[]
): ColumnsType<FindingComparisonRow> {
  return [
    {
      title: '部位 / 检查项',
      key: 'item',
      fixed: 'left',
      width: 170,
      render: (_: unknown, row) => (
        <div>
          <div style={{ fontWeight: 600, fontSize: 12, color: '#0f172a' }}>{row.item}</div>
          <Tag style={{ margin: '3px 0 0', fontSize: 10, lineHeight: '16px', padding: '0 4px' }}>
            {row.category}
          </Tag>
        </div>
      ),
    },
    ...reportCols.map((col) => ({
      title: col.label,
      key: col.key,
      width: 170,
      render: (_: unknown, row: FindingComparisonRow) => {
        const val = (row.findings[col.key] || '—').trim() || '—'
        return (
          <div style={{ fontSize: 12, color: val === '—' ? '#94a3b8' : '#1e293b', lineHeight: 1.5 }}>
            {val}
          </div>
        )
      },
    })),
    {
      title: '变化趋势与提示',
      key: 'trend',
      width: 185,
      render: (_: unknown, row) => (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div>{renderTrendTag(row.trend, row.trendLabel)}</div>
          {row.note && (
            <div style={{ fontSize: 11, color: '#475569', lineHeight: 1.45 }}>{row.note}</div>
          )}
        </div>
      ),
    },
  ]
}

export const MultiReportComparisonView: React.FC<MultiReportComparisonViewProps> = ({
  reports,
  readyReportCount,
  comparisonJson,
  reasoningContent = '',
  modelName = '',
  updatedAt = null,
  isGenerating,
  disabledGenerate,
  onGenerate,
  onStop,
}) => {
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL')
  const [trendFilter, setTrendFilter] = useState<'all' | 'risk' | 'improved' | 'check'>('all')

  const parsedOutcome = useMemo(() => {
    if (!comparisonJson.trim() || isGenerating) return null
    return parseMultiReportComparisonJson(comparisonJson, reports)
  }, [comparisonJson, reports, isGenerating])

  const parsedData = parsedOutcome?.ok ? parsedOutcome.data : null

  const categories = useMemo(() => {
    if (!parsedData) return []
    return Array.from(new Set(parsedData.indicatorRows.map((r) => r.category).filter(Boolean)))
  }, [parsedData])

  const effectiveCategory =
    selectedCategory !== 'ALL' && !categories.includes(selectedCategory) ? 'ALL' : selectedCategory

  const filteredIndicatorRows = useMemo(() => {
    if (!parsedData) return []
    return parsedData.indicatorRows.filter((row) => {
      if (effectiveCategory !== 'ALL' && row.category !== effectiveCategory) return false
      if (trendFilter === 'risk') {
        return (
          row.trend === 'worsened' ||
          row.trend === 'new_abnormal' ||
          row.trend === 'fluctuating' ||
          row.trend === 'abnormal_only'
        )
      }
      if (trendFilter === 'improved') return row.trend === 'improved'
      if (trendFilter === 'check') return row.trend === 'check_needed'
      return true
    })
  }, [parsedData, effectiveCategory, trendFilter])

  const indicatorColumns = useMemo(
    () => (parsedData ? buildIndicatorColumns(parsedData.columns) : []),
    [parsedData]
  )
  const findingColumns = useMemo(
    () => (parsedData ? buildFindingColumns(parsedData.columns) : []),
    [parsedData]
  )

  const hasCachedData = Boolean(comparisonJson.trim())

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: 1, minHeight: 0 }}>
      {/* 顶部操作栏 */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
        }}
      >
        <div>
          <Space size={6}>
            <TableOutlined style={{ color: '#1677ff' }} />
            <Text strong style={{ fontSize: 14 }}>
              医生指标对比（只读速览）
            </Text>
            <Tag color="blue" style={{ margin: 0, fontSize: 11 }}>
              聚焦异常与变化
            </Tag>
          </Space>
          <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>
            {isGenerating
              ? `正在跨 ${readyReportCount} 份报告归并指标并生成结构化对比表...`
              : updatedAt
                ? `本地已缓存 · 更新于 ${new Date(updatedAt).toLocaleString()}（独立于微信客户解读）`
                : '面向医生内部快速核对多份报告指标变化，独立生成与缓存，不影响微信解读'}
          </div>
        </div>

        <Space>
          {!isGenerating ? (
            <Button
              type="primary"
              icon={<ThunderboltOutlined />}
              disabled={disabledGenerate}
              onClick={onGenerate}
            >
              {hasCachedData ? '重新生成指标对比表' : '生成指标对比表'}
            </Button>
          ) : (
            <Button danger icon={<StopOutlined />} onClick={onStop}>
              停止生成
            </Button>
          )}
        </Space>
      </div>

      {/* AI 推理过程（流式生成时展开，完成后默认折叠） */}
      {(reasoningContent || isGenerating) && (
        <Collapse
          size="small"
          defaultActiveKey={isGenerating ? ['comp-reasoning'] : []}
          items={[
            {
              key: 'comp-reasoning',
              label: (
                <Space>
                  <BulbOutlined style={{ color: '#2f54eb' }} />
                  <span>
                    {isGenerating ? 'AI 正在跨报告归并指标并比对趋势...' : '指标归并与对比推理过程'}
                  </span>
                  {modelName && (
                    <Tag color="purple" style={{ margin: 0, fontSize: 11 }}>
                      {modelName}
                    </Tag>
                  )}
                </Space>
              ),
              children: (
                <div
                  style={{
                    maxHeight: 130,
                    overflowY: 'auto',
                    whiteSpace: 'pre-wrap',
                    fontSize: 12,
                    lineHeight: 1.6,
                    color: '#475569',
                  }}
                >
                  {reasoningContent || '正在对齐报告时间线、核对单位并提取异常与变化项...'}
                </div>
              ),
            },
          ]}
        />
      )}

      {/* 主内容滚动区 */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          paddingRight: 2,
        }}
      >
        {isGenerating ? (
          <div
            style={{
              flex: 1,
              minHeight: 240,
              border: '1px dashed #91caff',
              borderRadius: 8,
              background: '#f0f7ff',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              padding: 24,
            }}
          >
            <Spin size="large" />
            <Text strong style={{ color: '#0958d9' }}>
              正在生成医生指标对比表...
            </Text>
            <Text type="secondary" style={{ fontSize: 12, textAlign: 'center' }}>
              自动归并同名异写指标、校验单位一致性，并优先梳理异常与跨期变化项目
            </Text>
          </div>
        ) : !hasCachedData ? (
          <div
            style={{
              flex: 1,
              minHeight: 260,
              border: '1px dashed #e2e8f0',
              borderRadius: 8,
              background: '#fafafa',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 24,
            }}
          >
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <div style={{ color: '#64748b', fontSize: 12, lineHeight: 1.7 }}>
                  <div>尚未为当前报告组合生成「医生指标对比表」</div>
                  <div>点击上方按钮即可独立生成并缓存至本地（不覆盖微信客户版解读）</div>
                </div>
              }
            >
              <Button
                type="primary"
                icon={<ThunderboltOutlined />}
                disabled={disabledGenerate}
                onClick={onGenerate}
              >
                生成指标对比表
              </Button>
            </Empty>
          </div>
        ) : parsedOutcome && !parsedOutcome.ok ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <Alert
              type="warning"
              showIcon
              message="本次生成的结构化对比数据解析失败"
              description={parsedOutcome.error}
              action={
                <Button size="small" type="primary" disabled={disabledGenerate} onClick={onGenerate}>
                  重试生成
                </Button>
              }
            />
            <Collapse
              size="small"
              items={[
                {
                  key: 'raw',
                  label: '查看模型原始输出（排查参考）',
                  children: (
                    <pre
                      style={{
                        margin: 0,
                        maxHeight: 220,
                        overflow: 'auto',
                        whiteSpace: 'pre-wrap',
                        fontSize: 12,
                        color: '#475569',
                      }}
                    >
                      {parsedOutcome.rawText}
                    </pre>
                  ),
                },
              ]}
            />
          </div>
        ) : parsedData ? (
          <>
            {/* 临床速览摘要 */}
            <div
              style={{
                border: '1px solid #dbeafe',
                background: '#f8fbff',
                borderRadius: 8,
                padding: '10px 12px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 6,
                  marginBottom: 6,
                }}
              >
                <Space size={6} wrap>
                  <Tag color={MODE_BADGE_MAP[parsedData.comparisonMode].color} style={{ margin: 0 }}>
                    {MODE_BADGE_MAP[parsedData.comparisonMode].label}
                  </Tag>
                  <Tag color="red" style={{ margin: 0 }}>
                    重点异常/变化 {parsedData.indicatorRows.length} 项
                  </Tag>
                  {parsedData.findingRows.length > 0 && (
                    <Tag color="geekblue" style={{ margin: 0 }}>
                      影像/专项发现 {parsedData.findingRows.length} 项
                    </Tag>
                  )}
                  {parsedData.stableIndicatorRows.length > 0 && (
                    <Tag color="default" style={{ margin: 0 }}>
                      稳定正常 {parsedData.stableIndicatorRows.length} 项
                    </Tag>
                  )}
                </Space>
              </div>
              <div style={{ fontSize: 13, lineHeight: 1.65, color: '#1e293b' }}>
                {parsedData.summary}
              </div>
            </div>

            {/* 单位不一致 / OCR 模糊提醒 */}
            {parsedData.dataWarnings.length > 0 && (
              <Alert
                type="warning"
                showIcon
                message="数据核对提醒"
                description={
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12 }}>
                    {parsedData.dataWarnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                }
              />
            )}

            {/* 重点异常与变化指标主表 */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 8,
                }}
              >
                <Text strong style={{ fontSize: 13 }}>
                  重点异常与变化指标对比（{filteredIndicatorRows.length}
                  {filteredIndicatorRows.length !== parsedData.indicatorRows.length
                    ? `/${parsedData.indicatorRows.length}`
                    : ''}
                  ）
                </Text>

                {parsedData.indicatorRows.length > 0 && (
                  <Space size={4} wrap>
                    {(
                      [
                        { key: 'all', label: '全部重点' },
                        { key: 'risk', label: '加重/新发/异常' },
                        { key: 'improved', label: '好转' },
                        { key: 'check', label: '需核对' },
                      ] as const
                    ).map((opt) => (
                      <Tag
                        key={opt.key}
                        color={trendFilter === opt.key ? 'blue' : 'default'}
                        style={{ cursor: 'pointer', margin: 0 }}
                        onClick={() => setTrendFilter(opt.key)}
                      >
                        {opt.label}
                      </Tag>
                    ))}
                  </Space>
                )}
              </div>

              {categories.length > 1 && (
                <Space size={[4, 4]} wrap>
                  <Tag
                    color={effectiveCategory === 'ALL' ? 'processing' : 'default'}
                    style={{ cursor: 'pointer', margin: 0 }}
                    onClick={() => setSelectedCategory('ALL')}
                  >
                    全部分类
                  </Tag>
                  {categories.map((cat) => (
                    <Tag
                      key={cat}
                      color={effectiveCategory === cat ? 'processing' : 'default'}
                      style={{ cursor: 'pointer', margin: 0 }}
                      onClick={() => setSelectedCategory(cat)}
                    >
                      {cat}
                    </Tag>
                  ))}
                </Space>
              )}

              {parsedData.indicatorRows.length > 0 ? (
                <Table<IndicatorComparisonRow>
                  size="small"
                  bordered
                  pagination={false}
                  scroll={{ x: 'max-content' }}
                  rowKey={(row, idx) => `${row.category}-${row.indicator}-${idx}`}
                  columns={indicatorColumns}
                  dataSource={filteredIndicatorRows}
                  locale={{ emptyText: '当前筛选条件下无匹配指标' }}
                />
              ) : (
                <Alert
                  type="info"
                  showIcon
                  message="未检出需重点关注的数值异常或显著变化指标"
                  description={
                    parsedData.findingRows.length > 0
                      ? '本次多份报告主要差异体现在下方影像/专项发现对照表中。'
                      : '当前所选报告数值指标均大致正常，可展开下方稳定正常指标参考。'
                  }
                />
              )}
            </div>

            {/* 影像 / 超声 / 专项非数值发现对照表 */}
            {parsedData.findingRows.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <Text strong style={{ fontSize: 13 }}>
                  影像 / 超声 / 专项阳性发现对照（{parsedData.findingRows.length}）
                </Text>
                <Table<FindingComparisonRow>
                  size="small"
                  bordered
                  pagination={false}
                  scroll={{ x: 'max-content' }}
                  rowKey={(row, idx) => `${row.category}-${row.item}-${idx}`}
                  columns={findingColumns}
                  dataSource={parsedData.findingRows}
                />
              </div>
            )}

            {/* 保持正常或稳定项（方案 1：默认折叠） */}
            {parsedData.stableIndicatorRows.length > 0 && (
              <Collapse
                size="small"
                items={[
                  {
                    key: 'stable-rows',
                    label: (
                      <Space size={6}>
                        <CheckCircleOutlined style={{ color: '#52c41a' }} />
                        <span>
                          保持正常或稳定的核心指标（共 {parsedData.stableIndicatorRows.length}{' '}
                          项，默认折叠）
                        </span>
                      </Space>
                    ),
                    children: (
                      <Table<IndicatorComparisonRow>
                        size="small"
                        bordered
                        pagination={false}
                        scroll={{ x: 'max-content' }}
                        rowKey={(row, idx) => `stable-${row.category}-${row.indicator}-${idx}`}
                        columns={indicatorColumns}
                        dataSource={parsedData.stableIndicatorRows}
                      />
                    ),
                  },
                ]}
              />
            )}
          </>
        ) : null}
      </div>
    </div>
  )
}
