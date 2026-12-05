# 时鉴 DAO Android 安装包

包名：`net.xjdao.shijiandao`，版本 1.0.3（versionCode 4），minSdk 23 / targetSdk 33。

## 构建

需要本机 Android SDK（platforms/android-33 + build-tools/33.0.1）、JDK 8+。

```bash
./build.sh
```

产物：`build/shijiandao-1.0.3.apk`，使用原签名并 zipalign。冷启动使用原型的初始帧和文字帧，约 5 秒后进入页面；可点「跳过/进入」，网络较慢时最多等待约 8 秒。

## 说明

- App 是一个全屏 WebView，加载生产站点；站点地址写在构建常量里，换环境要同时改 `MainActivity` 的 `START_URL` / `APP_HOST` 和证书固定文件，不要把地址写进文档。登录、任务、商品、实践链、支付都走正式接口。
- 扫码需要用户授予相机权限；仅向时鉴正式站点开放视频采集，不授予麦克风，也不向乡建 DAO 等外部页面开放。拒绝权限时可从相册识别二维码；确认打开乡建 DAO 收款码时使用系统浏览器，可能需要重新登录。
- 生产服务器使用自签证书，APK 通过 `res/raw/shijiandao_cert.crt` 做证书固定（network security config + SSL 指纹校验），不信任其他自签证书。
- **服务器证书一旦更换，必须替换 `res/raw/shijiandao_cert.crt` 并重新构建**，否则 App 会提示“证书校验失败”。
- `keystore.jks` / `keystore.pass` 是后续升级的签名凭据，不要提交、不要丢；换签名会导致覆盖安装失败。
- AI 网关当前未部署到正式服务器，App 内 AI 页会显示“智能体未接入”，其他模块正常。
- xjdao 登录页用了较新的 JS 语法，需要 **Android System WebView 85+**（现代手机默认满足）。WebView 83 及以下会停在“正在读取授权请求…”，先在应用商店更新 Android System WebView / Chrome；App 本体在 WebView 83 上能正常打开。
