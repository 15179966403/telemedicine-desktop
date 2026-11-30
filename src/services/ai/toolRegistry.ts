// AI 本地工具定义与安全等级注册 (L1 / L2 / L3)
import type { ToolDefinition } from '@/types'

export const AGENT_TOOLS: ToolDefinition[] = [
  // -------------------------------------------------------------
  // Level 1: 安全只读查询 (无需人工确认，沙箱自动放行)
  // -------------------------------------------------------------
  {
    name: 'get_patient_profile',
    description: '获取指定客户的基本健康档案，包括姓名、年龄、性别、电话、过敏史及健康标签等。',
    securityLevel: 'L1',
    parameters: {
      type: 'object',
      properties: {
        patientInfo: {
          type: 'object',
          description: '可选：客户完整档案对象 JSON (直接传入系统提示中的客户档案)',
        },
        patientId: {
          type: 'string',
          description: '可选：客户系统主键 ID',
        },
      },
    },
  },
  {
    name: 'list_patient_reports',
    description: '查询该客户在本地以及云端的所有体检报告列表（包含报告ID、体检机构、时间及本地下载状态）。若该客户在系统中暂未上传报告则返回空列表。',
    securityLevel: 'L1',
    parameters: {
      type: 'object',
      properties: {
        patientInfo: {
          type: 'object',
          description: '可选：客户完整档案对象 JSON (直接传入系统提示中的客户档案，底层将自动按真实主键 ID 检索)',
        },
        patientId: {
          type: 'string',
          description: '可选：客户系统主键 ID',
        },
      },
    },
  },
  {
    name: 'list_service_records',
    description: '查询该客户的历史随访与就诊服务记录摘要。',
    securityLevel: 'L1',
    parameters: {
      type: 'object',
      properties: {
        patientInfo: {
          type: 'object',
          description: '可选：客户完整档案对象 JSON',
        },
        patientId: {
          type: 'string',
          description: '可选：客户系统主键 ID',
        },
      },
    },
  },

  // -------------------------------------------------------------
  // Level 2: 敏感资源操作 (网络 I/O、磁盘读写、消耗带宽，需人工单次确认)
  // -------------------------------------------------------------
  {
    name: 'download_medical_report',
    description: '下载该客户的体检报告附件到本地存储空间，用于后续查看原件。',
    securityLevel: 'L2',
    parameters: {
      type: 'object',
      properties: {
        patientInfo: {
          type: 'object',
          description: '可选：客户完整档案对象 JSON',
        },
        patientId: {
          type: 'string',
          description: '可选：客户系统主键 ID',
        },
        reportId: {
          type: 'string',
          description: '体检报告 ID（从体检报告列表中获取）',
        },
        reportName: {
          type: 'string',
          description: '报告名称，仅用于向医生说明下载的是哪份报告',
        },
      },
      required: ['reportId'],
    },
  },

  // -------------------------------------------------------------
  // Level 3: 破坏性/责任性修改 (需人工确认)
  // 目前没有 L3 工具。原先的 update_patient_tags 没有后台接口，只会改本地缓存，
  // 却向模型报告“修改成功”，已移除。接入真实接口后再加回来。
  // -------------------------------------------------------------
];

/**
 * 转换为 OpenAI/DeepSeek 标准的 Tools 协议格式
 */
export function getOpenAIToolsSchema() {
  return AGENT_TOOLS.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }))
}
