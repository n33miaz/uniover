package br.uniover.app.tv.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.File;
import java.net.DatagramSocket;
import java.net.Socket;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Consumer;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** The watcher of each connection, driven on the thread of the test: the test says what the TV says and when. */
public class LinkWatcherTest {

    private static final String ID = "tv-1";
    private static final TvState PLAYING = new TvState("on", "app.example", 30);
    private static final TvState OFF = new TvState("off", null, null);

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final AtomicLong now = new AtomicLong(1_000_000);
    private final SilentFamily family = new SilentFamily();
    private final List<TvStatus> told = new ArrayList<>();
    private TvSessions sessions;
    private TvSessions.Lane lane;

    /** A family whose connections say nothing by themselves. */
    private static final class SilentFamily extends FakeFamily {

        private final List<FakeLink> opened = new ArrayList<>();
        /** What happens while the connection is opening. */
        private Consumer<TvLink.Listener> whileOpening = listener -> {};
        private boolean closedByTheTv;
        private TvError failure;

        @Override
        public TvLink open(PairedTv tv, TvLink.Listener listener, TimeLeft left) throws TvError {
            FakeLink link = new FakeLink(tv, listener);
            opened.add(link);
            whileOpening.accept(listener);
            if (failure != null) {
                throw failure;
            }
            link.open = !closedByTheTv;
            return link;
        }
    }

    @Before
    public void setUp() throws TvError {
        PairedTvs tvs = new PairedTvs(new File(folder.getRoot(), "tvs"), new MemoryVault());
        tvs.put(new PairedTv(ID, "android", "Sala", "192.168.40.50", null, Map.of()));
        LocalNetwork network = AddressRulesTest.network("192.168.40.23", 24, "192.168.40.1");
        sessions = new TvSessions(
            new TvFamilies(List.of(family)),
            tvs,
            new NetworkAccess() {
                @Override
                public LocalNetwork current() {
                    return network;
                }

                @Override
                public void bind(Socket socket) {}

                @Override
                public void bind(DatagramSocket socket) {}
            },
            address -> AddressRules.allows(address, network),
            new TvLimits(),
            now::get,
            new TvSessions.Events() {
                @Override
                public void state(String id, TvStatus status) {
                    told.add(status);
                }

                @Override
                public void pairing(String id, String phase, PairedTv tv, String error) {}
            }
        );
        lane = sessions.new Lane(ID, family);
    }

    @After
    public void tearDown() {
        lane.end();
        sessions.close();
    }

    private FakeFamily.FakeLink open() throws TvError {
        lane.ensureOpen();
        return family.opened.get(family.opened.size() - 1);
    }

    private String openingFails() {
        try {
            lane.ensureOpen();
        } catch (TvError e) {
            return e.code;
        }
        fail("the connection opened");
        return null;
    }

    private TvStatus last() {
        return told.get(told.size() - 1);
    }

    @Test
    public void tellsNothingWhileOpeningAndThenTheNewestState() throws Exception {
        family.whileOpening = listener -> {
            listener.onState(OFF);
            listener.onState(PLAYING);
            assertTrue(told.isEmpty());
        };

        open();

        assertEquals(1, told.size());
        assertTrue(last().reachable);
        assertEquals(PLAYING, last().state);
    }

    @Test
    public void tellsARepeatedStateOnce() throws Exception {
        FakeFamily.FakeLink link = open();

        link.listener.onState(PLAYING);
        link.listener.onState(PLAYING);
        link.listener.onState(new TvState("on", "app.example", 30));
        link.listener.onState(OFF);

        assertEquals(3, told.size());
        assertEquals(TvState.UNKNOWN, told.get(0).state);
        assertEquals(PLAYING, told.get(1).state);
        assertEquals(OFF, told.get(2).state);
    }

    @Test
    public void tellsARepeatedCloseOnce() throws Exception {
        FakeFamily.FakeLink link = open();
        link.listener.onState(PLAYING);
        told.clear();

        link.drop();
        link.drop();

        assertEquals(1, told.size());
        assertFalse(last().reachable);
        assertFalse(last().needsPairing);
        assertEquals(TvState.UNKNOWN, last().state);
    }

    @Test
    public void aLaterCloseDoesNotTakeBackARefusal() throws Exception {
        FakeFamily.FakeLink link = open();

        link.listener.onClosed(new TvError(TvError.NOT_PAIRED));
        link.listener.onClosed(null);
        link.listener.onState(PLAYING);

        assertEquals(2, told.size());
        assertFalse(last().reachable);
        assertTrue(last().needsPairing);
        assertTrue(lane.status().needsPairing);
    }

    @Test
    public void aFailureThatIsNotARefusalDoesNotAskToPair() throws Exception {
        FakeFamily.FakeLink link = open();

        link.listener.onClosed(new TvError(TvError.UNREACHABLE));

        assertEquals(2, told.size());
        assertFalse(last().reachable);
        assertFalse(last().needsPairing);
    }

    @Test
    public void aStoppedConnectionIsNotHeardAnyMore() throws Exception {
        FakeFamily.FakeLink link = open();
        told.clear();

        lane.closeLink();
        link.listener.onState(PLAYING);
        link.listener.onClosed(new TvError(TvError.NOT_PAIRED));
        lane.closeLink();

        assertFalse(link.isOpen());
        assertEquals(1, told.size());
        assertFalse(last().reachable);
        assertFalse(last().needsPairing);
    }

    @Test
    public void startsAgainAfterAStopWithoutTheOldState() throws Exception {
        FakeFamily.FakeLink old = open();
        old.listener.onState(PLAYING);
        lane.closeLink();
        told.clear();

        open();
        old.listener.onState(OFF);
        old.listener.onClosed(null);

        assertEquals(2, family.opened.size());
        assertEquals(1, told.size());
        assertTrue(lane.status().reachable);
        assertEquals(TvState.UNKNOWN, lane.status().state);
    }

    @Test
    public void aStopWhileOpeningClosesTheConnection() throws Exception {
        family.whileOpening = listener -> {
            lane.closeLink();
            told.clear();
            listener.onState(PLAYING);
        };

        assertEquals(TvError.UNREACHABLE, openingFails());

        assertFalse(family.opened.get(0).isOpen());
        assertTrue(told.isEmpty());
        assertFalse(lane.status().reachable);
    }

    @Test
    public void aFailedOpeningIsNotChangedByWhatItsWatcherSaysLater() throws Exception {
        family.whileOpening = listener -> listener.onState(PLAYING);
        family.failure = new TvError(TvError.NOT_PAIRED);

        assertEquals(TvError.NOT_PAIRED, openingFails());
        TvLink.Listener watcher = family.opened.get(0).listener;
        watcher.onState(OFF);
        watcher.onClosed(null);

        assertEquals(1, told.size());
        assertFalse(last().reachable);
        assertTrue(last().needsPairing);
        assertEquals(TvState.UNKNOWN, last().state);
    }

    @Test
    public void aConnectionThatClosedWhileOpeningIsNotToldAsReachable() throws Exception {
        family.whileOpening = listener -> listener.onClosed(null);
        family.closedByTheTv = true;

        open();

        assertEquals(1, told.size());
        assertFalse(last().reachable);
        assertFalse(lane.status().reachable);
    }
}
