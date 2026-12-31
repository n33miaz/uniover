package br.uniover.app.tv.samsung;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvFamilies;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvSessions;
import br.uniover.app.tv.core.TvStatus;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.ConscryptMode;

/** The total time of a request to turn on, over a Samsung TV on loopback that uses it up. The time only moves here. */
@RunWith(RobolectricTestRunner.class)
@ConscryptMode(ConscryptMode.Mode.OFF)
public class SamsungTurnOnTimeTest {

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final AtomicLong now = new AtomicLong(1_000_000);
    private SamsungBench bench;

    @Before
    public void setUp() throws Exception {
        bench = new SamsungBench(folder.getRoot());
        bench.options.noticeDelayMs = 1;
        bench.options.wakeSettleMs = 0;
        // The packet has tests of its own; none leaves this computer.
        bench.limits.wakePorts = new int[0];
        bench.limits.powerOnConfirmMs = 0;
        bench.tv.powerKeyWorks = false;
        bench.tv.power = SamsungInfo.OFF;
        bench.tv.received.clear();
    }

    @After
    public void tearDown() throws Exception {
        bench.close();
    }

    private TvSessions sessions() throws Exception {
        LocalNetwork home = new LocalNetwork(InetAddress.getByName("192.168.40.23"), 24, List.of());
        NetworkAccess network = new NetworkAccess() {
            @Override
            public LocalNetwork current() {
                return home;
            }

            @Override
            public NetworkAccess snapshot() {
                return this;
            }

            @Override
            public void bind(Socket socket) {}

            @Override
            public void bind(DatagramSocket socket) {}
        };
        TvSessions.Events nobody = new TvSessions.Events() {
            @Override
            public void state(String id, TvStatus status) {}

            @Override
            public void pairing(String id, String phase, PairedTv tv, String error) {}
        };
        return new TvSessions(
            new TvFamilies(List.of(bench.family)),
            bench.tvs,
            network,
            InetAddress::isLoopbackAddress,
            bench.limits,
            now::get,
            nobody
        );
    }

    private String turnOn() throws Exception {
        try (TvSessions sessions = sessions()) {
            return sessions.wake(SamsungBench.ID, true).get(20, TimeUnit.SECONDS).turnOn;
        } catch (ExecutionException e) {
            return ((TvError) e.getCause()).code;
        }
    }

    private boolean pressed() throws Exception {
        for (String next = bench.tv.received.poll(300, TimeUnit.MILLISECONDS); next != null; next = bench.tv.received.poll()) {
            if (next.contains("KEY_POWER")) {
                return true;
            }
        }
        return false;
    }

    @Test
    public void aTvThatIsOffGetsTheKeyInsideTheTime() throws Exception {
        assertEquals("still_off", turnOn());
        assertTrue(pressed());
    }

    /** It opens at 64 s and takes the rest of the time to tell its power. */
    @Test
    public void aTvThatOpensNearTheEndGetsNoKeyAfterTheTime() throws Exception {
        now.addAndGet(64_000);
        bench.whenAsked = () -> now.addAndGet(bench.limits.turnOnMs - 64_000 + 1);
        turnOn();
        assertFalse(pressed());
    }

    @Test
    public void theKeyIsNotPressedWhenTheTimeEndsBeforeIt() throws Exception {
        try (TvLink link = bench.open()) {
            bench.whenAsked = () -> now.addAndGet(100);
            link.powerOn(new TimeLeft(now::get, now.get() + 100));
        }
        assertFalse(pressed());
    }

    /** The TV holds the opening, which alone may take more than half a minute. */
    @Test(timeout = 20_000)
    public void theOpeningEndsWithTheTimeAndDoesNotCountAsASilentTv() throws Exception {
        bench.answers(FakeSamsungTv.Allow.SILENCE);
        bench.tv.power = "on";
        bench.whenAsked = () -> now.addAndGet(26_000);
        for (int i = 0; i < bench.options.silentOpenings; i++) {
            TimeLeft left = new TimeLeft(now::get, now.get() + 26_000);
            TvError error = assertThrows(
                TvError.class,
                () -> bench.family.open(bench.tvs.get(SamsungBench.ID), SamsungBench.NOBODY, left)
            );
            assertEquals(TvError.UNREACHABLE, error.code);
        }
        bench.accepts();
        assertEquals("the TV has no rest to wait for", "open", bench.result());
    }

    @Test
    public void withNoTimeLeftNothingIsOpened() {
        TimeLeft none = new TimeLeft(now::get, now.get());
        assertThrows(TvError.class, () -> bench.family.open(bench.tvs.get(SamsungBench.ID), SamsungBench.NOBODY, none));
        assertEquals(0, bench.openings());
    }

    private static boolean reads() {
        return Thread.getAllStackTraces().keySet().stream().anyMatch(thread -> thread.getName().equals("tv-samsung-read"));
    }

    /** The TV takes the session, stays in standby and nobody else uses it. */
    @Test(timeout = 20_000)
    public void theSessionOfATvThatNeverTurnsOnEndsWithTheTime() throws Exception {
        for (int i = 0; i < 100 && reads(); i++) {
            Thread.sleep(10);
        }
        bench.limits.turnOnMs = 1_500;
        bench.options.wakeSettleMs = 8_000;
        try (TvSessions sessions = sessions()) {
            CompletableFuture<TvStatus> wake = sessions.wake(SamsungBench.ID, true);
            assertNotNull(bench.opening());
            ExecutionException error = assertThrows(ExecutionException.class, () -> wake.get(5, TimeUnit.SECONDS));
            assertEquals(TvError.UNCERTAIN, ((TvError) error.getCause()).code);
            assertFalse(sessions.list().get(0).status().reachable);
            for (int i = 0; i < 100 && (reads() || !bench.tv.left()); i++) {
                Thread.sleep(10);
            }
            assertFalse("the reader ended", reads());
            assertTrue("the TV saw the end of the connection", bench.tv.left());
        }
        assertFalse(pressed());
    }
}
