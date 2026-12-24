package br.uniover.app.schedule;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;

import android.app.AlarmManager;
import android.content.Context;
import android.content.pm.PackageInfo;
import androidx.webkit.WebViewFeature;
import br.uniover.app.MainActivity;
import br.uniover.app.MainActivityPasskeysTest;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.UniOverTvTest;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import java.io.File;
import java.lang.reflect.Method;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.shadows.ShadowAlarmManager;
import org.robolectric.shadows.ShadowWebView;

/** The page side is played by calls made straight to the plugin; the alarm is the one of Android, and the TV has no network. */
@RunWith(RobolectricTestRunner.class)
@Config(
    instrumentedPackages = "androidx.webkit",
    shadows = {
        UniOverScheduleTest.FakeFeature.class,
        UniOverTvTest.FakeWebViewCompat.class,
        MainActivityPasskeysTest.FakeServiceWorkers.class
    }
)
public class UniOverScheduleTest {

    private static final String TV = "tv-sala";
    private static final long HOUR = 3_600_000;

    private static boolean originBound;

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final UniOverSchedule.Parts realParts = UniOverSchedule.parts;
    private final long now = 1_800_000_000_000L;
    /** Before Android 13, so that nothing is asked. */
    private int sdk = 32;
    private AlarmManager alarms;
    private UniOverSchedule plugin;

    @Before
    public void setUp() {
        originBound = true;
        PackageInfo webView = new PackageInfo();
        webView.packageName = "com.google.android.webview";
        webView.versionName = "140.0.0.0";
        ShadowWebView.setCurrentWebViewPackage(webView);
        ShadowAlarmManager.setCanScheduleExactAlarms(true);
        alarms = RuntimeEnvironment.getApplication().getSystemService(AlarmManager.class);
        UniOverSchedule.parts = new UniOverSchedule.Parts() {
            @Override
            public Timers timers(Context context) {
                return new Timers(
                    new TimerFile(new File(folder.getRoot(), "timers"), new MemoryVault()),
                    new SystemAlarm(context),
                    new Timers.Tvs() {
                        @Override
                        public void check(String tv) throws TvError {
                            if (!TV.equals(tv)) {
                                throw new TvError(TvError.UNKNOWN_TV);
                            }
                        }

                        @Override
                        public String off(String tv, Timers.Step sending) {
                            throw new AssertionError("no alarm rings here");
                        }
                    },
                    new ScheduleLimits(),
                    () -> now,
                    () -> now,
                    ms -> {},
                    (tv, result) -> {}
                );
            }

            @Override
            public int sdk() {
                return sdk;
            }
        };
        Bridge bridge = Robolectric.buildActivity(MainActivity.class).create().start().resume().get().getBridge();
        assertNotNull(bridge.getPlugin(UniOverSchedule.NAME));
        plugin = (UniOverSchedule) bridge.getPlugin(UniOverSchedule.NAME).getInstance();
    }

    @After
    public void tearDown() {
        UniOverSchedule.parts = realParts;
    }

    private String set(String tv, long dueAt) {
        FakeCall call = new FakeCall("set", new JSObject().put("id", tv).put("dueAt", dueAt));
        plugin.set(call);
        return call.outcome;
    }

    private JSObject get() {
        FakeCall call = new FakeCall("get", new JSObject().put("id", TV));
        plugin.get(call);
        assertEquals("ok", call.outcome);
        return call.value;
    }

    @Test
    public void setsReadsAndCancelsAnAlarmOfTheSystem() throws Exception {
        assertNull(get().getJSObject("active"));
        assertEquals("ok", set(TV, now + HOUR));
        assertEquals(now + HOUR, alarms.getNextAlarmClock().getTriggerTime());
        assertEquals(now + HOUR, get().getJSObject("active").getLong("dueAt"));
        assertEquals("pending", get().getJSObject("active").getString("state"));

        FakeCall cancel = new FakeCall("cancel", new JSObject().put("id", TV));
        plugin.cancel(cancel);
        assertEquals("ok", cancel.outcome);
        assertNull(alarms.getNextAlarmClock());
        assertNull(get().getJSObject("active"));
    }

    @Test
    public void refusesWhatIsNotATimer() {
        assertEquals(TvError.INVALID, set(TV, now));
        assertEquals(TvError.UNKNOWN_TV, set("another", now + HOUR));
        FakeCall noTime = new FakeCall("set", new JSObject().put("id", TV));
        plugin.set(noTime);
        assertEquals(TvError.INVALID, noTime.outcome);
    }

    @Test
    public void saysWhenAndroidRefusesTheAlarm() throws Exception {
        ShadowAlarmManager.setCanScheduleExactAlarms(false);
        assertEquals(Timers.NO_ALARM, set(TV, now + HOUR));
        assertNull(get().getJSObject("active"));
        assertEquals(
            Timers.NO_ALARM,
            assertThrows(TvError.class, () -> new SystemAlarm(plugin.getContext()).set(TV, now + HOUR)).code
        );
    }

    @Test
    public void needsTheLocalNetworkWhenAndroidAsksForIt() throws Exception {
        sdk = 37;
        assertEquals(TvError.PERMISSION, set(TV, now + HOUR));
        assertNull(get().getJSObject("active"));
    }

    @Test
    public void refusesEveryMethodWhenAnyFrameCouldCall() throws Exception {
        originBound = false;
        for (Method method : UniOverSchedule.class.getMethods()) {
            if (method.getAnnotation(PluginMethod.class) == null || method.getName().startsWith("remove")) {
                continue;
            }
            FakeCall call = new FakeCall(method.getName(), new JSObject().put("id", TV).put("dueAt", now + HOUR));
            method.invoke(plugin, call);
            String expected = method.getName().equals("requestPermissions") ? TvError.UNSUPPORTED : TvError.ORIGIN;
            assertEquals(method.getName(), expected, call.outcome);
        }
    }

    private static class FakeCall extends PluginCall {

        String outcome = "no answer";
        JSObject value;

        FakeCall(String method, JSObject data) {
            super(null, UniOverSchedule.NAME, "1", method, data);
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
