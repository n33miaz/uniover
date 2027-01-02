package br.uniover.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.ViewGroup;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.lifecycle.Lifecycle;
import androidx.lifecycle.ViewModel;
import androidx.lifecycle.ViewModelProvider;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import br.uniover.app.phone.PhoneGuard;
import br.uniover.app.phone.UniOverPhone;
import br.uniover.app.schedule.UniOverRest;
import br.uniover.app.seal.CodeWindow;
import br.uniover.app.tv.core.UniOverTv;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginHandle;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    /** The file of a new version of this app, as the site serves it. */
    private static final String APP_FILE = "/instalar/uniover.apk";

    /** How long the page has to answer the back gesture. */
    private static final long BACK_ANSWER_MS = 300;

    /** The only thing of the page that Android keeps for the app: the address to open again. */
    private static final String SAVED_PAGE = "page";

    /** A second crash within this time opens the offline page, and not again the page that crashes. */
    private static final long CRASH_LOOP_MS = 60_000;

    /**
     * The activity opens the page of the one before it: Android is rebuilding it, and hands it again the intent that first
     * opened it, or the app was updated.
     */
    private boolean restoring;

    /** The last page of the site, as {@link #pageToSave} gives it; {@code null} while there was none. */
    private String page;

    private PageBeforeUpdate beforeUpdate;

    /** The renderer ended and took the WebView with it: the activity has to be rebuilt. */
    private boolean pageGone;

    /** The offline page is there because the page crashed twice. Read also on the thread that serves the files. */
    private volatile boolean crashedAgain;

    /** The plugins of the app: Capacitor only finds one by its name. */
    private final List<Class<? extends Plugin>> plugins = new ArrayList<>();

    @Override
    public void registerPlugin(Class<? extends Plugin> plugin) {
        plugins.add(plugin);
        super.registerPlugin(plugin);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Before super.onCreate, which builds the bridge.
        registerPlugin(FilesPlugin.class);
        registerPlugin(VolumeKeysPlugin.class);
        registerPlugin(UniOverTv.class);
        registerPlugin(br.uniover.app.wake.UniOverWake.class);
        registerPlugin(br.uniover.app.climate.UniOverClimate.class);
        registerPlugin(br.uniover.app.vacuum.UniOverVacuum.class);
        UniOverPhone.use(new PhoneChecks());
        registerPlugin(UniOverPhone.class);
        registerPlugin(br.uniover.app.schedule.UniOverSchedule.class);
        registerPlugin(UniOverRest.class);
        beforeUpdate = new PageBeforeUpdate(this);
        if (savedInstanceState != null) {
            page = savedInstanceState.getString(SAVED_PAGE);
        } else if (Intent.ACTION_MAIN.equals(getIntent().getAction())) {
            page = beforeUpdate.find();
        }
        restoring = savedInstanceState != null || page != null;
        super.onCreate(savedInstanceState);
        restoring = false;
        EdgeToEdge.enable(this);
        Bridge bridge = getBridge();
        if (bridge != null) {
            BackInside back = new BackInside(bridge.getWebView());
            back.listen(bridge.getServerUrl());
            QuietCalls.listen(bridge, this);
            getOnBackPressedDispatcher().addCallback(this, back);
            bridge.setWebViewClient(new OfflinePageClient(bridge, back));
            // White by default, which flashes between the splash and the first paint of the site.
            bridge.getWebView().setBackgroundColor(getColor(R.color.page_background));
            enablePasskeys(bridge.getWebView().getSettings());
        }
    }

    @Override
    public void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        outState.putString(SAVED_PAGE, page);
    }

    @Override
    public void onStart() {
        super.onStart();
        if (pageGone) {
            recreate();
        }
    }

    // A swipe that ends the app from the recent apps may skip what comes later, so the cookies are written already here.
    @Override
    public void onPause() {
        super.onPause();
        CookieSaver.save();
    }

    // Again, for what arrived while the app was still on the screen without the focus.
    @Override
    public void onStop() {
        super.onStop();
        CookieSaver.save();
    }

    // An update ends the process without this. After an activity that finished, the app starts again from the start page.
    @Override
    public void onDestroy() {
        if (isFinishing()) {
            beforeUpdate.forget();
        }
        super.onDestroy();
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        return VolumeKeysPlugin.handle(getBridge(), event) || super.dispatchKeyEvent(event);
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent event) {
        UniOverPhone.touched(getBridge(), event);
        return super.dispatchTouchEvent(event);
    }

    // Off by default in a WebView. Without the feature the site sees a browser that has no passkeys.
    private void enablePasskeys(WebSettings settings) {
        if (
            getResources().getBoolean(R.bool.passkeys_in_webview) &&
            WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION)
        ) {
            WebSettingsCompat.setWebAuthenticationSupport(settings, WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP);
        }
    }

    // Also runs on a cold start: BridgeActivity calls it once the bridge is loading the site.
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        Bridge bridge = getBridge();
        if (bridge == null || intent == null) {
            return;
        }
        if (restoring) {
            // The address comes from outside the process, so it passes the same check again.
            page = pageToSave(bridge.getServerUrl(), page);
            String next = recovery().next == null ? page : recovery().next;
            recovery().next = null;
            if (next != null) {
                crashedAgain = next.equals(bridge.getErrorUrl());
                open(next);
                return;
            }
        }
        String shareUrl = restoring ? null : ShareRules.shareUrl(bridge.getServerUrl(), intent);
        if (shareUrl != null) {
            open(shareUrl);
            return;
        }
        if (UniOverRest.OPEN.equals(intent.getAction()) && !restoring) {
            openWorkout(bridge);
            return;
        }
        if (!Intent.ACTION_VIEW.equals(intent.getAction())) {
            return;
        }
        // App Links and launcher shortcuts: only addresses of the site are opened inside the app.
        Uri link = intent.getData();
        Uri site = Uri.parse(bridge.getServerUrl());
        if (link != null && "https".equals(link.getScheme()) && site.getHost().equalsIgnoreCase(link.getHost())) {
            open(link.toString());
        }
    }

    /** A workout already open stays as it is, with what the person typed and did not save yet. */
    private void openWorkout(Bridge bridge) {
        String workout = bridge.getServerUrl() + UniOverRest.WORKOUT;
        String current = String.valueOf(pageGone ? page : bridge.getWebView().getUrl());
        if (!current.equals(workout) && !current.startsWith(workout + "/") && !current.startsWith(workout + "?")) {
            open(workout);
        }
    }

    /** Without a WebView, the address waits for the activity that is rebuilt. */
    private void open(String url) {
        if (pageGone) {
            recovery().next = url;
        } else {
            getBridge().getWebView().loadUrl(url);
        }
    }

    /**
     * The address of a page of the site without its fragment, which may carry a secret, and without its query.
     * {@code null} for any other address.
     */
    private static String pageToSave(String site, String url) {
        if (url == null || !isSite(site, Uri.parse(url))) {
            return null;
        }
        return Uri.parse(url).buildUpon().clearQuery().fragment(null).build().toString();
    }

    private static boolean isSite(String site, Uri url) {
        Uri origin = Uri.parse(site);
        return origin.getScheme().equals(url.getScheme()) && origin.getAuthority().equals(url.getAuthority());
    }

    /** The site shows another of its screens without loading a document: no window that the old one asked for stays open. */
    private void leaveScreen(Bridge bridge) {
        for (Class<? extends Plugin> plugin : plugins) {
            PluginHandle handle = bridge.getPlugin(plugin.getAnnotation(CapacitorPlugin.class).name());
            if (handle != null && handle.getInstance() instanceof CodeWindow.Owner owner) {
                owner.codeWindow().leaveScreen();
            }
        }
    }

    private void remember(String url) {
        String found = pageToSave(getBridge().getServerUrl(), url);
        if (found != null) {
            page = found;
            beforeUpdate.keep(found);
        }
    }

    /** The WebView is of no use after this. With the app out of the screen, the rebuild waits for the return: see onStart. */
    private void rendererGone(WebView view, boolean crashed) {
        pageGone = true;
        ((ViewGroup) view.getParent()).removeView(view);
        // Destroys the WebView, and keeps the bridge from doing it a second time when the activity ends.
        getBridge().onDetachedFromWindow();
        if (crashed) {
            long now = SystemClock.elapsedRealtime();
            Long last = recovery().lastCrash;
            recovery().lastCrash = now;
            if (last != null && now - last < CRASH_LOOP_MS) {
                recovery().next = getBridge().getErrorUrl();
            }
        }
        if (getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.STARTED)) {
            recreate();
        }
    }

    private Recovery recovery() {
        return new ViewModelProvider(this).get(Recovery.class);
    }

    /** What passes from the activity that lost its page to the one that is rebuilt. It is only in memory. */
    public static class Recovery extends ViewModel {

        /** What to open instead of the saved page. */
        private String next;
        private Long lastCrash;
    }

    /**
     * The browser downloads the file and opens the installer, as in the first installation. This app opens the links of the
     * site, so the intent is resolved by its selector: an address without a host, which only a browser accepts.
     */
    private void downloadInBrowser(Uri file) {
        Intent browser = new Intent(Intent.ACTION_VIEW, Uri.fromParts("https", "", null));
        browser.addCategory(Intent.CATEGORY_BROWSABLE);
        Intent open = new Intent(Intent.ACTION_VIEW, file);
        open.setSelector(browser);
        try {
            startActivity(open);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "Não há um navegador neste celular.", Toast.LENGTH_LONG).show();
        }
    }

    /**
     * The back gesture and button: they close the dialog of the page, or else open the page before. With neither it is off,
     * and Android leaves the app by itself, with its own animation.
     *
     * The page has the other half, in core/native/back-gesture.ts, with the same names and messages.
     */
    private class BackInside extends OnBackPressedCallback {

        private final Handler main = new Handler(Looper.getMainLooper());
        private final WebView page;
        private boolean dialogOpen;
        /** Runs when the page does not answer in time; {@code null} while nothing was asked. */
        private Runnable noAnswer;

        BackInside(WebView page) {
            super(false);
            this.page = page;
        }

        /** Without the feature, a dialog closes only when there is also a page before. */
        void listen(String site) {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                WebViewCompat.addWebMessageListener(page, "uniOverBack", Set.of(site), (view, message, origin, isMainFrame, reply) -> {
                    if (isMainFrame) {
                        setDialogOpen("open".equals(message.getData()));
                    }
                });
            }
        }

        void setDialogOpen(boolean open) {
            dialogOpen = open;
            refresh();
        }

        void refresh() {
            setEnabled(dialogOpen || page.canGoBack());
        }

        @Override
        public void handleOnBackPressed() {
            if (noAnswer != null) {
                return;
            }
            Runnable late = () -> answered(false);
            noAnswer = late;
            main.postDelayed(late, BACK_ANSWER_MS);
            // A page that was busy does nothing after the time is over.
            long end = System.currentTimeMillis() + BACK_ANSWER_MS;
            String ask = "Date.now() < " + end + " && !!window.uniOverCloseDialog && window.uniOverCloseDialog()";
            page.evaluateJavascript(ask, answer -> {
                if (noAnswer == late) {
                    main.removeCallbacks(late);
                    answered("true".equals(answer));
                }
            });
        }

        private void answered(boolean hadDialog) {
            noAnswer = null;
            if (hadDialog || pageGone) {
                return;
            }
            if (page.canGoBack()) {
                page.goBack();
                return;
            }
            setEnabled(false);
            getOnBackPressedDispatcher().onBackPressed();
            refresh();
        }
    }

    /** The phone functions check with the same rules as the other plugins. */
    private static class PhoneChecks implements PhoneGuard {

        @Override
        public boolean isOriginBound(Bridge bridge) {
            return FilesPlugin.isOriginBound(bridge);
        }

        @Override
        public boolean isSafeName(String name) {
            return FileRules.isSafeName(name);
        }

        @Override
        public String allowedType(String mimeType, Set<String> allowed) {
            return FileRules.allowedType(mimeType, allowed);
        }
    }

    /**
     * With server.url set, Capacitor serves the error page itself from the APK but not the files it links to.
     * This serves them, plus the page of the site to go back to.
     *
     * The page shows only for the site page itself, and only when it had no usable answer: one that the service worker of
     * the site answers does not fail here. An image, a script or a call that fails is for the site to handle.
     */
    private class OfflinePageClient extends BridgeWebViewClient {

        /** A page that crashes would open again and again if the offline page went back to it by itself. */
        private static final String ONLY_THE_BUTTON =
            "window.setInterval = function () {}; document.getElementById('status').hidden = true;";

        private final Bridge bridge;
        /** The page of the site that did not open. Written on the main thread, read on the one that serves the files. */
        private volatile String sitePage;
        private final BackInside back;
        private boolean offline;
        /** The path of the screen that the site shows. */
        private String screen;

        OfflinePageClient(Bridge bridge, BackInside back) {
            super(bridge);
            this.bridge = bridge;
            this.back = back;
            this.sitePage = page == null ? bridge.getServerUrl() : page;
        }

        // The rest of the site stays in the page, and other hosts go to the browser.
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (request.isForMainFrame() && url.toString().equals(bridge.getServerUrl() + APP_FILE)) {
                downloadInBrowser(url);
                return true;
            }
            return super.shouldOverrideUrlLoading(view, request);
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            super.onPageStarted(view, url, favicon);
            back.setDialogOpen(false);
            screen = Uri.parse(url).getPath();
        }

        // Also runs when the site changes its address without loading a document, as after a sign-in.
        @Override
        public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
            super.doUpdateVisitedHistory(view, url, isReload);
            CookieSaver.save();
            remember(url);
            String path = Uri.parse(url).getPath();
            if (!Objects.equals(path, screen)) {
                screen = path;
                leaveScreen(bridge);
            }
            // Going back to the page that failed, or to the offline page, would open the offline page again and again.
            boolean wasOffline = offline;
            offline = url.equals(bridge.getErrorUrl());
            if (offline || wasOffline) {
                view.clearHistory();
            }
            back.refresh();
        }

        // In both, Capacitor opens the offline page when the request is for the main frame.
        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            rememberPage(request);
            super.onReceivedError(view, request, error);
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            rememberPage(request);
            super.onReceivedHttpError(view, request, response);
        }

        private void rememberPage(WebResourceRequest request) {
            Uri url = request.getUrl();
            if (request.isForMainFrame() && isSite(bridge.getServerUrl(), url)) {
                sitePage = url.toString();
                remember(sitePage);
                crashedAgain = false;
            }
        }

        // Without an answer of true, Android ends the app together with the renderer.
        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            super.onRenderProcessGone(view, detail);
            rendererGone(view, detail.didCrash());
            return true;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            Uri offlinePage = Uri.parse(bridge.getErrorUrl());
            if (offlinePage.getHost().equals(url.getHost())) {
                String path = String.valueOf(url.getPath());
                switch (path) {
                    case "/offline-config.js":
                        String script =
                            "window.SITE_ORIGIN = " + JSONObject.quote(bridge.getServerUrl()) + ";" +
                            "window.SITE_PAGE = " + JSONObject.quote(sitePage) + ";" +
                            (crashedAgain ? ONLY_THE_BUTTON : "");
                        WebResourceResponse config = new WebResourceResponse(
                            "application/javascript",
                            "UTF-8",
                            new ByteArrayInputStream(script.getBytes(StandardCharsets.UTF_8))
                        );
                        // The page to go back to changes from one failure to the next.
                        config.setResponseHeaders(Collections.singletonMap("Cache-Control", "no-store"));
                        return config;
                    case "/offline.css":
                        return asset("text/css", path);
                    case "/offline.js":
                        return asset("application/javascript", path);
                    default:
                        break;
                }
            }
            return super.shouldInterceptRequest(view, request);
        }

        private WebResourceResponse asset(String mimeType, String path) {
            try {
                return new WebResourceResponse(mimeType, "UTF-8", getAssets().open("public" + path));
            } catch (IOException e) {
                return null;
            }
        }
    }
}
