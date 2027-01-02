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
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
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

    static boolean originBound;
    /** The listener of the bridge cannot be registered; any other one can. */
    static boolean listenerRefused;
    /** What receives the messages of the page. */
    static WebViewCompat.WebMessageListener fromPage;

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final FakeFamily family = new FakeFamily();
    private final FakeTools tools = new FakeTools();
    private final MemoryVault vault = new MemoryVault();
    private final AtomicLong now = new AtomicLong(1_000_000);
    private final UniOverTv.Parts realParts = UniOverTv.parts;
    private boolean asksPermission;
    private ActivityController<MainActivity> controller;
    private Bridge bridge;
    private UniOverTv plugin;
    private TvSessions sessions;

    @Before
    public void setUp() {
        originBound = true;
        listenerRefused = false;
        PackageInfo webView = new PackageInfo();
        webView.packageName = "com.google.android.webview";
        webView.versionName = "140.0.0.0";
        ShadowWebView.setCurrentWebViewPackage(webView);
        UniOverTv.parts = new UniOverTv.Parts() {
            @Override
            public TvSessions sessions(UniOverTv plugin) {
                plugin.tools = tools;
                LocalNetwork network = AddressRulesTest.network("192.168.40.23", 24, "192.168.40.1");
                sessions = new TvSessions(
                    new TvFamilies(List.of(family)),
                    new PairedTvs(new File(folder.getRoot(), "tvs"), vault),
                    new NetworkAccess() {
                        @Override
                        public LocalNetwork current() {
                            return network;
                        }

                        @Override
                        public NetworkAccess snapshot() {
                            return this;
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
                return sessions;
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
        listenerRefused = false;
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
    public void sendsTheTvAcceptanceWaitAndResultToThePage() throws Exception {
        TvStack stack = TvStack.of(plugin.getContext());
        var automatic = stack.beginAcceptNotice("saved-tv");
        FakeCall notices = listen("tvAccept");
        idle();
        JSObject waiting = notices.answers.poll(5, TimeUnit.SECONDS);
        assertNotNull(waiting);
        assertEquals("saved-tv", waiting.getString("id"));
        assertEquals("waiting", waiting.getString("phase"));
        var reconnect = stack.beginAcceptNotice("saved-tv");
        automatic.accept(AcceptNotice.Result.NO_ANSWER);
        automatic.accept(AcceptNotice.Result.NO_ANSWER);
        idle();
        assertNull(notices.answers.poll());
        reconnect.accept(AcceptNotice.Result.ACCEPTED);
        idle();
        JSObject end = notices.answers.poll(5, TimeUnit.SECONDS);
        assertNotNull(end);
        assertEquals("saved-tv", end.getString("id"));
        assertEquals("accepted", end.getString("phase"));
        reconnect.accept(AcceptNotice.Result.REFUSED);
        idle();
        assertNull(notices.answers.poll());
    }

    @Test
    public void saysWhatTheAppCanDo() throws Exception {
        JSObject info = call(plugin::info, "info").done().value;
        assertEquals(3, info.getInt("version"));
        assertEquals(1, info.getJSONArray("families").length());
        assertEquals("android", info.getJSONArray("families").getJSONObject(0).getString("id"));
        assertFalse(info.getBoolean("needsPermission"));
    }

    @Test
    public void tellsTheBuildOfTheApp() throws Exception {
        String app = plugin.getContext().getPackageName();
        Shadows.shadowOf(plugin.getContext().getPackageManager())
            .getInternalMutablePackageInfo(app)
            .setLongVersionCode(17_806_106);
        assertEquals(17_806_106, call(plugin::info, "info").done().value.getLong("build"));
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
    public void tellsATvOfTheSearchByItsIdFamilyAndName() throws Exception {
        FakeCall told = listen(UniOverTv.FOUND_EVENT);
        FakeCall search = call(plugin::discover, "discover").done();
        idle();
        JSObject tv = told.answers.poll(5, TimeUnit.SECONDS);
        assertEquals(search.value.getJSONArray("tvs").getJSONObject(0).toString(), tv.toString());
        assertEquals(3, tv.length());
    }

    @Test
    public void tellsAPageHowATvThatIsOffIs() throws Exception {
        FakeCall states = listen(UniOverTv.STATE_EVENT);
        TvState off = new TvState("off", null, null);
        plugin.state("tv", new TvStatus(false, false, off, null, "standby"));
        plugin.state("tv", new TvStatus(false, false, off, null, "off"));
        plugin.state("tv", new TvStatus(true, false, new TvState("on", null, null), null, null));
        idle();
        for (String mode : new String[] { "standby", "off", null }) {
            JSObject state = states.answers.poll(5, TimeUnit.SECONDS);
            assertEquals(mode == null ? "on" : "off", state.getString("power"));
            assertEquals(mode, state.getString("mode"));
        }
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
        assertEquals(TvError.INVALID, call(plugin::selectInput, "selectInput", "id", tv).outcome());
        assertEquals(TvError.INVALID, call(plugin::pairFinish, "pairFinish", "id", tv, "code", "12").outcome());
        assertEquals(TvError.UNKNOWN_TV, call(plugin::key, "key", "id", "outra", "key", "OK").outcome());
        assertEquals(TvError.UNKNOWN_TV, call(plugin::key, "key", "key", "OK").outcome());
        assertTrue(family.sent.isEmpty());
    }

    @Test
    public void givesTheInputsOfTheTvAndChangesToOneOfThem() throws Exception {
        String tv = paired();
        family.inputs = new TvInput.Listed(List.of(new TvInput("HW1", "hdmi", 1, "Jogo"), new TvInput("HW2", "av", null, null)), "HW1");
        JSObject listed = call(plugin::inputs, "inputs", "id", tv).done().value;
        assertEquals("HW1", listed.getString("current"));
        assertEquals(2, listed.getJSONArray("inputs").length());
        assertEquals(1, listed.getJSONArray("inputs").getJSONObject(0).getInt("number"));
        assertEquals("Jogo", listed.getJSONArray("inputs").getJSONObject(0).getString("name"));
        assertFalse(listed.getJSONArray("inputs").getJSONObject(1).has("name"));
        assertEquals("ok", call(plugin::selectInput, "selectInput", "id", tv, "input", "HW2").outcome());
        assertEquals(List.of("input:HW2"), family.sent);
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
    public void givesOnlyTheHashOfATvInAnAccount() throws Exception {
        String tv = paired();
        JSObject answer = call(plugin::accountHash, "accountHash", "id", tv, "account", "u-1").done().value;
        assertEquals(1, answer.length());
        assertTrue(answer.getString("hash").matches("[0-9a-f]{64}"));
        assertEquals(TvError.INVALID, call(plugin::accountHash, "accountHash", "id", tv).outcome());
        assertEquals(TvError.INVALID, call(plugin::accountHash, "accountHash", "id", tv, "account", "a b").outcome());
        assertEquals(TvError.INVALID, call(plugin::accountHash, "accountHash", "id", tv, "account", "a".repeat(65)).outcome());
        assertEquals(TvError.UNKNOWN_TV, call(plugin::accountHash, "accountHash", "id", "outra", "account", "u-1").outcome());
        originBound = false;
        assertEquals(TvError.ORIGIN, call(plugin::accountHash, "accountHash", "id", tv, "account", "u-1").outcome());
    }

    /** What reached the tasks of the TV; each one answers with an invented result. */
    private static final class FakeTools implements TvTools {

        final List<Boolean> cleanups = new CopyOnWriteArrayList<>();
        final List<String> lights = new CopyOnWriteArrayList<>();
        final List<LivreRequest> requests = new CopyOnWriteArrayList<>();
        volatile TvError error;

        @Override
        public CleanupReport cleanup(PairedTv tv, boolean closeApps) throws TvError {
            cleanups.add(closeApps);
            if (error != null) {
                throw error;
            }
            return new CleanupReport(List.of("com.example.app"), 256, 640, List.of("go-home"));
        }

        @Override
        public CleanupReport cleanupLight(PairedTv tv, int belowMb, String front) throws TvError {
            lights.add(belowMb + " " + front);
            if (error != null) {
                throw error;
            }
            return new CleanupReport(List.of(), 120, null, List.of());
        }

        @Override
        public LivreState livre(PairedTv tv, LivreRequest request) {
            requests.add(request);
            List<LivreState.App> apps = List.of(new LivreState.App("com.example.app", true, false));
            return new LivreState(true, 34, true, "0.80.0", null, false, "a.b/.C", List.of(), apps, 2, true, "tcl_restored");
        }
    }

    @Test
    public void cleansTheTvAndReportsAsTheAgent() throws Exception {
        String tv = paired();
        JSObject report = call(plugin::cleanup, "cleanup", "id", tv).done().value;
        assertEquals(1, report.getInt("closedApps"));
        assertEquals("com.example.app", report.getJSONArray("closedPackages").getString(0));
        assertEquals(256, report.getInt("memoryBeforeMb"));
        assertEquals(640, report.getInt("memoryAfterMb"));
        assertEquals(384, report.getInt("freedMb"));
        assertEquals("go-home", report.getJSONArray("failedSteps").getString(0));
        assertEquals("ok", call(plugin::cleanup, "cleanup", "id", tv, "closeApps", true).outcome());
        assertEquals("closing apps is only for who asks for it", List.of(false, true), tools.cleanups);
        tools.error = new TvError(TvError.ADB_UNREACHABLE);
        assertEquals(TvError.ADB_UNREACHABLE, call(plugin::cleanup, "cleanup", "id", tv).outcome());
        assertEquals(TvError.UNKNOWN_TV, call(plugin::cleanup, "cleanup", "id", "outra").outcome());
        assertTrue("the remote is not involved", family.sent.isEmpty());
    }

    private FakeCall light(String tv, Object belowMb, Object front) throws Exception {
        return call(plugin::cleanupLight, "cleanupLight", "id", tv, "belowMb", belowMb, "front", front);
    }

    @Test
    public void theLightCleanupReportsAndIsNotACommandOfThePerson() throws Exception {
        String tv = paired();
        int before = call(plugin::info, "info").done().value.getInt("commandsToday");
        JSObject report = light(tv, 160, "com.example.front").done().value;
        assertEquals(120, report.getInt("memoryBeforeMb"));
        assertFalse("nothing was asked back", report.has("memoryAfterMb") || report.has("freedMb"));
        assertEquals("ok", light(tv, 64, "com.example.front").outcome());
        assertEquals("ok", light(tv, 512, "com.example.front").outcome());
        assertEquals(List.of("160 com.example.front", "64 com.example.front", "512 com.example.front"), tools.lights);
        assertTrue(tools.cleanups.isEmpty() && family.sent.isEmpty());
        assertEquals(before, call(plugin::info, "info").done().value.getInt("commandsToday"));
        tools.error = new TvError(TvError.BUSY);
        assertEquals(TvError.BUSY, light(tv, 160, "com.example.front").outcome());
    }

    @Test
    public void theLightCleanupRefusesWhatIsOutsideItsLimits() throws Exception {
        String tv = paired();
        for (Object belowMb : new Object[] { null, 0, -1, 63, 513, "160" }) {
            assertEquals(String.valueOf(belowMb), TvError.INVALID, light(tv, belowMb, "com.example.front").outcome());
        }
        for (Object front : new Object[] { null, "", "front", "com.example.front; reboot", "a." + "b".repeat(300), 7 }) {
            assertEquals(String.valueOf(front), TvError.INVALID, light(tv, 160, front).outcome());
        }
        assertEquals(TvError.UNKNOWN_TV, light("outra", 160, "com.example.front").outcome());
        controller.pause().stop();
        assertEquals(TvError.HIDDEN, light(tv, 160, "com.example.front").outcome());
        assertTrue(tools.lights.isEmpty());
    }

    @Test
    public void tvLivreTakesAnActionOfTheListAndCheckedSettings() throws Exception {
        String tv = paired();
        JSObject state = call(plugin::livre, "livre", "id", tv, "action", "status").done().value;
        assertTrue(state.getBoolean("supported") && state.getBoolean("installed") && state.getBoolean("applyDeferred"));
        assertEquals("com.example.app", state.getJSONArray("apps").getJSONObject(0).getString("package"));
        assertEquals("tcl_restored", state.getString("notice"));
        assertFalse(state.has("publishedVersion"));
        JSObject config = new JSObject("{\"sleep\":{\"maxMinutes\":30}}");
        call(plugin::livre, "livre", "id", tv, "action", "apply", "config", config, "revision", 4, "photo", "AQID").done();
        LivreRequest apply = tools.requests.get(1);
        assertEquals(4, apply.revision());
        assertEquals(3, apply.photo().length);
        assertEquals(30, new JSObject(apply.config().apply(9)).getJSONObject("sleep").getInt("maxMinutes"));
        call(plugin::livre, "livre", "id", tv, "action", "restore").done();
        assertTrue(tools.requests.get(2).uninstall());
        assertFalse(tools.requests.get(2).disableFactory() || tools.requests.get(2).install());
    }

    @Test
    public void tvLivreRefusesWhatIsNotOnTheList() throws Exception {
        String tv = paired();
        JSObject config = new JSObject("{\"command\":\"reboot\"}");
        assertEquals(TvError.INVALID, call(plugin::livre, "livre", "id", tv).outcome());
        assertEquals(TvError.INVALID, call(plugin::livre, "livre", "id", tv, "action", "shell").outcome());
        assertEquals(TvError.INVALID, call(plugin::livre, "livre", "id", tv, "action", "apply").outcome());
        assertEquals(TvError.INVALID, call(plugin::livre, "livre", "id", tv, "action", "apply", "config", config).outcome());
        assertEquals(TvError.INVALID, call(plugin::livre, "livre", "id", tv, "action", "sleep", "minutes", 721).outcome());
        JSObject good = new JSObject();
        assertEquals(TvError.INVALID, call(plugin::livre, "livre", "id", tv, "action", "apply", "config", good, "photo", "*").outcome());
        assertTrue(tools.requests.isEmpty());
        controller.pause().stop();
        assertEquals(TvError.HIDDEN, call(plugin::livre, "livre", "id", tv, "action", "install").outcome());
        assertTrue(tools.requests.isEmpty());
    }

    @Test
    public void tellsWhenTheTvIsNotTheRenewedOne() throws Exception {
        String old = paired();
        now.addAndGet(new TvLimits().searchGapMs);
        String id = found();
        family.another = true;
        assertEquals(TvError.ANOTHER_TV, call(plugin::pairStart, "pairStart", "id", id, "of", old).outcome());
        assertEquals("ok", call(plugin::pairStart, "pairStart", "id", id).outcome());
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
        refusesEveryMethod(tv);
        assertTrue(family.sent.isEmpty());
        plugin.state(tv, new TvStatus(true, false, TvState.UNKNOWN, null));
        idle();
        assertNull(states.answers.poll());
    }

    /** The WebView has the feature, and Capacitor still could not tie the bridge to the site. */
    @Test
    public void refusesEveryMethodWhenTheListenerOfTheBridgeIsNotRegistered() throws Exception {
        listenerRefused = true;
        controller = Robolectric.buildActivity(MainActivity.class).create().start().resume();
        bridge = controller.get().getBridge();
        plugin = (UniOverTv) bridge.getPlugin(UniOverTv.NAME).getInstance();
        refusesEveryMethod("tv");
        assertFalse(TvPluginCalls.isOriginBound(bridge));
        assertFalse("the other plugins", otherPluginsAreBound());
    }

    private void refusesEveryMethod(String tv) throws Exception {
        List<String> refused = new ArrayList<>();
        for (Method method : UniOverTv.class.getMethods()) {
            if (method.getAnnotation(PluginMethod.class) == null || method.getName().startsWith("remove")) {
                continue;
            }
            FakeCall call = new FakeCall(method.getName(), new JSObject().put("id", tv).put("key", "OK"));
            method.invoke(plugin, call);
            assertEquals(method.getName(), TvError.ORIGIN, call.outcome());
            refused.add(method.getName());
        }
        assertTrue(refused.containsAll(List.of("givePermission", "forget", "list", "wake")));
    }

    private boolean otherPluginsAreBound() throws Exception {
        Method rule = Class.forName("br.uniover.app.FilesPlugin").getDeclaredMethod("isOriginBound", Bridge.class);
        rule.setAccessible(true);
        return (boolean) rule.invoke(null, bridge);
    }

    @Test
    public void theOriginRuleIsTheOneOfTheOtherPlugins() throws Exception {
        for (boolean bound : new boolean[] { true, false }) {
            originBound = bound;
            assertEquals(otherPluginsAreBound(), TvPluginCalls.isOriginBound(bridge));
        }
    }

    @Test
    public void aMistypedCodeKeepsThePairingOnlyWhenThePageAsksForIt() throws Exception {
        String id = found();
        assertEquals("ok", call(plugin::pairStart, "pairStart", "id", id).outcome());
        FakeCall mistyped = call(plugin::pairFinish, "pairFinish", "id", id, "code", "000000", "retry", true);
        assertEquals(TvError.CODE_MISMATCH, mistyped.outcome());
        assertEquals(TvError.WRONG_CODE, call(plugin::pairFinish, "pairFinish", "id", id, "code", "000000").outcome());
        assertEquals(TvError.PAIR_CLOSED, call(plugin::pairFinish, "pairFinish", "id", id, "code", "A3F09C").outcome());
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

    /**
     * The timers of the app count real time, and {@link #now} stands still: 1 ms left by it would be over before the TV
     * answers. Held, they leave the limit of a request to {@link #now} alone.
     */
    private CountDownLatch holdTimers() throws Exception {
        CountDownLatch holding = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        sessions.timer.execute(() -> {
            holding.countDown();
            try {
                release.await();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
        assertTrue(holding.await(5, TimeUnit.SECONDS));
        return release;
    }

    /** The person asked to turn the TV on, and grants the local network {@code afterMs} later. */
    private String turnOnGrantedAfter(long afterMs) throws Exception {
        String tv = paired();
        int openings = family.openings.get();
        family.links.forEach(FakeFamily.FakeLink::drop);
        asksPermission = true;
        FakeCall wake = call(plugin::wake, "wake", "id", tv, "power", true);
        idle();
        assertTrue(ShadowAlertDialog.getLatestAlertDialog().isShowing());
        now.addAndGet(afterMs);
        asksPermission = false;
        Method answered = UniOverTv.class.getDeclaredMethod("permissionAnswered", PluginCall.class);
        answered.setAccessible(true);
        CountDownLatch timers = holdTimers();
        try {
            answered.invoke(plugin, wake);
            String outcome = wake.outcome();
            assertEquals("ok".equals(outcome) ? 1 : 0, family.openings.get() - openings);
            if ("ok".equals(outcome)) {
                assertEquals("the TV said it", "on", wake.value.getString("turnOn"));
            }
            return outcome;
        } finally {
            timers.countDown();
        }
    }

    @Test
    public void aPermissionGivenInTimeTurnsTheTvOn() throws Exception {
        assertEquals("ok", turnOnGrantedAfter(new TvLimits().turnOnMs - 1));
    }

    @Test
    public void aPermissionGivenTooLateTurnsNothingOn() throws Exception {
        assertEquals(TvError.EXPIRED, turnOnGrantedAfter(new TvLimits().turnOnMs));
    }

    @Test
    public void theSearchGivesThePairedTvByItsIdAndNothingElseOfIt() throws Exception {
        String tv = paired();
        now.addAndGet(new TvLimits().searchGapMs);
        FakeCall search = call(plugin::discover, "discover").done();
        assertEquals(1, search.value.getJSONArray("tvs").length());
        JSObject expected = new JSObject().put("id", tv).put("family", "android").put("name", "Sala");
        assertEquals(expected.toString(), search.value.getJSONArray("tvs").getJSONObject(0).toString());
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
    static class FakeCall extends PluginCall {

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
        ) {
            if ("androidBridge".equals(name)) {
                if (listenerRefused) {
                    throw new IllegalArgumentException("not registered");
                }
                fromPage = listener;
            }
        }
    }
}
