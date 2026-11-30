package net.xjdao.shijiandao;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslCertificate;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import android.util.TypedValue;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.security.MessageDigest;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.Locale;

public class MainActivity extends Activity {
    private static final String START_URL = "https://117.72.30.72:8899/";
    private static final String APP_HOST = "117.72.30.72";
    private static final int FILE_CHOOSER_REQUEST = 1001;
    private static final int CAMERA_PERMISSION_REQUEST = 1002;

    private WebView webView;
    private ProgressBar progress;
    private FrameLayout splash;
    private final Handler splashHandler = new Handler(Looper.getMainLooper());
    private final Handler webInitHandler = new Handler(Looper.getMainLooper());
    private long splashShownAt;
    private boolean pageLoaded;
    private boolean splashGone;
    private ValueCallback<Uri[]> filePathCallback;
    private PermissionRequest pendingCameraRequest;
    private String pinnedSha256;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        enterSplashFullscreen();
        pinnedSha256 = loadPinnedFingerprint();

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#0C0A12"));

        buildSplash(root);
        setContentView(root);
        // 先绘制欢迎页，再创建可能耗时的 WebView，避免冷启动只看到空白。
        splash.post(new Runnable() {
            @Override
            public void run() {
                webInitHandler.postDelayed(new Runnable() {
                    @Override
                    public void run() {
                        initializeWebView(root);
                    }
                }, 100);
            }
        });
    }

    private void initializeWebView(FrameLayout root) {
        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#0C0A12"));
        root.addView(webView, 0, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        progress = new ProgressBar(this);
        FrameLayout.LayoutParams progressParams = new FrameLayout.LayoutParams(dp(52), dp(52));
        progressParams.gravity = Gravity.CENTER;
        progress.setLayoutParams(progressParams);
        root.addView(progress, 1);

        configureWebView();
        webView.loadUrl(START_URL);
    }

    private void buildSplash(FrameLayout root) {
        splash = new FrameLayout(this);
        splash.setBackgroundColor(Color.parseColor("#0C0A12"));

        ImageView image = new ImageView(this);
        image.setImageResource(R.drawable.welcome_initial);
        image.setScaleType(ImageView.ScaleType.CENTER_CROP);
        splash.addView(image, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        final ImageView welcomeText = new ImageView(this);
        welcomeText.setImageResource(R.drawable.welcome_text);
        welcomeText.setScaleType(ImageView.ScaleType.CENTER_CROP);
        welcomeText.setAlpha(0f);
        splash.addView(welcomeText, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        final TextView enter = new TextView(this);
        enter.setText("跳过");
        enter.setTextColor(Color.parseColor("#F2EDF9"));
        enter.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        enter.setGravity(Gravity.CENTER);
        enter.setBackgroundResource(R.drawable.splash_enter_bg);
        enter.setClickable(true);
        enter.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                finishSplash();
            }
        });
        FrameLayout.LayoutParams enterParams = new FrameLayout.LayoutParams(dp(68), dp(44));
        enterParams.gravity = Gravity.TOP | Gravity.END;
        enterParams.topMargin = dp(58);
        enterParams.rightMargin = dp(24);
        splash.addView(enter, enterParams);

        root.addView(splash, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        // 从第一帧真正显示开始计时，避免启动慢的机器上欢迎页还没画出来就被计时器关掉。
        splash.post(new Runnable() {
            @Override
            public void run() {
                if (splashShownAt == 0) {
                    splashShownAt = SystemClock.uptimeMillis();
                    splashHandler.postDelayed(new Runnable() {
                        @Override
                        public void run() {
                            if (splashGone) return;
                            welcomeText.animate().alpha(1f).setDuration(900).start();
                            enter.setText("进入");
                        }
                    }, 1200);
                    postSplashCheck(5000);
                }
            }
        });
    }

    private void tryHideSplash() {
        if (splashGone || splash == null) return;
        if (splashShownAt == 0) {
            postSplashCheck(100);
            return;
        }
        long elapsed = SystemClock.uptimeMillis() - splashShownAt;
        if (elapsed < 5000) {
            postSplashCheck(5000 - elapsed);
            return;
        }
        if (!pageLoaded && elapsed < 8000) {
            postSplashCheck(300);
            return;
        }
        finishSplash();
    }

    private void postSplashCheck(long delayMs) {
        splashHandler.postDelayed(new Runnable() {
            @Override
            public void run() {
                tryHideSplash();
            }
        }, delayMs);
    }

    private void finishSplash() {
        if (splashGone || splash == null) return;
        splashGone = true;
        splashHandler.removeCallbacksAndMessages(null);
        splash.animate().alpha(0f).setDuration(260).withEndAction(new Runnable() {
            @Override
            public void run() {
                splash.setVisibility(View.GONE);
                exitSplashFullscreen();
                if (webView != null) webView.requestFocus();
            }
        }).start();
    }

    private void enterSplashFullscreen() {
        Window window = getWindow();
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.parseColor("#0C0A12"));
        window.getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_FULLSCREEN);
    }

    private void exitSplashFullscreen() {
        Window window = getWindow();
        window.setStatusBarColor(Color.parseColor("#0C0A12"));
        window.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
    }

    private int dp(int value) {
        return (int) (value * getResources().getDisplayMetrics().density + 0.5f);
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        settings.setSupportMultipleWindows(false);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setDefaultTextEncodingName("utf-8");
        settings.setTextZoom(100);
        settings.setSaveFormData(true);
        settings.setGeolocationEnabled(false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            settings.setForceDark(WebSettings.FORCE_DARK_OFF);
        }

        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            cookieManager.setAcceptThirdPartyCookies(webView, true);
        }

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleUrl(request.getUrl());
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleUrl(Uri.parse(url));
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                if (isPinnedCertificate(error.getCertificate())) {
                    handler.proceed();
                } else {
                    handler.cancel();
                    Toast.makeText(MainActivity.this, "证书校验失败，已停止加载", Toast.LENGTH_LONG).show();
                }
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                progress.setVisibility(View.VISIBLE);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageLoaded = true;
                progress.setVisibility(View.GONE);
                tryHideSplash();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    pageLoaded = true;
                    progress.setVisibility(View.GONE);
                    tryHideSplash();
                    Toast.makeText(MainActivity.this, "网络连接失败，请检查网络后重试", Toast.LENGTH_LONG).show();
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                boolean video = false;
                for (String resource : request.getResources()) {
                    if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) video = true;
                }
                if (!video || !isTrustedCameraOrigin(request.getOrigin()) || !isTrustedCameraPage() || pendingCameraRequest != null) {
                    request.deny();
                    return;
                }
                if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                    return;
                }
                pendingCameraRequest = request;
                requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA_PERMISSION_REQUEST);
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingCameraRequest == request) pendingCameraRequest = null;
            }

            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                progress.setVisibility(newProgress >= 100 ? View.GONE : View.VISIBLE);
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             WebChromeClient.FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("image/*");
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(Intent.createChooser(intent, "选择图片"), FILE_CHOOSER_REQUEST);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
            }
        });
    }

    private boolean isTrustedCameraOrigin(Uri origin) {
        return origin != null && "https".equalsIgnoreCase(origin.getScheme())
                && APP_HOST.equalsIgnoreCase(origin.getHost()) && origin.getPort() == 8899
                && origin.getUserInfo() == null;
    }

    private boolean isTrustedCameraPage() {
        return webView != null && webView.getUrl() != null && isTrustedCameraOrigin(Uri.parse(webView.getUrl()));
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != CAMERA_PERMISSION_REQUEST) return;
        PermissionRequest request = pendingCameraRequest;
        pendingCameraRequest = null;
        if (request == null) return;
        if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED
                && isTrustedCameraOrigin(request.getOrigin()) && isTrustedCameraPage() && !isFinishing()) {
            request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
        } else {
            request.deny();
        }
    }

    private boolean handleUrl(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        if (scheme == null) return false;

        if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
            String host = uri.getHost();
            if (host == null) return false;
            // 扫码跳乡建 DAO 的站内收款码交给系统浏览器，避免旧 WebView 不支持站内页面。
            // 不改变原有 OAuth / 商户收银台导航，只有用户确认后的收款码路径走此分支。
            if ("https".equalsIgnoreCase(scheme) && "xjdao.net".equalsIgnoreCase(host)
                    && (uri.getPort() == -1 || uri.getPort() == 443) && uri.getUserInfo() == null
                    && "send=1".equals(uri.getEncodedQuery()) && uri.getFragment() == null
                    && uri.getPathSegments().size() == 2 && "profile".equals(uri.getPathSegments().get(0))
                    && isTrustedCameraPage()) {
                try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); }
                catch (Exception ignored) { Toast.makeText(this, "请先安装浏览器", Toast.LENGTH_SHORT).show(); }
                return true;
            }
            if (host.equals(APP_HOST)
                    || host.equals("xjdao.net")
                    || host.endsWith(".xjdao.net")
                    || host.equals("semi.im")
                    || host.endsWith(".semi.im")) {
                return false;
            }
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (Exception ignored) {
                Toast.makeText(this, "没有可打开这个链接的应用", Toast.LENGTH_SHORT).show();
            }
            return true;
        }

        if ("mailto".equalsIgnoreCase(scheme)
                || "tel".equalsIgnoreCase(scheme)
                || "sms".equalsIgnoreCase(scheme)
                || "weixin".equalsIgnoreCase(scheme)
                || "alipay".equalsIgnoreCase(scheme)) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (Exception ignored) {
                // 没有对应应用时忽略
            }
            return true;
        }

        if ("about".equalsIgnoreCase(scheme)
                || "blob".equalsIgnoreCase(scheme)
                || "data".equalsIgnoreCase(scheme)
                || "javascript".equalsIgnoreCase(scheme)) {
            return false;
        }

        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (Exception ignored) {
        }
        return true;
    }

    private String loadPinnedFingerprint() {
        try {
            InputStream in = getResources().openRawResource(R.raw.shijiandao_cert);
            CertificateFactory factory = CertificateFactory.getInstance("X.509");
            X509Certificate cert = (X509Certificate) factory.generateCertificate(in);
            in.close();
            return sha256(cert);
        } catch (Exception e) {
            return "";
        }
    }

    private String sha256(X509Certificate cert) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] bytes = digest.digest(cert.getEncoded());
        StringBuilder builder = new StringBuilder();
        for (byte b : bytes) {
            builder.append(String.format(Locale.US, "%02X", b & 0xFF));
        }
        return builder.toString();
    }

    private boolean isPinnedCertificate(SslCertificate sslCertificate) {
        if (sslCertificate == null || pinnedSha256 == null || pinnedSha256.isEmpty()) return false;
        try {
            Bundle state = SslCertificate.saveState(sslCertificate);
            byte[] bytes = state.getByteArray("x509-certificate");
            if (bytes == null) return false;
            CertificateFactory factory = CertificateFactory.getInstance("X.509");
            X509Certificate cert = (X509Certificate) factory.generateCertificate(new ByteArrayInputStream(bytes));
            return pinnedSha256.equals(sha256(cert));
        } catch (Exception e) {
            return false;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST) {
            if (filePathCallback == null) return;
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int count = data.getClipData().getItemCount();
                    results = new Uri[count];
                    for (int i = 0; i < count; i++) {
                        results[i] = data.getClipData().getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onPause() {
        if (webView != null) webView.onPause();
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
    }

    @Override
    protected void onDestroy() {
        if (pendingCameraRequest != null) {
            pendingCameraRequest.deny();
            pendingCameraRequest = null;
        }
        splashHandler.removeCallbacksAndMessages(null);
        webInitHandler.removeCallbacksAndMessages(null);
        if (splash != null) splash.animate().cancel();
        if (webView != null) {
            webView.loadUrl("about:blank");
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
