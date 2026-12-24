package br.uniover.app.schedule;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.TvError;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.Test;

/** The clock, the alarm of the system, the notification and the screen are the ones of the test. */
public class RestReminderTest {

    private static final Path TRAINING = Path.of("../../../web/src/app/modules/training");
    private static final long SECOND = 1_000;
    private static final long MINUTE = 60 * SECOND;

    private final RestLimits limits = new RestLimits();
    private long now = 1_800_000_000_000L;
    private boolean onScreen;
    private boolean alarmAllowed = true;
    private Long alarm;
    private int shown;
    private boolean showing;
    private final RestReminder reminder = new RestReminder(
        new RestReminder.Alarm() {
            @Override
            public void set(long at) throws TvError {
                if (!alarmAllowed) {
                    throw new TvError(Timers.NO_ALARM);
                }
                alarm = at;
            }

            @Override
            public void cancel() {
                alarm = null;
            }
        },
        new RestReminder.Notice() {
            @Override
            public void show() {
                shown++;
                showing = true;
            }

            @Override
            public void clear() {
                showing = false;
            }
        },
        limits,
        () -> now,
        () -> onScreen
    );

    /** Time passes until {@code late} ms after the alarm, which then rings. */
    private void ring(long late) {
        long at = alarm;
        alarm = null;
        now = at + late;
        reminder.ring(at);
    }

    @Test
    public void announcesTheEndOfARest() throws Exception {
        long end = now + 90 * SECOND;
        reminder.set(end);
        assertEquals(Long.valueOf(end), alarm);
        assertEquals(0, shown);
        ring(0);
        assertEquals(1, shown);
        assertTrue(showing);
    }

    @Test
    public void moreTimeTakesThePlaceOfTheAlarm() throws Exception {
        reminder.set(now + 30 * SECOND);
        reminder.set(now + 45 * SECOND);
        assertEquals(Long.valueOf(now + 45 * SECOND), alarm);
        ring(0);
        assertEquals(1, shown);
    }

    @Test
    public void aSkippedRestHasNoAlarm() throws Exception {
        reminder.set(now + 30 * SECOND);
        reminder.cancel();
        assertNull(alarm);
        // Nothing waits: still fine.
        reminder.cancel();
    }

    @Test
    public void theNextRestAndTheEndOfTheWorkoutTakeTheNoticeAway() throws Exception {
        reminder.set(now + 30 * SECOND);
        ring(0);
        reminder.set(now + 60 * SECOND);
        assertEquals(false, showing);
        ring(0);
        assertEquals(true, showing);
        reminder.cancel();
        assertEquals(false, showing);
    }

    @Test
    public void tellsNothingWhileTheAppIsOnTheScreen() throws Exception {
        reminder.set(now + 30 * SECOND);
        onScreen = true;
        ring(0);
        assertEquals(0, shown);
    }

    @Test
    public void openingTheAppTakesTheNoticeAwayAndKeepsTheAlarm() throws Exception {
        reminder.set(now + 30 * SECOND);
        ring(0);
        reminder.opened();
        assertEquals(false, showing);

        reminder.set(now + 30 * SECOND);
        reminder.opened();
        assertEquals(Long.valueOf(now + 30 * SECOND), alarm);
    }

    @Test
    public void dropsALateAlarm() throws Exception {
        reminder.set(now + 30 * SECOND);
        ring(limits.maxLateMs);
        assertEquals(1, shown);
        reminder.set(now + 30 * SECOND);
        ring(limits.maxLateMs + 1);
        assertEquals(1, shown);
        assertEquals(MINUTE, limits.maxLateMs);
    }

    @Test
    public void refusesAnInstantOutOfRangeAndForgetsTheRestBefore() throws Exception {
        assertEquals(30 * MINUTE, limits.maxAheadMs);
        reminder.set(now + limits.maxAheadMs);
        for (long at : new long[] { now, now - 1, now + limits.maxAheadMs + 1, Long.MIN_VALUE, Long.MAX_VALUE }) {
            reminder.set(now + MINUTE);
            assertEquals(TvError.INVALID, assertThrows(TvError.class, () -> reminder.set(at)).code);
            assertNull(alarm);
        }
    }

    @Test
    public void saysWhenAndroidRefusesTheAlarm() {
        alarmAllowed = false;
        assertEquals(Timers.NO_ALARM, assertThrows(TvError.class, () -> reminder.set(now + MINUTE)).code);
    }

    /** Android's pattern starts with a wait; the rest is the one the page vibrates with. */
    @Test
    public void vibratesAndSpeaksLikeThePage() throws Exception {
        Matcher web = Pattern.compile("REST_VIBRATION: readonly number\\[] = \\[([\\d, ]+)]").matcher(
            read("data/session-live/rest-alert.ts")
        );
        assertTrue(web.find());
        long[] page = Arrays.stream(web.group(1).split(",")).map(String::trim).mapToLong(Long::parseLong).toArray();
        long[] notice = RestNotices.VIBRATION;
        assertEquals(0, notice[0]);
        assertArrayEquals(page, Arrays.copyOfRange(notice, 1, notice.length));
        assertTrue(read("today/rest-card.ts").contains("\"@@training.live.rest-over\">" + RestNotices.TITLE + "<"));
    }

    @Test
    public void opensAPageOfTheWorkout() throws Exception {
        assertTrue(UniOverRest.WORKOUT.startsWith("/treino/"));
        String route = UniOverRest.WORKOUT.substring("/treino/".length());
        assertTrue(read("training.routes.ts").contains("path: '" + route + "'"));
    }

    private static String read(String file) throws Exception {
        return new String(Files.readAllBytes(TRAINING.resolve(file)), StandardCharsets.UTF_8);
    }
}
