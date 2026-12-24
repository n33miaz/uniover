package br.uniover.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.robolectric.Shadows.shadowOf;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.util.Collections;
import java.util.Map;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowWebView;

/** The links the page opens are handed to the client by hand: there is no browser and nothing is downloaded. */
@RunWith(RobolectricTestRunner.class)
@Config(
    instrumentedPackages = "androidx.webkit",
    shadows = {
        MainActivityPasskeysTest.FakeFeature.class,
        MainActivityPasskeysTest.FakeSettings.class,
        MainActivityPasskeysTest.FakeServiceWorkers.class
    }
)
public class MainActivityDownloadTest {

    private MainActivity activity;
    private WebView webView;
    private WebViewClient client;
    private String file;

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
        file = activity.getBridge().getServerUrl() + "/instalar/uniover.apk";
    }

    @Test
    public void handsTheAppFileToTheBrowser() {
        assertTrue(open(file, true));
        Intent opened = shadowOf(activity).getNextStartedActivity();
        assertEquals(Intent.ACTION_VIEW, opened.getAction());
        assertEquals(file, opened.getDataString());
        // Android chooses who opens it by the selector. This app opens the links of the site, and is not one of the choices.
        assertEquals(1, choicesInThisApp(new Intent(Intent.ACTION_VIEW, Uri.parse(file))));
        assertEquals("https", opened.getSelector().getScheme());
        assertNull(opened.getSelector().getData().getHost());
        assertEquals(0, choicesInThisApp(opened.getSelector()));
    }

    @Test
    public void everythingElseOfTheSiteStaysInTheApp() {
        String site = activity.getBridge().getServerUrl();
        for (String url : new String[] {
            site + "/instalar",
            site + "/instalar/app.json",
            site + "/instalar/other.apk",
            site + "/tv" + "/instalar/uniover.apk",
            file + "?other=1",
            file + "/"
        }) {
            assertFalse(url, open(url, true));
            assertNull(url, shadowOf(activity).getNextStartedActivity());
        }
    }

    @Test
    public void aFrameInsideThePageOpensNoBrowser() {
        assertFalse(open(file, false));
        assertNull(shadowOf(activity).getNextStartedActivity());
    }

    private int choicesInThisApp(Intent intent) {
        Intent mine = new Intent(intent).addCategory(Intent.CATEGORY_BROWSABLE).setPackage(activity.getPackageName());
        return activity.getPackageManager().queryIntentActivities(mine, 0).size();
    }

    private boolean open(String url, boolean mainFrame) {
        return client.shouldOverrideUrlLoading(webView, new Link(Uri.parse(url), mainFrame));
    }

    private static final class Link implements WebResourceRequest {

        private final Uri url;
        private final boolean mainFrame;

        Link(Uri url, boolean mainFrame) {
            this.url = url;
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
            return true;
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
