import React, { useEffect, useRef, useState } from 'react'
import { Button, Divider, Input, Segmented, Space, Tooltip } from 'antd'
import {
  UndoOutlined,
  RedoOutlined,
  BoldOutlined,
  UnorderedListOutlined,
  OrderedListOutlined,
  TableOutlined,
  PlusOutlined,
  DeleteOutlined,
  EyeOutlined,
  CodeOutlined,
} from '@ant-design/icons'
import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table/kit'
import { Markdown } from '@tiptap/markdown'
import { normalizeOcrMarkdownForEditor } from './ocrMarkdownUtils'
import './OcrMarkdownEditor.css'

const { TextArea } = Input

export type OcrEditorViewMode = 'wysiwyg' | 'source'

export interface OcrMarkdownEditorProps {
  value: string
  /** 切换不同附件/记录时传入唯一 key，避免跨附件复用旧选区或误跳过内容同步 */
  documentKey?: string
  placeholder?: string
  readOnly?: boolean
  onChange: (nextMarkdown: string) => void
}

export const OcrMarkdownEditor: React.FC<OcrMarkdownEditorProps> = ({
  value,
  documentKey = 'default',
  placeholder = '暂无识别结果，可点击左侧附件核对后直接输入或修改内容…',
  readOnly = false,
  onChange,
}) => {
  const [viewMode, setViewMode] = useState<OcrEditorViewMode>('wysiwyg')
  const [, setToolbarTick] = useState(0)

  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  const lastEmittedRef = useRef<string>(value)
  const lastDocKeyRef = useRef<string>(documentKey)
  const viewModeRef = useRef<OcrEditorViewMode>(viewMode)
  viewModeRef.current = viewMode

  const editor = useEditor({
    extensions: [
      StarterKit,
      TableKit.configure({
        table: {
          resizable: false,
          renderWrapper: true,
        },
      }),
      Markdown,
    ],
    content: normalizeOcrMarkdownForEditor(value),
    contentType: 'markdown',
    editable: !readOnly,
    editorProps: {
      attributes: {
        class: 'ocr-md-prosemirror',
        'data-placeholder': placeholder,
      },
    },
    onUpdate: ({ editor: instance }) => {
      if (viewModeRef.current !== 'wysiwyg') return
      const md = instance.getMarkdown()
      lastEmittedRef.current = md
      onChangeRef.current(md)
    },
    onSelectionUpdate: () => {
      setToolbarTick((t) => t + 1)
    },
    onTransaction: () => {
      setToolbarTick((t) => t + 1)
    },
  })

  // 同步只读状态
  useEffect(() => {
    if (!editor) return
    editor.setEditable(!readOnly)
  }, [editor, readOnly])

  // 当切换附件或外部刷新 value（如重新识别/放弃修改/源码修改）时同步到 TipTap 编辑器
  useEffect(() => {
    if (!editor) return
    const keyChanged = documentKey !== lastDocKeyRef.current
    if (!keyChanged && value === lastEmittedRef.current) {
      return
    }
    lastDocKeyRef.current = documentKey
    lastEmittedRef.current = value
    if (viewModeRef.current === 'wysiwyg') {
      editor.commands.setContent(normalizeOcrMarkdownForEditor(value), {
        contentType: 'markdown',
        emitUpdate: false,
      })
    }
  }, [editor, value, documentKey])

  const handleModeChange = (nextMode: OcrEditorViewMode) => {
    if (nextMode === viewMode) return
    if (nextMode === 'wysiwyg' && editor) {
      lastEmittedRef.current = value
      editor.commands.setContent(normalizeOcrMarkdownForEditor(value), {
        contentType: 'markdown',
        emitUpdate: false,
      })
    }
    setViewMode(nextMode)
  }

  const inTable = Boolean(editor?.isActive('table'))

  return (
    <div className="ocr-md-editor">
      <div className="ocr-md-toolbar">
        <div className="ocr-md-toolbar-left">
          {viewMode === 'wysiwyg' && editor ? (
            <>
              <Space size={2}>
                <Tooltip title="撤销 (Ctrl+Z)">
                  <Button
                    size="small"
                    type="text"
                    icon={<UndoOutlined />}
                    disabled={readOnly || !editor.can().undo()}
                    onClick={() => editor.chain().focus().undo().run()}
                  />
                </Tooltip>
                <Tooltip title="重做 (Ctrl+Y)">
                  <Button
                    size="small"
                    type="text"
                    icon={<RedoOutlined />}
                    disabled={readOnly || !editor.can().redo()}
                    onClick={() => editor.chain().focus().redo().run()}
                  />
                </Tooltip>
              </Space>

              <Divider type="vertical" style={{ margin: '0 2px' }} />

              <Space size={2}>
                <Button
                  size="small"
                  type={!editor.isActive('heading') ? 'primary' : 'text'}
                  ghost={!editor.isActive('heading')}
                  disabled={readOnly}
                  onClick={() => editor.chain().focus().setParagraph().run()}
                >
                  正文
                </Button>
                <Button
                  size="small"
                  type={editor.isActive('heading', { level: 2 }) ? 'primary' : 'text'}
                  ghost={editor.isActive('heading', { level: 2 })}
                  disabled={readOnly}
                  onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
                >
                  H2
                </Button>
                <Button
                  size="small"
                  type={editor.isActive('heading', { level: 3 }) ? 'primary' : 'text'}
                  ghost={editor.isActive('heading', { level: 3 })}
                  disabled={readOnly}
                  onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
                >
                  H3
                </Button>
                <Tooltip title="加粗 (Ctrl+B)">
                  <Button
                    size="small"
                    type={editor.isActive('bold') ? 'primary' : 'text'}
                    ghost={editor.isActive('bold')}
                    icon={<BoldOutlined />}
                    disabled={readOnly}
                    onClick={() => editor.chain().focus().toggleBold().run()}
                  />
                </Tooltip>
                <Tooltip title="无序列表">
                  <Button
                    size="small"
                    type={editor.isActive('bulletList') ? 'primary' : 'text'}
                    ghost={editor.isActive('bulletList')}
                    icon={<UnorderedListOutlined />}
                    disabled={readOnly}
                    onClick={() => editor.chain().focus().toggleBulletList().run()}
                  />
                </Tooltip>
                <Tooltip title="有序列表">
                  <Button
                    size="small"
                    type={editor.isActive('orderedList') ? 'primary' : 'text'}
                    ghost={editor.isActive('orderedList')}
                    icon={<OrderedListOutlined />}
                    disabled={readOnly}
                    onClick={() => editor.chain().focus().toggleOrderedList().run()}
                  />
                </Tooltip>
              </Space>

              <Divider type="vertical" style={{ margin: '0 2px' }} />

              <Space size={2}>
                {!inTable ? (
                  <Tooltip title="在光标处插入指标表格">
                    <Button
                      size="small"
                      type="text"
                      icon={<TableOutlined />}
                      disabled={readOnly}
                      onClick={() =>
                        editor
                          .chain()
                          .focus()
                          .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
                          .run()
                      }
                    >
                      插入表格
                    </Button>
                  </Tooltip>
                ) : (
                  <>
                    <Tooltip title="在当前行下方插入一行">
                      <Button
                        size="small"
                        type="text"
                        icon={<PlusOutlined />}
                        disabled={readOnly}
                        onClick={() => editor.chain().focus().addRowAfter().run()}
                      >
                        +行
                      </Button>
                    </Tooltip>
                    <Tooltip title="删除当前行">
                      <Button
                        size="small"
                        type="text"
                        disabled={readOnly}
                        onClick={() => editor.chain().focus().deleteRow().run()}
                      >
                        -行
                      </Button>
                    </Tooltip>
                    <Tooltip title="在当前列右侧插入一列">
                      <Button
                        size="small"
                        type="text"
                        icon={<PlusOutlined />}
                        disabled={readOnly}
                        onClick={() => editor.chain().focus().addColumnAfter().run()}
                      >
                        +列
                      </Button>
                    </Tooltip>
                    <Tooltip title="删除当前列">
                      <Button
                        size="small"
                        type="text"
                        disabled={readOnly}
                        onClick={() => editor.chain().focus().deleteColumn().run()}
                      >
                        -列
                      </Button>
                    </Tooltip>
                    <Tooltip title="删除当前整张表格">
                      <Button
                        size="small"
                        type="text"
                        danger
                        icon={<DeleteOutlined />}
                        disabled={readOnly}
                        onClick={() => editor.chain().focus().deleteTable().run()}
                      />
                    </Tooltip>
                  </>
                )}
              </Space>
            </>
          ) : (
            <span style={{ fontSize: 12, color: '#64748b' }}>
              Markdown 源码编辑模式（支持直接查看和修改原始表格标记）
            </span>
          )}
        </div>

        <Segmented
          size="small"
          value={viewMode}
          onChange={(val) => handleModeChange(val as OcrEditorViewMode)}
          options={[
            {
              value: 'wysiwyg',
              label: (
                <Space size={4}>
                  <EyeOutlined />
                  <span>排版视图</span>
                </Space>
              ),
            },
            {
              value: 'source',
              label: (
                <Space size={4}>
                  <CodeOutlined />
                  <span>Markdown 源码</span>
                </Space>
              ),
            },
          ]}
        />
      </div>

      {viewMode === 'wysiwyg' ? (
        <div className="ocr-md-body">
          <EditorContent editor={editor} style={{ height: '100%' }} />
        </div>
      ) : (
        <div className="ocr-md-source-wrap">
          <TextArea
            className="ocr-md-source-textarea"
            value={value}
            readOnly={readOnly}
            placeholder={placeholder}
            onChange={(e) => {
              lastEmittedRef.current = e.target.value
              onChange(e.target.value)
            }}
          />
        </div>
      )}
    </div>
  )
}
