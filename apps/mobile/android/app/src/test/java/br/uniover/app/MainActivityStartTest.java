package br.uniover.app;

import static org.junit.Assert.assertEquals;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.webkit.WebView;
import java.util.ArrayList;
import java.util.List;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.shadows.ShadowWebView;

/** What shows from the end of the splash to the first paint of the site. */
@RunWith(RobolectricTestRunner.class)
@Config(
    instrumentedPackages = "androidx.webkit",
    shadows = {
        MainActivityPasskeysTest.FakeFeature.class,
        MainActivityPasskeysTest.FakeSettings.class,
        MainActivityPasskeysTest.FakeServiceWorkers.class,
        MainActivityStartTest.FakeWebView.class
    }
)
public class MainActivityStartTest {

    private static final List<Integer> colors = new ArrayList<>();

    @Before
    public void setUp() {
        colors.clear();
        // Capacitor reads the WebView version while it starts.
        PackageInfo webView = new PackageInfo();
        webView.packageName = "com.google.android.webview";
        webView.versionName = "140.0.0.0";
        ShadowWebView.setCurrentWebViewPackage(webView);
    }

    @Test
    public void showsTheColorOfTheSiteBeforeItsFirstPaint() {
        launch().create();
        assertEquals(List.of(0xFFF2F5F1), colors);
    }

    @Test
    @Config(qualifiers = "night")
    public void showsTheDarkColorOfTheSiteBeforeItsFirstPaint() {
        launch().create();
        assertEquals(List.of(0xFF101512), colors);
    }

    private static ActivityController<MainActivity> launch() {
        return Robolectric.buildActivity(MainActivity.class, new Intent(Intent.ACTION_MAIN));
    }

    @Implements(WebView.class)
    public static class FakeWebView extends ShadowWebView {

        @Implementation
        protected void setBackgroundColor(int color) {
            colors.add(color);
        }
    }
}
