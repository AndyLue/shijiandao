/**
 * 轻量 Markdown 渲染（无外部依赖，输出先转义再拼 HTML）。
 * 覆盖对话里常见形态：标题 / 段落 / 列表 / 表格 / 代码块 / 引用 / 链接 / 加粗。
 */

const SAFE_URL = /^(https?:\/\/|\/|#)/i

function escapeHtml(input: string): string {
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function attr(input: string): string {
  return escapeHtml(input).replace(/`/g, '&#96;')
}

function inline(raw: string): string {
  const codes: string[] = []
  let text = String(raw ?? '').replace(/`([^`\n]+)`/g, (_m, code: string) => {
    codes.push(code)
    return `\u0000${codes.length - 1}\u0000`
  })

  text = escapeHtml(text)

  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt: string, url: string) => {
    const clean = url.replace(/&amp;/g, '&')
    if (!SAFE_URL.test(clean)) return alt
    return `<img src="${attr(clean)}" alt="${attr(alt)}" loading="lazy" />`
  })

  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, url: string) => {
    const clean = url.replace(/&amp;/g, '&')
    if (!SAFE_URL.test(clean)) return label
    return `<a href="${attr(clean)}" target="_blank" rel="noreferrer">${label}</a>`
  })

  text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
  text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
  text = text.replace(/~~([^~\n]+)~~/g, '<del>$1</del>')

  text = text.replace(/\u0000(\d+)\u0000/g, (_m, index: string) => {
    return `<code>${escapeHtml(codes[Number(index)] ?? '')}</code>`
  })

  return text
}

const isDelimiter = (line: string): boolean =>
  /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line)

function cells(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|')) s = s.slice(0, -1)
  return s.split('|').map((c) => c.trim())
}

const isPipeRow = (line: string): boolean => line.includes('|') && cells(line).filter(Boolean).length >= 2

/** 模型偶尔输出「项目 | 数值」这种没有分隔行的伪表格，补一行分隔线交给渲染器 */
function normalizeTables(input: string): string {
  if (!input.includes('|')) return input
  const lines = input.split('\n')
  const out: string[] = []
  let inFence = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; out.push(line); continue }
    if (inFence || !isPipeRow(line)) { out.push(line); continue }

    let j = i
    const block: string[] = []
    while (j < lines.length && isPipeRow(lines[j])) { block.push(lines[j]); j++ }
    const hasDelimiter = block.length > 1 && isDelimiter(block[1])
    const cols = cells(block[0]).length
    const rowsValid = block.slice(1).every((r) => cells(r).length >= 2)
    if (!hasDelimiter && block.length >= 2 && cols >= 2 && rowsValid) {
      if (out.length && out[out.length - 1].trim() !== '') out.push('')
      out.push(block[0])
      out.push(`| ${Array.from({ length: cols }, () => '---').join(' | ')} |`)
      out.push(...block.slice(1))
      if (j < lines.length && lines[j].trim() !== '') out.push('')
      i = j - 1
      continue
    }
    out.push(...block)
    i = j - 1
  }
  return out.join('\n')
}

function blockStart(lines: string[], index: number): boolean {
  const line = lines[index] ?? ''
  if (!line.trim()) return true
  if (/^\s*(```|~~~)/.test(line)) return true
  if (/^#{1,4}\s+/.test(line)) return true
  if (/^\s*([-*_])\1{2,}\s*$/.test(line)) return true
  if (/^\s*>\s?/.test(line)) return true
  if (/^\s*([-*+])\s+/.test(line)) return true
  if (/^\s*\d+\.\s+/.test(line)) return true
  if (line.includes('|') && isDelimiter(lines[index + 1] ?? '')) return true
  return false
}

export function renderMarkdown(source?: string): string {
  const text = normalizeTables(String(source ?? '').replace(/\r\n?/g, '\n')).trim()
  if (!text) return ''
  const lines = text.split('\n')
  const out: string[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }

    const fence = line.match(/^\s*(```|~~~)\s*([^\s]*)/)
    if (fence) {
      const marker = fence[1]
      const lang = fence[2] || ''
      i++
      const code: string[] = []
      while (i < lines.length && !new RegExp(`^\\s*${marker}`).test(lines[i])) { code.push(lines[i]); i++ }
      i++
      out.push(`<pre><code${lang ? ` class="language-${attr(lang)}"` : ''}>${escapeHtml(code.join('\n'))}</code></pre>`)
      continue
    }

    const heading = line.match(/^(#{1,4})\s+(.*)$/)
    if (heading) {
      const level = heading[1].length
      out.push(`<h${level}>${inline(heading[2].trim())}</h${level}>`)
      i++
      continue
    }

    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      out.push('<hr />')
      i++
      continue
    }

    if (/^\s*>\s?/.test(line)) {
      const quote: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quote.push(lines[i].replace(/^\s*>\s?/, ''))
        i++
      }
      out.push(`<blockquote>${quote.map(inline).join('<br />')}</blockquote>`)
      continue
    }

    if (line.includes('|') && isDelimiter(lines[i + 1] ?? '')) {
      const head = cells(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(cells(lines[i]))
        i++
      }
      out.push(
        '<div class="sj-table-wrap"><table><thead><tr>' +
        head.map((c) => `<th>${inline(c)}</th>`).join('') +
        '</tr></thead><tbody>' +
        rows.map((r) => `<tr>${head.map((_h, idx) => `<td>${inline(r[idx] ?? '')}</td>`).join('')}</tr>`).join('') +
        '</tbody></table></div>',
      )
      continue
    }

    if (/^\s*([-*+])\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*([-*+])\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*([-*+])\s+/, ''))
        i++
      }
      out.push(`<ul>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</ul>`)
      continue
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''))
        i++
      }
      out.push(`<ol>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</ol>`)
      continue
    }

    const para: string[] = []
    while (i < lines.length && !blockStart(lines, i)) {
      para.push(lines[i])
      i++
    }
    if (para.length) out.push(`<p>${para.map(inline).join('<br />')}</p>`)
  }

  return out.join('')
}
