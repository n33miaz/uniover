package br.uniover.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.robolectric.Shadows.shadowOf;

import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.webkit.WebView;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowWebView;

@RunWith(RobolectricTestRunner.class)
@Config(
    instrumentedPackages = "androidx.webkit",
    shadows = {
        MainActivityPasskeysTest.FakeFeature.class,
        MainActivityPasskeysTest.FakeSettings.class,
        MainActivityPasskeysTest.FakeServiceWorkers.class
    }
)
public class MainActivityShareTest {

    @Before
    public void setUp() {
        // Capacitor reads the WebView version while it starts.
        PackageInfo webView = new PackageInfo();
        webView.packageName = "com.google.android.webview";
        webView.versionName = "140.0.0.0";
        ShadowWebView.setCurrentWebViewPackage(webView);
    }

    @Test
    public void isOfferedForPlainTextOnly() {
        assertEquals(1, targets("text/plain"));
        assertEquals(0, targets("image/png"));
        assertEquals(0, targets("text/html"));
    }

    @Test
    public void opensAShareThatStartsTheApp() {
        MainActivity activity = Robolectric.buildActivity(MainActivity.class, share("first")).create().get();
        assertEquals(sharePage(activity, "first"), lastUrl(activity));
    }

    @Test
    public void opensAShareOnceWhileTheAppIsOpen() throws Exception {
        ActivityController<MainActivity> controller = Robolectric.buildActivity(
            MainActivity.class,
            new Intent(Intent.ACTION_MAIN)
        ).create();
        MainActivity activity = controller.get();
        // One task and one activity: a share into the open app reaches onNewIntent.
        ActivityInfo info = activity.getPackageManager().getActivityInfo(activity.getComponentName(), 0);
        assertEquals(ActivityInfo.LAUNCH_SINGLE_TASK, info.launchMode);

        controller.newIntent(share("second"));
        assertEquals(sharePage(activity, "second"), lastUrl(activity));

        // Coming back to the app, or opening it again, does not repeat the share.
        String elsewhere = activity.getBridge().getServerUrl() + "/tv/";
        activity.getBridge().getWebView().loadUrl(elsewhere);
        controller.start().resume().pause().resume();
        controller.newIntent(new Intent(Intent.ACTION_MAIN));
        assertEquals(elsewhere, lastUrl(activity));
    }

    @Test
    public void doesNotRepeatTheShareWhenAndroidRestoresTheActivity() {
        ActivityController<MainActivity> controller = Robolectric.buildActivity(MainActivity.class, share("first"));
        MainActivity activity = controller.create(new Bundle()).get();
        assertTrue(lastUrl(activity), !lastUrl(activity).contains(ShareRules.SHARE_PATH));

        // A new share after that is still opened.
        controller.newIntent(share("second"));
        assertEquals(sharePage(activity, "second"), lastUrl(activity));
    }

    @Test
    public void staysOnThePageWhenTheShareIsNotText() {
        ActivityController<MainActivity> controller = Robolectric.buildActivity(
            MainActivity.class,
            new Intent(Intent.ACTION_MAIN)
        ).create();
        String before = lastUrl(controller.get());
        controller.newIntent(share("text").setType("image/png"));
        assertEquals(before, lastUrl(controller.get()));
    }

    private static Intent share(String text) {
        return new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text);
    }

    private static int targets(String type) {
        Intent intent = new Intent(Intent.ACTION_SEND)
            .setType(type)
            .setPackage(RuntimeEnvironment.getApplication().getPackageName());
        PackageManager packages = RuntimeEnvironment.getApplication().getPackageManager();
        return packages.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY).size();
    }

    private static String sharePage(MainActivity activity, String text) {
        return activity.getBridge().getServerUrl() + "/videos/compartilhar?text=" + text;
    }

    private static String lastUrl(MainActivity activity) {
        WebView webView = activity.getBridge().getWebView();
        return shadowOf(webView).getLastLoadedUrl();
    }
}
