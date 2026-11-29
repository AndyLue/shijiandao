/** 前端压缩 + 上传，返回 { url, sha256 } */

const HARD_LIMIT = 20 * 1024 * 1024 // 服务端上限 20MB

function readRaw(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(file)
  })
}

async function post(dataUrl: string): Promise<{ url: string; sha256: string }> {
  const res = await fetch('/api/uploads', {
    method: 'POST', credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dataUrl }),
  })
  let json: any = null
  try { json = await res.json() } catch { /* nginx 413 等没有 JSON */ }
  if (!json) throw new Error(res.status === 413 ? '图片太大，换一张或先压缩' : '上传失败')
  if (!json.ok) throw new Error(json.error?.message ?? '上传失败')
  return json.data
}

async function encode(file: File, maxSide: number, quality: number): Promise<string> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持图片压缩')
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  if (typeof bitmap.close === 'function') bitmap.close()
  return canvas.toDataURL('image/jpeg', quality)
}

/**
 * 压缩到 1920px 以内、约 1.2MB 以下再上传。
 * 逐级降质量/尺寸，仍压不下去（极少数情况）才退回原图；原图也不能超过 20MB。
 */
export async function uploadImage(file: File, opts?: { maxSide?: number; targetBytes?: number }): Promise<{ url: string; sha256: string }> {
  if (!file.type.startsWith('image/')) throw new Error('只支持图片')
  if (file.size > HARD_LIMIT) throw new Error('图片不能超过 20MB')

  // GIF 压缩会丢帧，原图上传
  if (file.type === 'image/gif') return post(await readRaw(file))

  const maxSide = opts?.maxSide ?? 1920
  const targetBytes = opts?.targetBytes ?? 1_200_000
  const steps: [number, number][] = [
    [maxSide, 0.86],
    [maxSide, 0.74],
    [Math.min(maxSide, 1280), 0.72],
    [1024, 0.7],
  ]

  let dataUrl = ''
  try {
    for (const [side, quality] of steps) {
      dataUrl = await encode(file, side, quality)
      if (dataUrl.length * 0.75 <= targetBytes) return post(dataUrl)
    }
  } catch {
    // HEIC 等浏览器解不开的格式：能原图上传就上传，否则报错
    if (file.size <= HARD_LIMIT) return post(await readRaw(file))
    throw new Error('这张图片浏览器解不开，请换 JPG/PNG')
  }
  return post(dataUrl)
}
