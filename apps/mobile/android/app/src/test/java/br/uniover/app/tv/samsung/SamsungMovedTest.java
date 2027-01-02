package br.uniover.app.tv.samsung;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotSame;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import android.os.SystemClock;
import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.Feature;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvFamilies;
import br.uniover.app.tv.core.TvFamily;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvSearch;
import br.uniover.app.tv.core.TvSessions;
import br.uniover.app.tv.core.TvStatus;
import java.io.IOException;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.Socket;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.ConscryptMode;

/** A Samsung TV on loopback that the list still has at an address where nobody answers. */
@RunWith(RobolectricTestRunner.class)
@ConscryptMode(ConscryptMode.Mode.OFF)
public class SamsungMovedTest {

    private static final String TV = SamsungBench.ID;
    private static final InetAddress HERE = SamsungBench.HERE;
    /** The rule of these tests refuses it, so a connection to it ends as one that nobody answered. */
    private static final String OLD = "127.0.0.9";

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final AtomicInteger searches = new AtomicInteger();
    private SamsungBench bench;
    private SamsungFamily family;
    private TvSessions sessions;

    @Before
    public void setUp() throws Exception {
        bench = new SamsungBench(folder.getRoot());
        // Without the hardware address there is no wake packet.
        PairedTv paired = bench.tvs.get(TV);
        bench.tvs.put(new PairedTv(TV, paired.family(), paired.name(), OLD, null, paired.data()));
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
        family = new SamsungFamily(
            folder.newFolder(),
            new MemoryVault(),
            new Dialer(network, HERE::equals),
            network,
            bench.limits,
            bench.options,
            bench.tvs
        );
        sessions = new TvSessions(
            new TvFamilies(List.of(searchable())),
            bench.tvs,
            network,
            HERE::equals,
            bench.limits,
            System::currentTimeMillis,
            new TvSessions.Events() {
                @Override
                public void state(String id, TvStatus status) {}

                @Override
                public void pairing(String id, String phase, PairedTv tv, String error) {}
            }
        );
    }

    @After
    public void tearDown() throws Exception {
        sessions.close();
        bench.close();
    }

    /** The family with a sweep that finds the port of the fake TV: loopback is not a network to sweep. */
    private TvFamily searchable() {
        return new TvFamily() {
            @Override
            public String id() {
                return family.id();
            }

            @Override
            public Set<Feature> features() {
                return family.features();
            }

            @Override
            public void discover(TvSearch search) {
                searches.incrementAndGet();
                family.identified(search).found(null, HERE);
            }

            @Override
            public boolean mayHaveMoved(PairedTv tv, TimeLeft left) {
                return family.mayHaveMoved(tv, left);
            }

            @Override
            public boolean isAnotherAt(PairedTv tv, TimeLeft left) {
                return family.isAnotherAt(tv, left);
            }

            @Override
            public boolean proves(PairedTv tv, InetAddress address, TimeLeft left) {
                return family.proves(tv, address, left);
            }

            @Override
            public void moved(PairedTv tv, InetAddress address) {
                family.moved(tv, address);
            }

            @Override
            public TvLink open(PairedTv tv, TvLink.Listener listener, TimeLeft left) throws TvError {
                return family.open(tv, listener, left);
            }
        };
    }

    private String wake() throws Exception {
        try {
            return sessions.wake(TV, false).get(20, TimeUnit.SECONDS).reachable ? "open" : "closed";
        } catch (ExecutionException e) {
            return ((TvError) e.getCause()).code;
        }
    }

    private void change(String key, String value) throws TvError {
        bench.tvs.change(TV, now -> now.with(key, value));
    }

    private PairedTv here() throws TvError {
        return bench.tvs.get(TV).withAddress(HERE.getHostAddress());
    }

    @Test
    public void theTvWithThePinnedCertificateIsFoundAgain() throws Exception {
        assertEquals("open", wake());
        assertEquals(HERE.getHostAddress(), bench.tvs.get(TV).address());
        assertEquals("the proof opens no channel", 1, bench.openings());
        assertTrue(bench.opening().contains("&token=" + FakeSamsungTv.TOKEN));
    }

    @Test
    public void aTvWithAnotherCertificateGetsNoToken() throws Exception {
        change(PairedTv.CERTIFICATE, "00");
        assertEquals(TvError.UNREACHABLE, wake());
        assertEquals(1, searches.get());
        assertEquals(0, bench.openings());
        assertEquals(OLD, bench.tvs.get(TV).address());
    }

    @Test
    public void theDeviceIdOnlyChoosesWhoIsAsked() throws Exception {
        PairedTv paired = bench.tvs.get(TV);
        assertTrue(family.proves(paired, HERE));
        assertFalse(family.proves(paired.with(SamsungFamily.DEVICE, "another-device"), HERE));
        assertFalse("the id alone is no proof", family.proves(paired.with(PairedTv.CERTIFICATE, "00"), HERE));
        assertFalse(family.proves(paired.without(PairedTv.CERTIFICATE), HERE));
        assertTrue("a TV paired before its id was kept", family.proves(paired.without(SamsungFamily.DEVICE), HERE));
        bench.tv.identity = "";
        assertTrue("a TV that does not say its id", family.proves(paired, HERE));
        assertEquals(0, bench.openings());
    }

    @Test
    public void aTvThatRestsIsNotLookedFor() throws Exception {
        assertTrue(family.mayHaveMoved(bench.tvs.get(TV)));
        bench.silence();
        bench.tvs.put(here());
        assertEquals(TvError.UNREACHABLE, wake());
        assertEquals(TvError.UNREACHABLE, wake());
        assertEquals(2, bench.openings());
        bench.tvs.put(here().withAddress(OLD));
        assertFalse(family.mayHaveMoved(bench.tvs.get(TV)));
        assertEquals(TvError.UNREACHABLE, wake());
        assertEquals(0, searches.get());
        SystemClock.sleep(bench.options.silentRestMs[1]);
        assertTrue(family.mayHaveMoved(bench.tvs.get(TV)));
    }

    /** It answered and stayed silent, so it may be asking: opening it again would ask once more. */
    @Test
    public void aSilentTvAtItsAddressIsNotLookedFor() throws Exception {
        bench.silence();
        bench.tvs.put(here());
        assertEquals(TvError.UNREACHABLE, wake());
        assertEquals(1, bench.openings());
        assertEquals(0, searches.get());
    }

    @Test
    public void onlyAnotherSamsungAtItsAddressIsAnother() throws Exception {
        PairedTv here = here();
        assertFalse(family.isAnotherAt(here, TimeLeft.NO_LIMIT));
        assertFalse("nobody answers", family.isAnotherAt(bench.tvs.get(TV), TimeLeft.NO_LIMIT));
        assertTrue(family.isAnotherAt(here.with(SamsungFamily.DEVICE, "another-device"), TimeLeft.NO_LIMIT));
    }

    @Test
    public void theLastPressFollowsTheTvAndTheVolumeStartsClean() throws Exception {
        InetAddress old = InetAddress.getByName(OLD);
        InetAddress neighbour = InetAddress.getByName("127.0.0.8");
        family.powerPresses.put(old, 5L);
        family.powerPresses.put(neighbour, 7L);
        SamsungVolume before = family.volume(old);
        SamsungVolume there = family.volume(HERE);
        SamsungVolume aside = family.volume(neighbour);
        family.moved(bench.tvs.get(TV), HERE);
        assertNull(family.powerPresses.get(old));
        assertEquals(Long.valueOf(5), family.powerPresses.get(HERE));
        assertEquals(Long.valueOf(7), family.powerPresses.get(neighbour));
        assertNotSame(before, family.volume(old));
        assertNotSame(there, family.volume(HERE));
        assertSame(aside, family.volume(neighbour));
    }

    /** The press seen last at the new address may be of a TV that has just left it: the newer one counts. */
    @Test
    public void anOlderPressDoesNotHideANewerOne() throws Exception {
        family.powerPresses.put(InetAddress.getByName(OLD), 5L);
        family.powerPresses.put(HERE, 9L);
        family.moved(bench.tvs.get(TV), HERE);
        assertEquals(Long.valueOf(9), family.powerPresses.get(HERE));
    }

    /** The device takes the connection that would prove who it is and says nothing. {@code end} ends the request. */
    private void aStalledProofEndsWith(Runnable end) throws Exception {
        try (ServerSocket silent = new ServerSocket(0, 1, HERE)) {
            silent.setSoTimeout(10_000);
            bench.options.remotePort = silent.getLocalPort();
            CompletableFuture<TvStatus> wake = sessions.wake(TV, true);
            try (Socket proof = silent.accept()) {
                end.run();
                // Less than the handshake may take by itself.
                proof.setSoTimeout(5_000);
                assertTrue("the phone left", ended(proof));
            }
            ExecutionException error = assertThrows(ExecutionException.class, () -> wake.get(5, TimeUnit.SECONDS));
            assertEquals(TvError.UNCERTAIN, ((TvError) error.getCause()).code);
            assertEquals(OLD, bench.tvs.get(TV).address());
        }
    }

    private static boolean ended(Socket proof) throws IOException {
        try {
            while (proof.getInputStream().read() >= 0) {
                // The start of the handshake.
            }
            return true;
        } catch (SocketTimeoutException e) {
            return false;
        } catch (SocketException e) {
            return true;
        }
    }

    @Test
    public void aStalledProofEndsWhenTheRequestRunsOutOfTime() throws Exception {
        bench.limits.turnOnMs = 1_500;
        aStalledProofEndsWith(() -> {});
    }

    @Test
    public void aStalledProofEndsWhenThePersonLeaves() throws Exception {
        aStalledProofEndsWith(sessions::cancelPending);
    }
}
