package br.uniover.app.tv.core;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.app.AlertDialog;
import android.content.ClipboardManager;
import android.content.DialogInterface;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Looper;
import android.os.SystemClock;
import android.view.WindowManager;
import android.webkit.WebView;
import android.widget.EditText;
import androidx.webkit.WebMessageCompat;
import br.uniover.app.BuildConfig;
import br.uniover.app.MainActivity;
import br.uniover.app.MainActivityPasskeysTest;
import br.uniover.app.seal.KeySealTest;
import br.uniover.app.seal.WrongCodes;
import br.uniover.app.tv.core.UniOverTvTest.FakeCall;
import br.uniover.app.tv.samsung.SamsungBench;
import com.getcapacitor.Bridge;
import com.getcapacitor.CapConfig;
import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import java.io.File;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.nio.file.Files;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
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
import org.robolectric.annotation.ConscryptMode;
import org.robolectric.shadows.ShadowAlertDialog;
import org.robolectric.shadows.ShadowLog;
import org.robolectric.shadows.ShadowSystemClock;
import org.robolectric.shadows.ShadowWebView;

/** The permission of a TV given to a PC: the window of the code, and what the page and the log get. */
@RunWith(RobolectricTestRunner.class)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(
    instrumentedPackages = "androidx.webkit",
    shadows = {
        UniOverTvTest.FakeFeature.class,
        UniOverTvTest.FakeWebViewCompat.class,
        MainActivityPasskeysTest.FakeServiceWorkers.class
    }
)
public class UniOverTvPermissionTest {

    private static final InetAddress HERE = InetAddress.getLoopbackAddress();
    private static final String OTHER = "tv-do-quarto";
    private static final Duration LIFE = Duration.ofMinutes(5);

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final UniOverTv.Parts realParts = UniOverTv.parts;
    private final CapConfig realLog = Logger.config;
    private SamsungBench bench;
    private ActivityController<MainActivity> controller;
    private UniOverTv plugin;
    /** What the build says. Only the tests of the way without the code change it. */
    private boolean withoutCode = BuildConfig.TV_PERMISSION_WITHOUT_CODE;

    @Before
    public void setUp() throws Exception {
        UniOverTvTest.originBound = true;
        UniOverTv.wrongCodes = new WrongCodes(SystemClock::elapsedRealtime);
        PackageInfo webView = new PackageInfo();
        webView.packageName = "com.google.android.webview";
        webView.versionName = "140.0.0.0";
        ShadowWebView.setCurrentWebViewPackage(webView);
        bench = new SamsungBench(folder.getRoot());
        LocalNetwork network = new LocalNetwork(HERE, 24, List.of());
        NetworkAccess access = new NetworkAccess() {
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
        };
        UniOverTv.parts = new UniOverTv.Parts() {
            @Override
            public TvSessions sessions(UniOverTv plugin) {
                TvFamilies families = new TvFamilies(List.of(new FakeFamily(), bench.family()));
                return new TvSessions(families, bench.tvs(), access, any -> true, new TvLimits(), System::currentTimeMillis, plugin);
            }

            @Override
            public boolean asksPermission() {
                return false;
            }

            @Override
            public boolean permissionWithoutCode() {
                return withoutCode;
            }
        };
        open();
    }

    private void open() {
        controller = Robolectric.buildActivity(MainActivity.class).create().start().resume();
        plugin = (UniOverTv) controller.get().getBridge().getPlugin(UniOverTv.NAME).getInstance();
    }

    @After
    public void tearDown() throws Exception {
        UniOverTv.parts = realParts;
        Logger.config = realLog;
        bench.close();
    }

    private static void idle() {
        Shadows.shadowOf(Looper.getMainLooper()).idle();
    }

    private static String code(int vector) throws Exception {
        return KeySealTest.vector(vector).getString("code");
    }

    /** The delivery of the first vector of the contract, whose code and private key are known, with one value changed. */
    private FakeCall give(String id, String field, Object value) throws Exception {
        FakeCall call = delivery(id, field, value);
        queueIsEmpty();
        plugin.givePermission(call);
        return call;
    }

    /** The calls of the page run after what is already in the queue of the plugins. */
    private void queueIsEmpty() throws Exception {
        CountDownLatch empty = new CountDownLatch(1);
        plugin.getBridge().execute(empty::countDown);
        assertTrue(empty.await(10, TimeUnit.SECONDS));
    }

    private static FakeCall delivery(String id, String field, Object value) throws Exception {
        JSONArray values = KeySealTest.vector(0).getJSONArray("values");
        JSObject data = new JSObject()
            .put("id", id)
            .put("agentId", values.getString(1))
            .put("tvId", values.getString(2))
            .put("transferId", values.getString(3))
            .put("publicKey", values.getString(4));
        data.put(field, value);
        return new FakeCall("givePermission", data);
    }

    /** With a field that the method does not have: the page cannot type the code. */
    private FakeCall give(String id) throws Exception {
        return give(id, "code", code(0));
    }

    /** The window that opens after {@code before}: the TV is looked for in another thread. */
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
        for (int i = 0; i < 5_000 && call.errors.isEmpty() && call.answers.isEmpty(); i++) {
            idle();
            LockSupport.parkNanos(1_000_000);
        }
        return call.outcome();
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

    /** A second TV, with another name and everything of its permission different. */
    private PairedTv other() throws Exception {
        PairedTv tv = bench.tvs().get(SamsungBench.ID);
        Map<String, String> data = new HashMap<>(tv.data());
        data.put("token", "87654321");
        data.put("device", "11111111-2222-3333-4444-555555555555");
        data.put("certificate", "ab".repeat(32));
        return new PairedTv(OTHER, tv.family(), "TV do quarto", tv.address(), tv.mac(), data);
    }

    private static void type(AlertDialog window, String code) {
        field(window).setText(code);
        window.getButton(AlertDialog.BUTTON_POSITIVE).performClick();
        idle();
    }

    private byte[] stored() throws Exception {
        return Files.readAllBytes(new File(folder.getRoot(), "tvs").toPath());
    }

    /** The phone sends a key to the TV with the pairing that it had. */
    private void controlsTheTv(byte[] before) throws Exception {
        assertArrayEquals("the pairing is the same", before, stored());
        assertEquals("the TV was not asked", 0, bench.openings());
        FakeCall key = new FakeCall("key", new JSObject().put("id", SamsungBench.ID).put("key", "OK"));
        plugin.key(key);
        assertEquals("ok", key.outcome());
        assertEquals(1, bench.openings());
    }

    @Test
    public void sealsAfterTheCodeOfThePcAndNothingElseLeavesTheApp() throws Exception {
        byte[] before = stored();
        ShadowLog.clear();
        FakeCall give = give(SamsungBench.ID);
        AlertDialog window = window(null);
        var shown = Shadows.shadowOf(window);
        assertEquals("Usar esta TV pelo PC", shown.getTitle().toString());
        assertTrue(shown.getMessage().toString().endsWith("Digite o código que aparece na tela do PC."));
        assertEquals("Cancelar", window.getButton(DialogInterface.BUTTON_NEGATIVE).getText().toString());
        assertEquals("Confirmar", window.getButton(DialogInterface.BUTTON_POSITIVE).getText().toString());
        assertEquals("the page does not fill it", "", field(window).getText().toString());
        String wrong = code(1);
        type(window, wrong);
        String typed = code(0).toLowerCase().replace("-", " ");
        type(window, typed);
        JSObject answer = give.done().value;
        idle();
        assertFalse(window.isShowing());
        assertEquals("nothing else leaves the app", 1, answer.length());
        String sealed = answer.getString("sealed");
        JSONObject content = new JSONObject(KeySealTest.open(KeySealTest.vector(0), sealed));
        Map<String, String> data = bench.tvs().get(SamsungBench.ID).data();
        assertEquals(4, content.length());
        assertEquals("UniOver Phone", content.getString("name"));
        StringBuilder log = new StringBuilder();
        for (ShadowLog.LogItem item : ShadowLog.getLogs()) {
            log.append(item.msg).append(item.throwable);
        }
        for (String field : List.of("token", "device", "certificate")) {
            assertEquals(data.get(field), content.getString(field));
            assertFalse(field, log.toString().contains(data.get(field)));
        }
        String tvId = KeySealTest.vector(0).getJSONArray("values").getString(2);
        for (String part : List.of(sealed, tvId, code(0), code(0).replace("-", ""), typed, wrong)) {
            assertFalse(log.toString().contains(part));
        }
        controlsTheTv(before);
    }

    @Test
    public void aWrongCodeLeavesTheFieldAndTheFifthClosesTheWindow() throws Exception {
        byte[] before = stored();
        FakeCall give = give(SamsungBench.ID);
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
        controlsTheTv(before);
    }

    @Test
    public void theFifthCodeStillServes() throws Exception {
        FakeCall give = give(SamsungBench.ID);
        AlertDialog window = window(null);
        for (int i = 0; i < 4; i++) {
            type(window, "");
        }
        type(window, code(0));
        assertEquals("ok", give.outcome());
    }

    @Test
    public void leavingTheWindowThePageOrTheAppCancels() throws Exception {
        byte[] before = stored();
        Bridge bridge = controller.get().getBridge();
        List<Runnable> ways = List.of(
            () -> window(null).getButton(AlertDialog.BUTTON_NEGATIVE).performClick(),
            () -> ShadowAlertDialog.getLatestAlertDialog().onBackPressed(),
            () -> bridge.getWebViewClient().onPageStarted(bridge.getWebView(), bridge.getServerUrl(), null),
            () -> controller.pause().stop()
        );
        AlertDialog window = null;
        for (Runnable way : ways) {
            FakeCall give = give(SamsungBench.ID);
            window = window(window);
            way.run();
            idle();
            assertFalse(window.isShowing());
            assertEquals(TvError.CANCELLED, give.outcome());
        }
        assertEquals(TvError.HIDDEN, give(SamsungBench.ID).outcome());
        idle();
        assertEquals("none opens out of sight", window, ShadowAlertDialog.getLatestAlertDialog());
        controller.start().resume();
        controlsTheTv(before);
    }

    @Test
    public void aPageLeftBeforeTheWindowOpensCancelsToo() throws Exception {
        FakeCall give = give(SamsungBench.ID);
        plugin.removeAllListeners();
        assertEquals(TvError.CANCELLED, give.outcome());
        idle();
        assertNull(ShadowAlertDialog.getLatestAlertDialog());
    }

    @Test
    public void aSecondCallCancelsTheFirst() throws Exception {
        FakeCall first = give(SamsungBench.ID);
        AlertDialog before = window(null);
        FakeCall second = give(SamsungBench.ID);
        AlertDialog window = window(before);
        assertFalse(before.isShowing());
        assertEquals(TvError.CANCELLED, first.outcome());
        type(window, code(0));
        assertEquals("ok", second.outcome());
    }

    @Test
    public void refusesBeforeTheWindowWhatCannotBeGiven() throws Exception {
        PairedTv tv = bench.tvs().get(SamsungBench.ID);
        bench.tvs().put(new PairedTv("android-tv", "android", "Sala", tv.address(), null, tv.data()));
        bench.tvs().put(new PairedTv("no-id", tv.family(), "Sala", tv.address(), null, tv.without("device").data()));
        bench.tvs().put(new PairedTv("no-token", tv.family(), "Sala", tv.address(), null, tv.without("token").data()));
        assertEquals(TvError.UNSUPPORTED, give("android-tv").outcome());
        assertEquals(TvError.NO_IDENTITY, give("no-id").outcome());
        assertEquals(TvError.NOT_PAIRED, give("no-token").outcome());
        assertEquals(TvError.UNKNOWN_TV, give("outra").outcome());
        assertEquals(TvError.UNKNOWN_TV, give(null).outcome());
        String key = KeySealTest.vector(0).getString("agentPublicKey");
        String moved = (key.charAt(40) == 'A' ? "B" : "A");
        for (Object bad : new Object[] { null, 7, "BPKJ", key.substring(0, 40) + moved + key.substring(41) }) {
            assertEquals(TvError.INVALID, give(SamsungBench.ID, "publicKey", bad).outcome());
        }
        for (String field : List.of("agentId", "tvId", "transferId")) {
            assertEquals(field, TvError.INVALID, give(SamsungBench.ID, field, "a b").outcome());
            assertEquals(field, TvError.INVALID, give(SamsungBench.ID, field, null).outcome());
        }
        idle();
        assertNull(ShadowAlertDialog.getLatestAlertDialog());
    }

    @Test
    public void aTvForgottenWithTheWindowOpenIsNotGiven() throws Exception {
        FakeCall give = give(SamsungBench.ID);
        AlertDialog window = window(null);
        FakeCall forget = new FakeCall("forget", new JSObject().put("id", SamsungBench.ID));
        plugin.forget(forget);
        assertEquals("ok", forget.outcome());
        type(window, code(0));
        assertEquals(TvError.UNKNOWN_TV, give.outcome());
    }

    // --- which TV -------------------------------------------------------------------------------------

    @Test
    public void theWindowNamesTheStoredTvAndSealsItsPermission() throws Exception {
        PairedTv first = bench.tvs().get(SamsungBench.ID);
        PairedTv other = other();
        bench.tvs().put(other);
        AlertDialog window = null;
        for (PairedTv tv : List.of(first, other)) {
            FakeCall give = give(tv.id(), "name", "TV da página");
            window = window(window);
            assertTrue(message(window), message(window).contains(tv.name()));
            assertFalse(message(window), message(window).contains((tv == first ? other : first).name()));
            assertFalse(message(window), message(window).contains("TV da página"));
            type(window, code(0));
            String sealed = give.done().value.getString("sealed");
            JSONObject content = new JSONObject(KeySealTest.open(KeySealTest.vector(0), sealed));
            for (String field : List.of("token", "device", "certificate")) {
                assertEquals(tv.data().get(field), content.getString(field));
            }
        }
    }

    @Test
    public void aTvWithoutANameIsNotShownAsAnother() throws Exception {
        PairedTv tv = bench.tvs().get(SamsungBench.ID);
        bench.tvs().put(new PairedTv(tv.id(), tv.family(), null, tv.address(), tv.mac(), tv.data()));
        give(SamsungBench.ID);
        assertTrue(message(window(null)).contains("TV sem nome"));
    }

    @Test
    public void onlyThePairingThatWasShownIsSealed() throws Exception {
        PairedTv shown = bench.tvs().get(SamsungBench.ID);
        PairedTv other = other();
        PairedTv sameName = new PairedTv(shown.id(), shown.family(), shown.name(), shown.address(), shown.mac(), other.data());
        PairedTv sameData = new PairedTv(shown.id(), shown.family(), other.name(), shown.address(), shown.mac(), shown.data());
        AlertDialog window = null;
        for (PairedTv now : List.of(sameName, sameData)) {
            bench.tvs().put(shown);
            FakeCall give = give(SamsungBench.ID);
            window = window(window);
            bench.tvs().put(now);
            type(window, code(0));
            assertEquals(TvError.NOT_PAIRED, give.outcome());
        }
    }

    @Test
    public void aNewAddressOfTheSameTvIsStillTheSamePairing() throws Exception {
        FakeCall give = give(SamsungBench.ID);
        AlertDialog window = window(null);
        bench.tvs().change(SamsungBench.ID, tv -> tv.withAddress("127.0.0.2"));
        type(window, code(0));
        assertEquals("ok", give.outcome());
    }

    // --- the tries ------------------------------------------------------------------------------------

    @Test
    public void theTriesAreOfTheDeliveryAndNotOfTheWindow() throws Exception {
        AlertDialog window = null;
        for (int i = 0; i < 4; i++) {
            FakeCall give = give(SamsungBench.ID);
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
        FakeCall fifth = give(SamsungBench.ID);
        window = window(window);
        type(window, code(1));
        assertFalse(window.isShowing());
        assertEquals(TvError.CODE_REFUSED, fifth.outcome());
        assertEquals("it stays refused", TvError.CODE_REFUSED, withoutAWindow(give(SamsungBench.ID)));
        idle();
        assertEquals("no other window", window, ShadowAlertDialog.getLatestAlertDialog());
    }

    @Test
    public void anotherDeliveryHasItsOwnTries() throws Exception {
        FakeCall refused = give(SamsungBench.ID);
        AlertDialog window = window(null);
        for (int i = 0; i < 5; i++) {
            type(window, code(1));
        }
        assertEquals(TvError.CODE_REFUSED, refused.outcome());
        FakeCall next = give(SamsungBench.ID, "transferId", "00000000-0000-4000-8000-000000000001");
        window = window(window);
        for (int i = 0; i < 4; i++) {
            type(window, code(1));
        }
        assertTrue(window.isShowing());
        type(window, code(1));
        assertEquals(TvError.CODE_REFUSED, next.outcome());
    }

    // --- the page, the screen and the time --------------------------------------------------------------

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
        FakeCall waiting = delivery(SamsungBench.ID, "code", code(0));
        bridge.callPluginMethod(UniOverTv.NAME, "givePermission", waiting);
        bridge.getWebViewClient().onPageStarted(bridge.getWebView(), bridge.getServerUrl(), null);
        paused.countDown();
        assertEquals(TvError.CANCELLED, waiting.outcome());
        idle();
        assertNull(ShadowAlertDialog.getLatestAlertDialog());
        FakeCall next = give(SamsungBench.ID);
        type(window(null), code(0));
        assertEquals("the new page is heard", "ok", next.outcome());
    }

    @Test
    public void anotherScreenOfTheSiteClosesTheWindow() throws Exception {
        Bridge bridge = controller.get().getBridge();
        WebView page = bridge.getWebView();
        String site = bridge.getServerUrl();
        bridge.getWebViewClient().doUpdateVisitedHistory(page, site + "/tv/", false);
        FakeCall give = give(SamsungBench.ID);
        AlertDialog window = window(null);
        bridge.getWebViewClient().doUpdateVisitedHistory(page, site + "/tv/?aba=pc#codigo", false);
        idle();
        assertTrue("the same screen", window.isShowing());
        bridge.getWebViewClient().doUpdateVisitedHistory(page, site + "/pc/", false);
        idle();
        assertFalse(window.isShowing());
        assertEquals(TvError.CANCELLED, give.outcome());
    }

    @Test
    public void theWindowLastsAsLongAsADelivery() throws Exception {
        FakeCall give = give(SamsungBench.ID);
        AlertDialog window = window(null);
        pass(LIFE.minusSeconds(1));
        assertTrue(window.isShowing());
        pass(Duration.ofSeconds(1));
        assertFalse(window.isShowing());
        assertEquals(TvError.CANCELLED, give.outcome());
    }

    @Test
    public void theTimeThatThePhoneSleepsCounts() throws Exception {
        FakeCall give = give(SamsungBench.ID);
        AlertDialog window = window(null);
        ShadowSystemClock.simulateDeepSleep(LIFE);
        type(window, code(0));
        assertEquals(TvError.CANCELLED, give.outcome());
    }

    // --- without the code, which the build has off ------------------------------------------------------

    /** A delivery to a PC that the page says to be of the account of the person. */
    private FakeCall giveToOwnPc(String id) throws Exception {
        return give(id, "sameAccount", true);
    }

    private static void noWindow() {
        idle();
        assertNull(ShadowAlertDialog.getLatestAlertDialog());
    }

    @Test
    public void theBuildAsksForTheCode() throws Exception {
        assertFalse(BuildConfig.TV_PERMISSION_WITHOUT_CODE);
        assertFalse("the one that ships", realParts.permissionWithoutCode());
        FakeCall info = new FakeCall("info", new JSObject());
        plugin.info(info);
        assertFalse(info.done().value.getBoolean("permissionWithoutCode"));
    }

    @Test
    public void noValueOfThePageTurnsTheCodeOff() throws Exception {
        AlertDialog window = null;
        for (String field : List.of("sameAccount", "permissionWithoutCode", "withoutCode")) {
            FakeCall give = give(SamsungBench.ID, field, true);
            window = window(window);
            assertTrue(field, give.answers.isEmpty());
            window.getButton(AlertDialog.BUTTON_NEGATIVE).performClick();
            idle();
            assertEquals(field, TvError.CANCELLED, give.outcome());
        }
    }

    @Test
    public void withItOnAPcOfTheAccountGetsThePermissionWithoutAWindow() throws Exception {
        withoutCode = true;
        byte[] before = stored();
        FakeCall info = new FakeCall("info", new JSObject());
        plugin.info(info);
        assertTrue(info.done().value.getBoolean("permissionWithoutCode"));
        FakeCall give = giveToOwnPc(SamsungBench.ID);
        assertEquals("ok", withoutAWindow(give));
        noWindow();
        controlsTheTv(before);
    }

    @Test
    public void withItOnOnlyThePcOfTheOfferOpensThePermission() throws Exception {
        withoutCode = true;
        FakeCall give = giveToOwnPc(SamsungBench.ID);
        for (int i = 0; i < 5_000 && give.answers.isEmpty() && give.errors.isEmpty(); i++) {
            idle();
            LockSupport.parkNanos(1_000_000);
        }
        JSObject answer = give.done().value;
        assertEquals("nothing else leaves the app", 1, answer.length());
        JSONObject content = new JSONObject(KeySealTest.open(KeySealTest.vector(0), answer.getString("sealed")));
        Map<String, String> data = bench.tvs().get(SamsungBench.ID).data();
        for (String field : List.of("token", "device", "certificate")) {
            assertEquals(data.get(field), content.getString(field));
        }
    }

    @Test
    public void withItOnAnyOtherPcStillNeedsTheCode() throws Exception {
        withoutCode = true;
        AlertDialog window = null;
        for (Object said : new Object[] { null, false, "true", 1 }) {
            FakeCall give = give(SamsungBench.ID, "sameAccount", said);
            window = window(window);
            assertTrue(String.valueOf(said), give.answers.isEmpty());
            type(window, code(0));
            assertEquals("ok", give.outcome());
        }
    }

    @Test
    public void withItOnTheOtherRefusalsStay() throws Exception {
        withoutCode = true;
        PairedTv tv = bench.tvs().get(SamsungBench.ID);
        bench.tvs().put(new PairedTv("no-token", tv.family(), "Sala", tv.address(), null, tv.without("token").data()));
        assertEquals(TvError.NOT_PAIRED, withoutAWindow(giveToOwnPc("no-token")));
        assertEquals(TvError.UNKNOWN_TV, withoutAWindow(giveToOwnPc("outra")));
        controller.pause().stop();
        assertEquals(TvError.HIDDEN, withoutAWindow(giveToOwnPc(SamsungBench.ID)));
        controller.start().resume();
        noWindow();
    }

    @Test
    public void withItOnADeliveryRefusedByItsCodesStaysRefused() throws Exception {
        withoutCode = true;
        FakeCall typed = give(SamsungBench.ID);
        AlertDialog window = window(null);
        for (int i = 0; i < 5; i++) {
            type(window, code(1));
        }
        assertEquals(TvError.CODE_REFUSED, typed.outcome());
        assertEquals(TvError.CODE_REFUSED, withoutAWindow(giveToOwnPc(SamsungBench.ID)));
    }

    @Test
    public void withItOnAPageThatLeftGetsNothing() throws Exception {
        withoutCode = true;
        FakeCall give = giveToOwnPc(SamsungBench.ID);
        // The main thread, which has the last word, did not run yet.
        plugin.removeAllListeners();
        assertEquals(TvError.CANCELLED, give.outcome());
        noWindow();
    }

    // --- what leaves the window -------------------------------------------------------------------------

    @Test
    public void theWindowIsNotCapturedAndWhatIsTypedIsNotCopied() throws Exception {
        give(SamsungBench.ID);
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
        WebView page = controller.get().getBridge().getWebView();
        ShadowLog.clear();
        send(page, "list", new JSObject().put("note", "an argument in the log"));
        JSObject values = delivery(SamsungBench.ID, "code", code(0)).getData();
        send(page, "givePermission", values);
        AlertDialog window = window(null);
        type(window, code(0));
        String answer = "";
        for (int i = 0; i < 1_000 && !answer.contains("sealed"); i++) {
            idle();
            answer = String.valueOf(Shadows.shadowOf(page).getLastEvaluatedJavascript());
            LockSupport.parkNanos(5_000_000);
        }
        assertTrue("the page got it", answer.contains("sealed"));
        send(page, "list", new JSObject().put("note", "the log goes on"));
        StringBuilder log = new StringBuilder();
        for (ShadowLog.LogItem item : ShadowLog.getLogs()) {
            log.append(item.msg).append(item.throwable);
        }
        assertTrue("the log is on", log.toString().contains("an argument in the log"));
        assertTrue("and on again", log.toString().contains("the log goes on"));
        for (String field : List.of("agentId", "tvId", "transferId", "publicKey", "code")) {
            String value = values.getString(field);
            assertFalse(field, log.toString().contains(value));
            // JSON writes the slash of a key in another way.
            assertFalse(field, log.toString().contains(JSONObject.quote(value)));
        }
    }

    private static void send(WebView page, String method, JSObject options) {
        JSObject message = new JSObject()
            .put("type", "message")
            .put("callbackId", "7")
            .put("pluginId", UniOverTv.NAME)
            .put("methodName", method)
            .put("options", options);
        UniOverTvTest.fromPage.onPostMessage(page, new WebMessageCompat(message.toString()), Uri.parse("https://site.test"), true, null);
    }
}
