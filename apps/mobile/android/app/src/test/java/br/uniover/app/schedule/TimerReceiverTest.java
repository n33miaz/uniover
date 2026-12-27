package br.uniover.app.schedule;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.robolectric.Shadows.shadowOf;

import android.app.AlarmManager;
import android.app.Application;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.ContextWrapper;
import android.content.Intent;
import android.content.IntentFilter;
import android.net.Uri;
import android.os.Looper;
import android.os.PowerManager;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.TvError;
import java.io.File;
import java.lang.reflect.Field;
import java.nio.file.Files;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.shadows.ShadowAlarmManager;
import org.robolectric.shadows.ShadowPowerManager;
import org.robolectric.shadows.ShadowSystemClock;

/** The broadcasts and the service are played by the test; the alarm is the one of Android, and the TV is a fake. */
@RunWith(RobolectricTestRunner.class)
public class TimerReceiverTest {

    private static final String TV = "tv-sala";
    private static final String OTHER = "tv-quarto";
    private static final long MINUTE = 60_000;

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final List<String> pressed = new ArrayList<>();
    private final List<String> told = new ArrayList<>();
    /** A TV listed here answers only when its latch opens. */
    private CountDownLatch slow = new CountDownLatch(0);
    private long now = 1_800_000_000_000L;
    private Application app;
    private AlarmManager alarms;
    private Timers timers;
    private File file;

    @Before
    public void setUp() throws Exception {
        app = RuntimeEnvironment.getApplication();
        alarms = app.getSystemService(AlarmManager.class);
        ShadowAlarmManager.setCanScheduleExactAlarms(true);
        ShadowPowerManager.reset();
        file = new File(folder.getRoot(), "timers");
        timers = new Timers(
            new TimerFile(file, new MemoryVault()),
            new SystemAlarm(app),
            new Timers.Tvs() {
                @Override
                public void check(String tv) {}

                @Override
                public String off(String tv, Timers.Step sending) throws TvError {
                    if (OTHER.equals(tv)) {
                        await(slow);
                    }
                    sending.run();
                    synchronized (pressed) {
                        pressed.add(tv);
                    }
                    return Timer.OFF;
                }
            },
            new ScheduleLimits(),
            () -> now,
            () -> 0,
            ms -> {},
            (tv, result) -> {
                synchronized (told) {
                    told.add(tv + " " + result);
                }
            }
        );
        // The real one keeps the file under a key of the Android Keystore, which the tests do not have.
        Field field = Schedule.class.getDeclaredField("timers");
        field.setAccessible(true);
        field.set(Schedule.of(app), timers);
    }

    // --- the receiver -----------------------------------------------------------------------------

    @Test
    public void anAlarmStartsTheServiceForItsTvAndKeepsThePhoneAwakeForTheHandover() {
        new TimerReceiver().onReceive(app, ring(TV));

        Intent started = shadowOf(app).getNextStartedService();
        assertEquals(new ComponentName(app, TimerService.class), started.getComponent());
        assertEquals(TV, started.getStringExtra("tv"));
        PowerManager.WakeLock lock = ShadowPowerManager.getLatestWakeLock();
        long handover = new ScheduleLimits().handoverMs;
        ShadowSystemClock.advanceBy(Duration.ofMillis(handover - 1));
        assertTrue(lock.isHeld());
        ShadowSystemClock.advanceBy(Duration.ofMillis(2));
        assertFalse(lock.isHeld());
    }

    @Test
    public void anAlarmWithoutATvDoesNothing() {
        new TimerReceiver().onReceive(app, new Intent(SystemAlarm.RING));

        assertNull(shadowOf(app).getNextStartedService());
        assertNull(ShadowPowerManager.getLatestWakeLock());
    }

    @Test
    public void anotherActionOrNoneDoesNothing() throws Exception {
        timers.set(TV, now + MINUTE);
        now += 2 * MINUTE;

        new TimerReceiver().onReceive(app, new Intent(Intent.ACTION_SCREEN_ON, Uri.parse("uniover-timer:" + TV)));
        new TimerReceiver().onReceive(app, new Intent());
        join("tv-timers");

        assertNull(shadowOf(app).getNextStartedService());
        assertNull(ShadowPowerManager.getLatestWakeLock());
        assertEquals(List.of(), told);
    }

    @Test
    public void afterARestartATimeThatPassedWasMissed() throws Exception {
        timers.set(TV, now + MINUTE);
        now += MINUTE;

        broadcast(Intent.ACTION_BOOT_COMPLETED);

        assertEquals(List.of(TV + " " + Timer.MISSED), told);
        assertNull(timers.get(TV).active());
    }

    @Test
    public void afterAnUpdateATimeThatJustPassedIsSetAgain() throws Exception {
        assertSetsAgain(Intent.ACTION_MY_PACKAGE_REPLACED);
    }

    @Test
    public void afterThePermissionChangesATimeThatJustPassedIsSetAgain() throws Exception {
        assertSetsAgain(AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED);
    }

    @Test
    public void aRestartSetsTheAlarmOfATimeStillAhead() throws Exception {
        timers.set(TV, now + MINUTE);
        forgetAlarms();

        broadcast(Intent.ACTION_BOOT_COMPLETED);

        assertEquals(now + MINUTE, shadowOf(alarms).peekNextScheduledAlarm().getTriggerAtMs());
        assertEquals(List.of(), told);
    }

    @Test
    public void aFileThatCannotBeReadStillEndsTheBroadcast() throws Exception {
        Files.write(file.toPath(), new byte[] { 1, 2, 3 });

        broadcast(Intent.ACTION_BOOT_COMPLETED);

        assertNull(shadowOf(alarms).peekNextScheduledAlarm());
        assertEquals(List.of(), told);
    }

    // --- the service ------------------------------------------------------------------------------

    @Test
    public void theServiceTurnsTheTvOffInFrontAndThenStops() throws Exception {
        due(TV);
        TimerService service = Robolectric.setupService(TimerService.class);

        int kind = service.onStartCommand(serviceIntent(TV), 0, 1);
        join("tv-timer");

        assertEquals(Service.START_NOT_STICKY, kind);
        assertEquals(Notices.TIMER_WORKING, shadowOf(service).getLastForegroundNotificationId());
        assertNotNull(shadowOf(service).getLastForegroundNotification());
        assertEquals(List.of(TV), pressed);
        assertFalse(ShadowPowerManager.getLatestWakeLock().isHeld());
        assertTrue(shadowOf(service).isStoppedBySelf());
        assertEquals(1, shadowOf(service).getStopSelfId());
    }

    @Test
    public void theServiceStaysUntilTheSlowestTvEndsAndStopsWithTheLastStart() throws Exception {
        due(OTHER);
        due(TV);
        slow = new CountDownLatch(1);
        TimerService service = Robolectric.setupService(TimerService.class);

        service.onStartCommand(serviceIntent(OTHER), 0, 1);
        Thread waiting = threads("tv-timer").get(0);
        service.onStartCommand(serviceIntent(TV), 0, 2);
        for (Thread thread : threads("tv-timer")) {
            if (thread != waiting) {
                thread.join(5_000);
            }
        }
        assertEquals(List.of(TV), pressed);
        assertFalse(shadowOf(service).isStoppedBySelf());

        slow.countDown();
        join("tv-timer");
        assertEquals(List.of(TV, OTHER), pressed);
        assertTrue(shadowOf(service).isStoppedBySelf());
        assertEquals(2, shadowOf(service).getStopSelfId());
    }

    @Test
    public void aServiceStartedWithoutAnIntentStopsWithoutPressingAnything() throws Exception {
        due(TV);
        TimerService service = Robolectric.setupService(TimerService.class);

        service.onStartCommand(null, 0, 7);
        join("tv-timer");

        assertEquals(List.of(), pressed);
        assertEquals(7, shadowOf(service).getStopSelfId());
        assertNull(service.onBind(new Intent()));
    }

    @Test
    public void aServiceRefusedByAndroidStillTurnsTheTvOff() throws Exception {
        due(TV);
        Context refusing = new ContextWrapper(app) {
            @Override
            public ComponentName startForegroundService(Intent service) {
                throw new IllegalStateException("not allowed");
            }
        };
        slow = new CountDownLatch(1);
        due(OTHER);

        TimerService.start(refusing, OTHER);
        PowerManager.WakeLock lock = ShadowPowerManager.getLatestWakeLock();
        // Longer than the handover: this lock is the one of the work.
        ShadowSystemClock.advanceBy(Duration.ofMillis(new ScheduleLimits().handoverMs + 1));
        assertTrue(lock.isHeld());

        slow.countDown();
        join("tv-timer");
        assertEquals(List.of(OTHER), pressed);
        assertFalse(lock.isHeld());
    }

    // --- the pieces -------------------------------------------------------------------------------

    private static Intent ring(String tv) {
        return new Intent(SystemAlarm.RING, Uri.fromParts("uniover-timer", tv, null));
    }

    private Intent serviceIntent(String tv) {
        return new Intent(app, TimerService.class).putExtra("tv", tv);
    }

    /** A timer whose time is now. */
    private void due(String tv) throws TvError {
        timers.set(tv, now + 1);
        now += 1;
    }

    private void assertSetsAgain(String action) throws Exception {
        long at = now + MINUTE;
        timers.set(TV, at);
        forgetAlarms();
        now = at + 1;

        broadcast(action);

        assertEquals(at, shadowOf(alarms).peekNextScheduledAlarm().getTriggerAtMs());
        assertEquals(List.of(), told);
    }

    /** As Android does when the phone restarts or the app is replaced. */
    private void forgetAlarms() {
        new SystemAlarm(app).cancel(TV);
        assertNull(shadowOf(alarms).peekNextScheduledAlarm());
    }

    /** Sends it as the system does, and waits for the receiver to say that it is done. */
    private void broadcast(String action) throws Exception {
        BroadcastReceiver receiver = new TimerReceiver();
        app.registerReceiver(receiver, new IntentFilter(action), Context.RECEIVER_NOT_EXPORTED);
        app.sendBroadcast(new Intent(action));
        shadowOf(Looper.getMainLooper()).idle();
        assertTrue(shadowOf(receiver).wentAsync());
        shadowOf(shadowOf(receiver).getOriginalPendingResult()).getFuture().get(5, TimeUnit.SECONDS);
        join("tv-timers");
    }

    private static List<Thread> threads(String name) {
        List<Thread> found = new ArrayList<>(Thread.getAllStackTraces().keySet());
        found.removeIf(thread -> !thread.getName().equals(name));
        return found;
    }

    private static void join(String name) throws InterruptedException {
        for (Thread thread : threads(name)) {
            thread.join(5_000);
            assertFalse(thread.isAlive());
        }
    }

    private static void await(CountDownLatch latch) {
        try {
            assertTrue(latch.await(5, TimeUnit.SECONDS));
        } catch (InterruptedException e) {
            throw new AssertionError(e);
        }
    }
}
