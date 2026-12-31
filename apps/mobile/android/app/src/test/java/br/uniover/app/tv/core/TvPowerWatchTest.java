package br.uniover.app.tv.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.net.DatagramSocket;
import java.net.Socket;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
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

/** When the app asks a TV about its power, and what the page is told. */
public class TvPowerWatchTest {

    private static final String TV = "tv";

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final AtomicLong now = new AtomicLong(1_000_000);
    private final TvLimits limits = new TvLimits();
    private final AskedFamily family = new AskedFamily();
    private final List<String> told = Collections.synchronizedList(new ArrayList<>());
    private volatile LocalNetwork network = AddressRulesTest.network("192.168.40.23", 24, "192.168.40.1");
    private TvSessions sessions;

    /** A family that answers about the power what the test says. */
    private final class AskedFamily extends FakeFamily {

        final AtomicInteger looks = new AtomicInteger();
        volatile TvLook answer = TvLook.SILENT;
        volatile boolean asks;
        /** A question waits here with the answer it already has. */
        volatile CountDownLatch lookGate = new CountDownLatch(0);
        volatile Runnable whileAsked = () -> {};

        @Override
        public boolean asksPower() {
            return asks;
        }

        @Override
        public TvLook look(PairedTv tv, TimeLeft left) {
            TvLook now = answer;
            CountDownLatch gate = lookGate;
            whileAsked.run();
            looks.incrementAndGet();
            try {
                gate.await(5, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                return TvLook.NOTHING;
            }
            return now;
        }
    }

    @Before
    public void setUp() throws Exception {
        PairedTvs tvs = new PairedTvs(new File(folder.getRoot(), "tvs"), new MemoryVault());
        tvs.put(new PairedTv(TV, "android", "Sala", "192.168.40.50", null, Map.of()));
        limits.wakePorts = new int[0];
        limits.lookMs = 5;
        limits.lookAgainMs = 5;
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
            address -> true,
            limits,
            now::get,
            new TvSessions.Events() {
                @Override
                public void state(String id, TvStatus status) {
                    told.add(status.reachable + " " + status.state.power() + " " + status.mode);
                }

                @Override
                public void pairing(String id, String phase, PairedTv tv, String error) {}
            }
        );
    }

    @After
    public void tearDown() {
        sessions.close();
    }

    private static void until(BooleanSupplier done) throws Exception {
        for (int i = 0; i < 500 && !done.getAsBoolean(); i++) {
            Thread.sleep(10);
        }
        assertTrue(done.getAsBoolean());
    }

    private String last() {
        return told.isEmpty() ? null : told.get(told.size() - 1);
    }

    private void untilTold(String state) throws Exception {
        for (int i = 0; i < 500 && !state.equals(last()); i++) {
            Thread.sleep(10);
        }
        assertEquals(state, last());
    }

    /** So many more questions were asked and answered. */
    private void moreLooks(int count) throws Exception {
        int before = family.looks.get();
        until(() -> family.looks.get() > before + count);
    }

    private FakeFamily.FakeLink connected() throws Exception {
        sessions.wake(TV, false).get(5, TimeUnit.SECONDS);
        untilTold("true on null");
        return family.links.get(family.links.size() - 1);
    }

    private void refusedToOpen() throws Exception {
        family.openError = new TvError(TvError.UNREACHABLE);
        try {
            sessions.wake(TV, false).get(5, TimeUnit.SECONDS);
        } catch (ExecutionException e) {
            return;
        }
        throw new AssertionError("it opened");
    }

    @Test
    public void aTvThatSaysItIsOffIsInStandbyAtOnce() throws Exception {
        FakeFamily.FakeLink link = connected();
        link.listener.onState(new TvState("off", null, 22));
        assertEquals("true off standby", last());
        assertEquals("the session tells everything, so nothing is asked", 0, family.looks.get());
    }

    @Test
    public void aTvThatGoesAwayWithoutAWordIsOffAfterItsTime() throws Exception {
        connected().drop();
        assertEquals("false unknown null", last());
        moreLooks(limits.offSilences + 1);
        assertEquals("the time did not pass", "false unknown null", last());
        now.addAndGet(limits.offAfterOnMs);
        untilTold("false off off");
    }

    @Test
    public void aTvInStandbyThatLeavesTheNetworkGoesFromStandbyToOff() throws Exception {
        FakeFamily.FakeLink link = connected();
        link.listener.onState(new TvState("off", null, 22));
        link.drop();
        assertEquals("false off standby", last());
        moreLooks(limits.offSilences);
        now.addAndGet(limits.offAfterStandbyMs);
        untilTold("false off off");
        family.answer = TvLook.ON;
        untilTold("false on null");
    }

    @Test
    public void aTvThatDoesNotOpenAndSaysItIsInStandbyIsNotJustUnreachable() throws Exception {
        family.answer = TvLook.STANDBY;
        refusedToOpen();
        untilTold("false off standby");
    }

    @Test
    public void aTvThatWasNeverHeardStaysUnknown() throws Exception {
        refusedToOpen();
        moreLooks(limits.offSilences);
        now.addAndGet(limits.offAfterOnMs);
        moreLooks(limits.offSilences);
        assertEquals("false unknown null", last());
    }

    @Test
    public void thePhoneWithoutWifiNeverTurnsATvOff() throws Exception {
        FakeFamily.FakeLink link = connected();
        // The session falls before Android says that the network is gone.
        network = null;
        link.drop();
        now.addAndGet(limits.offAfterOnMs);
        sessions.networkChanged();
        assertEquals("nothing is asked without a network", 0, family.looks.get());
        untilTold("false unknown null");
        network = AddressRulesTest.network("192.168.40.23", 24, "192.168.40.1");
        sessions.networkChanged();
        refusedToOpen();
        moreLooks(limits.offSilences);
        now.addAndGet(limits.offAfterOnMs);
        moreLooks(limits.offSilences);
        assertEquals("the TV did not speak on the network that came back", "false unknown null", last());
    }

    @Test
    public void aSilenceWhileTheNetworkFallsSaysNothing() throws Exception {
        family.whileAsked = () -> network = null;
        limits.offSilences = 1;
        limits.offAfterOnMs = 0;
        connected().drop();
        until(() -> family.looks.get() == 1);
        Thread.sleep(50);
        assertEquals("false unknown null", last());
        assertEquals("and nothing else is asked", 1, family.looks.get());
    }

    @Test
    public void aLateAnswerDoesNotUndoWhatTheTvSaidAfterIt() throws Exception {
        CountDownLatch gate = new CountDownLatch(1);
        family.lookGate = gate;
        family.answer = TvLook.STANDBY;
        connected().drop();
        until(() -> family.looks.get() == 1);
        connected();
        told.clear();
        gate.countDown();
        Thread.sleep(50);
        assertTrue(told.toString(), told.isEmpty());
    }

    @Test
    public void aSessionThatOpensCancelsTheQuestionThatWaited() throws Exception {
        limits.lookMs = 300;
        family.answer = TvLook.STANDBY;
        connected().drop();
        untilTold("false off standby");
        int before = family.looks.get();
        family.answer = TvLook.NOTHING;
        connected();
        Thread.sleep(500);
        assertEquals("true on null", last());
        assertEquals("the session tells everything, so nothing is asked", before, family.looks.get());
    }

    @Test
    public void nothingIsAskedWithTheScreenOff() throws Exception {
        connected().drop();
        moreLooks(1);
        sessions.setVisible(false);
        Thread.sleep(50);
        int before = family.looks.get();
        now.addAndGet(limits.offAfterOnMs);
        Thread.sleep(100);
        assertEquals(before, family.looks.get());
        assertEquals("false unknown null", last());
    }

    @Test
    public void nothingIsAskedAfterTheRemoteLeavesTheScreen() throws Exception {
        family.answer = TvLook.STANDBY;
        connected().drop();
        untilTold("false off standby");
        now.addAndGet(limits.frontUsedMs + 1);
        untilTold("false unknown null");
        int before = family.looks.get();
        Thread.sleep(100);
        assertEquals("an old answer is not kept either", before, family.looks.get());
    }

    @Test
    public void aSessionThatDoesNotTellThePowerIsAskedBesideIt() throws Exception {
        family.asks = true;
        family.answer = TvLook.ON;
        connected();
        moreLooks(2);
        family.answer = TvLook.STANDBY;
        untilTold("true off standby");
        family.answer = TvLook.SILENT;
        moreLooks(limits.offSilences);
        assertTrue(family.links.get(0).open);
        now.addAndGet(limits.offAfterStandbyMs);
        untilTold("false off off");
        until(() -> !family.links.get(0).open);
    }

    @Test
    public void aStateThatRepeatsIsToldOnce() throws Exception {
        family.answer = TvLook.STANDBY;
        connected().drop();
        untilTold("false off standby");
        int before = told.size();
        moreLooks(5);
        assertEquals(before, told.size());
        assertFalse(told.isEmpty());
    }
}
