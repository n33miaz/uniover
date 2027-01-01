package br.uniover.app.tv.core;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.app.AlertDialog;
import android.content.DialogInterface;
import android.content.pm.PackageInfo;
import android.os.Looper;
import android.widget.EditText;
import br.uniover.app.MainActivity;
import br.uniover.app.MainActivityPasskeysTest;
import br.uniover.app.seal.KeySealTest;
import br.uniover.app.tv.core.UniOverTvTest.FakeCall;
import br.uniover.app.tv.samsung.SamsungBench;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import java.io.File;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.nio.file.Files;
import java.util.List;
import java.util.Map;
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

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final UniOverTv.Parts realParts = UniOverTv.parts;
    private SamsungBench bench;
    private ActivityController<MainActivity> controller;
    private UniOverTv plugin;

    @Before
    public void setUp() throws Exception {
        UniOverTvTest.originBound = true;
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
        };
        controller = Robolectric.buildActivity(MainActivity.class).create().start().resume();
        plugin = (UniOverTv) controller.get().getBridge().getPlugin(UniOverTv.NAME).getInstance();
    }

    @After
    public void tearDown() throws Exception {
        UniOverTv.parts = realParts;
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
        JSONArray values = KeySealTest.vector(0).getJSONArray("values");
        JSObject data = new JSObject()
            .put("id", id)
            .put("agentId", values.getString(1))
            .put("tvId", values.getString(2))
            .put("transferId", values.getString(3))
            .put("publicKey", values.getString(4));
        data.put(field, value);
        FakeCall call = new FakeCall("givePermission", data);
        plugin.givePermission(call);
        return call;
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

    private static EditText field(AlertDialog window) {
        return window.findViewById(android.R.id.edit);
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
        assertEquals("Digite o código que aparece na tela do PC.", shown.getMessage().toString());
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
}
