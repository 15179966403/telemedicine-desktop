// DeepSeek OCR 识别文本（Markdown / 内联 HTML 表格）标准化工具

/**
 * 将 DeepSeek OCR 返回的混合 Markdown 与 HTML <table> 文本规范化，
 * 确保在本地 TipTap WYSIWYG 编辑器与 Markdown 源码之间稳定往返不乱行。
 */
export function normalizeOcrMarkdownForEditor(markdown: string): string {
  if (!markdown) return ''

  const normalizedNewlines = markdown.replace(/\r\n?/g, '\n')

  return normalizedNewlines
    .replace(/^[ \t]*(<table\b[^>]*>[\s\S]*?<\/table>)/gim, (_full, tableHtml: string) => {
      // 去掉内部空行和每行多余前导缩进，避免 CommonMark 将缩进行或空行后的标签拆散
      let cleaned = tableHtml
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .join('\n')

      // 若 HTML 表格中缺少 <th> 表头，则仅在首行无合并单元格属性时将其 <td> 提升为 <th>，
      // 以避免在序列化为标准 Markdown 表格时产生多余的空白表头行
      if (!/<th\b/i.test(cleaned)) {
        let promoted = false
        cleaned = cleaned.replace(
          /<tr\b([^>]*)>([\s\S]*?)<\/tr>/i,
          (trFull, trAttrs: string, trInner: string) => {
            if (promoted || /\b(?:colspan|rowspan)\s*=/i.test(trInner)) {
              return trFull
            }
            promoted = true
            const headerInner = trInner
              .replace(/<td(\b[^>]*)>/gi, '<th$1>')
              .replace(/<\/td>/gi, '</th>')
            return `<tr${trAttrs}>${headerInner}</tr>`
          }
        )
      }

      return `\n\n${cleaned}\n\n`
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
