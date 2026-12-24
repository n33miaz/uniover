package br.uniover.app.schedule;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.TvError;
import java.io.File;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** The clock, the alarm of the system and the TVs are the ones of the test; the file is a real one. */
public class TimersTest {

    private static final String SALA = "tv-sala";
    private static final String QUARTO = "tv-quarto";
    private static final long MINUTE = 60_000;

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final MemoryVault vault = new MemoryVault();
    private final ScheduleLimits limits = new ScheduleLimits();
    private final Map<String, Long> alarms = new HashMap<>();
    private final List<String> told = new ArrayList<>();
    private final FakeTvs tvs = new FakeTvs();
    private long now = 1_800_000_000_000L;
    private boolean alarmAllowed = true;
    private Timers timers;

    @Before
    public void setUp() {
        timers = started();
    }

    /** The app as it is after its process starts: only the file is left of the one before. */
    private Timers started() {
        return new Timers(
            new TimerFile(new File(folder.getRoot(), "timers"), vault),
            new Timers.Alarm() {
                @Override
                public void set(String tv, long at) throws TvError {
                    if (!alarmAllowed) {
                        throw new TvError(Timers.NO_ALARM);
                    }
                    alarms.put(tv, at);
                }

                @Override
                public void cancel(String tv) {
                    alarms.remove(tv);
                }
            },
            tvs,
            limits,
            () -> now,
            () -> now,
            ms -> now += ms,
            (tv, result) -> told.add(tv + ":" + result)
        );
    }

    /** What the TVs answer, by turn: a result, or the code of an error. After the last one the TV turns off. */
    private final class FakeTvs implements Timers.Tvs {

        final Set<String> known = new HashSet<>(Set.of(SALA, QUARTO));
        final List<String> answers = new ArrayList<>();
        final List<String> pressed = new ArrayList<>();
        /** Runs when the session is open, just before the button. */
        Runnable opened = () -> {};
        int tries;

        @Override
        public void check(String tv) throws TvError {
            if (!known.contains(tv)) {
                throw new TvError(TvError.UNKNOWN_TV);
            }
        }

        @Override
        public String off(String tv, Timers.Step sending) throws TvError {
            check(tv);
            tries++;
            String answer = answers.isEmpty() ? "off" : answers.remove(0);
            if (TvError.UNREACHABLE.equals(answer) || TvError.NOT_PAIRED.equals(answer)) {
                throw new TvError(answer);
            }
            opened.run();
            sending.run();
            if ("already_off".equals(answer)) {
                return answer;
            }
            if ("closed before the first byte".equals(answer)) {
                throw new TvError(TvError.UNREACHABLE);
            }
            pressed.add(tv);
            if ("keystore fails after the button".equals(answer)) {
                vault.failNext(1);
                return "off";
            }
            if (TvError.UNCERTAIN.equals(answer)) {
                throw new TvError(answer);
            }
            if ("crash".equals(answer)) {
                throw new Error("the process ended");
            }
            return answer;
        }
    }

    private String last(String tv) throws TvError {
        Timer last = timers.get(tv).last();
        return last == null ? null : last.state();
    }

    private static String code(org.junit.function.ThrowingRunnable work) {
        return assertThrows(TvError.class, work).code;
    }

    private long in(long minutes) {
        return now + minutes * MINUTE;
    }

    // --- set, get, cancel --------------------------------------------------------------------------

    @Test
    public void ringsOnceAtTheChosenTimeAndKeepsTheResult() throws Exception {
        long due = in(30);
        timers.set(SALA, due);
        assertEquals(Map.of(SALA, due), alarms);
        assertEquals(new Timer(SALA, due, Timer.PENDING), timers.get(SALA).active());

        now = due;
        timers.ring(SALA);
        timers.ring(SALA);
        assertEquals(List.of(SALA), tvs.pressed);
        assertEquals(List.of(SALA + ":off"), told);
        assertNull(timers.get(SALA).active());
        assertEquals(new Timer(SALA, due, Timer.OFF), timers.get(SALA).last());
        timers = started();
        assertEquals(Timer.OFF, last(SALA));
    }

    @Test
    public void refusesATimeInThePastOrMoreThanADayAhead() {
        assertEquals(TvError.INVALID, code(() -> timers.set(SALA, now)));
        assertEquals(TvError.INVALID, code(() -> timers.set(SALA, now + limits.maxAheadMs + 1)));
        assertTrue(alarms.isEmpty());
    }

    @Test
    public void refusesATvThisPhoneDidNotPair() {
        assertEquals(TvError.UNKNOWN_TV, code(() -> timers.set("another", in(15))));
        assertEquals(TvError.UNKNOWN_TV, code(() -> timers.set(null, in(15))));
    }

    @Test
    public void hasOneTimerPerTv() throws Exception {
        timers.set(SALA, in(15));
        long due = in(60);
        timers.set(SALA, due);
        assertEquals(Map.of(SALA, due), alarms);
        now = in(15);
        // The alarm of the first time, already on its way.
        timers.ring(SALA);
        assertTrue(tvs.pressed.isEmpty());
        assertEquals(due, timers.get(SALA).active().dueAt());
    }

    @Test
    public void twoTvsHaveTimersOfTheirOwn() throws Exception {
        timers.set(SALA, in(15));
        timers.set(QUARTO, in(30));
        timers.cancel(SALA);
        now = in(30);
        timers.ring(SALA);
        timers.ring(QUARTO);
        assertEquals(List.of(QUARTO), tvs.pressed);
        assertNull(last(SALA));
        assertEquals(Timer.OFF, last(QUARTO));
    }

    @Test
    public void aCancelledTimerNeverRings() throws Exception {
        timers.set(SALA, in(15));
        timers.cancel(SALA);
        timers.cancel(SALA);
        assertTrue(alarms.isEmpty());
        now = in(15);
        timers.ring(SALA);
        assertEquals(0, tvs.tries);
        assertNull(timers.get(SALA).active());
        assertTrue(told.isEmpty());
    }

    @Test
    public void keepsNothingWhenAndroidRefusesTheAlarm() throws Exception {
        alarmAllowed = false;
        assertEquals(Timers.NO_ALARM, code(() -> timers.set(SALA, in(15))));
        assertNull(timers.get(SALA).active());
    }

    // --- the alarm rings ---------------------------------------------------------------------------

    @Test
    public void aTvAlreadyOffIsASuccess() throws Exception {
        tvs.answers.add("already_off");
        timers.set(SALA, in(15));
        now = in(15);
        timers.ring(SALA);
        assertEquals(Timer.ALREADY_OFF, last(SALA));
        assertTrue(tvs.pressed.isEmpty());
    }

    @Test
    public void aTvOutOfReachIsTriedAgainWhileNothingWasSent() throws Exception {
        tvs.answers.addAll(List.of(TvError.UNREACHABLE, "closed before the first byte"));
        timers.set(SALA, in(15));
        now = in(15);
        timers.ring(SALA);
        assertEquals(3, tvs.tries);
        assertEquals(List.of(SALA), tvs.pressed);
        assertEquals(Timer.OFF, last(SALA));
    }

    @Test
    public void givesUpOnATvOutOfReachWithinTheLimit() throws Exception {
        for (int i = 0; i < 1_000; i++) {
            tvs.answers.add(TvError.UNREACHABLE);
        }
        timers.set(SALA, in(15));
        now = in(15);
        long rang = now;
        timers.ring(SALA);
        assertTrue(now - rang <= limits.tryForMs);
        assertTrue(tvs.tries > 1);
        assertEquals(Timer.FAILED, last(SALA));
    }

    @Test
    public void aRefusalOfTheTvIsNotInsistedOn() throws Exception {
        tvs.answers.add(TvError.NOT_PAIRED);
        timers.set(SALA, in(15));
        now = in(15);
        timers.ring(SALA);
        assertEquals(1, tvs.tries);
        assertEquals(Timer.FAILED, last(SALA));
    }

    @Test
    public void anUncertainSendIsNeverRepeated() throws Exception {
        for (String answer : new String[] { TvError.UNCERTAIN, "sent" }) {
            tvs.pressed.clear();
            tvs.answers.add(answer);
            long due = in(15);
            timers.set(SALA, due);
            now = due;
            timers.ring(SALA);
            timers.ring(SALA);
            assertEquals(List.of(SALA), tvs.pressed);
            assertEquals(Timer.UNCERTAIN, last(SALA));
        }
    }

    @Test
    public void aProcessThatEndedWhileSendingLeavesItUncertain() throws Exception {
        tvs.answers.add("crash");
        timers.set(SALA, in(15));
        now = in(15);
        assertThrows(Error.class, () -> timers.ring(SALA));
        timers = started();
        timers.ring(SALA);
        timers.restore(false);
        assertEquals(List.of(SALA), tvs.pressed);
        assertEquals(Timer.UNCERTAIN, last(SALA));
    }

    @Test
    public void cancellingWhileTheTvIsOpenedSendsNothing() throws Exception {
        tvs.opened = () -> {
            try {
                timers.cancel(SALA);
            } catch (TvError e) {
                throw new AssertionError(e);
            }
        };
        timers.set(SALA, in(15));
        now = in(15);
        timers.ring(SALA);
        assertTrue(tvs.pressed.isEmpty());
        assertNull(last(SALA));
        assertTrue(told.isEmpty());
    }

    @Test
    public void anAlarmThatCannotReadTheTimersPressesNothing() throws Exception {
        timers.set(SALA, in(15));
        now = in(15);
        timers = started();
        vault.failNext(1);
        assertEquals(TvError.FAILED, code(() -> timers.ring(SALA)));
        assertTrue(tvs.pressed.isEmpty());
        assertEquals(Timer.PENDING, timers.get(SALA).active().state());
    }

    @Test
    public void aSendThatCannotBeWrittenDownIsNotMade() throws Exception {
        timers.set(SALA, in(15));
        now = in(15);
        tvs.opened = () -> vault.failNext(1);
        timers.ring(SALA);
        assertTrue(tvs.pressed.isEmpty());
        assertEquals(Timer.FAILED, last(SALA));
    }

    @Test
    public void anEndThatCannotBeWrittenDownIsUncertainAndNotRepeated() throws Exception {
        tvs.answers.add("keystore fails after the button");
        timers.set(SALA, in(15));
        now = in(15);
        assertEquals(TvError.FAILED, code(() -> timers.ring(SALA)));
        timers.ring(SALA);
        assertEquals(List.of(SALA), tvs.pressed);
        assertEquals(Timer.UNCERTAIN, last(SALA));
        assertNull(timers.get(SALA).active());
    }

    // --- late, restarted, updated ------------------------------------------------------------------

    @Test
    public void anAlarmInsideTheLimitStillTurnsTheTvOff() throws Exception {
        long due = in(15);
        timers.set(SALA, due);
        now = due + limits.maxLateMs;
        timers.ring(SALA);
        assertEquals(Timer.OFF, last(SALA));
    }

    @Test
    public void aLateAlarmNeverTurnsTheTvOff() throws Exception {
        long due = in(15);
        timers.set(SALA, due);
        now = due + limits.maxLateMs + 1;
        timers.ring(SALA);
        assertEquals(0, tvs.tries);
        assertEquals(Timer.MISSED, last(SALA));
        assertEquals(List.of(SALA + ":missed"), told);
    }

    @Test
    public void triesThatPassTheLimitEndAsMissed() throws Exception {
        tvs.answers.add(TvError.UNREACHABLE);
        long due = in(15);
        timers.set(SALA, due);
        now = due + limits.maxLateMs;
        timers.ring(SALA);
        assertTrue(tvs.pressed.isEmpty());
        assertEquals(Timer.MISSED, last(SALA));
    }

    @Test
    public void aRestartSetsAgainOnlyWhatIsStillAhead() throws Exception {
        timers.set(SALA, in(5));
        long due = in(60);
        timers.set(QUARTO, due);
        alarms.clear();
        now = in(6);
        timers = started();
        timers.restore(true);
        assertEquals(Map.of(QUARTO, due), alarms);
        assertEquals(Timer.MISSED, last(SALA));
        assertEquals(List.of(SALA + ":missed"), told);
        assertEquals(0, tvs.tries);
    }

    @Test
    public void anUpdateOfTheAppSetsTheTimersAgain() throws Exception {
        long due = in(60);
        timers.set(SALA, due);
        alarms.clear();
        timers = started();
        timers.restore(false);
        assertEquals(Map.of(SALA, due), alarms);
    }

    @Test
    public void aForgottenTvLosesItsTimer() throws Exception {
        timers.set(SALA, in(15));
        timers.set(QUARTO, in(15));
        tvs.known.clear();
        timers.restore(false);
        assertTrue(alarms.isEmpty());
        now = in(15);
        timers.ring(QUARTO);
        assertNull(timers.get(QUARTO).active());
        assertTrue(told.isEmpty());
    }

    @Test
    public void theFileSaysNothingReadable() throws Exception {
        timers.set(SALA, in(15));
        String raw = new String(
            java.nio.file.Files.readAllBytes(new File(folder.getRoot(), "timers").toPath()),
            java.nio.charset.StandardCharsets.ISO_8859_1
        );
        assertFalse(raw.contains(SALA));
    }
}
