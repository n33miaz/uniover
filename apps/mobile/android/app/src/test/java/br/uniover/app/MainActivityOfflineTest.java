package br.uniover.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.robolectric.Shadows.shadowOf;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Map;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.shadows.ShadowWebView;

/** What the WebView tells its client is called by hand: no page is loaded and nothing uses the network. */
@RunWith(RobolectricTestRunner.class)
@Config(
    instrumentedPackages = "androidx.webkit",
    shadows = {
        MainActivityPasskeysTest.FakeFeature.class,
        MainActivityPasskeysTest.FakeSettings.class,
        MainActivityPasskeysTest.FakeServiceWorkers.class,
        MainActivityOfflineTest.FakeWebViewClient.class
    }
)
public class MainActivityOfflineTest {

    private MainActivity activity;
    private WebView webView;
    private WebViewClient client;
    private String site;

    @Before
    public void setUp() {
        // Capacitor reads the WebView version while it starts.
        PackageInfo info = new PackageInfo();
        info.packageName = "com.google.android.webview";
        info.versionName = "140.0.0.0";
        ShadowWebView.setCurrentWebViewPackage(info);
        activity = Robolectric.buildActivity(MainActivity.class, new Intent(Intent.ACTION_MAIN)).create().get();
        webView = activity.getBridge().getWebView();
        client = shadowOf(webView).getWebViewClient();
        site = activity.getBridge().getServerUrl();
    }

    @Test
    public void showsTheOfflinePageWhenThePageOfTheSiteFails() {
        client.onReceivedError(webView, new Request(site + "/tv/", true), null);
        assertEquals(offlinePage(), lastUrl());
    }

    @Test
    public void showsTheOfflinePageWhenTheHostAnswersWithAnError() {
        client.onReceivedHttpError(webView, new Request(site + "/", true), unavailable());
        assertEquals(offlinePage(), lastUrl());
    }

    @Test
    public void staysOnThePageWhenAnImageFails() {
        String before = lastUrl();
        client.onReceivedError(webView, new Request(site + "/icons/icon-192.png", false), null);
        client.onReceivedHttpError(webView, new Request(site + "/icons/icon-192.png", false), unavailable());
        assertEquals(before, lastUrl());
        assertGoesBackTo(site);
    }

    @Test
    public void goesBackToThePageThatFailed() {
        client.onReceivedError(webView, new Request(site + "/tv/?painel=apps", true), null);
        assertGoesBackTo(site + "/tv/?painel=apps");
        // What fails after that inside the offline page is not a page to go back to.
        client.onReceivedError(webView, new Request(site + "/icons/icon-192.png", false), null);
        assertGoesBackTo(site + "/tv/?painel=apps");
        client.onReceivedHttpError(webView, new Request(site + "/pc/", true), unavailable());
        assertGoesBackTo(site + "/pc/");
    }

    @Test
    public void goesBackOnlyToTheSite() {
        client.onReceivedError(webView, new Request("https://other.example/tv/", true), null);
        assertGoesBackTo(site);
    }

    private void assertGoesBackTo(String page) {
        Uri config = Uri.parse(offlinePage()).buildUpon().path("/offline-config.js").build();
        WebResourceResponse response = client.shouldInterceptRequest(webView, new Request(config.toString(), false));
        String script = read(response.getData());
        assertTrue(script, script.contains("window.SITE_ORIGIN = " + JSONObject.quote(site) + ";"));
        assertTrue(script, script.contains("window.SITE_PAGE = " + JSONObject.quote(page) + ";"));
        assertEquals("no-store", response.getResponseHeaders().get("Cache-Control"));
    }

    private String offlinePage() {
        return activity.getBridge().getErrorUrl();
    }

    private String lastUrl() {
        return shadowOf(webView).getLastLoadedUrl();
    }

    private static WebResourceResponse unavailable() {
        return new WebResourceResponse("text/html", "UTF-8", 503, "Unavailable", Collections.emptyMap(), null);
    }

    private static String read(InputStream data) {
        ByteArrayOutputStream text = new ByteArrayOutputStream();
        try {
            for (int next = data.read(); next >= 0; next = data.read()) text.write(next);
        } catch (IOException e) {
            throw new AssertionError(e);
        }
        return new String(text.toByteArray(), StandardCharsets.UTF_8);
    }

    /** The base client reads the error, which only the system can create: the tests pass none. */
    @Implements(WebViewClient.class)
    public static class FakeWebViewClient {

        @Implementation
        protected void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {}
    }

    private static final class Request implements WebResourceRequest {

        private final Uri url;
        private final boolean mainFrame;

        Request(String url, boolean mainFrame) {
            this.url = Uri.parse(url);
            this.mainFrame = mainFrame;
        }

        @Override
        public Uri getUrl() {
            return url;
        }

        @Override
        public boolean isForMainFrame() {
            return mainFrame;
        }

        @Override
        public boolean isRedirect() {
            return false;
        }

        @Override
        public boolean hasGesture() {
            return false;
        }

        @Override
        public String getMethod() {
            return "GET";
        }

        @Override
        public Map<String, String> getRequestHeaders() {
            return Collections.emptyMap();
        }
    }
}
