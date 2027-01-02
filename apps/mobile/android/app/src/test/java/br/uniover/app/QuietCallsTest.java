package br.uniover.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import android.content.pm.PackageInfo;
import android.os.Looper;
import com.getcapacitor.Bridge;
import com.getcapacitor.CapConfig;
import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import com.getcapacitor.PluginHandle;
import com.getcapacitor.PluginMethodHandle;
import java.lang.reflect.Field;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.Shadows;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowLog;
import org.robolectric.shadows.ShadowWebView;

/** Which calls of the page the log of Capacitor may have. */
@RunWith(RobolectricTestRunner.class)
@Config(
    instrumentedPackages = "androidx.webkit",
    shadows = {
        MainActivityPasskeysTest.FakeFeature.class,
        MainActivityPasskeysTest.FakeSettings.class,
        MainActivityPasskeysTest.FakeServiceWorkers.class
    }
)
public class QuietCallsTest {

    /** The ones of every plugin, and of {@code UnitsPlugin}: ids, and the name of an event. */
    private static final Set<String> COMMON = Set.of(
        "addListener",
        "removeListener",
        "removeAllListeners",
        "checkPermissions",
        "requestPermissions",
        "info",
        "list",
        "discover",
        "accountHash",
        "forget"
    );
    /** The other ones without a key, a password, a code or what a person types. One that takes any goes to {@code QUIET}. */
    private static final Map<String, Set<String>> OPEN = Map.of(
        "UniOverClimate", Set.of("connect", "state", "apply"),
        "UniOverFiles", Set.of("begin", "append", "finish", "cancel", "save"),
        "UniOverPhone", Set.of("share", "keepScreenOn", "readText"),
        "UniOverRest", Set.of("set", "cancel"),
        "UniOverSchedule", Set.of("get", "set", "cancel"),
        "UniOverTv", Set.of(
            "pairStart", "pairCancel", "wake", "key", "launch", "apps", "openSettings", "inputs", "selectInput", "allowAdb",
            "cancelAdb", "cleanup", "cleanupLight", "livre", "powerOff"
        ),
        "UniOverVacuum", Set.of("state", "command"),
        "UniOverVolume", Set.of("setEnabled"),
        "UniOverWake", Set.of("remember", "wake")
    );

    private final CapConfig realLog = Logger.config;
    private MainActivity activity;

    @Before
    public void setUp() {
        PackageInfo webView = new PackageInfo();
        webView.packageName = "com.google.android.webview";
        webView.versionName = "140.0.0.0";
        ShadowWebView.setCurrentWebViewPackage(webView);
        activity = Robolectric.buildActivity(MainActivity.class).create().get();
    }

    @After
    public void tearDown() {
        Logger.config = realLog;
    }

    /** {@code plugin.method} of each one that the page can call in the plugins of the app. */
    private Set<String> methods() throws Exception {
        Field plugins = Bridge.class.getDeclaredField("plugins");
        plugins.setAccessible(true);
        Set<String> methods = new TreeSet<>();
        for (Object each : ((Map<?, ?>) plugins.get(activity.getBridge())).values()) {
            PluginHandle plugin = (PluginHandle) each;
            if (plugin.getPluginClass().getName().startsWith("br.uniover.app.")) {
                for (PluginMethodHandle method : plugin.getMethods()) {
                    methods.add(plugin.getId() + "." + method.getName());
                }
            }
        }
        return methods;
    }

    private static boolean isOpen(String method) {
        String[] parts = method.split("\\.");
        return COMMON.contains(parts[1]) || OPEN.getOrDefault(parts[0], Set.of()).contains(parts[1]);
    }

    @Test
    public void everyMethodIsEitherQuietOrKnownToTakeNoSecret() throws Exception {
        Set<String> methods = methods();
        List<String> undecided = new ArrayList<>();
        for (String method : methods) {
            if (QuietCalls.QUIET.contains(method) == isOpen(method)) {
                undecided.add(method);
            }
        }
        assertEquals("say here or in QuietCalls whether each one takes a secret", List.of(), undecided);
        assertTrue("a name that no plugin has", methods.containsAll(QuietCalls.QUIET));
    }

    @Test
    public void theLogHasTheArgumentsOfTheOpenMethodsOnly() {
        Logger.config = new CapConfig.Builder(activity).setLoggingEnabled(true).create();
        ShadowLog.clear();
        for (String method : QuietCalls.QUIET) {
            send(method, "secret of " + method);
        }
        send("UniOverTv.list", "the log is on");
        Shadows.shadowOf(Looper.getMainLooper()).idle();
        StringBuilder log = new StringBuilder();
        for (ShadowLog.LogItem item : ShadowLog.getLogs()) {
            log.append(item.msg).append(item.throwable);
        }
        assertTrue(log.toString().contains("the log is on"));
        assertEquals("quiet", -1, log.indexOf("secret of "));
    }

    private void send(String method, String argument) {
        String[] parts = method.split("\\.");
        JSObject message = new JSObject()
            .put("type", "message")
            .put("callbackId", "7")
            .put("pluginId", parts[0])
            .put("methodName", parts[1])
            .put("options", new JSObject().put("argument", argument));
        activity.getBridge().getCallInterceptor("message").intercept(message);
    }
}
