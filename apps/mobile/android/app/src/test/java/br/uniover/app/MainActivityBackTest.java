package br.uniover.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.robolectric.Shadows.shadowOf;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Looper;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.time.Duration;
import java.util.Set;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.shadows.ShadowWebView;

/** The back gesture. The page is played by hand: what it tells the app, and what it answers when the app asks. */
@RunWith(RobolectricTestRunner.class)
@Config(
    instrumentedPackages = "androidx.webkit",
    shadows = {
        MainActivityBackTest.FakeFeature.class,
        MainActivityBackTest.FakeWebViewCompat.class,
        MainActivityPasskeysTest.FakeServiceWorkers.class
    }
)
public class MainActivityBackTest {

    private static WebViewCompat.WebMessageListener page;
    private static Set<String> pageOrigins;

    private MainActivity activity;
    private WebView webView;
    private WebViewClient client;
    private String site;

    @Before
    public void setUp() {
        page = null;
        pageOrigins = null;
        // Capacitor reads the WebView version while it starts.
        PackageInfo info = new PackageInfo();
        info.packageName = "com.google.android.webview";
        info.versionName = "140.0.0.0";
        ShadowWebView.setCurrentWebViewPackage(info);
        activity = Robolectric.buildActivity(MainActivity.class, new Intent(Intent.ACTION_MAIN)).create().start().resume().get();
        webView = activity.getBridge().getWebView();
        client = shadowOf(webView).getWebViewClient();
        site = activity.getBridge().getServerUrl();
        shadowOf(webView).setCanGoBack(false);
    }

    @Test
    public void goesToThePageBefore() {
        open("/tv/", true);
        back();
        assertEquals("the page is asked first", 0, pagesBack());
        answer("false");
        assertEquals(1, pagesBack());
        assertFalse(activity.isFinishing());
    }

    @Test
    public void leavesFromTheFirstPage() {
        open("/tv/", true);
        assertTrue(handlesBack());
        open("/", false);
        // Android handles the gesture by itself, with its own animation.
        assertFalse(handlesBack());
        back();
        assertEquals(0, pagesBack());
        assertTrue(activity.isFinishing());
    }

    @Test
    public void goesBackWhenThePageDoesNotHaveTheFunction() {
        open("/tv/", true);
        back();
        answer("null");
        assertEquals(1, pagesBack());
    }

    @Test
    public void goesBackOnceWhenThePageDoesNotAnswerInTime() {
        open("/tv/", true);
        back();
        waitFor(299);
        assertEquals(0, pagesBack());
        waitFor(1);
        assertEquals(1, pagesBack());
        answer("false");
        assertEquals("the late answer counts for nothing", 1, pagesBack());
    }

    @Test
    public void staysWhenThePageHadADialogOpen() {
        open("/tv/", true);
        tell("open");
        back();
        answer("true");
        waitFor(1_000);
        assertEquals(0, pagesBack());
        assertFalse(activity.isFinishing());
    }

    @Test
    public void closesADialogOfTheFirstPage() {
        assertFalse(handlesBack());
        tell("open");
        assertTrue(handlesBack());
        back();
        answer("true");
        assertFalse(activity.isFinishing());
        tell("closed");
        assertFalse(handlesBack());
        assertEquals("only the site tells it", Set.of(site), pageOrigins);
    }

    @Test
    public void leavesWhenThePageWithADialogDoesNotAnswer() {
        tell("open");
        back();
        assertFalse(activity.isFinishing());
        waitFor(300);
        assertTrue(activity.isFinishing());
    }

    @Test
    public void forgetsTheDialogOfThePageBefore() {
        tell("open");
        client.onPageStarted(webView, site + "/tv/", null);
        assertFalse(handlesBack());
    }

    @Test
    public void ignoresWhatAFrameTells() {
        assertNotNull("the app does not hear the page", page);
        page.onPostMessage(webView, new WebMessageCompat("open"), Uri.parse(site), false, null);
        assertFalse(handlesBack());
    }

    @Test
    public void neverGoesBackToOrFromThePackagedPage() {
        client.doUpdateVisitedHistory(webView, activity.getBridge().getErrorUrl(), false);
        assertTrue("the page that failed", shadowOf(webView).wasClearHistoryCalled());
        // Something else opens over it, as a shortcut does.
        shadowOf(webView).pushEntryToHistory(site + "/pc/");
        client.doUpdateVisitedHistory(webView, site + "/pc/", false);
        assertEquals("the packaged page", 0, webView.copyBackForwardList().getSize());
        shadowOf(webView).pushEntryToHistory(site + "/tv/");
        client.doUpdateVisitedHistory(webView, site + "/tv/", false);
        assertEquals("a page that opened", 1, webView.copyBackForwardList().getSize());
    }

    private void open(String path, boolean hasPageBefore) {
        shadowOf(webView).setCanGoBack(hasPageBefore);
        client.doUpdateVisitedHistory(webView, site + path, false);
    }

    private void tell(String message) {
        assertNotNull("the app does not hear the page", page);
        page.onPostMessage(webView, new WebMessageCompat(message), Uri.parse(site), true, null);
    }

    private void back() {
        activity.getOnBackPressedDispatcher().onBackPressed();
    }

    private void answer(String json) {
        assertNotNull("the page was not asked", shadowOf(webView).getLastEvaluatedJavascriptCallback());
        shadowOf(webView).getLastEvaluatedJavascriptCallback().onReceiveValue(json);
    }

    private boolean handlesBack() {
        return activity.getOnBackPressedDispatcher().hasEnabledCallbacks();
    }

    private int pagesBack() {
        return shadowOf(webView).getGoBackInvocations();
    }

    private static void waitFor(long millis) {
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(millis));
    }

    @Implements(WebViewFeature.class)
    public static class FakeFeature {

        @Implementation
        protected static boolean isFeatureSupported(String feature) {
            return WebViewFeature.WEB_MESSAGE_LISTENER.equals(feature);
        }
    }

    @Implements(WebViewCompat.class)
    public static class FakeWebViewCompat {

        @Implementation
        protected static void addWebMessageListener(
            WebView webView,
            String name,
            Set<String> origins,
            WebViewCompat.WebMessageListener listener
        ) {
            if ("uniOverBack".equals(name)) {
                page = listener;
                pageOrigins = origins;
            }
        }
    }
}
