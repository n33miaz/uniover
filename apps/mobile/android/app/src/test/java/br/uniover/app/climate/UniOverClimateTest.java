package br.uniover.app.climate;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.content.pm.PackageInfo;
import androidx.webkit.WebViewFeature;
import br.uniover.app.MainActivity;
import br.uniover.app.MainActivityPasskeysTest;
import br.uniover.app.climate.gree.FakeGree;
import br.uniover.app.climate.gree.GreeFamily;
import br.uniover.app.climate.gree.GreeSetup;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.UniOverTvTest;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import java.io.File;
import java.lang.reflect.Method;
import java.net.InetAddress;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.shadows.ShadowLog;
import org.robolectric.shadows.ShadowWebView;

/** The page side is played by calls made straight to the plugin; the unit is a fake one on the loopback interface. */
@RunWith(RobolectricTestRunner.class)
@Config(
    instrumentedPackages = "androidx.webkit",
    shadows = {
        UniOverClimateTest.FakeFeature.class,
        UniOverTvTest.FakeWebViewCompat.class,
        MainActivityPasskeysTest.FakeServiceWorkers.class
    }
)
public class UniOverClimateTest {

    private static final String WIFI = "Rede de Teste";
    private static final String PASSWORD = "senha de teste 123";

    public static boolean originBound;

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final UniOverClimate.Parts realParts = UniOverClimate.parts;
    private final FakeAccess network = new FakeAccess(InetAddress.getLoopbackAddress());
    private boolean asksPermission;
    private FakeGree gree;
    private ActivityController<MainActivity> controller;
    private Bridge bridge;
    private UniOverClimate plugin;

    @Before
    public void setUp() throws Exception {
        originBound = true;
        PackageInfo webView = new PackageInfo();
        webView.packageName = "com.google.android.webview";
        webView.versionName = "140.0.0.0";
        ShadowWebView.setCurrentWebViewPackage(webView);
        gree = new FakeGree();
        ClimateLimits limits = new ClimateLimits();
        limits.greePort = gree.port();
        limits.searchMs = 300;
        limits.searchGapMs = 0;
        limits.answerMs = 300;
        UniOverClimate.parts = new UniOverClimate.Parts() {
            @Override
            public ClimateUnits units(Context context) {
                return new ClimateUnits(
                    new GreeFamily(network, LocalNetwork::address, InetAddress::isLoopbackAddress, limits),
                    new GreeSetup(network, InetAddress::isLoopbackAddress, limits),
                    new PairedTvs(new File(folder.getRoot(), "climate"), new MemoryVault()),
                    network,
                    limits,
                    () -> 0
                );
            }

            @Override
            public boolean asksPermission() {
                return asksPermission;
            }
        };
        controller = Robolectric.buildActivity(MainActivity.class).create().start().resume();
        bridge = controller.get().getBridge();
        assertNotNull(bridge.getPlugin(UniOverClimate.NAME));
        plugin = (UniOverClimate) bridge.getPlugin(UniOverClimate.NAME).getInstance();
    }

    @After
    public void tearDown() {
        UniOverClimate.parts = realParts;
        gree.close();
    }

    private FakeCall call(Consumer<PluginCall> method, String name, Object... pairs) {
        JSObject data = new JSObject();
        for (int i = 0; i < pairs.length; i += 2) {
            data.put((String) pairs[i], pairs[i + 1]);
        }
        FakeCall call = new FakeCall(name, data);
        method.accept(call);
        return call;
    }

    private String connected() throws Exception {
        JSObject found = call(plugin::discover, "discover").done();
        String id = found.getJSONArray("units").getJSONObject(0).getString("id");
        return call(plugin::connect, "connect", "id", id).done().getJSONObject("unit").getString("id");
    }

    private FakeCall apply(String id, Object power, Object mode, Object target, Object fan) {
        return call(plugin::apply, "apply", "id", id, "power", power, "mode", mode, "target", target, "fan", fan);
    }

    @Test
    public void saysWhatTheAppCanDo() throws Exception {
        JSObject info = call(plugin::info, "info").done();
        assertEquals(1, info.getInt("version"));
        assertEquals("gree", info.getJSONArray("families").getString(0));
        assertFalse(info.getBoolean("needsPermission"));
        assertTrue(info.getBoolean("joins"));
    }

    @Test
    public void findsConnectsReadsAndApplies() throws Exception {
        String id = connected();
        JSONObject unit = call(plugin::list, "list").done().getJSONArray("units").getJSONObject(0);
        assertEquals(new JSONObject().put("id", id).put("family", "gree").put("name", "Sala de Teste").toString(), unit.toString());
        gree.columns.put("TemSen", 0);
        JSObject read = call(plugin::state, "state", "id", id).done();
        assertTrue(read.getJSONObject("state").getBoolean("power"));
        assertTrue("missing, and said so", read.getJSONObject("state").isNull("current"));
        assertTrue(read.getJSONObject("state").has("current"));
        JSONObject can = read.getJSONObject("can");
        assertEquals(5, can.getJSONArray("modes").length());
        assertEquals(4, can.getJSONArray("fan").length());
        assertEquals(16, can.getInt("min"));
        assertEquals(30, can.getInt("max"));
        assertEquals(1, can.getInt("step"));
        assertFalse(can.getBoolean("offTimer"));
        JSONObject applied = apply(id, false, "fan", 26, "medium").done().getJSONObject("state");
        assertFalse(applied.getBoolean("power"));
        assertEquals("fan", applied.getString("mode"));
        assertEquals(26, applied.getInt("target"));
        assertEquals("medium", applied.getString("fan"));
    }

    @Test
    public void refusesWhatIsOutsideTheLists() throws Exception {
        String id = connected();
        assertEquals(TvError.INVALID, apply(id, "on", "cool", 22, "low").outcome());
        assertEquals(TvError.INVALID, apply(id, null, "cool", 22, "low").outcome());
        assertEquals(TvError.INVALID, apply(id, true, "turbo", 22, "low").outcome());
        assertEquals(TvError.INVALID, apply(id, true, "cool", "22", "low").outcome());
        assertEquals(TvError.INVALID, apply(id, true, "cool", 40, "low").outcome());
        assertEquals(TvError.INVALID, apply(id, true, "cool", 22, "hurricane").outcome());
        assertEquals(TvError.INVALID, call(plugin::accountHash, "accountHash", "id", id, "account", "a b").outcome());
        assertEquals(ClimateCodes.UNKNOWN_UNIT, apply("outro", true, "cool", 22, "low").outcome());
        assertEquals(TvError.NOT_FOUND, call(plugin::connect, "connect", "id", "outro").outcome());
        assertTrue(gree.commands.isEmpty());
        JSObject hash = call(plugin::accountHash, "accountHash", "id", id, "account", "u-1").done();
        assertEquals(1, hash.length());
        assertEquals("ok", call(plugin::forget, "forget", "id", id).outcome());
    }

    @Test
    public void refusesASettingOfAnotherTypeBeforeAskingTheUnit() throws Exception {
        String id = connected();
        for (String column : new String[] { "Mod", "SetTem", "WdSpd" }) {
            gree.columns.remove(column);
        }
        gree.asked.clear();
        assertEquals(TvError.INVALID, apply(id, true, 1, null, null).outcome());
        assertEquals(TvError.INVALID, apply(id, true, null, "22", null).outcome());
        assertEquals(TvError.INVALID, apply(id, true, null, 22.5, null).outcome());
        assertEquals(TvError.INVALID, apply(id, true, null, null, 123).outcome());
        assertTrue(gree.asked.isEmpty());
        assertEquals("null is a setting the unit does not have", "ok", apply(id, true, null, JSONObject.NULL, null).outcome());
    }

    @Test
    public void refusesAWifiThatCannotBeOne() throws Exception {
        for (String name : new String[] { null, "", "r".repeat(33), "é".repeat(17), "a\nb" }) {
            assertEquals(TvError.INVALID, call(plugin::sendWifi, "sendWifi", "name", name, "password", PASSWORD).outcome());
        }
        for (String password : new String[] { null, "1234567", "s".repeat(64), "senha\n1234", "contraseñas" }) {
            assertEquals(TvError.INVALID, call(plugin::sendWifi, "sendWifi", "name", WIFI, "password", password).outcome());
        }
        assertEquals(0, network.joins);
        assertEquals("an open network", "ok", call(plugin::sendWifi, "sendWifi", "name", WIFI, "password", "").outcome());
    }

    @Test
    public void refusesEveryMethodWhenAnyFrameCouldCall() throws Exception {
        String id = connected();
        gree.asked.clear();
        originBound = false;
        for (Method method : UniOverClimate.class.getMethods()) {
            if (method.getAnnotation(PluginMethod.class) == null || method.getName().startsWith("remove")) {
                continue;
            }
            FakeCall call = new FakeCall(
                method.getName(),
                new JSObject().put("id", id).put("name", WIFI).put("password", PASSWORD).put("account", "u-1")
            );
            method.invoke(plugin, call);
            String expected = method.getName().equals("requestPermissions") ? TvError.UNSUPPORTED : TvError.ORIGIN;
            assertEquals(method.getName(), expected, call.outcome());
        }
        assertTrue(gree.asked.isEmpty());
        assertEquals(0, network.joins);
    }

    @Test
    public void withoutThePermissionNothingIsSent() throws Exception {
        String id = connected();
        gree.asked.clear();
        asksPermission = true;
        assertTrue(call(plugin::info, "info").done().getBoolean("needsPermission"));
        assertEquals(TvError.PERMISSION, call(plugin::connect, "connect", "id", id).outcome());
        assertEquals(TvError.PERMISSION, call(plugin::state, "state", "id", id).outcome());
        assertEquals(TvError.PERMISSION, apply(id, true, "cool", 22, "low").outcome());
        assertEquals(TvError.PERMISSION, call(plugin::sendWifi, "sendWifi", "name", WIFI, "password", PASSWORD).outcome());
        assertTrue(gree.asked.isEmpty());
    }

    @Test
    public void sendsNothingWhileTheAppIsHidden() throws Exception {
        String id = connected();
        controller.pause().stop();
        assertEquals(TvError.HIDDEN, call(plugin::state, "state", "id", id).outcome());
        controller.start().resume();
        assertEquals("ok", call(plugin::state, "state", "id", id).outcome());
    }

    @Test
    public void aReloadGivesUpTheNetworkOfTheUnit() {
        int before = network.releases;
        bridge.getWebViewClient().onPageStarted(bridge.getWebView(), bridge.getServerUrl(), null);
        assertTrue(network.releases > before);
    }

    @Test
    public void noAnswerFileOrLogCarriesWhatIsPrivate() throws Exception {
        ShadowLog.clear();
        String id = connected();
        StringBuilder said = new StringBuilder(call(plugin::list, "list").done().toString());
        said.append(call(plugin::state, "state", "id", id).done());
        said.append(call(plugin::sendWifi, "sendWifi", "name", WIFI, "password", PASSWORD).done());
        gree.silent.add("wlan");
        assertEquals(TvError.UNCERTAIN, call(plugin::sendWifi, "sendWifi", "name", WIFI, "password", PASSWORD).outcome());
        assertEquals("the unit did get it", PASSWORD, gree.plain.get(1).getString("psw"));
        for (ShadowLog.LogItem item : ShadowLog.getLogs()) {
            said.append(item.msg).append(item.throwable);
        }
        for (String part : new String[] { PASSWORD, WIFI, FakeGree.KEY, FakeGree.MAC, "127.0.0.1" }) {
            assertFalse(part, said.toString().contains(part));
        }
        assertEquals("only the units are kept", 1, folder.getRoot().list().length);
    }

    /** Keeps the answers, which come from another thread. */
    public static class FakeCall extends PluginCall {

        private final BlockingQueue<Object> answers = new LinkedBlockingQueue<>();

        public FakeCall(String method, JSObject data) {
            super(null, UniOverClimate.NAME, "1", method, data);
        }

        private Object answer() throws InterruptedException {
            Object answer = answers.poll(10, TimeUnit.SECONDS);
            return answer == null ? "no answer" : answer;
        }

        public String outcome() throws InterruptedException {
            Object answer = answer();
            return answer instanceof String code ? code : "ok";
        }

        public JSObject done() throws InterruptedException {
            Object answer = answer();
            assertTrue(String.valueOf(answer), answer instanceof JSObject);
            return (JSObject) answer;
        }

        @Override
        public void resolve(JSObject data) {
            answers.add(data);
        }

        @Override
        public void resolve() {
            answers.add(new JSObject());
        }

        @Override
        public void reject(String message, String code) {
            assertEquals(message, code);
            answers.add(code);
        }
    }

    @Implements(WebViewFeature.class)
    public static class FakeFeature {

        @Implementation
        protected static boolean isFeatureSupported(String feature) {
            return WebViewFeature.WEB_MESSAGE_LISTENER.equals(feature) && originBound;
        }
    }
}
