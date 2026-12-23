package br.uniover.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.content.pm.PackageInfo;
import android.view.KeyEvent;
import android.webkit.WebView;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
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

/** The page side is played by calls made straight to the plugin; the WebView is not a real one. */
@RunWith(RobolectricTestRunner.class)
@Config(
    instrumentedPackages = "androidx.webkit",
    shadows = {
        VolumeKeysPluginTest.FakeFeature.class,
        VolumeKeysPluginTest.FakeWebViewCompat.class,
        MainActivityPasskeysTest.FakeServiceWorkers.class
    }
)
public class VolumeKeysPluginTest {

    private static boolean originBound;

    private ActivityController<MainActivity> controller;
    private MainActivity activity;
    private Bridge bridge;
    private VolumeKeysPlugin plugin;

    @Before
    public void setUp() {
        originBound = true;
        // Capacitor reads the WebView version while it starts.
        PackageInfo webView = new PackageInfo();
        webView.packageName = "com.google.android.webview";
        webView.versionName = "140.0.0.0";
        ShadowWebView.setCurrentWebViewPackage(webView);
        controller = Robolectric.buildActivity(MainActivity.class).create().start().resume();
        activity = controller.get();
        bridge = activity.getBridge();
        assertNotNull(bridge.getPlugin("UniOverVolume"));
        plugin = (VolumeKeysPlugin) bridge.getPlugin("UniOverVolume").getInstance();
    }

    @Test
    public void isOffUntilThePageAsks() {
        FakeCall listener = listen();
        assertFalse(volumeUp());
        assertEquals(0, listener.events.size());
    }

    @Test
    public void deliversTheKeysToThePageThatAsked() throws Exception {
        FakeCall listener = listen();
        assertTrue(setEnabled(true).resolved);
        // Through the activity, the way Android delivers it.
        assertTrue(activity.dispatchKeyEvent(key(KeyEvent.ACTION_DOWN)));
        assertTrue(activity.dispatchKeyEvent(key(KeyEvent.ACTION_UP)));
        assertEquals(1, listener.events.size());
        assertEquals("up", listener.events.get(0).getString("key"));
        assertFalse(listener.events.get(0).getBoolean("repeat"));

        setEnabled(false);
        assertFalse(volumeUp());
        assertEquals(1, listener.events.size());
    }

    @Test
    public void takesNothingWhenNoPageListens() {
        setEnabled(true);
        assertFalse(volumeUp());
    }

    @Test
    public void isOffAgainAfterAReload() {
        listen();
        setEnabled(true);
        assertTrue(volumeUp());

        bridge.getWebViewClient().onPageStarted(bridge.getWebView(), bridge.getServerUrl(), null);
        // Even when the new page listens, it has to ask again.
        FakeCall listener = listen();
        assertFalse(volumeUp());
        assertEquals(0, listener.events.size());
    }

    @Test
    public void isOffAgainWhenTheAppLeavesTheScreen() {
        listen();
        setEnabled(true);
        assertTrue(volumeUp());
        controller.pause().stop();
        assertFalse(volumeUp());
        controller.start().resume();
        assertFalse(volumeUp());
    }

    @Test
    public void refusesWhenTheBridgeIsOpenToAnyOrigin() {
        originBound = false;
        listen();
        assertTrue(setEnabled(true).rejected);
        assertFalse(volumeUp());
    }

    private boolean volumeUp() {
        boolean taken = VolumeKeysPlugin.handle(bridge, key(KeyEvent.ACTION_DOWN));
        VolumeKeysPlugin.handle(bridge, key(KeyEvent.ACTION_UP));
        return taken;
    }

    private static KeyEvent key(int action) {
        return new KeyEvent(action, KeyEvent.KEYCODE_VOLUME_UP);
    }

    private FakeCall listen() {
        FakeCall call = new FakeCall("addListener", new JSObject().put("eventName", VolumeKeysPlugin.EVENT));
        plugin.addListener(call);
        return call;
    }

    private FakeCall setEnabled(boolean enabled) {
        FakeCall call = new FakeCall("setEnabled", new JSObject().put("enabled", enabled));
        plugin.setEnabled(call);
        return call;
    }

    private static class FakeCall extends PluginCall {

        final List<JSObject> events = new ArrayList<>();
        boolean resolved;
        boolean rejected;

        FakeCall(String method, JSObject data) {
            super(null, "UniOverVolume", "1", method, data);
        }

        @Override
        public void resolve(JSObject data) {
            events.add(data);
        }

        @Override
        public void resolve() {
            resolved = true;
        }

        @Override
        public void reject(String message) {
            rejected = true;
        }
    }

    @Implements(WebViewFeature.class)
    public static class FakeFeature {

        @Implementation
        protected static boolean isFeatureSupported(String feature) {
            return WebViewFeature.WEB_MESSAGE_LISTENER.equals(feature) && originBound;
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
        ) {}
    }
}
