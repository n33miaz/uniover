package br.uniover.app;

import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNotSame;
import static org.robolectric.Shadows.shadowOf;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.os.Looper;
import android.webkit.CookieManager;
import android.webkit.WebView;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.fakes.RoboCookieManager;
import org.robolectric.shadows.ShadowWebView;

/** The sign-in is a cookie: it has to reach the disk before the system or the person ends the app. */
@RunWith(RobolectricTestRunner.class)
@Config(
    instrumentedPackages = "androidx.webkit",
    shadows = {
        MainActivityPasskeysTest.FakeFeature.class,
        MainActivityPasskeysTest.FakeSettings.class,
        MainActivityPasskeysTest.FakeServiceWorkers.class,
        MainActivityCookiesTest.FakeCookies.class
    }
)
public class MainActivityCookiesTest {

    private static final long WAIT_SECONDS = 5;

    /** The thread of each write of the cookies to disk. */
    private static final BlockingQueue<Thread> writes = new LinkedBlockingQueue<>();

    private static final CookieManager cookies = new RoboCookieManager() {
        @Override
        public void flush() {
            writes.add(Thread.currentThread());
        }
    };

    private ActivityController<MainActivity> app;

    @Before
    public void setUp() {
        // Capacitor reads the WebView version while it starts.
        PackageInfo webView = new PackageInfo();
        webView.packageName = "com.google.android.webview";
        webView.versionName = "140.0.0.0";
        ShadowWebView.setCurrentWebViewPackage(webView);
        app = Robolectric.buildActivity(MainActivity.class, new Intent(Intent.ACTION_MAIN)).create().start().resume();
        writes.clear();
    }

    @Test
    public void writesTheCookiesWhenTheAppPauses() throws InterruptedException {
        app.pause();
        assertWrittenOffTheMainThread();
    }

    @Test
    public void writesTheCookiesAgainWhenTheAppStops() throws InterruptedException {
        app.pause();
        assertWrittenOffTheMainThread();
        app.stop();
        assertWrittenOffTheMainThread();
    }

    /** The site changes its address after a sign-in without loading a new document. */
    @Test
    public void writesTheCookiesWhenTheAddressOfTheSiteChanges() throws InterruptedException {
        WebView view = app.get().getBridge().getWebView();
        shadowOf(view).getWebViewClient().doUpdateVisitedHistory(view, app.get().getBridge().getServerUrl() + "/", false);
        assertWrittenOffTheMainThread();
    }

    private static void assertWrittenOffTheMainThread() throws InterruptedException {
        Thread writer = writes.poll(WAIT_SECONDS, TimeUnit.SECONDS);
        assertNotNull("the cookies were not written", writer);
        assertNotSame(Looper.getMainLooper().getThread(), writer);
    }

    @Implements(CookieManager.class)
    public static class FakeCookies {

        @Implementation
        protected static CookieManager getInstance() {
            return cookies;
        }
    }
}
