// 健管方案「医师审核」弹窗（对齐 admin-web reportScenariosList.vue 医师审核，对接 /admin/customerHealthSchemeRecord/auditStatus）
import React, { useEffect, useState } from 'react'
import {
  Modal,
  Form,
  Radio,
  Select,
  Input,
  Upload,
  Alert,
  Space,
  Tag,
  message,
} from 'antd'
import {
  AuditOutlined,
  InboxOutlined,
} from '@ant-design/icons'
import type { UploadFile } from 'antd/es/upload/interface'
import type { HealthSchemeRecord } from '@/types'
import { PatientService } from '@/services/patientService'

const { TextArea } = Input
const { Dragger } = Upload

export interface AuditHealthSchemeModalProps {
  visible: boolean
  schemeRecord: HealthSchemeRecord | null
  onClose: () => void
  onSuccess?: () => void
}

export const AuditHealthSchemeModal: React.FC<AuditHealthSchemeModalProps> = ({
  visible,
  schemeRecord,
  onClose,
  onSuccess,
}) => {
  const [form] = Form.useForm()
  const [submitting, setSubmitting] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [doctorOptions, setDoctorOptions] = useState<Array<{ value: string | number; label: string }>>([])
  const [fileList, setFileList] = useState<UploadFile[]>([])
  const [uploadedFileUrl, setUploadedFileUrl] = useState<string>('')

  const auditStatus = Form.useWatch('auditStatus', form) ?? 3
  const custName = schemeRecord?.customerName || schemeRecord?.userName || '客户'

  useEffect(() => {
    if (!visible) {
      form.resetFields()
      setFileList([])
      setUploadedFileUrl('')
      return
    }

    form.setFieldsValue({
      auditStatus: 3,
      doctorId: schemeRecord?.doctorId ?? undefined,
      doctorRejectionReason: schemeRecord?.doctorRejectionReason || '',
    })

    PatientService.getInstance()
      .fetchStaffByRole('医师')
      .then(list => {
        setDoctorOptions(list)
      })
      .catch(err => {
        console.warn('Load doctor options for audit failed:', err)
      })
  }, [visible, schemeRecord, form])

  const handleCustomUpload = async (options: any) => {
    const { file, onSuccess: onUploadSuccess, onError } = options
    setUploading(true)
    try {
      const url = await PatientService.getInstance().uploadHealthSchemeFile(file as File)
      setUploadedFileUrl(url)
      onUploadSuccess?.({ url }, file)
      message.success('修改后方案文件上传成功')
    } catch (err) {
      const errObj = err instanceof Error ? err : new Error(String(err))
      onError?.(errObj)
      message.error(`上传失败: ${errObj.message}`)
    } finally {
      setUploading(false)
    }
  }

  const handleSubmit = async () => {
    if (!schemeRecord?.id) {
      message.warning('缺少方案编号')
      return
    }
    if (uploading) {
      message.warning('文件正在上传中，请稍候')
      return
    }

    try {
      const values = await form.validateFields()
      const matchedDoctor = doctorOptions.find(
        item => String(item.value) === String(values.doctorId)
      )
      const doctorName = matchedDoctor?.label || schemeRecord.doctorName || ''

      // 对齐旧网页版 reportScenariosList.vue：未上传修改文件则默认沿用初版 fileUrl
      const doctorFileUrl =
        fileList.length === 0 || !uploadedFileUrl
          ? schemeRecord.fileUrl || ''
          : uploadedFileUrl

      setSubmitting(true)
      await PatientService.getInstance().auditHealthSchemeRecord({
        id: schemeRecord.id,
        type: 2,
        auditStatus: values.auditStatus,
        doctorId: values.doctorId,
        doctorName,
        doctorFileUrl,
        doctorRejectionReason:
          values.auditStatus === 4 ? (values.doctorRejectionReason || '').trim() : '',
      })

      message.success(
        values.auditStatus === 3 ? '医师审核通过已提交' : '医师驳回已提交'
      )
      onSuccess?.()
      onClose()
    } catch (err) {
      if (err instanceof Error) {
        message.error(`审核提交失败: ${err.message}`)
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      title={
        <Space>
          <AuditOutlined style={{ color: '#1677ff' }} />
          <span>医师审核</span>
          <Tag color="blue">{custName}</Tag>
        </Space>
      }
      open={visible}
      onCancel={onClose}
      onOk={handleSubmit}
      okText="确定提交审核"
      cancelText="取消"
      confirmLoading={submitting}
      okButtonProps={{ disabled: uploading }}
      width={620}
      destroyOnClose
    >
      <Form form={form} layout="vertical" style={{ marginTop: 12 }}>
        <Form.Item
          label="审核结论"
          name="auditStatus"
          rules={[{ required: true, message: '请选择审核结论' }]}
        >
          <Radio.Group>
            <Radio value={3}>通过</Radio>
            <Radio value={4}>驳回</Radio>
          </Radio.Group>
        </Form.Item>

        <Form.Item
          label="审核医师"
          name="doctorId"
          rules={[{ required: true, message: '请选择审核医师' }]}
        >
          <Select
            placeholder="请选择医师"
            options={doctorOptions}
            showSearch
            optionFilterProp="label"
          />
        </Form.Item>

        <Form.Item label="修改后文件（选填）">
          <Dragger
            name="file"
            maxCount={1}
            fileList={fileList}
            customRequest={handleCustomUpload}
            onChange={({ fileList: nextList }) => {
              setFileList(nextList)
              if (nextList.length === 0) {
                setUploadedFileUrl('')
              }
            }}
            onRemove={() => {
              setUploadedFileUrl('')
              return true
            }}
          >
            <p className="ant-upload-drag-icon">
              <InboxOutlined />
            </p>
            <p className="ant-upload-text">将修改后的方案文件拖到此处，或点击上传</p>
            <p className="ant-upload-hint">文件大小不能超过 300M，直接审核通过无需重排时可不上传</p>
          </Dragger>
        </Form.Item>

        <Alert
          type="warning"
          showIcon
          message="未上传文件，则默认使用初版方案文件（不会触发后台异步重生成）"
          style={{ marginBottom: 16 }}
        />

        {auditStatus === 4 && (
          <Form.Item
            label="驳回原因"
            name="doctorRejectionReason"
            rules={[{ required: true, message: '请输入驳回原因' }]}
          >
            <TextArea rows={3} placeholder="请输入驳回原因" />
          </Form.Item>
        )}
      </Form>
    </Modal>
  )
}
