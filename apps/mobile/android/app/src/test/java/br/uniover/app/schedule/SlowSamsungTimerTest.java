package br.uniover.app.schedule;

import static org.junit.Assert.assertEquals;

import android.os.SystemClock;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.PairedPower;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.samsung.SamsungBench;
import java.io.File;
import java.util.ArrayList;
import java.util.List;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.ConscryptMode;

/** The time of a timer comes and the Samsung TV answers slowly. The clock is the one of the test. */
@RunWith(RobolectricTestRunner.class)
@ConscryptMode(ConscryptMode.Mode.OFF)
public class SlowSamsungTimerTest {

    private static final long DUE = 1_000;
    /** What a silent opening takes with the limits of the app: the connection and then the wait for the token. */
    private static final long SILENT_OPENING = new TvLimits().connectMs + 30_000;

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final List<String> told = new ArrayList<>();
    private SamsungBench bench;
    private Timers timers;
    private int tries;

    @Before
    public void setUp() throws Exception {
        bench = new SamsungBench(folder.getRoot());
        PairedPower power = bench.power();
        timers = new Timers(
            new TimerFile(new File(folder.getRoot(), "timers"), new MemoryVault()),
            new Timers.Alarm() {
                @Override
                public void set(String tv, long at) {}

                @Override
                public void cancel(String tv) {}
            },
            new Timers.Tvs() {
                @Override
                public void check(String tv) throws TvError {
                    power.check(tv);
                }

                @Override
                public String off(String tv, Timers.Step sending) throws TvError {
                    tries++;
                    return power.off(tv, sending::run);
                }
            },
            new ScheduleLimits(),
            SystemClock::elapsedRealtime,
            SystemClock::elapsedRealtime,
            SystemClock::sleep,
            (tv, result) -> told.add(result)
        );
        timers.set(SamsungBench.ID, SystemClock.elapsedRealtime() + DUE);
        SystemClock.sleep(DUE);
    }

    @After
    public void tearDown() throws Exception {
        bench.close();
    }

    @Test
    public void aSilentTvIsTriedAgainUntilTheTimeEndsAndStaysPaired() throws Exception {
        bench.silence();
        // The app asks for the power once in each silent opening.
        bench.whenAsked = () -> SystemClock.sleep(SILENT_OPENING);
        long start = SystemClock.elapsedRealtime();
        timers.ring(SamsungBench.ID);
        assertEquals(List.of(Timer.FAILED), told);
        ScheduleLimits limits = new ScheduleLimits();
        assertEquals(limits.tryForMs - limits.tryEveryMs, SystemClock.elapsedRealtime() - start);
        assertEquals("tries, of which the last ones fall in the rest", 5, tries);
        assertEquals(2, bench.openings());

        bench.whenAsked = () -> {};
        bench.restart();
        bench.accepts();
        assertEquals("off", bench.power().off(SamsungBench.ID, () -> {}));
    }

    @Test
    public void aTvThatDoesNotTellItsPowerIsTriedAgain() throws Exception {
        // The session and the button read it.
        bench.drops.set(4);
        timers.ring(SamsungBench.ID);
        assertEquals(List.of(Timer.OFF), told);
    }
}
