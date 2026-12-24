package br.uniover.app.tv.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.app.AlertDialog;
import android.content.pm.PackageInfo;
import android.os.Looper;
import android.webkit.WebView;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import br.uniover.app.MainActivity;
import br.uniover.app.MainActivityPasskeysTest;
import br.uniover.app.R;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import java.io.File;
import java.lang.reflect.Method;
import java.net.DatagramSocket;
import java.net.Socket;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Consumer;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.Shadows;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.shadows.ShadowAlertDialog;
import org.robolectric.shadows.ShadowLog;
import org.robolectric.shadows.ShadowWebView;

/** The page side is played by calls made straight to the plugin; the TV is a family without network. */
@RunWith(RobolectricTestRunner.class)
@Config(
    instrumentedPackages = "androidx.webkit",
    shadows = {
        UniOverTvTest.FakeFeature.class,
        UniOverTvTest.FakeWebViewCompat.class,
        MainActivityPasskeysTest.FakeServiceWorkers.class
    }
)
public class UniOverTvTest {

    private static boolean originBound;

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final FakeFamily family = new FakeFamily();
    private final MemoryVault vault = new MemoryVault();
    private final AtomicLong now = new AtomicLong(1_000_000);
    private final UniOverTv.Parts realParts = UniOverTv.parts;
    private boolean asksPermission;
    private ActivityController<MainActivity> controller;
    private Bridge bridge;
    private UniOverTv plugin;

    @Before
    public void setUp() {
        originBound = true;
        PackageInfo webView = new PackageInfo();
        webView.packageName = "com.google.android.webview";
        webView.versionName = "140.0.0.0";
        ShadowWebView.setCurrentWebViewPackage(webView);
        UniOverTv.parts = new UniOverTv.Parts() {
            @Override
            public TvSessions sessions(UniOverTv plugin) {
                LocalNetwork network = AddressRulesTest.network("192.168.40.23", 24, "192.168.40.1");
                return new TvSessions(
                    new TvFamilies(List.of(family)),
                    new PairedTvs(new File(folder.getRoot(), "tvs"), vault),
                    new NetworkAccess() {
                        @Override
                        public LocalNetwork current() {
                            return network;
                        }

                        @Override
                        public void bind(Socket socket) {}

                        @Override
                        public void bind(DatagramSocket socket) {}
                    },
                    address -> AddressRules.allows(address, network),
                    new TvLimits(),
                    now::get,
                    plugin
                );
            }

            @Override
            public boolean asksPermission() {
                return asksPermission;
            }
        };
        controller = Robolectric.buildActivity(MainActivity.class).create().start().resume();
        bridge = controller.get().getBridge();
        assertNotNull(bridge.getPlugin(UniOverTv.NAME));
        plugin = (UniOverTv) bridge.getPlugin(UniOverTv.NAME).getInstance();
    }

    @After
    public void tearDown() {
        UniOverTv.parts = realParts;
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

    private String found() throws Exception {
        FakeCall search = call(plugin::discover, "discover");
        assertEquals("ok", search.outcome());
        return search.value.getJSONArray("tvs").getJSONObject(0).getString("id");
    }

    private String paired() throws Exception {
        String id = found();
        assertEquals("code", call(plugin::pairStart, "pairStart", "id", id).done().value.getString("method"));
        FakeCall finish = call(plugin::pairFinish, "pairFinish", "id", id, "code", "A3F09C").done();
        return finish.value.getJSONObject("tv").getString("id");
    }

    private FakeCall listen(String event) {
        return call(plugin::addListener, "addListener", "eventName", event);
    }

    private static void idle() {
        Shadows.shadowOf(Looper.getMainLooper()).idle();
    }

    @Test
    public void saysWhatTheAppCanDo() throws Exception {
        JSObject info = call(plugin::info, "info").done().value;
        assertEquals(2, info.getInt("version"));
        assertEquals(1, info.getJSONArray("families").length());
        assertEquals("android", info.getJSONArray("families").getJSONObject(0).getString("id"));
        assertFalse(info.getBoolean("needsPermission"));
    }

    @Test
    public void findsPairsAndSendsAKey() throws Exception {
        String tv = paired();
        FakeCall states = listen(UniOverTv.STATE_EVENT);
        assertEquals("ok", call(plugin::key, "key", "id", tv, "key", "OK").outcome());
        assertEquals(List.of("OK"), family.sent);
        idle();
        JSObject state = states.answers.poll(5, TimeUnit.SECONDS);
        assertEquals(tv, state.getString("id"));
        assertTrue(state.getBoolean("reachable"));
        assertEquals(1, call(plugin::info, "info").done().value.getInt("commandsToday"));
    }

    @Test
    public void aListThatCannotBeReadIsAnErrorAndTheNextTryWorks() throws Exception {
        new PairedTvs(new File(folder.getRoot(), "tvs"), vault).put(
            new PairedTv("a", "android", "Sala", "192.168.40.50", null, Map.of())
        );
        vault.failNext(1);
        assertEquals(TvError.FAILED, call(plugin::list, "list").outcome());
        assertEquals(1, call(plugin::list, "list").done().value.getJSONArray("tvs").length());
    }

    @Test
    public void refusesWhatIsOutsideTheLists() throws Exception {
        String tv = paired();
        assertEquals(TvError.INVALID, call(plugin::key, "key", "id", tv, "key", "POWER").outcome());
        assertEquals(TvError.INVALID, call(plugin::key, "key", "id", tv, "key", "SLEEP").outcome());
        assertEquals(TvError.INVALID, call(plugin::key, "key", "id", tv).outcome());
        assertEquals(TvError.INVALID, call(plugin::key, "key", "id", tv, "key", "OK", "direction", "LONG").outcome());
        assertEquals(TvError.INVALID, call(plugin::text, "text", "id", tv, "text", "a".repeat(201)).outcome());
        assertEquals(TvError.INVALID, call(plugin::launch, "launch", "id", tv, "link", "intent://a").outcome());
        assertEquals(TvError.INVALID, call(plugin::launch, "launch", "id", tv).outcome());
        assertEquals(TvError.INVALID, call(plugin::openSettings, "openSettings", "id", tv, "screen", "ADB").outcome());
        assertEquals(TvError.INVALID, call(plugin::pairFinish, "pairFinish", "id", tv, "code", "12").outcome());
        assertEquals(TvError.UNKNOWN_TV, call(plugin::key, "key", "id", "outra", "key", "OK").outcome());
        assertEquals(TvError.UNKNOWN_TV, call(plugin::key, "key", "key", "OK").outcome());
        assertTrue(family.sent.isEmpty());
    }

    @Test
    public void tellsAndAsksWhatTheTvLetsThePhoneDo() throws Exception {
        String tv = paired();
        assertFalse(call(plugin::list, "list").done().value.getJSONArray("tvs").getJSONObject(0).has("adb"));
        family.adb = "missing";
        assertEquals("missing", call(plugin::wake, "wake", "id", tv).done().value.getString("adb"));
        assertEquals("ok", call(plugin::allowAdb, "allowAdb", "id", tv).outcome());
        JSObject listed = call(plugin::list, "list").done().value;
        assertEquals(1, listed.getJSONArray("tvs").length());
        assertEquals("granted", listed.getJSONArray("tvs").getJSONObject(0).getString("adb"));
        assertEquals(1, call(plugin::info, "info").done().value.getJSONArray("families").length());
        assertEquals("ok", call(plugin::cancelAdb, "cancelAdb", "id", tv).outcome());
        assertEquals("ok", call(plugin::cancelAdb, "cancelAdb").outcome());
        assertEquals(TvError.UNKNOWN_TV, call(plugin::allowAdb, "allowAdb", "id", "outra").outcome());
        assertEquals(TvError.UNKNOWN_TV, call(plugin::allowAdb, "allowAdb").outcome());
    }

    @Test
    public void refusesAnExpiredSearchId() throws Exception {
        String id = found();
        now.addAndGet(new TvLimits().foundTtlMs + 1);
        assertEquals(TvError.NOT_FOUND, call(plugin::pairStart, "pairStart", "id", id).outcome());
        assertEquals(TvError.NOT_FOUND, call(plugin::pairStart, "pairStart").outcome());
    }

    @Test
    public void refusesEveryMethodWhenAnyFrameCouldCall() throws Exception {
        String tv = paired();
        FakeCall states = listen(UniOverTv.STATE_EVENT);
        originBound = false;
        for (Method method : UniOverTv.class.getMethods()) {
            if (method.getAnnotation(PluginMethod.class) == null || method.getName().startsWith("remove")) {
                continue;
            }
            FakeCall call = new FakeCall(method.getName(), new JSObject().put("id", tv).put("key", "OK"));
            method.invoke(plugin, call);
            String expected = method.getName().equals("requestPermissions") ? TvError.UNSUPPORTED : TvError.ORIGIN;
            assertEquals(method.getName(), expected, call.outcome());
        }
        assertTrue(family.sent.isEmpty());
        plugin.state(tv, new TvStatus(true, false, TvState.UNKNOWN, null));
        idle();
        assertNull(states.answers.poll());
    }

    @Test
    public void theOriginRuleIsTheOneOfTheOtherPlugins() throws Exception {
        Method rule = Class.forName("br.uniover.app.FilesPlugin").getDeclaredMethod("isOriginBound", Bridge.class);
        rule.setAccessible(true);
        for (boolean bound : new boolean[] { true, false }) {
            originBound = bound;
            assertEquals(rule.invoke(null, bridge), UniOverTv.isOriginBound(bridge));
        }
    }

    @Test
    public void aReloadEndsThePairing() throws Exception {
        String id = found();
        assertEquals("ok", call(plugin::pairStart, "pairStart", "id", id).outcome());
        bridge.getWebViewClient().onPageStarted(bridge.getWebView(), bridge.getServerUrl(), null);
        assertEquals(TvError.PAIR_CLOSED, call(plugin::pairFinish, "pairFinish", "id", id, "code", "A3F09C").outcome());
    }

    @Test
    public void sendsNothingWhileTheAppIsHidden() throws Exception {
        String tv = paired();
        controller.pause().stop();
        assertEquals(TvError.HIDDEN, call(plugin::key, "key", "id", tv, "key", "OK").outcome());
        controller.start().resume();
        assertEquals("ok", call(plugin::key, "key", "id", tv, "key", "OK").outcome());
    }

    @Test
    public void explainsBeforeAskingForTheLocalNetwork() throws Exception {
        asksPermission = true;
        assertEquals(TvError.PERMISSION, call(plugin::key, "key", "id", "x", "key", "OK").outcome());
        FakeCall search = call(plugin::discover, "discover");
        idle();
        AlertDialog dialog = ShadowAlertDialog.getLatestAlertDialog();
        String why = controller.get().getString(R.string.tv_permission_why);
        assertEquals(why, Shadows.shadowOf(dialog).getMessage().toString());
        assertTrue(search.answers.isEmpty());
        dialog.getButton(AlertDialog.BUTTON_NEGATIVE).performClick();
        idle();
        assertEquals(TvError.PERMISSION, search.outcome());
    }

    @Test
    public void noAnswerOrLogCarriesWhatIsPrivate() throws Exception {
        ShadowLog.clear();
        String tv = paired();
        FakeCall list = call(plugin::list, "list").done();
        call(plugin::text, "text", "id", tv, "text", "segredo digitado").outcome();
        call(plugin::pairFinish, "pairFinish", "id", tv, "code", "B1C2D3").outcome();
        StringBuilder said = new StringBuilder(list.value.toString());
        for (ShadowLog.LogItem item : ShadowLog.getLogs()) {
            said.append(item.msg).append(item.throwable);
        }
        for (String part : new String[] { "192.168.40", "02:00:5E", "A3F09C", "B1C2D3", "segredo" }) {
            assertFalse(part, said.toString().contains(part));
        }
    }

    /** Keeps the answers, which may come from another thread. */
    private static class FakeCall extends PluginCall {

        private static final JSObject NOTHING = new JSObject();

        final BlockingQueue<JSObject> answers = new LinkedBlockingQueue<>();
        final BlockingQueue<String> errors = new LinkedBlockingQueue<>();
        JSObject value;

        FakeCall(String method, JSObject data) {
            super(null, UniOverTv.NAME, "1", method, data);
        }

        String outcome() throws InterruptedException {
            for (int i = 0; i < 500; i++) {
                value = answers.poll();
                String error = errors.poll(10, TimeUnit.MILLISECONDS);
                if (error != null) {
                    return error;
                }
                if (value != null) {
                    return "ok";
                }
            }
            return "no answer";
        }

        FakeCall done() throws InterruptedException {
            assertEquals("ok", outcome());
            return this;
        }

        @Override
        public void resolve(JSObject data) {
            answers.add(data);
        }

        @Override
        public void resolve() {
            answers.add(NOTHING);
        }

        @Override
        public void reject(String message, String code) {
            assertEquals(message, code);
            errors.add(code);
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
