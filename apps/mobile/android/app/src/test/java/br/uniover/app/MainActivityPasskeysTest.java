package br.uniover.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.robolectric.Shadows.shadowOf;

import android.content.ComponentName;
import android.content.pm.PackageInfo;
import android.content.res.Resources;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.ServiceWorkerWebSettings;
import android.webkit.WebSettings;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewFeature;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.shadows.ShadowWebView;

/** The WebView of a phone is not here: the two androidx.webkit entry points are replaced and only the call is checked. */
@RunWith(RobolectricTestRunner.class)
@Config(
    instrumentedPackages = "androidx.webkit",
    shadows = {
        MainActivityPasskeysTest.FakeFeature.class,
        MainActivityPasskeysTest.FakeSettings.class,
        MainActivityPasskeysTest.FakeServiceWorkers.class
    }
)
public class MainActivityPasskeysTest {

    private static boolean featureSupported;
    private static Integer requestedSupport;

    @Before
    public void setUp() {
        featureSupported = true;
        requestedSupport = null;
        // Capacitor reads the WebView version while it starts.
        PackageInfo webView = new PackageInfo();
        webView.packageName = "com.google.android.webview";
        webView.versionName = "140.0.0.0";
        ShadowWebView.setCurrentWebViewPackage(webView);
    }

    @Test
    public void asksForPasskeysWhenTheWebViewSupportsThem() {
        launch(MainActivity.class);
        assertEquals(Integer.valueOf(WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP), requestedSupport);
    }

    @Test
    public void asksForNothingWhenTheWebViewLacksTheFeature() {
        featureSupported = false;
        launch(MainActivity.class);
        assertNull(requestedSupport);
    }

    @Test
    public void asksForNothingWhenTheParameterIsOff() {
        launch(PasskeysOffActivity.class);
        assertNull(requestedSupport);
    }

    private static void launch(Class<? extends MainActivity> type) {
        shadowOf(RuntimeEnvironment.getApplication().getPackageManager()).addActivityIfNotPresent(
            new ComponentName(RuntimeEnvironment.getApplication(), type)
        );
        // Without a bridge the "asks for nothing" cases would pass for the wrong reason.
        assertNotNull(Robolectric.buildActivity(type).create().get().getBridge());
    }

    public static class PasskeysOffActivity extends MainActivity {

        private Resources resources;

        @Override
        public Resources getResources() {
            if (resources == null) {
                Resources base = super.getResources();
                resources = new Resources(base.getAssets(), base.getDisplayMetrics(), base.getConfiguration()) {
                    @Override
                    public boolean getBoolean(int id) {
                        return id != R.bool.passkeys_in_webview && super.getBoolean(id);
                    }
                };
            }
            return resources;
        }
    }

    @Implements(WebViewFeature.class)
    public static class FakeFeature {

        @Implementation
        protected static boolean isFeatureSupported(String feature) {
            return WebViewFeature.WEB_AUTHENTICATION.equals(feature) && featureSupported;
        }
    }

    @Implements(WebSettingsCompat.class)
    public static class FakeSettings {

        @Implementation
        protected static void setWebAuthenticationSupport(WebSettings settings, int support) {
            requestedSupport = support;
        }
    }

    /** Capacitor registers a service worker client while it starts; Robolectric has no provider for it. */
    @Implements(ServiceWorkerController.class)
    public static class FakeServiceWorkers {

        @Implementation
        protected static ServiceWorkerController getInstance() {
            return new ServiceWorkerController() {
                @Override
                public ServiceWorkerWebSettings getServiceWorkerWebSettings() {
                    return null;
                }

                @Override
                public void setServiceWorkerClient(ServiceWorkerClient client) {}
            };
        }
    }
}
