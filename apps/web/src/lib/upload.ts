/** 前端压缩 + 上传，返回 { url, sha256 } */
export async function uploadImage(file: File): Promise<{ url: string; sha256: string }> {
  const bitmap = await createImageBitmap(file)
  const max = 1280
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  const dataUrl = canvas.toDataURL('image/jpeg', 0.82)
  const res = await fetch('/api/uploads', {
    method: 'POST', credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dataUrl }),
  })
  const json = await res.json()
  if (!json.ok) throw new Error(json.error?.message ?? '上传失败')
  return json.data
}
