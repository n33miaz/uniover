package br.uniover.app.wake;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.content.pm.PackageInfo;
import androidx.webkit.WebViewFeature;
import br.uniover.app.MainActivity;
import br.uniover.app.MainActivityPasskeysTest;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.LocalWake;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.UniOverTvTest;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import java.io.File;
import java.lang.reflect.Method;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.util.Arrays;
import java.util.List;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.shadows.ShadowLog;
import org.robolectric.shadows.ShadowWebView;

/** The page side is played by calls made straight to the plugin; the network is one address of the loopback interface. */
@RunWith(RobolectricTestRunner.class)
@Config(
    instrumentedPackages = "androidx.webkit",
    shadows = {
        UniOverWakeTest.FakeFeature.class,
        UniOverTvTest.FakeWebViewCompat.class,
        MainActivityPasskeysTest.FakeServiceWorkers.class
    }
)
public class UniOverWakeTest {

    private static final String PC = "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e9f";
    private static final String MAC = "02:00:5e:10:20:30";

    private static boolean originBound;

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final UniOverWake.Parts realParts = UniOverWake.parts;
    private final InetAddress loopback = InetAddress.getLoopbackAddress();
    private LocalNetwork network = new LocalNetwork(loopback, 32, List.of());
    private boolean asksPermission;
    private DatagramSocket pc;
    private UniOverWake plugin;

    @Before
    public void setUp() throws Exception {
        originBound = true;
        PackageInfo webView = new PackageInfo();
        webView.packageName = "com.google.android.webview";
        webView.versionName = "140.0.0.0";
        ShadowWebView.setCurrentWebViewPackage(webView);
        pc = new DatagramSocket(0, loopback);
        pc.setSoTimeout(5_000);
        UniOverWake.parts = new UniOverWake.Parts() {
            @Override
            public LocalWake wake(Context context) {
                NetworkAccess access = new NetworkAccess() {
                    @Override
                    public LocalNetwork current() {
                        return network;
                    }

                    @Override
                    public NetworkAccess snapshot() {
                        return network == null ? null : this;
                    }

                    @Override
                    public void bind(Socket socket) {}

                    @Override
                    public void bind(DatagramSocket socket) {}
                };
                return new LocalWake(access, LocalNetwork::address, new int[] { pc.getLocalPort() }, 5_000, () -> 0);
            }

            @Override
            public KnownPcs pcs(Context context) {
                return new KnownPcs(new File(folder.getRoot(), "pcs"), new MemoryVault(), KnownPcs.MAX);
            }

            @Override
            public boolean asksPermission() {
                return asksPermission;
            }
        };
        Bridge bridge = Robolectric.buildActivity(MainActivity.class).create().start().resume().get().getBridge();
        assertNotNull(bridge.getPlugin(UniOverWake.NAME));
        plugin = (UniOverWake) bridge.getPlugin(UniOverWake.NAME).getInstance();
    }

    @After
    public void tearDown() {
        UniOverWake.parts = realParts;
        pc.close();
    }

    private static FakeCall call(String name, String... pairs) {
        JSObject data = new JSObject();
        for (int i = 0; i < pairs.length; i += 2) {
            data.put(pairs[i], pairs[i + 1]);
        }
        return new FakeCall(name, data);
    }

    private String remember(String id, String mac) {
        FakeCall call = call("remember", "id", id, "mac", mac);
        plugin.remember(call);
        return call.outcome;
    }

    private String wake(String id) {
        FakeCall call = call("wake", "id", id);
        plugin.wake(call);
        return call.outcome;
    }

    private JSObject info(String id) {
        FakeCall call = call("info", "id", id);
        plugin.info(call);
        assertEquals("ok", call.outcome);
        return call.value;
    }

    @Test
    public void wakesAPcItRemembersOncePerRest() throws Exception {
        assertFalse(info(PC).getBoolean("known"));
        assertEquals(TvError.NOT_FOUND, wake(PC));
        assertEquals("ok", remember(PC, MAC));
        JSObject info = info(PC);
        assertEquals(1, info.getInt("version"));
        assertTrue(info.getBoolean("known"));
        assertTrue(info.getBoolean("localNetwork"));
        assertFalse(info.getBoolean("needsPermission"));

        assertEquals("ok", wake(PC));
        DatagramPacket packet = new DatagramPacket(new byte[200], 200);
        pc.receive(packet);
        assertEquals(102, packet.getLength());
        assertArrayEquals(new byte[] { 2, 0, 0x5e, 0x10, 0x20, 0x30 }, Arrays.copyOfRange(packet.getData(), 6, 12));
        assertEquals(TvError.RATE_LIMITED, wake(PC));
    }

    @Test
    public void refusesWhatIsNotAPcOrTheAddressOfOneDevice() throws Exception {
        for (String id : new String[] { "", "pc", "../pcs", PC + "0" }) {
            assertEquals(TvError.INVALID, remember(id, MAC));
            assertEquals(TvError.INVALID, wake(id));
        }
        for (String mac : new String[] { "", "02:00:5e:10:20", "ff:ff:ff:ff:ff:ff", "01:00:5e:10:20:30" }) {
            assertEquals(TvError.INVALID, remember(PC, mac));
        }
        assertFalse(info(PC).getBoolean("known"));
    }

    @Test
    public void saysWhenThePhoneIsAwayFromALocalNetwork() throws Exception {
        assertEquals("ok", remember(PC, MAC));
        network = null;
        assertFalse(info(PC).getBoolean("localNetwork"));
        assertEquals(TvError.NO_NETWORK, wake(PC));
    }

    @Test
    public void saysWhenAndroidWillAsk() throws Exception {
        asksPermission = true;
        assertTrue(info(PC).getBoolean("needsPermission"));
    }

    @Test
    public void refusesEveryMethodWhenAnyFrameCouldCall() throws Exception {
        assertEquals("ok", remember(PC, MAC));
        originBound = false;
        for (Method method : UniOverWake.class.getMethods()) {
            if (method.getAnnotation(PluginMethod.class) == null || method.getName().startsWith("remove")) {
                continue;
            }
            FakeCall call = call(method.getName(), "id", PC, "mac", MAC);
            method.invoke(plugin, call);
            String expected = method.getName().equals("requestPermissions") ? TvError.UNSUPPORTED : TvError.ORIGIN;
            assertEquals(method.getName(), expected, call.outcome);
        }
    }

    @Test
    public void noAnswerOrLogCarriesTheAddress() {
        ShadowLog.clear();
        remember(PC, MAC);
        StringBuilder said = new StringBuilder(info(PC).toString());
        wake(PC);
        wake(PC);
        for (ShadowLog.LogItem item : ShadowLog.getLogs()) {
            said.append(item.msg).append(item.throwable);
        }
        assertFalse(said.toString().toLowerCase().contains(MAC));
    }

    private static class FakeCall extends PluginCall {

        String outcome = "no answer";
        JSObject value;

        FakeCall(String method, JSObject data) {
            super(null, UniOverWake.NAME, "1", method, data);
        }

        @Override
        public void resolve(JSObject data) {
            value = data;
            outcome = "ok";
        }

        @Override
        public void resolve() {
            outcome = "ok";
        }

        @Override
        public void reject(String message, String code) {
            assertEquals(message, code);
            outcome = code;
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
