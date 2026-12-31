package com.shujian.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.ProgressDialog;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.text.InputType;
import android.util.Base64;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceResponse;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;

public class MainActivity extends Activity {
    private static final String PREFS = "shujian";
    private static final String KEY_SERVER = "server_url";
    private static final int REQ_FILE_CHOOSER = 1001;

    private static final String DOWNLOAD_HOOK_JS =
        "(function(){if(window.__shujianAppDownloadHooked)return;window.__shujianAppDownloadHooked=true;" +
        "var nativeClick=HTMLAnchorElement.prototype.click;" +
        "HTMLAnchorElement.prototype.click=function(){" +
        "try{if(this.download&&this.href&&this.href.indexOf('blob:')===0&&window.ShujianAndroid&&window.ShujianAndroid.saveBase64){" +
        "var self=this;var name=this.download;var href=this.href;" +
        "fetch(href).then(function(r){return r.blob();}).then(function(blob){var reader=new FileReader();reader.onload=function(){var data=String(reader.result||'');var idx=data.indexOf(',');if(idx>=0){window.ShujianAndroid.saveBase64(name,blob.type||'application/octet-stream',data.slice(idx+1));}};reader.readAsDataURL(blob);}).catch(function(){nativeClick.call(self);});return;}" +
        "}catch(e){}" +
        "return nativeClick.apply(this,arguments);};})();";

    private SharedPreferences prefs;
    private WebView webView;
    private View setupOverlay;
    private EditText setupInput;
    private TextView setupTitle;
    private TextView setupMessage;
    private TextView setupError;
    private TextView serverLabel;

    private ValueCallback<Uri[]> filePathCallback;
    private File pendingInstall;
    private boolean updateChecking;
    private boolean autoChecked;
    private long lastAutoCheckAt;
    private String dismissedVersion = "";
    private int connectionState = 0;
    private boolean recovering;
    private long lastConnectionCheckAt;
    private ConnectivityManager connectivityManager;
    private ConnectivityManager.NetworkCallback networkCallback;
    private float pullStartY = -1f;
    private boolean pullTriggered;
    private boolean mainFrameFailed;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
        applyInsets();
        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);

        webView = findViewById(R.id.webview);
        setupOverlay = findViewById(R.id.setup_overlay);
        setupInput = findViewById(R.id.server_input);
        setupTitle = findViewById(R.id.setup_title);
        setupMessage = findViewById(R.id.setup_message);
        setupError = findViewById(R.id.setup_error);
        serverLabel = findViewById(R.id.server_label);

        findViewById(R.id.update_button).setOnClickListener(view -> checkForUpdate(false));
        findViewById(R.id.settings_button).setOnClickListener(view -> showServerDialog());
        findViewById(R.id.connect_button).setOnClickListener(view -> connectFromSetup());
        setupInput.setOnEditorActionListener((view, actionId, event) -> { connectFromSetup(); return true; });

        configureWebView();
        installPullToRefresh();
        registerNetworkMonitor();

        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBack);
        }

        String base = currentBase();
        if (base.isEmpty()) {
            showSetup("输入书间服务地址。手机与电脑在同一局域网时填电脑 IP；已在公网部署时填公网地址。", null);
        } else {
            showWeb();
        }
    }

    private void applyInsets() {
        View root = findViewById(R.id.root);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            int top, bottom, left, right;
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime());
                top = bars.top; bottom = bars.bottom; left = bars.left; right = bars.right;
            } else {
                top = insets.getSystemWindowInsetTop();
                bottom = insets.getSystemWindowInsetBottom();
                left = insets.getSystemWindowInsetLeft();
                right = insets.getSystemWindowInsetRight();
            }
            view.setPadding(left, top, right, bottom);
            return insets;
        });
        root.requestApplyInsets();
    }

    @SuppressWarnings("deprecation")
    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setUserAgentString(settings.getUserAgentString() + " ShujianApp/" + BuildConfig.VERSION_NAME);
        webView.setBackgroundColor(0xFFF6F4ED);

        webView.addJavascriptInterface(new Bridge(), "ShujianAndroid");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme();
                if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); } catch (Exception ignored) { /* No handler. */ }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                view.evaluateJavascript(DOWNLOAD_HOOK_JS, null);
                if ("about:blank".equals(url) || mainFrameFailed) return;
                if (connectionState != 1) setConnectionState(1);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    runOnUiThread(() -> {
                        mainFrameFailed = true;
                        setConnectionState(2);
                        showSetup(
                            "请确认电脑上的书间服务已启动、地址和端口正确；手机与电脑需在同一网络，或改用公网地址。修好后点下方按钮，或在页面顶部下拉刷新。",
                            "无法连接 " + request.getUrl() + "：" + error.getDescription());
                    });
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
                if (request.isForMainFrame() && errorResponse.getStatusCode() >= 400) {
                    final int status = errorResponse.getStatusCode();
                    runOnUiThread(() -> {
                        mainFrameFailed = true;
                        setConnectionState(2);
                        showSetup(
                            "服务返回了错误页面。请检查服务器地址是否填写正确，或稍后重试。",
                            "HTTP " + status + " · " + request.getUrl());
                    });
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) filePathCallback.onReceiveValue(null);
                filePathCallback = callback;
                try {
                    startActivityForResult(Intent.createChooser(params.createIntent(), "选择文件"), REQ_FILE_CHOOSER);
                    return true;
                } catch (Exception failure) {
                    filePathCallback = null;
                    Toast.makeText(MainActivity.this, "无法打开文件选择器：" + failure.getMessage(), Toast.LENGTH_LONG).show();
                    return false;
                }
            }
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE_CHOOSER) {
            if (filePathCallback == null) return;
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int count = data.getClipData().getItemCount();
                    results = new Uri[count];
                    for (int index = 0; index < count; index++) results[index] = data.getClipData().getItemAt(index).getUri();
                } else if (data.getData() != null) {
                    results = new Uri[]{ data.getData() };
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        handleBack();
    }

    private void handleBack() {
        if (setupOverlay.getVisibility() == View.VISIBLE) { finish(); return; }
        if (webView.canGoBack()) webView.goBack();
        else finish();
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (networkCallback != null) {
            try { connectivityManager.registerDefaultNetworkCallback(networkCallback); } catch (Exception ignored) { /* Monitor is best effort. */ }
        }
    }

    @Override
    protected void onStop() {
        if (networkCallback != null) {
            try { connectivityManager.unregisterNetworkCallback(networkCallback); } catch (Exception ignored) { /* Not registered. */ }
        }
        super.onStop();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (pendingInstall != null && getPackageManager().canRequestPackageInstalls()) {
            File apk = pendingInstall;
            pendingInstall = null;
            installApk(apk);
        }
        if (!autoChecked || currentBase().isEmpty() || setupOverlay.getVisibility() == View.VISIBLE) return;
        long now = System.currentTimeMillis();
        if (now - lastConnectionCheckAt >= 5000) checkConnection(currentBase(), true, null, false);
        if (now - lastAutoCheckAt >= 60000) checkForUpdate(true);
    }

    private void registerNetworkMonitor() {
        connectivityManager = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        networkCallback = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network network) {
                runOnUiThread(() -> {
                    if (!currentBase().isEmpty() && connectionState == 2) checkConnection(currentBase(), true, null, false);
                });
            }

            @Override
            public void onLost(Network network) {
                runOnUiThread(() -> {
                    if (!currentBase().isEmpty()) setConnectionState(2);
                });
            }
        };
    }

    private void installPullToRefresh() {
        webView.setOnTouchListener((view, event) -> {
            switch (event.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    pullStartY = event.getY();
                    pullTriggered = false;
                    break;
                case MotionEvent.ACTION_MOVE:
                    if (!pullTriggered && pullStartY >= 0 && webView.getScrollY() <= 0 && event.getY() - pullStartY > dp(130)) {
                        pullTriggered = true;
                        refreshPage();
                    }
                    break;
                case MotionEvent.ACTION_UP:
                case MotionEvent.ACTION_CANCEL:
                    pullStartY = -1f;
                    break;
                default:
                    break;
            }
            return false;
        });
    }

    private void refreshPage() {
        String base = currentBase();
        if (base.isEmpty() || setupOverlay.getVisibility() == View.VISIBLE) return;
        toast("正在刷新书间……");
        mainFrameFailed = false;
        setConnectionState(0);
        webView.reload();
        checkConnection(base, true, null, false);
    }

    private void setConnectionState(int state) {
        boolean wasRecovering = recovering;
        if (state == 2) recovering = true;
        connectionState = state;
        updateServerLabel();
        if (state == 1 && wasRecovering) {
            recovering = false;
            toast("已重新连接到书间。");
        }
    }

    private void updateServerLabel() {
        String base = currentBase();
        if (base.isEmpty()) {
            serverLabel.setText("尚未连接");
            serverLabel.setTextColor(getColor(R.color.muted));
            return;
        }
        String authority = Uri.parse(base).getAuthority();
        if (connectionState == 1) {
            serverLabel.setText(authority + " · 已连接");
            serverLabel.setTextColor(getColor(R.color.green));
        } else if (connectionState == 2) {
            serverLabel.setText(authority + " · 无法连接");
            serverLabel.setTextColor(getColor(R.color.error));
        } else {
            serverLabel.setText(authority + " · 正在连接…");
            serverLabel.setTextColor(getColor(R.color.muted));
        }
    }

    private String connectionStateText() {
        if (connectionState == 1) return "已连接";
        if (connectionState == 2) return "无法连接";
        return "正在连接……";
    }

    private void checkConnection(String baseUrl, boolean updateState, TextView statusView, boolean announce) {
        if (baseUrl == null || baseUrl.isEmpty()) {
            if (statusView != null) statusView.setText("连接状态：尚未设置服务器地址");
            if (announce) toast("请先设置服务器地址。");
            return;
        }
        lastConnectionCheckAt = System.currentTimeMillis();
        if (updateState) setConnectionState(0);
        if (statusView != null) {
            statusView.setText("连接状态：正在检测……");
            statusView.setTextColor(getColor(R.color.muted));
        }
        new Thread(() -> {
            long started = System.currentTimeMillis();
            HttpURLConnection connection = null;
            boolean reachable = false;
            int code = 0;
            String failure = null;
            try {
                connection = (HttpURLConnection) new URL(baseUrl + "/api/health").openConnection();
                connection.setConnectTimeout(4000);
                connection.setReadTimeout(4000);
                connection.setRequestProperty("Accept", "application/json");
                code = connection.getResponseCode();
                reachable = code == 200;
            } catch (Exception error) {
                failure = error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage();
            } finally {
                if (connection != null) connection.disconnect();
            }
            final long elapsed = Math.max(1, System.currentTimeMillis() - started);
            final boolean ok = reachable;
            final int statusCode = code;
            final String reason = failure;
            runOnUiThread(() -> {
                if (isFinishing()) return;
                if (updateState) setConnectionState(ok ? 1 : 2);
                String summary = ok
                    ? "已连接（" + elapsed + " ms）"
                    : "无法连接" + (statusCode > 0 ? "（HTTP " + statusCode + "）" : (reason != null ? "：" + reason : ""));
                if (statusView != null) {
                    statusView.setText("连接状态：" + summary);
                    statusView.setTextColor(getColor(ok ? R.color.green : R.color.error));
                }
                if (announce) toast(ok ? "连接正常，延迟 " + elapsed + " ms。" : "连接失败：" + summary);
            });
        }, "shujian-health-check").start();
    }

    private String currentBase() {
        return prefs.getString(KEY_SERVER, "");
    }

    private String normalizeUrl(String raw) {
        if (raw == null) return null;
        String value = raw.trim();
        if (value.isEmpty()) return null;
        if (!value.matches("(?i)^https?://.*")) value = "http://" + value;
        while (value.endsWith("/")) value = value.substring(0, value.length() - 1);
        Uri uri = Uri.parse(value);
        String scheme = uri.getScheme();
        if (scheme == null || !(scheme.equalsIgnoreCase("http") || scheme.equalsIgnoreCase("https"))) return null;
        if (uri.getHost() == null || uri.getHost().isEmpty()) return null;
        if (uri.getUserInfo() != null || uri.getQuery() != null || uri.getFragment() != null) return null;
        return value;
    }

    private void connectFromSetup() {
        String normalized = normalizeUrl(setupInput.getText().toString());
        if (normalized == null) {
            setupError.setText("地址格式不正确。示例：http://192.168.1.10:4318");
            setupError.setVisibility(View.VISIBLE);
            return;
        }
        prefs.edit().putString(KEY_SERVER, normalized).apply();
        dismissedVersion = "";
        showWeb();
    }

    private void showSetup(String message, String error) {
        setupOverlay.setVisibility(View.VISIBLE);
        setupTitle.setText(error == null ? "连接你的书间" : "暂时无法连接");
        setupMessage.setText(message);
        if (error == null) {
            setupError.setVisibility(View.GONE);
        } else {
            setupError.setText(error);
            setupError.setVisibility(View.VISIBLE);
        }
        String base = currentBase();
        setupInput.setText(base.isEmpty() ? BuildConfig.DEFAULT_SERVER_URL : base);
        updateServerLabel();
    }

    private void showWeb() {
        String base = currentBase();
        if (base.isEmpty()) {
            showSetup("输入书间服务地址。手机与电脑在同一局域网时填电脑 IP；已在公网部署时填公网地址。", null);
            return;
        }
        connectionState = 0;
        recovering = false;
        updateServerLabel();
        mainFrameFailed = false;
        setupOverlay.setVisibility(View.GONE);
        webView.setVisibility(View.VISIBLE);
        webView.loadUrl(base + "/");
        maybeAutoCheck();
    }

    private void showServerDialog() {
        EditText input = new EditText(this);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setHint("http://192.168.1.10:4318");
        String base = currentBase();
        input.setText(base.isEmpty() ? BuildConfig.DEFAULT_SERVER_URL : base);

        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        TextView versionView = new TextView(this);
        versionView.setText("当前版本：" + BuildConfig.VERSION_NAME + "（版本号 " + BuildConfig.VERSION_CODE + "）");
        versionView.setTextSize(13);
        versionView.setTextColor(getColor(R.color.ink));
        TextView statusView = new TextView(this);
        statusView.setText("连接状态：" + connectionStateText());
        statusView.setTextSize(13);
        statusView.setTextColor(getColor(connectionState == 1 ? R.color.green : connectionState == 2 ? R.color.error : R.color.muted));
        statusView.setPadding(0, dp(6), 0, 0);
        TextView hint = new TextView(this);
        hint.setText("填写书间服务的访问地址，保存后会重新加载页面。在页面顶部继续下拉可以刷新；下拉或重新打开应用时会自动检查更新。");
        hint.setTextSize(12);
        hint.setLineSpacing(0, 1.25f);
        hint.setTextColor(getColor(R.color.muted));
        hint.setPadding(0, dp(12), 0, dp(2));
        LinearLayout.LayoutParams inputParams = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        inputParams.topMargin = dp(12);
        column.addView(versionView);
        column.addView(statusView);
        column.addView(input, inputParams);
        column.addView(hint);

        FrameLayout box = new FrameLayout(this);
        int padding = dp(20);
        box.setPadding(padding, dp(8), padding, 0);
        box.addView(column);

        AlertDialog dialog = new AlertDialog.Builder(this)
            .setTitle("设置与连接")
            .setView(box)
            .setPositiveButton("保存", null)
            .setNegativeButton("取消", null)
            .setNeutralButton("检测连接", null)
            .show();
        dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener(view -> {
            String pending = normalizeUrl(input.getText().toString());
            if (pending == null) { input.setError("请输入有效的 HTTP(S) 地址"); return; }
            checkConnection(pending, pending.equals(currentBase()), statusView, true);
        });
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            String normalized = normalizeUrl(input.getText().toString());
            if (normalized == null) { input.setError("请输入有效的 HTTP(S) 地址"); return; }
            prefs.edit().putString(KEY_SERVER, normalized).apply();
            dismissedVersion = "";
            dialog.dismiss();
            showWeb();
        });
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void toast(String message) {
        Toast.makeText(this, message, Toast.LENGTH_LONG).show();
    }

    private void maybeAutoCheck() {
        if (autoChecked) return;
        autoChecked = true;
        webView.postDelayed(() -> { if (!isFinishing()) checkForUpdate(true); }, 1500);
    }

    private void checkForUpdate(boolean silent) {
        final String base = currentBase();
        if (base.isEmpty()) {
            if (!silent) toast("请先设置服务器地址。");
            return;
        }
        if (updateChecking) {
            if (!silent) toast("正在检查更新，请稍候……");
            return;
        }
        updateChecking = true;
        if (silent) lastAutoCheckAt = System.currentTimeMillis();
        if (!silent) toast("正在检查更新……");
        new Thread(() -> {
            HttpURLConnection connection = null;
            try {
                URL url = new URL(base + "/api/app/version?platform=android&versionCode=" + BuildConfig.VERSION_CODE);
                connection = (HttpURLConnection) url.openConnection();
                connection.setConnectTimeout(8000);
                connection.setReadTimeout(8000);
                connection.setRequestProperty("Accept", "application/json");
                int code = connection.getResponseCode();
                if (code != 200) throw new IOException("HTTP " + code);
                String body;
                try (InputStream input = connection.getInputStream()) { body = readText(input); }
                JSONObject json = new JSONObject(body);
                JSONObject latest = json.optJSONObject("latest");
                boolean available = json.optBoolean("updateAvailable", false);
                runOnUiThread(() -> {
                    updateChecking = false;
                    if (latest == null) {
                        if (!silent) toast("当前版本 " + BuildConfig.VERSION_NAME + "，服务器尚未发布安装包。");
                        return;
                    }
                    if (!available) {
                        if (!silent) toast("已是最新版本 " + BuildConfig.VERSION_NAME + "。");
                        return;
                    }
                    String nextVersion = latest.optString("versionName", "");
                    if (silent && !nextVersion.isEmpty() && nextVersion.equals(dismissedVersion)) return;
                    showUpdateDialog(latest);
                });
            } catch (Exception failure) {
                runOnUiThread(() -> {
                    updateChecking = false;
                    if (!silent) toast("检查更新失败：" + failure.getMessage());
                });
            } finally {
                if (connection != null) connection.disconnect();
            }
        }, "shujian-update-check").start();
    }

    private void showUpdateDialog(JSONObject latest) {
        String versionName = latest.optString("versionName", "");
        String notes = latest.optString("notes", "");
        long size = latest.optLong("size", 0);
        String url = latest.optString("url", "");
        if (url.isEmpty()) { toast("服务器返回的更新信息缺少下载地址。"); return; }
        StringBuilder message = new StringBuilder();
        message.append("当前版本：").append(BuildConfig.VERSION_NAME).append("\n新版本：").append(versionName);
        if (size > 0) message.append(String.format(Locale.US, "\n安装包大小：%.2f MB", size / 1048576.0));
        if (!notes.isEmpty()) message.append("\n\n").append(notes);
        new AlertDialog.Builder(this)
            .setTitle("发现新版本 " + versionName)
            .setMessage(message.toString())
            .setPositiveButton("立即更新", (dialog, which) -> startDownload(url, latest))
            .setNegativeButton("稍后", (dialog, which) -> dismissedVersion = versionName)
            .show();
    }

    @SuppressWarnings("deprecation")
    private void startDownload(String path, JSONObject latest) {
        final String base = currentBase();
        final String versionName = latest.optString("versionName", "new");
        final String sha256 = latest.optString("sha256", "");
        final long expectedSize = latest.optLong("size", 0);
        final String urlText = path.startsWith("http://") || path.startsWith("https://") ? path : base + (path.startsWith("/") ? path : "/" + path);
        final String fileName = "shujian-" + versionName.replaceAll("[^A-Za-z0-9._-]", "_") + ".apk";
        ProgressDialog progress = new ProgressDialog(this);
        progress.setTitle("正在下载更新 " + versionName);
        progress.setMessage("准备下载……");
        progress.setProgressStyle(ProgressDialog.STYLE_HORIZONTAL);
        progress.setMax(100);
        progress.setCancelable(false);
        progress.show();
        new Thread(() -> {
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL(urlText).openConnection();
                connection.setConnectTimeout(10000);
                connection.setReadTimeout(30000);
                connection.setInstanceFollowRedirects(true);
                int code = connection.getResponseCode();
                if (code != 200) throw new IOException("HTTP " + code);
                int total = connection.getContentLength();
                File directory = new File(getFilesDir(), "updates");
                if (!directory.exists() && !directory.mkdirs()) throw new IOException("无法创建更新目录");
                File[] oldFiles = directory.listFiles();
                if (oldFiles != null) {
                    for (File old : oldFiles) {
                        if (old.getName().endsWith(".apk") && !old.getName().equals(fileName)) {
                            //noinspection ResultOfMethodCallIgnored
                            old.delete();
                        }
                    }
                }
                File target = new File(directory, fileName);
                File temporary = new File(directory, fileName + ".part");
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                long readTotal = 0;
                long lastUpdate = 0;
                try (InputStream input = new BufferedInputStream(connection.getInputStream()); FileOutputStream output = new FileOutputStream(temporary)) {
                    byte[] buffer = new byte[16384];
                    int count;
                    while ((count = input.read(buffer)) != -1) {
                        output.write(buffer, 0, count);
                        digest.update(buffer, 0, count);
                        readTotal += count;
                        long now = System.currentTimeMillis();
                        if (total > 0 && now - lastUpdate > 150) {
                            lastUpdate = now;
                            final int percent = (int) Math.min(100, readTotal * 100 / total);
                            final long currentBytes = readTotal;
                            final long totalBytes = total;
                            runOnUiThread(() -> {
                                progress.setProgress(percent);
                                progress.setMessage(String.format(Locale.US, "%.1f / %.1f MB", currentBytes / 1048576.0, totalBytes / 1048576.0));
                            });
                        }
                    }
                }
                if (expectedSize > 0 && readTotal != expectedSize) throw new IOException("安装包大小不一致，可能下载不完整");
                String actualHash = hex(digest.digest());
                if (!sha256.isEmpty() && !sha256.equalsIgnoreCase(actualHash)) throw new IOException("安装包校验失败");
                if (target.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    target.delete();
                }
                if (!temporary.renameTo(target)) throw new IOException("无法保存安装包");
                runOnUiThread(() -> {
                    progress.dismiss();
                    installApk(target);
                });
            } catch (Exception failure) {
                final String message = failure.getMessage() == null ? failure.getClass().getSimpleName() : failure.getMessage();
                runOnUiThread(() -> {
                    progress.dismiss();
                    toast("下载失败：" + message);
                });
            } finally {
                if (connection != null) connection.disconnect();
            }
        }, "shujian-update-download").start();
    }

    private void installApk(File apk) {
        if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
            pendingInstall = apk;
            new AlertDialog.Builder(this)
                .setTitle("允许安装更新")
                .setMessage("Android 需要你允许“书间”安装未知来源应用。授权后返回本应用会自动继续安装。")
                .setPositiveButton("前往设置", (dialog, which) -> {
                    try {
                        startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
                    } catch (Exception failure) {
                        toast("无法打开系统设置：" + failure.getMessage());
                    }
                })
                .setNegativeButton("取消", (dialog, which) -> pendingInstall = null)
                .show();
            return;
        }
        Uri uri = new Uri.Builder().scheme("content").authority(BuildConfig.APPLICATION_ID + ".apk").appendPath(apk.getName()).build();
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            startActivity(intent);
        } catch (Exception failure) {
            toast("无法打开系统安装程序：" + failure.getMessage());
        }
    }

    private static String hex(byte[] bytes) {
        StringBuilder builder = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) builder.append(String.format(Locale.US, "%02x", value & 0xff));
        return builder.toString();
    }

    private static String readText(InputStream input) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[4096];
        int count;
        while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
        return new String(output.toByteArray(), StandardCharsets.UTF_8);
    }

    private final class Bridge {
        @JavascriptInterface
        public String versionName() { return BuildConfig.VERSION_NAME; }

        @JavascriptInterface
        public int versionCode() { return BuildConfig.VERSION_CODE; }

        @JavascriptInterface
        public void checkUpdate() { runOnUiThread(() -> checkForUpdate(false)); }

        @JavascriptInterface
        public void saveBase64(String filename, String mime, String base64) {
            try {
                byte[] data = Base64.decode(base64, Base64.DEFAULT);
                String safe = filename == null ? "" : filename.replaceAll("[\\\\/:*?\"<>|]", "_").trim();
                if (safe.isEmpty()) safe = "shujian-export.txt";
                final String savedName = safe;
                String type = mime == null || mime.isEmpty() ? "application/octet-stream" : mime;
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, savedName);
                    values.put(MediaStore.Downloads.MIME_TYPE, type);
                    values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                    values.put(MediaStore.Downloads.IS_PENDING, 1);
                    Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) throw new IOException("无法创建下载文件");
                    try (OutputStream output = getContentResolver().openOutputStream(uri)) {
                        if (output == null) throw new IOException("无法写入下载文件");
                        output.write(data);
                    }
                    values.clear();
                    values.put(MediaStore.Downloads.IS_PENDING, 0);
                    getContentResolver().update(uri, values, null, null);
                    runOnUiThread(() -> toast("已保存到下载目录：" + savedName));
                } else {
                    File directory = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                    if (directory == null) directory = getFilesDir();
                    if (!directory.exists()) directory.mkdirs();
                    File file = new File(directory, safe);
                    try (FileOutputStream output = new FileOutputStream(file)) { output.write(data); }
                    final String path = file.getAbsolutePath();
                    runOnUiThread(() -> toast("已保存到：" + path));
                }
            } catch (Exception failure) {
                runOnUiThread(() -> toast("保存失败：" + failure.getMessage()));
            }
        }
    }
}
