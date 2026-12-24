package br.uniover.app.schedule;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.robolectric.Shadows.shadowOf;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.os.Looper;
import androidx.webkit.WebViewFeature;
import br.uniover.app.MainActivity;
import br.uniover.app.MainActivityPasskeysTest;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.UniOverTvTest;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import java.lang.reflect.Method;
import java.util.List;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.shadows.ShadowActivity;
import org.robolectric.shadows.ShadowAlarmManager;
import org.robolectric.shadows.ShadowWebView;

/** The page side is played by calls made straight to the plugin; the alarm and the notifications are those of Android. */
@RunWith(RobolectricTestRunner.class)
@Config(
    instrumentedPackages = "androidx.webkit",
    shadows = {
        UniOverRestTest.FakeFeature.class,
        UniOverTvTest.FakeWebViewCompat.class,
        MainActivityPasskeysTest.FakeServiceWorkers.class
    }
)
public class UniOverRestTest {

    private static final long MINUTE = 60_000;

    private static boolean originBound;

    private final UniOverRest.Parts realParts = UniOverRest.parts;
    private final Context app = RuntimeEnvironment.getApplication();
    private final AlarmManager alarms = app.getSystemService(AlarmManager.class);
    private final NotificationManager notifications = app.getSystemService(NotificationManager.class);
    private long now = 1_800_000_000_000L;
    /** Before Android 13, so that nothing is asked. */
    private int sdk = 32;
    private ActivityController<MainActivity> activity;
    private UniOverRest plugin;

    @Before
    public void setUp() {
        originBound = true;
        PackageInfo webView = new PackageInfo();
        webView.packageName = "com.google.android.webview";
        webView.versionName = "140.0.0.0";
        ShadowWebView.setCurrentWebViewPackage(webView);
        ShadowAlarmManager.setCanScheduleExactAlarms(true);
        UniOverRest.parts = new UniOverRest.Parts() {
            @Override
            public long now() {
                return now;
            }

            @Override
            public int sdk() {
                return sdk;
            }
        };
        activity = Robolectric.buildActivity(MainActivity.class).create().start().resume();
        Bridge bridge = activity.get().getBridge();
        assertNotNull(bridge.getPlugin(UniOverRest.NAME));
        plugin = (UniOverRest) bridge.getPlugin(UniOverRest.NAME).getInstance();
    }

    @After
    public void tearDown() {
        UniOverRest.parts = realParts;
        Schedule.visible = false;
    }

    private String set(long at) {
        FakeCall call = new FakeCall("set", new JSObject().put("at", at));
        plugin.set(call);
        return call.outcome;
    }

    private String cancel() {
        FakeCall call = new FakeCall("cancel", new JSObject());
        plugin.cancel(call);
        return call.outcome;
    }

    private ShadowAlarmManager.ScheduledAlarm alarm() {
        List<ShadowAlarmManager.ScheduledAlarm> all = shadowOf(alarms).getScheduledAlarms();
        assertTrue("one at a time", all.size() <= 1);
        return all.isEmpty() ? null : all.get(0);
    }

    /** What Android does at the time: calls the receiver of the manifest. */
    private void ring() {
        PendingIntent ringing = PendingIntent.getBroadcast(
            app,
            0,
            new Intent(RestAlarm.RING).setClass(app, RestReceiver.class),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_NO_CREATE
        );
        assertNotNull(ringing);
        new RestReceiver().onReceive(app, shadowOf(ringing).getSavedIntent());
    }

    private Notification shown() {
        List<Notification> all = shadowOf(notifications).getAllNotifications();
        return all.isEmpty() ? null : all.get(0);
    }

    @Test
    public void setsOneAlarmThatIsNotTheNextOneOfThePhone() {
        assertEquals("ok", set(now + MINUTE));
        assertEquals("ok", set(now + 2 * MINUTE));
        assertEquals(now + 2 * MINUTE, alarm().getTriggerAtMs());
        assertEquals(AlarmManager.RTC_WAKEUP, alarm().getType());
        assertTrue(alarm().isAllowWhileIdle());
        assertNull(alarms.getNextAlarmClock());
        assertEquals("ok", cancel());
        assertNull(alarm());
    }

    @Test
    public void vibratesWithoutSoundWhenTheAppIsNotOnTheScreen() {
        assertEquals("ok", set(now + MINUTE));
        activity.pause().stop();
        now += MINUTE;
        ring();

        Notification notification = shown();
        assertNotNull(notification);
        assertEquals(RestNotices.TITLE, notification.extras.getString(Notification.EXTRA_TITLE));
        NotificationChannel channel = notifications.getNotificationChannel(notification.getChannelId());
        assertTrue(channel.shouldVibrate());
        assertArrayEquals(new long[] { 0, 200, 100, 200 }, channel.getVibrationPattern());
        assertNull(channel.getSound());

        // Back in the app the page shows how the rest is.
        activity.start().resume();
        assertNull(shown());
    }

    @Test
    public void tellsNothingOnTheScreenOrTooLate() {
        assertEquals("ok", set(now + MINUTE));
        now += MINUTE;
        ring();
        assertNull(shown());

        activity.pause().stop();
        now += MINUTE + 1;
        ring();
        assertNull(shown());
    }

    @Test
    public void theNotificationOpensTheWorkoutAndKeepsOneThatIsOpen() {
        assertEquals("ok", set(now + MINUTE));
        activity.pause().stop();
        now += MINUTE;
        ring();
        Intent open = shadowOf(shown().contentIntent).getSavedIntent();
        assertEquals(MainActivity.class.getName(), open.getComponent().getClassName());

        MainActivity main = activity.get();
        String workout = main.getBridge().getServerUrl() + UniOverRest.WORKOUT;
        main.getBridge().getWebView().loadUrl(main.getBridge().getServerUrl() + "/tv/");
        activity.newIntent(open);
        assertEquals(workout, shadowOf(main.getBridge().getWebView()).getLastLoadedUrl());

        String exercise = workout + "/exercicio?exercicio=1";
        main.getBridge().getWebView().loadUrl(exercise);
        activity.newIntent(open);
        assertEquals(exercise, shadowOf(main.getBridge().getWebView()).getLastLoadedUrl());
    }

    @Test
    public void refusesWhatIsNotTheEndOfARest() {
        assertEquals(TvError.INVALID, set(now));
        assertEquals(TvError.INVALID, set(now + 30 * MINUTE + 1));
        FakeCall noTime = new FakeCall("set", new JSObject());
        plugin.set(noTime);
        assertEquals(TvError.INVALID, noTime.outcome);
        assertNull(alarm());
    }

    @Test
    public void saysWhenAndroidRefusesTheAlarm() {
        ShadowAlarmManager.setCanScheduleExactAlarms(false);
        assertEquals(Timers.NO_ALARM, set(now + MINUTE));
        assertNull(alarm());
    }

    @Test
    public void asksForNotificationsOnceAndKeepsTheAlarmWhenRefused() {
        sdk = 35;
        ShadowActivity shadow = shadowOf(activity.get());
        assertNull(shadow.getLastRequestedPermission());
        set(now + MINUTE);
        assertNotNull(alarm());
        ShadowActivity.PermissionsRequest asked = shadow.getLastRequestedPermission();
        assertNotNull(asked);
        assertArrayEquals(new String[] { SchedulePlugin.NOTICES_PERMISSION }, asked.requestedPermissions);

        activity
            .get()
            .onRequestPermissionsResult(asked.requestCode, asked.requestedPermissions, new int[] { -1 });
        shadowOf(Looper.getMainLooper()).idle();
        assertNotNull(alarm());

        // The next rest does not ask again.
        assertEquals("ok", set(now + 2 * MINUTE));
        assertEquals(now + 2 * MINUTE, alarm().getTriggerAtMs());
    }

    @Test
    public void refusesEveryMethodWhenAnyFrameCouldCall() throws Exception {
        originBound = false;
        for (Method method : UniOverRest.class.getMethods()) {
            if (method.getAnnotation(PluginMethod.class) == null || method.getName().startsWith("remove")) {
                continue;
            }
            FakeCall call = new FakeCall(method.getName(), new JSObject().put("at", now + MINUTE));
            method.invoke(plugin, call);
            String expected = method.getName().equals("requestPermissions") ? TvError.UNSUPPORTED : TvError.ORIGIN;
            assertEquals(method.getName(), expected, call.outcome);
        }
        assertNull(alarm());
    }

    private static class FakeCall extends PluginCall {

        String outcome = "no answer";

        FakeCall(String method, JSObject data) {
            super(null, UniOverRest.NAME, "1", method, data);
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
