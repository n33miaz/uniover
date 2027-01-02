package br.uniover.app.tv.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BooleanSupplier;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** A paired TV that got another address, with a family that has no network. The time only moves when a test moves it. */
public class TvFindAgainTest {

    private static final String TV = "tv";
    private static final String OLD = "192.168.40.50";
    private static final String NEW = "192.168.40.77";
    private static final String OTHER = "192.168.40.78";

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final AtomicLong now = new AtomicLong(1_000_000);
    private final TvLimits limits = new TvLimits();
    private final MovingTv family = new MovingTv();
    private volatile LocalNetwork network = AddressRulesTest.network("192.168.40.23", 24, "192.168.40.1");
    private PairedTvs tvs;
    private TvSessions sessions;

    /** A family whose only TV is at {@link #at}. */
    private final class MovingTv implements TvFamily {

        final AtomicInteger searches = new AtomicInteger();
        final List<String> opened = Collections.synchronizedList(new ArrayList<>());
        final List<String> asked = Collections.synchronizedList(new ArrayList<>());
        final List<String> moves = Collections.synchronizedList(new ArrayList<>());
        volatile List<String> answering = List.of(OTHER, NEW);
        volatile String at = NEW;
        /** Where the TV proves itself when that is not {@link #at}. */
        volatile String provesAt;
        volatile TvError error = new TvError(TvError.UNREACHABLE);
        volatile boolean leftItsAddress = true;
        volatile boolean anotherAtItsAddress;
        volatile boolean startsAfterOneTry;
        /** How long each try to open a TV that is not there takes. */
        volatile long openMs;
        /** The search reports nothing and waits to be stopped. */
        volatile boolean endless;
        final CountDownLatch stopped = new CountDownLatch(1);

        @Override
        public String id() {
            return "android";
        }

        @Override
        public Set<Feature> features() {
            return Set.of(Feature.KEY, Feature.WAKE);
        }

        @Override
        public void discover(TvSearch search) {
            searches.incrementAndGet();
            if (!endless) {
                answering.forEach(address -> search.found(null, AddressRulesTest.ip(address)));
                return;
            }
            while (!search.stopped()) {
                pause();
            }
            // Too late: nobody waits for it any more.
            search.found(null, AddressRulesTest.ip(NEW));
            stopped.countDown();
        }

        @Override
        public boolean mayHaveMoved(PairedTv tv) {
            return leftItsAddress;
        }

        @Override
        public boolean isAnotherAt(PairedTv tv, TimeLeft left) {
            return anotherAtItsAddress;
        }

        @Override
        public boolean proves(PairedTv tv, InetAddress address) {
            asked.add(address.getHostAddress());
            return address.getHostAddress().equals(provesAt == null ? at : provesAt);
        }

        @Override
        public void moved(PairedTv tv, InetAddress address) {
            moves.add(tv.address() + ">" + address.getHostAddress());
        }

        @Override
        public TvLink open(PairedTv tv, TvLink.Listener listener, TimeLeft left) throws TvError {
            opened.add(tv.address());
            if (!tv.address().equals(at)) {
                now.addAndGet(openMs);
                if (startsAfterOneTry) {
                    at = tv.address();
                }
                throw error;
            }
            return new TvLink() {
                @Override
                public PairedTv tv() {
                    return tv;
                }

                @Override
                public boolean isOpen() {
                    return true;
                }

                @Override
                public void key(String key, Direction direction) {}

                @Override
                public void close() {}
            };
        }
    }

    @Before
    public void setUp() throws Exception {
        tvs = new PairedTvs(new File(folder.getRoot(), "tvs"), new MemoryVault());
        tvs.put(new PairedTv(TV, "android", "Sala", OLD, "02:00:5E:10:20:30", Map.of("kept", "yes")));
        sessions = new TvSessions(
            new TvFamilies(List.of(family)),
            tvs,
            new NetworkAccess() {
                @Override
                public LocalNetwork current() {
                    return network;
                }

                @Override
                public NetworkAccess snapshot() {
                    return network == null ? null : this;
                }

                @Override
                public void bind(Socket socket) {}

                @Override
                public void bind(DatagramSocket socket) {}
            },
            address -> AddressRules.allows(address, network),
            limits,
            now::get,
            new TvSessions.Events() {
                @Override
                public void state(String id, TvStatus status) {}

                @Override
                public void pairing(String id, String phase, PairedTv tv, String error) {}
            }
        );
        sessions.wakeSockets = () ->
            new DatagramSocket() {
                @Override
                public void send(DatagramPacket packet) {}
            };
    }

    @After
    public void tearDown() {
        sessions.close();
    }

    private static void pause() {
        try {
            Thread.sleep(1);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private static void until(BooleanSupplier done) {
        for (int i = 0; i < 10_000 && !done.getAsBoolean(); i++) {
            pause();
        }
        assertTrue(done.getAsBoolean());
    }

    private static String code(CompletableFuture<?> answer) throws Exception {
        try {
            answer.get(10, TimeUnit.SECONDS);
            return "ok";
        } catch (ExecutionException e) {
            return ((TvError) e.getCause()).code;
        }
    }

    private String open() throws Exception {
        return code(sessions.wake(TV, false));
    }

    private String address() throws TvError {
        return tvs.get(TV).address();
    }

    @Test
    public void aTvThatProvesItselfAtAnotherAddressIsOpenedAndStoredThere() throws Exception {
        assertTrue(sessions.wake(TV, false).get(10, TimeUnit.SECONDS).reachable);
        assertEquals(new PairedTv(TV, "android", "Sala", NEW, "02:00:5E:10:20:30", Map.of("kept", "yes")), tvs.get(TV));
        assertEquals(List.of(OLD, NEW), family.opened);
        assertEquals(List.of(OLD + ">" + NEW), family.moves);
        assertEquals(1, family.searches.get());
    }

    @Test
    public void aKeyFindsTheTvToo() throws Exception {
        assertEquals("ok", code(sessions.key(TV, "OK", TvLink.Direction.SHORT, limits.keyMaxAgeMs)));
        assertEquals(NEW, address());
    }

    @Test
    public void aDeviceThatDoesNotProveItIsNeitherOpenedNorStored() throws Exception {
        family.answering = List.of(OTHER);
        assertEquals(TvError.UNREACHABLE, open());
        assertEquals(List.of(OTHER), family.asked);
        assertEquals(List.of(OLD), family.opened);
        assertEquals(OLD, address());
        assertTrue(family.moves.isEmpty());
    }

    @Test
    public void anAddressOutsideTheHomeNetworkIsNotAsked() throws Exception {
        family.answering = List.of("8.8.8.8", "192.168.40.1", "192.168.41.77", NEW);
        assertEquals("ok", open());
        assertEquals(List.of(NEW), family.asked);
    }

    /** Another opening right after the one that failed could make the TV ask again. */
    @Test
    public void aTvThatAnswersAgainWhereItWasIsNotOpenedByTheSearch() throws Exception {
        family.answering = List.of(OLD);
        family.at = NEW;
        family.provesAt = OLD;
        assertEquals(TvError.UNREACHABLE, open());
        assertEquals(List.of(OLD), family.asked);
        assertEquals(List.of(OLD), family.opened);
        assertTrue(family.moves.isEmpty());
    }

    @Test
    public void onlyATvThatDoesNotAnswerIsLookedFor() throws Exception {
        for (TvError error : List.of(
            new TvError(TvError.UNREACHABLE, true, false),
            new TvError(TvError.NOT_PAIRED),
            new TvError(TvError.FAILED),
            new TvError(TvError.UNCERTAIN)
        )) {
            family.error = error;
            assertEquals(error.code, open());
        }
        assertEquals(0, family.searches.get());
    }

    @Test
    public void aTvWhoseAddressWentToAnotherDeviceIsLookedFor() throws Exception {
        family.error = new TvError(TvError.NOT_PAIRED);
        family.anotherAtItsAddress = true;
        assertEquals("ok", open());
        assertEquals(1, family.searches.get());
        assertEquals(NEW, address());
    }

    @Test
    public void aTvThatIsThereOrRestsIsNotLookedFor() throws Exception {
        family.leftItsAddress = false;
        assertEquals(TvError.UNREACHABLE, open());
        assertEquals(TvError.UNREACHABLE, whileTimePasses(sessions.wake(TV, true)));
        assertEquals(0, family.searches.get());
    }

    @Test
    public void withoutTheHomeNetworkThereIsNoSearch() throws Exception {
        network = null;
        assertEquals(TvError.NO_NETWORK, open());
        assertEquals(0, family.searches.get());
    }

    @Test
    public void aTvThatIsOffIsNotLookedForOnEachTap() throws Exception {
        family.answering = List.of();
        for (int tap = 0; tap < 5; tap++) {
            assertEquals(TvError.UNREACHABLE, open());
        }
        assertEquals(1, family.searches.get());
        now.addAndGet(limits.findAgainGapMs - 1);
        assertEquals(TvError.UNREACHABLE, open());
        assertEquals(1, family.searches.get());
        now.addAndGet(1);
        family.answering = List.of(NEW);
        assertEquals("ok", open());
        assertEquals(2, family.searches.get());
    }

    @Test
    public void theSearchEndsAtItsLimit() throws Exception {
        family.endless = true;
        CompletableFuture<TvStatus> wake = sessions.wake(TV, false);
        until(() -> family.searches.get() == 1);
        now.addAndGet(limits.searchMs);
        assertEquals(TvError.UNREACHABLE, code(wake));
        assertTrue(family.stopped.await(10, TimeUnit.SECONDS));
        assertEquals("what came late is not asked", List.of(), family.asked);
        assertEquals(OLD, address());
    }

    @Test
    public void thePauseCountsFromTheEndOfTheSearch() throws Exception {
        family.endless = true;
        CompletableFuture<TvStatus> wake = sessions.wake(TV, false);
        until(() -> family.searches.get() == 1);
        now.addAndGet(limits.searchMs);
        assertEquals(TvError.UNREACHABLE, code(wake));
        now.addAndGet(limits.findAgainGapMs - 1);
        assertEquals(TvError.UNREACHABLE, open());
        assertEquals(1, family.searches.get());
    }

    // --- turning on -----------------------------------------------------------------------------

    private String whileTimePasses(CompletableFuture<?> answer) throws Exception {
        for (int i = 0; i < 20_000 && !answer.isDone(); i++) {
            now.addAndGet(20);
            pause();
        }
        return code(answer);
    }

    @Test
    public void turningOnFindsATvThatMoved() throws Exception {
        // This TV never says that it is on, and the clock here runs faster than the wait for it.
        limits.powerOnConfirmMs = 100;
        family.openMs = 5_000;
        assertEquals("ok", whileTimePasses(sessions.wake(TV, true)));
        assertEquals(NEW, address());
        assertEquals(1, family.searches.get());
    }

    @Test
    public void oneWakeLooksOnceAtMost() throws Exception {
        limits.findAgainGapMs = 0;
        family.openMs = 5_000;
        family.answering = List.of();
        long start = now.get();
        assertEquals(TvError.UNREACHABLE, whileTimePasses(sessions.wake(TV, true)));
        assertTrue(now.get() - start >= limits.wakeWaitMs);
        assertTrue(family.opened.size() > 1);
        assertEquals(1, family.searches.get());
    }

    /** The search would only hold the tries of a TV that is starting where it always was. */
    @Test
    public void aTvThatStartsSoonIsNotLookedFor() throws Exception {
        // This TV never says that it is on, and the clock here runs faster than the wait for it.
        limits.powerOnConfirmMs = 100;
        // Far from the end of the wait, however slow this computer is.
        limits.wakeWaitMs = 10 * 60_000;
        family.startsAfterOneTry = true;
        assertEquals("ok", whileTimePasses(sessions.wake(TV, true)));
        assertEquals(0, family.searches.get());
        assertEquals(OLD, address());
    }

    // --- what ends the search -------------------------------------------------------------------

    private void endsTheSearch(Runnable leave) throws Exception {
        family.endless = true;
        CompletableFuture<TvStatus> wake = sessions.wake(TV, false);
        until(() -> family.searches.get() == 1);
        leave.run();
        assertNotEquals("ok", code(wake));
        assertTrue(family.stopped.await(10, TimeUnit.SECONDS));
        assertEquals(List.of(), family.asked);
        assertTrue(family.moves.isEmpty());
    }

    @Test
    public void leavingThePageEndsTheSearch() throws Exception {
        endsTheSearch(() -> sessions.cancelPending());
        assertEquals(OLD, address());
    }

    @Test
    public void hidingTheAppEndsTheSearch() throws Exception {
        endsTheSearch(() -> sessions.setVisible(false));
        assertEquals(OLD, address());
    }

    @Test
    public void anotherNetworkEndsTheSearch() throws Exception {
        endsTheSearch(() -> sessions.networkChanged());
        assertEquals(OLD, address());
    }

    @Test
    public void anotherCommandEndsTheSearchAndStartsNoOther() throws Exception {
        endsTheSearch(() -> sessions.text(TV, "a"));
        assertEquals(TvError.UNREACHABLE, open());
        assertEquals(1, family.searches.get());
        assertEquals(OLD, address());
    }

    @Test
    public void forgettingTheTvEndsTheSearch() throws Exception {
        endsTheSearch(() -> sessions.forget(TV));
        until(() -> {
            try {
                return tvs.get(TV) == null;
            } catch (TvError e) {
                return false;
            }
        });
    }

    @Test
    public void thePageThatOnlyOpensTheRemoteDoesNotEndTheSearch() throws Exception {
        family.endless = true;
        CompletableFuture<TvStatus> first = sessions.wake(TV, false);
        until(() -> family.searches.get() == 1);
        CompletableFuture<TvStatus> second = sessions.wake(TV, false);
        assertEquals(1, family.stopped.getCount());
        now.addAndGet(limits.searchMs);
        assertEquals(TvError.UNREACHABLE, code(first));
        assertEquals(TvError.UNREACHABLE, code(second));
        assertEquals(1, family.searches.get());
    }
}
