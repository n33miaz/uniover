package br.uniover.app;

import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.content.pm.PackageInfo;
import com.getcapacitor.Bridge;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowWebView;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34, shadows = MainActivityPasskeysTest.FakeServiceWorkers.class)
public class FilesPluginBridgeTest {

    @Test
    public void registersThePluginForTheSiteAndTheOfflinePageOnly() {
        PackageInfo webView = new PackageInfo();
        webView.packageName = "com.google.android.webview";
        webView.versionName = "140.0.0.0";
        ShadowWebView.setCurrentWebViewPackage(webView);

        Bridge bridge = Robolectric.buildActivity(MainActivity.class).create().get().getBridge();

        assertNotNull(bridge.getPlugin("UniOverFiles"));
        assertTrue(bridge.getServerUrl().startsWith("https://"));
        for (String origin : bridge.getAllowedOriginRules()) {
            assertTrue(origin, origin.equals(bridge.getServerUrl()) || origin.equals("https://localhost"));
        }
    }
}
