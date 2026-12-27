package br.uniover.app.schedule;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;
import static org.robolectric.Shadows.shadowOf;

import android.app.AlarmManager;
import android.app.Application;
import android.app.PendingIntent;
import android.content.ComponentName;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import br.uniover.app.tv.core.TvError;
import java.util.List;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.shadows.ShadowAlarmManager;
import org.robolectric.util.ReflectionHelpers;

@RunWith(RobolectricTestRunner.class)
public class ExactAlarmsTest {

    private static final long AT = 1_800_000_000_000L;
    private static final String RING = "br.uniover.app.RING";

    private Application app;
    private AlarmManager manager;
    private ExactAlarms alarms;

    private final ExactAlarms.Kind exact = (to, ringing) -> to.setExact(AlarmManager.RTC_WAKEUP, AT, ringing);

    @Before
    public void setUp() {
        app = RuntimeEnvironment.getApplication();
        manager = app.getSystemService(AlarmManager.class);
        ShadowAlarmManager.setCanScheduleExactAlarms(true);
        alarms = new ExactAlarms(app);
    }

    @Test
    public void handsTheKindTheManagerOfAndroidAndTheRinging() throws TvError {
        PendingIntent ringing = ringing("tv:sala");

        alarms.set(ringing, (to, what) -> {
            assertSame(manager, to);
            assertSame(ringing, what);
            exact.set(to, what);
        });

        assertEquals(1, scheduled().size());
        assertEquals(ringing, scheduled().get(0).operation);
    }

    @Test
    public void refusesWithoutTheLeaveAndSetsNothing() {
        ShadowAlarmManager.setCanScheduleExactAlarms(false);

        TvError error = assertThrows(
            TvError.class,
            () -> alarms.set(ringing("tv:sala"), (to, what) -> fail("must not be set"))
        );

        assertEquals(Timers.NO_ALARM, error.code);
        assertTrue(scheduled().isEmpty());
    }

    @Test
    public void asksForTheLeaveFromAndroid12On() {
        ShadowAlarmManager.setCanScheduleExactAlarms(false);

        onSdk(Build.VERSION_CODES.S, () -> {
            TvError error = assertThrows(TvError.class, () -> alarms.set(ringing("tv:sala"), exact));
            assertEquals(Timers.NO_ALARM, error.code);
        });

        assertTrue(scheduled().isEmpty());
    }

    @Test
    public void needsNoLeaveBeforeAndroid12() {
        ShadowAlarmManager.setCanScheduleExactAlarms(false);

        onSdk(Build.VERSION_CODES.R, () -> alarms.set(ringing("tv:sala"), exact));

        assertEquals(1, scheduled().size());
    }

    @Test
    public void tellsOfALeaveTakenBackWhileSetting() {
        TvError error = assertThrows(
            TvError.class,
            () -> alarms.set(ringing("tv:sala"), (to, what) -> {
                throw new SecurityException();
            })
        );

        assertEquals(Timers.NO_ALARM, error.code);
    }

    @Test
    public void letsOtherFailuresThrough() {
        IllegalStateException failure = new IllegalStateException();

        assertSame(failure, assertThrows(
            IllegalStateException.class,
            () -> alarms.set(ringing("tv:sala"), (to, what) -> {
                throw failure;
            })
        ));
    }

    @Test
    public void replacesTheAlarmOfTheSameRinging() throws TvError {
        alarms.set(ringing("tv:sala"), exact);
        alarms.set(ringing("tv:sala"), (to, what) -> to.setExact(AlarmManager.RTC_WAKEUP, AT + 1, what));

        assertEquals(1, scheduled().size());
        assertEquals(AT + 1, scheduled().get(0).getTriggerAtMs());
    }

    @Test
    public void cancelsOnlyTheAlarmOfThatRinging() throws TvError {
        alarms.set(ringing("tv:sala"), exact);
        alarms.set(ringing("tv:quarto"), exact);

        alarms.cancel(ringing("tv:sala"));

        assertEquals(1, scheduled().size());
        assertEquals(ringing("tv:quarto"), scheduled().get(0).operation);
    }

    @Test
    public void cancellingWhatWasNeverSetLeavesTheRest() throws TvError {
        alarms.set(ringing("tv:sala"), exact);

        alarms.cancel(ringing("tv:quarto"));

        assertEquals(1, scheduled().size());
    }

    @Test
    public void ringsAsAnImmutableBroadcastToTheReceiver() {
        PendingIntent ringing = ringing("tv:sala");

        assertTrue(shadowOf(ringing).isBroadcastIntent());
        assertEquals(
            new ComponentName(app, TimerReceiver.class),
            shadowOf(ringing).getSavedIntent().getComponent()
        );
        assertEquals(
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT,
            shadowOf(ringing).getFlags()
        );
    }

    @Test
    public void tellsAlarmsApartByActionAddressAndReceiver() {
        PendingIntent ringing = ringing("tv:sala");

        assertNotEquals(ringing, ringing("tv:quarto"));
        assertNotEquals(
            ringing,
            alarms.ringing(TimerReceiver.class, new Intent("other", Uri.parse("tv:sala")))
        );
        assertNotEquals(
            ringing,
            alarms.ringing(RestReceiver.class, new Intent(RING, Uri.parse("tv:sala")))
        );
    }

    @Test
    public void keepsOneRingingWhateverTheExtrasAndCarriesTheLatest() {
        PendingIntent first = alarms.ringing(TimerReceiver.class, new Intent(RING).putExtra("at", 1L));
        PendingIntent second = alarms.ringing(TimerReceiver.class, new Intent(RING).putExtra("at", 2L));

        assertEquals(first, second);
        assertEquals(2L, shadowOf(second).getSavedIntent().getLongExtra("at", 0));
    }

    private PendingIntent ringing(String address) {
        return alarms.ringing(TimerReceiver.class, new Intent(RING, Uri.parse(address)));
    }

    private List<ShadowAlarmManager.ScheduledAlarm> scheduled() {
        return shadowOf(manager).getScheduledAlarms();
    }

    private interface Action {
        void run() throws TvError;
    }

    private static void onSdk(int sdk, Action action) {
        int real = Build.VERSION.SDK_INT;
        ReflectionHelpers.setStaticField(Build.VERSION.class, "SDK_INT", sdk);
        try {
            action.run();
        } catch (TvError e) {
            throw new AssertionError(e.code, e);
        } finally {
            ReflectionHelpers.setStaticField(Build.VERSION.class, "SDK_INT", real);
        }
    }
}
