package br.uniover.app.vacuum;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.app.AlertDialog;
import android.content.Context;
import android.content.pm.PackageInfo;
import android.os.Looper;
import android.widget.EditText;
import br.uniover.app.MainActivity;
import br.uniover.app.MainActivityPasskeysTest;
import br.uniover.app.R;
import br.uniover.app.climate.FakeAccess;
import br.uniover.app.climate.UniOverClimateTest;
import br.uniover.app.climate.UniOverClimateTest.FakeCall;
import br.uniover.app.seal.KeySealTest;
import br.uniover.app.tv.core.HomeUnits;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.UniOverTvTest;
import br.uniover.app.vacuum.tuya.FakeTuya;
import br.uniover.app.vacuum.tuya.FakeTuya.Fault;
import br.uniover.app.vacuum.tuya.FakeTuyaCloud;
import br.uniover.app.vacuum.tuya.TuyaFamily;
import br.uniover.app.vacuum.tuya.TuyaFamilyTest;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import java.io.File;
import java.lang.reflect.Method;
import java.net.InetAddress;
import java.util.concurrent.locks.LockSupport;
import java.util.function.Consumer;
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
import org.robolectric.shadows.ShadowWebView;

/** The page side is played by calls made straight to the plugin; the robot is a fake one on the loopback interface. */
@RunWith(RobolectricTestRunner.class)
@Config(
    instrumentedPackages = "androidx.webkit",
    shadows = {
        UniOverClimateTest.FakeFeature.class,
        UniOverTvTest.FakeWebViewCompat.class,
        MainActivityPasskeysTest.FakeServiceWorkers.class
    }
)
public class UniOverVacuumTest {

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final UniOverVacuum.Parts realParts = UniOverVacuum.parts;
    private final FakeAccess network = new FakeAccess(InetAddress.getLoopbackAddress());
    private boolean asksPermission;
    private FakeTuya robot;
    private FakeTuyaCloud cloud;
    private ActivityController<MainActivity> controller;
    private UniOverVacuum plugin;

    @Before
    public void setUp() throws Exception {
        UniOverClimateTest.originBound = true;
        PackageInfo webView = new PackageInfo();
        webView.packageName = "com.google.android.webview";
        webView.versionName = "140.0.0.0";
        ShadowWebView.setCurrentWebViewPackage(webView);
        VacuumLimits limits = new VacuumLimits();
        limits.tuyaHeard = TuyaFamilyTest.freePorts();
        limits.searchMs = 300;
        limits.searchGapMs = 0;
        limits.answerMs = 300;
        robot = new FakeTuya(limits.tuyaHeard[1]);
        limits.tuyaPort = robot.port();
        cloud = new FakeTuyaCloud();
        UniOverVacuum.parts = new UniOverVacuum.Parts() {
            @Override
            public VacuumUnits units(Context context) {
                return new VacuumUnits(
                    new TuyaFamily(
                        network,
                        LocalNetwork::address,
                        InetAddress::isLoopbackAddress,
                        () -> () -> {},
                        limits,
                        cloud.cloud(limits)
                    ),
                    new PairedTvs(new File(folder.getRoot(), "vacuum"), new MemoryVault()),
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
        assertNotNull(controller.get().getBridge().getPlugin(UniOverVacuum.NAME));
        plugin = (UniOverVacuum) controller.get().getBridge().getPlugin(UniOverVacuum.NAME).getInstance();
    }

    @After
    public void tearDown() throws Exception {
        UniOverVacuum.parts = realParts;
        robot.close();
        cloud.close();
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
        return call(plugin::discover, "discover").done().getJSONArray("units").getJSONObject(0).getString("id");
    }

    private String connected() throws Exception {
        FakeCall connect = call(plugin::connect, "connect", "id", found(), "key", FakeTuya.KEY);
        return connect.done().getJSONObject("unit").getString("id");
    }

    private FakeCall byProject(String id, String accessId, String accessSecret) {
        Object[] data = { "id", id, "accessId", accessId, "accessSecret", accessSecret, "region", "us" };
        return call(plugin::connectByProject, "connectByProject", data);
    }

    private static JSONObject control(JSObject answer, String id) throws Exception {
        JSONArray controls = answer.getJSONArray("controls");
        for (int i = 0; i < controls.length(); i++) {
            if (controls.getJSONObject(i).getString("id").equals(id)) {
                return controls.getJSONObject(i);
            }
        }
        throw new AssertionError(id);
    }

    @Test
    public void saysWhatTheAppCanDoAndWhatItFinds() throws Exception {
        JSObject info = call(plugin::info, "info").done();
        assertEquals(3, info.getInt("version"));
        assertEquals("tuya", info.getJSONArray("families").getString(0));
        assertFalse(info.getBoolean("needsPermission"));
        JSONObject found = call(plugin::discover, "discover").done().getJSONArray("units").getJSONObject(0);
        assertEquals("Smart 700", found.getString("name"));
        assertEquals("3.3", found.getString("version"));
        assertTrue(found.getBoolean("known"));
        assertEquals("nothing else leaves the app", 5, found.length());
    }

    @Test
    public void connectsByAProjectAndAnswersAsWithTheKey() throws Exception {
        String id = found();
        JSObject answer = byProject(id, FakeTuyaCloud.ID, FakeTuyaCloud.SECRET).done();
        assertEquals(1, answer.length());
        JSONObject unit = answer.getJSONObject("unit");
        assertEquals("Smart 700", unit.getString("name"));
        assertEquals("nothing else leaves the app", 3, unit.length());
        assertEquals("ok", call(plugin::state, "state", "id", unit.getString("id")).outcome());
    }

    @Test
    public void saysInACodeWhyAProjectDidNotConnect() throws Exception {
        String id = found();
        assertEquals(VacuumCodes.PROJECT_REFUSED, byProject(id, FakeTuyaCloud.ID, "anothersecret").outcome());
        assertEquals(TvError.INVALID, call(plugin::connectByProject, "connectByProject", "id", id).outcome());
        assertTrue(robot.connections.isEmpty());
        assertEquals(0, call(plugin::list, "list").done().getJSONArray("units").length());
    }

    @Test
    public void describesTheRobotByItsControls() throws Exception {
        String id = connected();
        robot.points.remove("8");
        JSObject answer = call(plugin::state, "state", "id", id).done();
        assertEquals(
            "{\"id\":\"cleaning\",\"kind\":\"switch\",\"place\":\"main\",\"label\":\"Limpar\",\"value\":false}",
            control(answer, "cleaning").toString()
        );
        assertEquals(
            "{\"id\":\"dock\",\"kind\":\"action\",\"place\":\"main\",\"label\":\"Voltar à Base\"}",
            control(answer, "dock").toString()
        );
        JSONObject suction = control(answer, "suction");
        assertEquals("choice", suction.getString("kind"));
        assertEquals("medium", suction.getString("value"));
        assertEquals("[\"off\",\"low\",\"medium\",\"high\"]", ids(suction.getJSONArray("options")).toString());
        JSONObject battery = control(answer, "battery");
        assertTrue("missing, and said so", battery.has("value") && battery.isNull("value"));
        assertEquals("%", battery.getString("unit"));
        JSONObject state = control(answer, "state");
        assertEquals("charging", state.getString("value"));
        assertTrue("one word for each state", ids(state.getJSONArray("options")).toString().split("cleaning").length == 2);
    }

    private static JSONArray ids(JSONArray options) throws Exception {
        JSONArray ids = new JSONArray();
        for (int i = 0; i < options.length(); i++) {
            ids.put(options.getJSONObject(i).getString("id"));
        }
        return ids;
    }

    @Test
    public void sendsACommandAndAnswersWithTheRobotReadAgain() throws Exception {
        String id = connected();
        JSObject answer = call(plugin::command, "command", "id", id, "control", "cleaning", "value", true).done();
        assertTrue(control(answer, "cleaning").getBoolean("value"));
        assertEquals("ok", call(plugin::command, "command", "id", id, "control", "dock").outcome());
        assertEquals("null is no value", "ok", call(plugin::command, "command", "id", id, "control", "dock", "value", JSONObject.NULL).outcome());
        assertEquals(TvError.INVALID, call(plugin::command, "command", "id", id, "control", "suction", "value", 3).outcome());
        assertEquals(TvError.UNSUPPORTED, call(plugin::command, "command", "id", id, "control", "map").outcome());
        assertEquals(HomeUnits.UNKNOWN_UNIT, call(plugin::command, "command", "id", "outro", "control", "dock").outcome());
        assertEquals(3, robot.commands.size());
        assertEquals("ok", call(plugin::forget, "forget", "id", id).outcome());
        assertEquals(0, call(plugin::list, "list").done().getJSONArray("units").length());
    }

    @Test
    public void refusesEveryMethodWhenAnyFrameCouldCall() throws Exception {
        String id = connected();
        int before = robot.connections.size();
        UniOverClimateTest.originBound = false;
        for (Method method : UniOverVacuum.class.getMethods()) {
            if (method.getAnnotation(PluginMethod.class) == null || method.getName().startsWith("remove")) {
                continue;
            }
            JSObject data = new JSObject().put("id", id).put("key", FakeTuya.KEY).put("control", "dock").put("account", "u-1");
            data.put("region", "us").put("accessId", FakeTuyaCloud.ID).put("accessSecret", FakeTuyaCloud.SECRET);
            FakeCall call = new FakeCall(method.getName(), data);
            method.invoke(plugin, call);
            String expected = method.getName().equals("requestPermissions") ? TvError.UNSUPPORTED : TvError.ORIGIN;
            assertEquals(method.getName(), expected, call.outcome());
        }
        assertEquals(before, robot.connections.size());
        assertTrue(cloud.paths.isEmpty());
    }

    @Test
    public void withoutThePermissionOrHiddenNothingIsSent() throws Exception {
        String id = connected();
        int before = robot.connections.size();
        asksPermission = true;
        assertTrue(call(plugin::info, "info").done().getBoolean("needsPermission"));
        assertEquals(TvError.PERMISSION, call(plugin::connect, "connect", "id", id, "key", FakeTuya.KEY).outcome());
        assertEquals(TvError.PERMISSION, byProject(id, FakeTuyaCloud.ID, FakeTuyaCloud.SECRET).outcome());
        assertEquals(TvError.PERMISSION, call(plugin::state, "state", "id", id).outcome());
        assertEquals(TvError.PERMISSION, call(plugin::command, "command", "id", id, "control", "dock").outcome());
        asksPermission = false;
        controller.pause().stop();
        assertEquals(TvError.HIDDEN, call(plugin::command, "command", "id", id, "control", "dock").outcome());
        assertEquals(TvError.HIDDEN, byProject(id, FakeTuyaCloud.ID, FakeTuyaCloud.SECRET).outcome());
        assertEquals(before, robot.connections.size());
        assertTrue(cloud.paths.isEmpty());
    }

    @Test
    public void noAnswerOrLogCarriesWhatIsPrivate() throws Exception {
        ShadowLog.clear();
        String wrong = "Another+Key#0001";
        StringBuilder said = new StringBuilder(call(plugin::discover, "discover").done().toString());
        said.append(call(plugin::connect, "connect", "id", found(), "key", wrong).outcome());
        cloud.key = wrong;
        said.append(byProject(found(), FakeTuyaCloud.ID, FakeTuyaCloud.SECRET).outcome());
        cloud.answers.put(FakeTuyaCloud.DEVICE_PATH, FakeTuyaCloud.http("200 OK", FakeTuyaCloud.SECRET + wrong));
        said.append(byProject(found(), FakeTuyaCloud.ID, FakeTuyaCloud.SECRET).outcome());
        cloud.answers.clear();
        cloud.key = FakeTuya.KEY;
        said.append(byProject(found(), FakeTuyaCloud.ID, FakeTuyaCloud.SECRET).done());
        String id = connected();
        said.append(call(plugin::list, "list").done()).append(call(plugin::state, "state", "id", id).done());
        robot.faults.put(FakeTuya.COMMAND, Fault.SILENT);
        said.append(call(plugin::command, "command", "id", id, "control", "dock").outcome());
        robot.key = wrong;
        said.append(call(plugin::state, "state", "id", id).outcome());
        for (ShadowLog.LogItem item : ShadowLog.getLogs()) {
            said.append(item.msg).append(item.throwable);
        }
        for (String part : new String[] {
            FakeTuya.KEY,
            wrong,
            FakeTuya.DEVICE,
            FakeTuya.KNOWN,
            "127.0.0.1",
            FakeTuyaCloud.ID,
            FakeTuyaCloud.SECRET,
            FakeTuyaCloud.TOKEN
        }) {
            assertFalse(part, said.toString().contains(part));
        }
        assertEquals("only the robots are kept", 1, folder.getRoot().list().length);
    }

    // --- the key for a PC -----------------------------------------------------------------------------

    private static void idle() {
        Shadows.shadowOf(Looper.getMainLooper()).idle();
    }

    private static JSONObject vector(int index) throws Exception {
        return KeySealTest.contract("vacuum").getJSONArray("vectors").getJSONObject(index);
    }

    /** The delivery of the first vector of the contract, whose code and private key are known. */
    private FakeCall give(String id, String publicKey) throws Exception {
        JSONArray values = vector(0).getJSONArray("values");
        Object[] data = {
            "id", id,
            "agentId", values.getString(1),
            "robotId", values.getString(2),
            "transferId", values.getString(3),
            "publicKey", publicKey,
            "code", code()
        };
        return call(plugin::giveKey, "giveKey", data);
    }

    private FakeCall give(String id) throws Exception {
        return give(id, vector(0).getString("agentPublicKey"));
    }

    private static String code() throws Exception {
        return vector(0).getString("code");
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

    private static EditText field(AlertDialog window) {
        return window.findViewById(android.R.id.edit);
    }

    private static void type(AlertDialog window, String code) {
        field(window).setText(code);
        window.getButton(AlertDialog.BUTTON_POSITIVE).performClick();
        idle();
    }

    @Test
    public void sealsTheKeyAfterTheCodeOfThePcAndAnswersNothingElse() throws Exception {
        String id = connected();
        int before = robot.connections.size();
        ShadowLog.clear();
        FakeCall give = give(id);
        AlertDialog window = window(null);
        assertEquals("Digite o código que aparece na tela do seu PC.", Shadows.shadowOf(window).getMessage().toString());
        assertEquals("the page does not fill it", "", field(window).getText().toString());
        type(window, code().toLowerCase().replace("-", " "));
        assertFalse(window.isShowing());
        JSObject answer = give.done();
        assertEquals("nothing else leaves the app", 1, answer.length());
        JSONObject content = new JSONObject(KeySealTest.open(vector(0), answer.getString("sealed")));
        assertEquals(5, content.length());
        assertEquals(FakeTuya.KEY, content.getString("key"));
        assertEquals(FakeTuya.DEVICE, content.getString("device"));
        assertEquals(FakeTuya.KNOWN, content.getString("product"));
        assertEquals("3.3", content.getString("version"));
        assertEquals("127.0.0.1", content.getString("address"));
        assertEquals("the robot is not asked", before, robot.connections.size());
        for (ShadowLog.LogItem item : ShadowLog.getLogs()) {
            assertFalse((item.msg + item.throwable).contains(FakeTuya.KEY));
        }
    }

    @Test
    public void aWrongCodeLeavesTheFieldAndTheFifthClosesTheWindow() throws Exception {
        FakeCall give = give(connected());
        AlertDialog window = window(null);
        String another = vector(1).getString("code");
        for (int i = 0; i < 4; i++) {
            field(window).setError(null);
            type(window, another);
            assertTrue(window.isShowing());
            assertEquals(controller.get().getString(R.string.tv_access_wrong), field(window).getError().toString());
        }
        type(window, another);
        assertFalse(window.isShowing());
        assertEquals(TvError.CODE_REFUSED, give.outcome());
    }

    @Test
    public void theFifthCodeStillServes() throws Exception {
        FakeCall give = give(connected());
        AlertDialog window = window(null);
        for (int i = 0; i < 4; i++) {
            type(window, "");
        }
        type(window, code());
        assertEquals("ok", give.outcome());
    }

    @Test
    public void leavingTheAppThePageOrTheWindowCancels() throws Exception {
        String id = connected();
        FakeCall give = give(id);
        AlertDialog window = window(null);
        window.getButton(AlertDialog.BUTTON_NEGATIVE).performClick();
        idle();
        assertEquals(TvError.CANCELLED, give.outcome());

        give = give(id);
        window = window(window);
        plugin.removeAllListeners();
        idle();
        assertFalse(window.isShowing());
        assertEquals(TvError.CANCELLED, give.outcome());

        give = give(id);
        window = window(window);
        controller.pause().stop();
        idle();
        assertFalse(window.isShowing());
        assertEquals(TvError.CANCELLED, give.outcome());
        assertEquals(TvError.HIDDEN, give(id).outcome());
        idle();
        assertEquals("none opens out of sight", window, ShadowAlertDialog.getLatestAlertDialog());
    }

    @Test
    public void aSecondCallCancelsTheOpenWindow() throws Exception {
        String id = connected();
        FakeCall first = give(id);
        AlertDialog before = window(null);
        FakeCall second = give(id);
        AlertDialog window = window(before);
        assertFalse(before.isShowing());
        assertEquals(TvError.CANCELLED, first.outcome());
        type(window, code());
        assertEquals("ok", second.outcome());
    }

    @Test
    public void refusesBeforeTheWindowWhatCannotBeSealed() throws Exception {
        String id = connected();
        assertEquals(TvError.INVALID, give(id, "BPKJ").outcome());
        assertEquals(TvError.INVALID, call(plugin::giveKey, "giveKey", "id", id).outcome());
        assertEquals(HomeUnits.UNKNOWN_UNIT, give("outro").outcome());
        idle();
        assertNull(ShadowAlertDialog.getLatestAlertDialog());
    }

    @Test
    public void aRobotForgottenWithTheWindowOpenIsNotGiven() throws Exception {
        String id = connected();
        FakeCall give = give(id);
        AlertDialog window = window(null);
        assertEquals("ok", call(plugin::forget, "forget", "id", id).outcome());
        type(window, code());
        assertEquals(HomeUnits.UNKNOWN_UNIT, give.outcome());
    }
}
