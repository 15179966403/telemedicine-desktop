// 系统设置弹窗（AI 接口的 API Key、接口地址与模型）
import React, { useState, useEffect } from 'react'
import {
  Modal,
  Form,
  Input,
  Button,
  Alert,
  Tag,
  Space,
  AutoComplete,
  Popconfirm,
  message,
} from 'antd'
import {
  KeyOutlined,
  SafetyCertificateOutlined,
  CheckCircleOutlined,
  ApiOutlined,
  DeleteOutlined,
} from '@ant-design/icons'
import { aiService, DEFAULT_BASE_URL, DEFAULT_MODEL } from '@/services/ai/aiService'
import { useAIAgentStore } from '@/stores/aiAgentStore'
import type { AIConfigStatusDto } from '@/types'

interface SystemSettingsModalProps {
  visible: boolean
  onClose: () => void
}

type KeyProtection = NonNullable<AIConfigStatusDto['key_protection']>

/** API Key 实际的保护方式，界面照实说明，不夸大 */
const PROTECTION_TEXT: Record<KeyProtection, { label: string; description: string }> = {
  windows_dpapi: {
    label: '已保存（Windows 账号加密）',
    description:
      'API Key 由 Windows 按当前登录账号加密后保存在本机，只有这台电脑上的当前用户能解开。请求由本机直接发往下方填写的接口，不经过其他服务器。',
  },
  obfuscated: {
    label: '已保存（仅混淆）',
    description:
      'API Key 以混淆方式保存在本机。当前系统没有按账号加密的能力，请不要在共用电脑上保存。请求由本机直接发往下方填写的接口。',
  },
  browser_storage: {
    label: '已保存（浏览器本地存储）',
    description: '当前是浏览器调试模式：API Key 明文保存在浏览器的本地存储里，仅用于开发调试。',
  },
}

export const SystemSettingsModal: React.FC<SystemSettingsModalProps> = ({
  visible,
  onClose,
}) => {
  const [form] = Form.useForm()
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [testResult, setTestResult] = useState<{
    success: boolean
    message: string
  } | null>(null)
  const [hasConfigured, setHasConfigured] = useState(false)
  const [keyProtection, setKeyProtection] = useState<KeyProtection | undefined>()
  const { checkApiKeyStatus } = useAIAgentStore()

  useEffect(() => {
    if (visible) {
      setTestResult(null)
      aiService
        .getAIConfig()
        .then((cfg) => {
          setHasConfigured(cfg.has_configured)
          setKeyProtection(cfg.key_protection)
          form.setFieldsValue({
            baseUrl: cfg.base_url || DEFAULT_BASE_URL,
            model: cfg.model || DEFAULT_MODEL,
          })
        })
        .catch((err) => {
          message.error(`读取 AI 设置失败: ${err instanceof Error ? err.message : String(err)}`)
        })
    }
  }, [visible, form])

  const handleTestConnection = async () => {
    try {
      const values = await form.validateFields(['apiKey', 'baseUrl', 'model'])
      const inputKey = values.apiKey ? values.apiKey.trim() : ''

      if (!inputKey && !hasConfigured) {
        message.warning('请先输入有效的 API Key')
        return
      }

      setTesting(true)
      setTestResult(null)

      const resultMsg = await aiService.testConnection({
        apiKey: inputKey || undefined,
        baseUrl: values.baseUrl?.trim(),
        model: values.model?.trim(),
      })

      setTestResult({
        success: true,
        message: resultMsg,
      })
      message.success('接口连接验证成功！')
    } catch (err: any) {
      const errMsg = err?.message || '连接测试异常，请检查网络或参数'
      setTestResult({
        success: false,
        message: errMsg,
      })
      message.error(errMsg)
    } finally {
      setTesting(false)
    }
  }

  const handleSave = async () => {
    try {
      const values = await form.validateFields()
      setSaving(true)

      await aiService.saveAIConfig({
        apiKey: values.apiKey?.trim() || undefined,
        baseUrl: values.baseUrl?.trim() || DEFAULT_BASE_URL,
        model: values.model?.trim() || DEFAULT_MODEL,
      })

      await checkApiKeyStatus()
      message.success('设置已保存')
      form.resetFields(['apiKey'])
      onClose()
    } catch (err: any) {
      // 表单校验失败时 antd 已经在字段下方提示
      if (err.errorFields) return
      message.error(err.message || '保存失败，请稍后重试')
    } finally {
      setSaving(false)
    }
  }

  const handleClearKey = async () => {
    setClearing(true)
    try {
      await aiService.clearApiKey()
      setHasConfigured(false)
      form.resetFields(['apiKey'])
      await checkApiKeyStatus()
      message.success('已清除保存的 API Key')
    } catch (err: any) {
      message.error(err?.message || '清除失败，请稍后重试')
    } finally {
      setClearing(false)
    }
  }

  const protection = keyProtection ? PROTECTION_TEXT[keyProtection] : undefined

  return (
    <Modal
      title={
        <Space>
          <SafetyCertificateOutlined style={{ color: '#1890ff' }} />
          <span>系统参数与 AI Agent 配置</span>
        </Space>
      }
      open={visible}
      onCancel={onClose}
      width={600}
      footer={[
        <Button key="cancel" onClick={onClose} disabled={saving || testing}>
          取消
        </Button>,
        <Button
          key="test"
          icon={<ApiOutlined />}
          loading={testing}
          onClick={handleTestConnection}
          disabled={saving}
        >
          测试连接
        </Button>,
        <Button
          key="submit"
          type="primary"
          loading={saving}
          onClick={handleSave}
          disabled={testing}
        >
          保存
        </Button>,
      ]}
    >
      <div style={{ marginBottom: 16 }}>
        <Alert type="info" showIcon message="API Key 的保存方式" description={protection?.description} />
      </div>

      <div
        style={{
          marginBottom: 16,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <Space>
          <span>当前密钥状态：</span>
          {hasConfigured ? (
            <Tag color="success" icon={<CheckCircleOutlined />}>
              {protection?.label || '已保存'}
            </Tag>
          ) : (
            <Tag color="warning">未配置（无法使用 AI 功能）</Tag>
          )}
        </Space>
        <Popconfirm
          title="清除已保存的 API Key？"
          description="清除后 AI 功能不可用，直到重新输入 Key。接口地址和模型保持不变。"
          okText="清除"
          cancelText="取消"
          okButtonProps={{ danger: true }}
          onConfirm={handleClearKey}
        >
          <Button
            danger
            size="small"
            icon={<DeleteOutlined />}
            disabled={!hasConfigured}
            loading={clearing}
          >
            清除已保存的 Key
          </Button>
        </Popconfirm>
      </div>

      {testResult && (
        <div style={{ marginBottom: 16 }}>
          <Alert
            type={testResult.success ? 'success' : 'error'}
            showIcon
            message={testResult.success ? '连接测试成功' : '连接测试失败'}
            description={testResult.message}
            closable
            onClose={() => setTestResult(null)}
          />
        </div>
      )}

      <Form form={form} layout="vertical">
        <Form.Item
          label="API Key"
          name="apiKey"
          rules={[
            {
              required: !hasConfigured,
              message: '请输入有效的 API Key',
            },
          ]}
          extra="可在 DeepSeek 开放平台 (platform.deepseek.com) 控制台生成。已保存过的话，留空表示不修改。"
        >
          <Input.Password
            placeholder={hasConfigured ? '如需更换密钥，请输入新的 API Key' : 'sk-...'}
            prefix={<KeyOutlined style={{ color: '#bfbfbf' }} />}
          />
        </Form.Item>

        <Form.Item
          label="接口地址 (Base URL)"
          name="baseUrl"
          rules={[{ required: true, message: '请输入接口地址' }]}
          extra="必须以 https:// 开头（本机地址除外），否则 API Key 会在网络上明文传输。"
        >
          <Input
            placeholder="https://api.deepseek.com/v1"
            prefix={<ApiOutlined style={{ color: '#bfbfbf' }} />}
          />
        </Form.Item>

        <Form.Item
          label="模型 (Model)"
          name="model"
          rules={[{ required: true, message: '请选择或输入模型标识' }]}
          extra="默认使用最新的 deepseek-flash（支持视觉与深度思考）；复杂长文本深度推理可选 deepseek-v4-pro，也可手动输入兼容模型名。"
        >
          <AutoComplete
            placeholder="请选择或输入模型标识，例如 deepseek-flash"
            options={[
              {
                value: 'deepseek-flash',
                label: (
                  <Space>
                    <span>deepseek-flash</span>
                    <Tag color="blue">默认推荐 / 支持深度思考与多模态</Tag>
                  </Space>
                ),
              },
              {
                value: 'deepseek-v4-pro',
                label: (
                  <Space>
                    <span>deepseek-v4-pro</span>
                    <Tag color="purple">旗舰深度推理</Tag>
                  </Space>
                ),
              },
            ]}
          />
        </Form.Item>
      </Form>
    </Modal>
  )
}
