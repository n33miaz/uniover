package br.uniover.app.tv.androidtv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import br.uniover.app.tv.adb.FakeAdbd;
import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvFamilies;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvPairing;
import br.uniover.app.tv.core.TvSessions;
import br.uniover.app.tv.core.TvStatus;
import java.io.File;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.util.List;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** An Android TV on loopback that the list still has at an address where nobody answers. */
public class AndroidTvMovedTest {

    private static final String TV = "tv";
    /** The rule of these tests refuses it, so a connection to it ends as one that nobody answered. */
    private static final String OLD = "127.0.0.9";
    private static final InetAddress HERE = InetAddress.getLoopbackAddress();

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final TvLimits limits = new TvLimits();
    private final AtomicInteger searches = new AtomicInteger();
    private FakeAndroidTv tv;
    private FakeAdbd adbd;
    private PairedTvs tvs;
    private AndroidTvFamily family;
    private TvSessions sessions;

    @Before
    public void setUp() throws Exception {
        tv = new FakeAndroidTv();
        adbd = new FakeAdbd();
        MemoryVault vault = new MemoryVault();
        tvs = new PairedTvs(new File(folder.getRoot(), "tvs"), vault);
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
        Dialer dialer = new Dialer(network, HERE::equals);
        family = new AndroidTvFamily(
            dialer,
            new WrappedIdentity(new File(folder.getRoot(), "identity"), vault),
            (type, search) -> {
                searches.incrementAndGet();
                search.found(null, HERE);
            },
            limits,
            tv.ports(),
            adbd.client(dialer, tvs, limits, System::currentTimeMillis),
            System::currentTimeMillis
        );
        try (TvPairing pairing = family.pair(HERE)) {
            PairedTv accepted = pairing.finish(tv.codes.poll(5, TimeUnit.SECONDS));
            // Without the hardware address there is no wake packet.
            tvs.put(new PairedTv(TV, "android", "Sala", OLD, null, accepted.data()));
        }
        tv.received.clear();
        sessions = new TvSessions(
            new TvFamilies(List.of(family)),
            tvs,
            network,
            HERE::equals,
            limits,
            System::currentTimeMillis,
            new TvSessions.Events() {
                @Override
                public void state(String id, TvStatus status) {}

                @Override
                public void pairing(String id, String phase, PairedTv paired, String error) {}
            }
        );
    }

    @After
    public void tearDown() throws Exception {
        sessions.close();
        tv.close();
        adbd.close();
    }

    private String wake() throws Exception {
        try {
            return sessions.wake(TV, true).get(20, TimeUnit.SECONDS).reachable ? "open" : "closed";
        } catch (ExecutionException e) {
            return ((TvError) e.getCause()).code;
        }
    }

    @Test
    public void theTvWithThePinnedCertificateIsFoundAgain() throws Exception {
        assertEquals("open", wake());
        assertEquals(HERE.getHostAddress(), tvs.get(TV).address());
        assertEquals(1, searches.get());
    }

    @Test
    public void aTvWithAnotherCertificateIsNotTakenForIt() throws Exception {
        limits.searchMs = 1_000;
        tvs.change(TV, now -> now.with(PairedTv.CERTIFICATE, "00"));
        assertEquals(TvError.NO_ADDRESS, wake());
        assertEquals(1, searches.get());
        assertEquals(OLD, tvs.get(TV).address());
        assertTrue("nothing was said to it", tv.received.isEmpty());
        assertTrue(tv.sessions.isEmpty());
    }

    @Test
    public void onlyThePinnedCertificateIsAProof() throws Exception {
        PairedTv paired = tvs.get(TV);
        assertTrue(family.proves(paired, HERE));
        assertFalse(family.proves(paired.with(PairedTv.CERTIFICATE, "00"), HERE));
        assertFalse(family.proves(paired.without(PairedTv.CERTIFICATE), HERE));
        assertTrue("a proof sends nothing", tv.received.isEmpty());
    }

    @Test
    public void aTvWhoseAddressShowsAnotherCertificateMayHaveMoved() throws Exception {
        PairedTv here = tvs.get(TV).withAddress(HERE.getHostAddress());
        assertTrue(family.mayHaveMoved(here.with(PairedTv.CERTIFICATE, "00")));
        assertTrue(family.isAnotherAt(here.with(PairedTv.CERTIFICATE, "00"), TimeLeft.NO_LIMIT));
        assertFalse(family.isAnotherAt(here, TimeLeft.NO_LIMIT));
    }

    /** It is off too, which alone would start a search that proves nothing. */
    @Test
    public void aTvThatOnlyNeedsANewPairingIsNotLookedFor() throws Exception {
        tvs.change(TV, now -> now.without(PairedTv.CERTIFICATE));
        try {
            sessions.wake(TV, false).get(20, TimeUnit.SECONDS);
            fail("it opened without a certificate");
        } catch (ExecutionException e) {
            assertEquals(TvError.NOT_PAIRED, ((TvError) e.getCause()).code);
        }
        assertEquals(0, searches.get());
    }

    @Test
    public void aTvThatAnswersOrRefusesWhereItWasDidNotMove() throws Exception {
        PairedTv paired = tvs.get(TV);
        assertTrue(family.mayHaveMoved(paired));
        PairedTv here = paired.withAddress(HERE.getHostAddress());
        assertFalse(family.mayHaveMoved(here));
        tv.stopService();
        assertFalse(family.mayHaveMoved(here));
    }
}
