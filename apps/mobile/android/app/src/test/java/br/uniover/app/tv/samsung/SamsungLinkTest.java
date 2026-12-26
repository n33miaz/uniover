package br.uniover.app.tv.samsung;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvState;
import java.io.IOException;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.ConscryptMode;

/** The life of a session: it opens, is refused, is lost, is closed and opens again. Its commands are in SamsungFamilyTest. */
@RunWith(RobolectricTestRunner.class)
@ConscryptMode(ConscryptMode.Mode.OFF)
public class SamsungLinkTest {

    private static final String END = "the session ended";

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    /** What the listener of the sessions heard, in order. */
    private final BlockingQueue<Object> heard = new LinkedBlockingQueue<>();
    private final TvLink.Listener listener = new TvLink.Listener() {
        @Override
        public void onState(TvState state) {
            heard.add(state);
        }

        @Override
        public void onClosed(TvError why) {
            heard.add(why == null ? END : why);
        }
    };
    private SamsungBench bench;

    @Before
    public void setUp() throws Exception {
        bench = new SamsungBench(folder.getRoot());
    }

    @After
    public void tearDown() throws Exception {
        bench.close();
    }

    private TvLink open() throws TvError {
        return bench.family.open(bench.tvs.get(SamsungBench.ID), listener);
    }

    private static <T> T next(BlockingQueue<T> queue) throws InterruptedException {
        T value = queue.poll(5, TimeUnit.SECONDS);
        assertNotNull("nothing arrived", value);
        return value;
    }

    /** The two readings of an opening arrive one by one, in this order: the power and then the volume. */
    private void hearsTheOpening(int volume) throws InterruptedException {
        assertEquals(new TvState("on", null, null), next(heard));
        assertEquals(new TvState("on", null, volume), next(heard));
    }

    private void takesAKey(TvLink link) throws Exception {
        link.key("OK", TvLink.Direction.SHORT);
        assertEquals(
            "KEY_ENTER",
            new JSONObject(next(bench.tv.received)).getJSONObject("params").getString("DataOfCmd")
        );
    }

    @Test
    public void anOpeningTellsThePowerAndTheVolumeOfTheTv() throws Exception {
        try (TvLink link = open()) {
            assertTrue(link.isOpen());
            hearsTheOpening(17);
            takesAKey(link);
        }
    }

    @Test
    public void aRefusedOpeningTellsNothingAndLeavesNoConnection() throws Exception {
        bench.answers(FakeSamsungTv.Allow.REFUSE);
        assertEquals(TvError.NOT_PAIRED, assertThrows(TvError.class, this::open).code);
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        assertThrows(IOException.class, () -> {
            // The fake writes until it learns that the phone left.
            while (System.nanoTime() < until) {
                bench.tv.frame(0x89, "still there?");
            }
        });
        assertTrue(heard.isEmpty());
    }

    @Test
    public void aLostConnectionEndsTheSessionOnceAndAnotherMayOpen() throws Exception {
        TvLink lost = open();
        hearsTheOpening(17);
        bench.tv.cut();
        assertEquals(END, next(heard));
        assertFalse(lost.isOpen());
        assertEquals(
            TvError.UNREACHABLE,
            assertThrows(TvError.class, () -> lost.key("OK", TvLink.Direction.SHORT)).code
        );
        lost.close();
        try (TvLink again = open()) {
            // The first thing heard is of the new session: the lost one did not end twice.
            hearsTheOpening(17);
            takesAKey(again);
        }
    }

    @Test
    public void aClosedSessionEndsOnceAndTakesNoCommand() throws Exception {
        TvLink link = open();
        hearsTheOpening(17);
        link.close();
        link.close();
        assertFalse(link.isOpen());
        assertEquals(END, next(heard));
        assertEquals(
            TvError.UNREACHABLE,
            assertThrows(TvError.class, () -> link.key("OK", TvLink.Direction.SHORT)).code
        );
        assertTrue(heard.isEmpty());
        assertTrue(bench.tv.received.isEmpty());
    }

    @Test
    public void openingAgainUsesTheSameTokenAndReadsTheTvAnew() throws Exception {
        TvLink first = open();
        hearsTheOpening(17);
        first.close();
        assertEquals(END, next(heard));
        bench.tv.volume = 30;
        // Closing the old session again does not touch the new one.
        try (TvLink second = open()) {
            first.close();
            hearsTheOpening(30);
            assertTrue(second.isOpen());
            takesAKey(second);
        }
        for (int opening = 0; opening < 2; opening++) {
            assertTrue(bench.opening().endsWith("&token=" + FakeSamsungTv.TOKEN + " HTTP/1.1"));
        }
        assertEquals(0, bench.openings());
    }
}
