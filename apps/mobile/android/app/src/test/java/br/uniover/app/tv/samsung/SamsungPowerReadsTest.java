package br.uniover.app.tv.samsung;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvState;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.ConscryptMode;

/** Turning off a TV whose HTTP side fails for a while. */
@RunWith(RobolectricTestRunner.class)
@ConscryptMode(ConscryptMode.Mode.OFF)
public class SamsungPowerReadsTest {

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private SamsungBench bench;
    private TvLink link;

    @Before
    public void setUp() throws Exception {
        bench = new SamsungBench(folder.getRoot());
        CountDownLatch told = new CountDownLatch(1);
        link = bench.family.open(
            bench.tvs.get(SamsungBench.ID),
            new TvLink.Listener() {
                @Override
                public void onState(TvState state) {
                    if ("on".equals(state.power())) {
                        told.countDown();
                    }
                }

                @Override
                public void onClosed(TvError why) {}
            }
        );
        // The session reads the power once by itself.
        assertTrue(told.await(5, TimeUnit.SECONDS));
    }

    @After
    public void tearDown() throws Exception {
        link.close();
        bench.close();
    }

    private String refused() {
        return assertThrows(TvError.class, link::powerOff).code;
    }

    @Test
    public void oneFailedReadingDoesNotKeepTheTvOn() throws Exception {
        bench.drops.set(1);
        assertEquals("off", link.powerOff());
        assertEquals(1, bench.dropped.get());
        assertEquals(1, bench.tv.received.size());
    }

    @Test
    public void withoutAnyReadingNothingIsSent() {
        bench.drops.set(Integer.MAX_VALUE);
        assertEquals(TvError.UNREACHABLE, refused());
        assertEquals(bench.options.powerReads, bench.dropped.get());
        assertTrue(bench.tv.received.isEmpty());
    }

    /** "Nothing was sent" would let another path press the button, and that turns the TV on again. */
    @Test
    public void rightAfterThePressAFailedReadingIsStillUncertain() throws Exception {
        bench.tv.powerKeyWorks = false;
        bench.limits.powerOffConfirmMs = 0;
        assertEquals("sent", link.powerOff());
        bench.drops.set(Integer.MAX_VALUE);
        assertEquals(TvError.UNCERTAIN, refused());
    }
}
