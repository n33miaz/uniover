package br.uniover.app.vacuum;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.app.AlertDialog;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.pm.PackageInfo;
import android.os.Looper;
import android.os.SystemClock;
import android.view.WindowManager;
import android.webkit.WebView;
import android.widget.EditText;
import br.uniover.app.MainActivity;
import br.uniover.app.MainActivityPasskeysTest;
import br.uniover.app.climate.FakeAccess;
import br.uniover.app.climate.UniOverClimateTest;
import br.uniover.app.climate.UniOverClimateTest.FakeCall;
import br.uniover.app.seal.KeySealTest;
import br.uniover.app.seal.WrongCodes;
import br.uniover.app.tv.core.HomeUnits;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.UniOverTvTest;
import br.uniover.app.vacuum.tuya.FakeTuya;
import br.uniover.app.vacuum.tuya.FakeTuyaCloud;
import br.uniover.app.vacuum.tuya.TuyaFamily;
import br.uniover.app.vacuum.tuya.TuyaFamilyTest;
import com.getcapacitor.Bridge;
import com.getcapacitor.CapConfig;
import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import java.io.File;
import java.net.InetAddress;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.LockSupport;
import org.json.JSONArray;
import org.json.JSONObject;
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
import org.robolectric.shadows.ShadowAlertDialog;
import org.robolectric.shadows.ShadowLog;
import org.robolectric.shadows.ShadowSystemClock;
import org.robolectric.shadows.ShadowWebView;

/** The key of a robot given to a PC: the window of the code, and what the page and the log get. */
@RunWith(RobolectricTestRunner.class)
@Config(
    instrumentedPackages = "androidx.webkit",
    shadows = {
        UniOverClimateTest.FakeFeature.class,
        UniOverTvTest.FakeWebViewCompat.class,
        MainActivityPasskeysTest.FakeServiceWorkers.class
    }
)
public class UniOverVacuumKeyTest {

    private static final Duration LIFE = Duration.ofMinutes(5);
    private static final PairedTv ROBOT = new PairedTv(
        "robo-da-sala",
        "tuya",
        "Robô da sala",
        "127.0.0.1",
        null,
        Map.of("key", FakeTuya.KEY, "device", FakeTuya.DEVICE, "product", FakeTuya.KNOWN, "version", "3.3")
    );

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final UniOverVacuum.Parts realParts = UniOverVacuum.parts;
    private final CapConfig realLog = Logger.config;
    private FakeTuya robot;
    private FakeTuyaCloud cloud;
    private PairedTvs robots;
    private ActivityController<MainActivity> controller;
    private UniOverVacuum plugin;

    @Before
    public void setUp() throws Exception {
        UniOverClimateTest.originBound = true;
        UniOverVacuum.wrongCodes = new WrongCodes(SystemClock::elapsedRealtime);
        PackageInfo webView = new PackageInfo();
        webView.packageName = "com.google.android.webview";
        webView.versionName = "140.0.0.0";
        ShadowWebView.setCurrentWebViewPackage(webView);
        VacuumLimits limits = new VacuumLimits();
        limits.tuyaHeard = TuyaFamilyTest.freePorts();
        robot = new FakeTuya(limits.tuyaHeard[1]);
        limits.tuyaPort = robot.port();
        cloud = new FakeTuyaCloud();
        robots = new PairedTvs(new File(folder.getRoot(), "vacuum"), new MemoryVault());
        robots.put(ROBOT);
        FakeAccess network = new FakeAccess(InetAddress.getLoopbackAddress());
        UniOverVacuum.parts = new UniOverVacuum.Parts() {
            @Override
            public VacuumUnits units(Context context) {
                TuyaFamily family = new TuyaFamily(
                    network,
                    LocalNetwork::address,
                    InetAddress::isLoopbackAddress,
                    () -> () -> {},
                    limits,
                    cloud.cloud(limits)
                );
                return new VacuumUnits(family, robots, network, limits, () -> 0);
            }

            @Override
            public boolean asksPermission() {
                return false;
            }
        };
        open();
    }

    private void open() {
        controller = Robolectric.buildActivity(MainActivity.class).create().start().resume();
        plugin = (UniOverVacuum) controller.get().getBridge().getPlugin(UniOverVacuum.NAME).getInstance();
    }

    @After
    public void tearDown() throws Exception {
        UniOverVacuum.parts = realParts;
        Logger.config = realLog;
        robot.close();
        cloud.close();
    }

    private static void idle() {
        Shadows.shadowOf(Looper.getMainLooper()).idle();
    }

    private static JSONObject vector(int index) throws Exception {
        return KeySealTest.contract("vacuum").getJSONArray("vectors").getJSONObject(index);
    }

    private static String code(int vector) throws Exception {
        return vector(vector).getString("code");
    }

    /**
     * The delivery of the first vector of the contract, whose code and private key are known, with one value changed. It has a
     * field that the method does not have: the page cannot type the code.
     */
    private static FakeCall delivery(String id, String field, Object value) throws Exception {
        JSONArray values = vector(0).getJSONArray("values");
        JSObject data = new JSObject()
            .put("id", id)
            .put("agentId", values.getString(1))
            .put("robotId", values.getString(2))
            .put("transferId", values.getString(3))
            .put("publicKey", values.getString(4))
            .put("code", code(0));
        data.put(field, value);
        return new FakeCall("giveKey", data);
    }

    private FakeCall give(String id, String field, Object value) throws Exception {
        FakeCall call = delivery(id, field, value);
        // The calls of the page run after what is already in the queue of the plugins.
        CountDownLatch empty = new CountDownLatch(1);
        plugin.getBridge().execute(empty::countDown);
        assertTrue(empty.await(10, TimeUnit.SECONDS));
        plugin.giveKey(call);
        return call;
    }

    private FakeCall give(String id) throws Exception {
        return give(id, "code", code(0));
    }

    /** The window that opens after {@code before}: the robot is looked for in another thread. */
    private static AlertDialog window(AlertDialog before) {
        long until = System.nanoTime() + 10_000_000_000L;
        while (System.nanoTime() - until < 0) {
            idle();
            AlertDialog now = ShadowAlertDialog.getLatestAlertDialog();
            if (now != null && now != before) {
                return now;
            }
            LockSupport.parkNanos(1_000_000);
        }
        throw new AssertionError("no window");
    }

    /** The refusal that comes from the main thread, which only runs here when it is told to. */
    private static String withoutAWindow(FakeCall call) throws Exception {
        FutureTask<String> outcome = new FutureTask<>(call::outcome);
        new Thread(outcome).start();
        while (!outcome.isDone()) {
            idle();
            LockSupport.parkNanos(1_000_000);
        }
        return outcome.get();
    }

    private static EditText field(AlertDialog window) {
        return window.findViewById(android.R.id.edit);
    }

    private static String message(AlertDialog window) {
        return Shadows.shadowOf(window).getMessage().toString();
    }

    private static void pass(Duration time) {
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(time);
    }

    private static void type(AlertDialog window, String code) {
        field(window).setText(code);
        window.getButton(AlertDialog.BUTTON_POSITIVE).performClick();
        idle();
    }

    private static PairedTv named(String name, Map<String, String> data) {
        return new PairedTv(ROBOT.id(), ROBOT.family(), name, ROBOT.address(), null, data);
    }

    @Test
    public void sealsTheKeyAfterTheCodeOfThePcAndAnswersNothingElse() throws Exception {
        FakeCall give = give(ROBOT.id());
        AlertDialog window = window(null);
        assertEquals("Usar este robô pelo PC", Shadows.shadowOf(window).getTitle().toString());
        assertTrue(message(window).endsWith("Digite o código que aparece na tela do PC."));
        assertEquals("the page does not fill it", "", field(window).getText().toString());
        type(window, code(0).toLowerCase().replace("-", " "));
        assertFalse(window.isShowing());
        JSObject answer = give.done();
        assertEquals("nothing else leaves the app", 1, answer.length());
        JSONObject content = new JSONObject(KeySealTest.open(vector(0), answer.getString("sealed")));
        assertEquals(5, content.length());
        for (Map.Entry<String, String> stored : ROBOT.data().entrySet()) {
            assertEquals(stored.getValue(), content.getString(stored.getKey()));
        }
        assertEquals("127.0.0.1", content.getString("address"));
        assertTrue("the robot is not asked", robot.connections.isEmpty());
    }

    @Test
    public void aWrongCodeLeavesTheFieldAndTheFifthClosesTheWindow() throws Exception {
        FakeCall give = give(ROBOT.id());
        AlertDialog window = window(null);
        for (int i = 0; i < 4; i++) {
            field(window).setError(null);
            type(window, code(1));
            assertTrue(window.isShowing());
            assertEquals("Código incorreto. Confira na tela do PC.", field(window).getError().toString());
        }
        type(window, code(1));
        assertFalse(window.isShowing());
        assertEquals(TvError.CODE_REFUSED, give.outcome());
    }

    @Test
    public void theFifthCodeStillServes() throws Exception {
        FakeCall give = give(ROBOT.id());
        AlertDialog window = window(null);
        for (int i = 0; i < 4; i++) {
            type(window, "");
        }
        type(window, code(0));
        assertEquals("ok", give.outcome());
    }

    @Test
    public void theTriesAreOfTheDeliveryAndNotOfTheWindow() throws Exception {
        AlertDialog window = null;
        for (int i = 0; i < 4; i++) {
            FakeCall give = give(ROBOT.id());
            window = window(window);
            type(window, code(1));
            assertTrue(window.isShowing());
            window.getButton(AlertDialog.BUTTON_NEGATIVE).performClick();
            idle();
            assertEquals(TvError.CANCELLED, give.outcome());
        }
        // Another activity of the same run of the app goes on with the same count.
        controller.pause().stop().destroy();
        open();
        FakeCall fifth = give(ROBOT.id());
        window = window(window);
        type(window, code(1));
        assertFalse(window.isShowing());
        assertEquals(TvError.CODE_REFUSED, fifth.outcome());
        assertEquals("it stays refused", TvError.CODE_REFUSED, withoutAWindow(give(ROBOT.id())));
        assertEquals("no other window", window, ShadowAlertDialog.getLatestAlertDialog());
        FakeCall another = give(ROBOT.id(), "transferId", "00000000-0000-4000-8000-000000000001");
        window = window(window);
        type(window, code(1));
        assertTrue("another delivery has its own tries", window.isShowing());
        window.getButton(AlertDialog.BUTTON_NEGATIVE).performClick();
        idle();
        assertEquals(TvError.CANCELLED, another.outcome());
    }

    // --- the page, the screen and the time --------------------------------------------------------------

    @Test
    public void leavingTheWindowThePageOrTheAppCancels() throws Exception {
        Bridge bridge = controller.get().getBridge();
        List<Runnable> ways = List.of(
            () -> window(null).getButton(AlertDialog.BUTTON_NEGATIVE).performClick(),
            () -> ShadowAlertDialog.getLatestAlertDialog().onBackPressed(),
            () -> bridge.getWebViewClient().onPageStarted(bridge.getWebView(), bridge.getServerUrl(), null),
            () -> controller.pause().stop()
        );
        AlertDialog window = null;
        for (Runnable way : ways) {
            FakeCall give = give(ROBOT.id());
            window = window(window);
            way.run();
            idle();
            assertFalse(window.isShowing());
            assertEquals(TvError.CANCELLED, give.outcome());
        }
        assertEquals(TvError.HIDDEN, give(ROBOT.id()).outcome());
        idle();
        assertEquals("none opens out of sight", window, ShadowAlertDialog.getLatestAlertDialog());
    }

    @Test
    public void theEndOfTheActivityCancels() throws Exception {
        FakeCall give = give(ROBOT.id());
        AlertDialog window = window(null);
        controller.destroy();
        idle();
        assertFalse(window.isShowing());
        assertEquals(TvError.CANCELLED, give.outcome());
    }

    @Test
    public void anotherScreenOfTheSiteClosesTheWindow() throws Exception {
        Bridge bridge = controller.get().getBridge();
        WebView page = bridge.getWebView();
        String site = bridge.getServerUrl();
        bridge.getWebViewClient().doUpdateVisitedHistory(page, site + "/robo/", false);
        FakeCall give = give(ROBOT.id());
        AlertDialog window = window(null);
        bridge.getWebViewClient().doUpdateVisitedHistory(page, site + "/robo/?aba=pc#codigo", false);
        idle();
        assertTrue("the same screen", window.isShowing());
        bridge.getWebViewClient().doUpdateVisitedHistory(page, site + "/entrar/", false);
        idle();
        assertFalse(window.isShowing());
        assertEquals(TvError.CANCELLED, give.outcome());
    }

    @Test
    public void aCallThatWaitedInTheQueueWhileThePageReloadedOpensNothing() throws Exception {
        Bridge bridge = controller.get().getBridge();
        CountDownLatch paused = new CountDownLatch(1);
        bridge.execute(() -> {
            try {
                paused.await();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
        FakeCall waiting = delivery(ROBOT.id(), "code", code(0));
        bridge.callPluginMethod(UniOverVacuum.NAME, "giveKey", waiting);
        bridge.getWebViewClient().onPageStarted(bridge.getWebView(), bridge.getServerUrl(), null);
        paused.countDown();
        assertEquals(TvError.CANCELLED, withoutAWindow(waiting));
        assertNull(ShadowAlertDialog.getLatestAlertDialog());
        FakeCall next = give(ROBOT.id());
        type(window(null), code(0));
        assertEquals("the new page is heard", "ok", next.outcome());
    }

    @Test
    public void aSecondCallCancelsTheOpenWindow() throws Exception {
        FakeCall first = give(ROBOT.id());
        AlertDialog before = window(null);
        FakeCall second = give(ROBOT.id());
        AlertDialog window = window(before);
        assertFalse(before.isShowing());
        assertEquals(TvError.CANCELLED, first.outcome());
        type(window, code(0));
        assertEquals("ok", second.outcome());
    }

    @Test
    public void theWindowLastsAsLongAsADelivery() throws Exception {
        FakeCall give = give(ROBOT.id());
        AlertDialog window = window(null);
        pass(LIFE.minusSeconds(1));
        assertTrue(window.isShowing());
        pass(Duration.ofSeconds(1));
        assertFalse(window.isShowing());
        assertEquals(TvError.CANCELLED, give.outcome());
    }

    @Test
    public void theTimeThatThePhoneSleepsCounts() throws Exception {
        FakeCall give = give(ROBOT.id());
        AlertDialog window = window(null);
        ShadowSystemClock.simulateDeepSleep(LIFE);
        type(window, code(0));
        assertEquals(TvError.CANCELLED, give.outcome());
    }

    // --- which robot ----------------------------------------------------------------------------------

    @Test
    public void refusesBeforeTheWindowWhatCannotBeSealed() throws Exception {
        robots.put(new PairedTv("lampada", "tuya", "Lâmpada", "127.0.0.1", null, ROBOT.with("product", "another").data()));
        assertEquals(VacuumCodes.NOT_KNOWN, give("lampada").outcome());
        for (String part : List.of("key", "device")) {
            robots.put(new PairedTv("sem-" + part, "tuya", "Robô", "127.0.0.1", null, ROBOT.without(part).data()));
            assertEquals(part, TvError.NOT_PAIRED, give("sem-" + part).outcome());
        }
        robots.put(new PairedTv("sem-address", "tuya", "Robô", null, null, ROBOT.data()));
        assertEquals(TvError.NOT_PAIRED, give("sem-address").outcome());
        assertEquals(HomeUnits.UNKNOWN_UNIT, give("outro").outcome());
        assertEquals(HomeUnits.UNKNOWN_UNIT, give(null).outcome());
        String key = vector(0).getString("agentPublicKey");
        String moved = key.charAt(40) == 'A' ? "B" : "A";
        for (Object bad : new Object[] { null, 7, "BPKJ", key.substring(0, 40) + moved + key.substring(41) }) {
            assertEquals(TvError.INVALID, give(ROBOT.id(), "publicKey", bad).outcome());
        }
        for (String field : List.of("agentId", "robotId", "transferId")) {
            assertEquals(field, TvError.INVALID, give(ROBOT.id(), field, "a b").outcome());
            assertEquals(field, TvError.INVALID, give(ROBOT.id(), field, null).outcome());
        }
        idle();
        assertNull(ShadowAlertDialog.getLatestAlertDialog());
    }

    @Test
    public void theWindowNamesTheStoredRobot() throws Exception {
        give(ROBOT.id(), "name", "Robô da página");
        AlertDialog window = window(null);
        assertTrue(message(window), message(window).contains("Robô da sala"));
        assertFalse(message(window), message(window).contains("Robô da página"));
        robots.put(named(null, ROBOT.data()));
        give(ROBOT.id());
        assertTrue(message(window(window)).contains("Robô sem nome"));
    }

    @Test
    public void aRobotForgottenWithTheWindowOpenIsNotGiven() throws Exception {
        FakeCall give = give(ROBOT.id());
        AlertDialog window = window(null);
        FakeCall forget = new FakeCall("forget", new JSObject().put("id", ROBOT.id()));
        plugin.forget(forget);
        assertEquals("ok", forget.outcome());
        type(window, code(0));
        assertEquals(HomeUnits.UNKNOWN_UNIT, give.outcome());
    }

    @Test
    public void onlyTheRobotThatWasShownIsSealed() throws Exception {
        AlertDialog window = null;
        for (PairedTv now : List.of(
            named(ROBOT.name(), ROBOT.with("device", "another0device0c3d4").data()),
            named("Robô do quarto", ROBOT.data())
        )) {
            robots.put(ROBOT);
            FakeCall give = give(ROBOT.id());
            window = window(window);
            robots.put(now);
            type(window, code(0));
            assertEquals(TvError.NOT_PAIRED, give.outcome());
        }
    }

    @Test
    public void aNewAddressOrKeyOfTheSameRobotIsTheOneSealed() throws Exception {
        FakeCall give = give(ROBOT.id());
        AlertDialog window = window(null);
        robots.change(ROBOT.id(), kept -> kept.withAddress("127.0.0.2").with("key", "Another+Key#0001"));
        type(window, code(0));
        JSONObject content = new JSONObject(KeySealTest.open(vector(0), give.done().getString("sealed")));
        assertEquals("127.0.0.2", content.getString("address"));
        assertEquals("Another+Key#0001", content.getString("key"));
    }

    // --- what leaves the window -------------------------------------------------------------------------

    @Test
    public void theWindowIsNotCapturedAndWhatIsTypedIsNotCopied() throws Exception {
        give(ROBOT.id());
        AlertDialog window = window(null);
        int flags = window.getWindow().getAttributes().flags;
        assertEquals(WindowManager.LayoutParams.FLAG_SECURE, flags & WindowManager.LayoutParams.FLAG_SECURE);
        ClipboardManager clipboard = controller.get().getSystemService(ClipboardManager.class);
        EditText field = field(window);
        for (int action : new int[] { android.R.id.copy, android.R.id.cut }) {
            field.setText("AB12");
            field.selectAll();
            field.onTextContextMenuItem(action);
            assertFalse(clipboard.hasPrimaryClip());
            assertEquals("AB12", field.getText().toString());
        }
        assertFalse("nor dragged to another app", field.isLongClickable());
    }

    /** As the page does it: the message, the queue of the plugins and the answer, with the log of Capacitor on. */
    @Test
    public void theLogOfTheBridgeHasNothingOfADelivery() throws Exception {
        Logger.config = new CapConfig.Builder(controller.get()).setLoggingEnabled(true).create();
        // The answer waits for a page that is on the screen.
        controller.visible();
        ShadowLog.clear();
        send("list", new JSObject().put("note", "an argument in the log"));
        JSObject values = delivery(ROBOT.id(), "code", code(0)).getData();
        send("giveKey", values);
        AlertDialog window = window(null);
        type(window, code(1));
        type(window, code(0));
        WebView page = controller.get().getBridge().getWebView();
        String answer = "";
        for (int i = 0; i < 1_000 && !answer.contains("sealed"); i++) {
            idle();
            answer = String.valueOf(Shadows.shadowOf(page).getLastEvaluatedJavascript());
            LockSupport.parkNanos(5_000_000);
        }
        assertTrue("the page got it", answer.contains("sealed"));
        StringBuilder log = new StringBuilder();
        for (ShadowLog.LogItem item : ShadowLog.getLogs()) {
            log.append(item.msg).append(item.throwable);
        }
        assertTrue("the log is on", log.toString().contains("an argument in the log"));
        assertFalse(log.toString().contains("sealed"));
        for (String field : List.of("agentId", "robotId", "transferId", "publicKey", "code")) {
            String value = values.getString(field);
            assertFalse(field, log.toString().contains(value));
            // JSON writes the slash of a key in another way.
            assertFalse(field, log.toString().contains(JSONObject.quote(value)));
        }
        for (String part : List.of(FakeTuya.KEY, FakeTuya.DEVICE, FakeTuya.KNOWN, "127.0.0.1", ROBOT.name(), code(1))) {
            assertFalse(part, log.toString().contains(part));
        }
    }

    private void send(String method, JSObject options) {
        JSObject message = new JSObject()
            .put("type", "message")
            .put("callbackId", "7")
            .put("pluginId", UniOverVacuum.NAME)
            .put("methodName", method)
            .put("options", options);
        controller.get().getBridge().getCallInterceptor("message").intercept(message);
    }
}
