import { useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'
import { parseScanTarget, type ScanTarget } from '../lib/scan-target.ts'
import './RiceScanner.css'

export default function RiceScanner({ onClose }: { onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const aliveRef = useRef(true)
  const [target, setTarget] = useState<ScanTarget | null>(null)
  const [cameraError, setCameraError] = useState('')
  const [imageError, setImageError] = useState('')
  const [restart, setRestart] = useState(0)

  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])

  useEffect(() => {
    if (target) return
    let alive = true
    let timer: number | undefined
    let ownStream: MediaStream | null = null
    let lastInvalid = 0
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    setCameraError('')
    const stop = () => {
      if (timer !== undefined) window.clearInterval(timer)
      ownStream?.getTracks().forEach((track) => track.stop())
      if (streamRef.current === ownStream) streamRef.current = null
      if (videoRef.current && videoRef.current.srcObject === ownStream) videoRef.current.srcObject = null
    }
    const scan = () => {
      const video = videoRef.current
      if (!alive || !ctx || !video || video.readyState < 2 || !video.videoWidth || !video.videoHeight || document.hidden) return
      try {
        const scale = Math.min(1, 480 / Math.max(video.videoWidth, video.videoHeight))
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
        const code = jsQR(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)
        if (!code?.data) return
        const parsed = parseScanTarget(code.data, window.location.origin)
        if (parsed) { stop(); setTarget(parsed); setImageError('') }
        else if (Date.now() - lastInvalid > 3000) { lastInvalid = Date.now(); setImageError('暂不支持此二维码，请扫描时鉴或乡建 DAO 的收款码') }
      } catch { /* A single bad frame does not stop scanning. */ }
    }
    void (async () => {
      if (!navigator.mediaDevices?.getUserMedia) { setCameraError('当前设备无法直接调用相机，可从相册选择二维码图片。'); return }
      try {
        ownStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
        if (!alive) { stop(); return }
        if (document.hidden) { stop(); setCameraError('相机已暂停，返回后可重新打开。'); return }
        streamRef.current = ownStream
        setCameraError('')
        if (!videoRef.current) { stop(); return }
        videoRef.current.srcObject = ownStream
        await videoRef.current.play()
        if (!alive) { stop(); return }
        timer = window.setInterval(scan, 400)
      } catch {
        stop()
        if (alive) setCameraError('无法打开相机，请检查相机权限，或从相册选择二维码图片。')
      }
    })()
    const onVisibility = () => {
      if (document.hidden && ownStream) { stop(); if (alive) setCameraError('相机已暂停，返回后可重新打开。') }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => { alive = false; document.removeEventListener('visibilitychange', onVisibility); stop() }
  }, [target, restart])

  function chooseImage(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setImageError('')
    const url = URL.createObjectURL(file)
    const image = new Image()
    image.onload = () => {
      try {
        if (!aliveRef.current) return
        const scale = Math.min(1, 1600 / Math.max(image.width, image.height))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(image.width * scale)); canvas.height = Math.max(1, Math.round(image.height * scale))
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        if (!ctx) throw new Error('图片无法读取')
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
        const code = jsQR(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)
        if (!code?.data) { setImageError('没有识别到二维码，请重新拍照或选择清晰的图片。'); return }
        const parsed = parseScanTarget(code.data, window.location.origin)
        if (!parsed) { setImageError('暂不支持此二维码，请选择时鉴或乡建 DAO 的收款码。'); return }
        setTarget(parsed)
      } catch { if (aliveRef.current) setImageError('图片读取失败，请重试。') }
      finally { URL.revokeObjectURL(url) }
    }
    image.onerror = () => { URL.revokeObjectURL(url); if (aliveRef.current) setImageError('图片读取失败，请重试。') }
    image.src = url
  }

  return <div className="sj-scanner-mask" role="dialog" aria-modal="true" aria-label="扫码" onClick={onClose}>
    <div className="sj-scanner" onClick={(e) => e.stopPropagation()}>
      <header><h3>扫一扫</h3><button type="button" onClick={onClose} aria-label="关闭扫码">关闭</button></header>
      {target ? <div className="sj-scanner-result">
        <span className="sj-scanner-kicker">已识别{target.kind === 'xjdao' ? '乡建 DAO' : '时鉴'}收款码</span>
        <p>收款账号标识</p><b>{target.identifier}</b>
        <p className="sj-scanner-note">{target.kind === 'xjdao'
          ? '将打开乡建 DAO，可能需要重新登录。请核对收款人和金额后由本人确认；时鉴无法自动确认这笔站内转账是否到账。'
          : '将打开时鉴付款页。请核对收款人，并在收银台再次确认；目前时鉴收款码要求收款方绑定收款应用。'}</p>
        <div className="sj-scanner-actions"><button type="button" className="sj-btn ghost" onClick={() => { setTarget(null); setImageError('') }}>重新扫码</button><button type="button" className="sj-btn" onClick={() => window.location.assign(target.url)}>继续打开</button></div>
      </div> : <>
        <div className="sj-scanner-frame"><video ref={videoRef} playsInline muted aria-label="相机扫码画面" /><div className="sj-scanner-guide" aria-hidden="true" /><span>{cameraError ? '相机未开启' : '将收款码放入框内'}</span></div>
        {cameraError && <p className="sj-scanner-note" role="status">{cameraError} <button type="button" onClick={() => setRestart((n) => n + 1)}>重试相机</button></p>}
        {imageError && <p className="sj-scanner-error" role="alert">{imageError}</p>}
        <input ref={inputRef} type="file" accept="image/*" hidden onChange={chooseImage} />
        <div className="sj-scanner-actions"><button type="button" className="sj-btn ghost" onClick={() => inputRef.current?.click()}>从相册选择</button></div>
        <p className="sj-scanner-note">仅识别时鉴收款码和乡建 DAO 收款码，不会自动付款。</p>
      </>}
    </div>
  </div>
}
