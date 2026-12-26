package br.uniover.app.tv.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.IOException;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.util.ArrayList;
import java.util.List;
import java.util.Queue;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

public class PortSweepTest {

    private static final int PORT = 6466;
    /** Fourteen hosts, less the phone and the gateway: 192.168.40.3 to 192.168.40.14. */
    private static final LocalNetwork HOME = AddressRulesTest.network("192.168.40.2", 28, "192.168.40.1");
    private static final int HOSTS = 12;

    private final TvLimits limits = new TvLimits();
    private final Search search = new Search();
    private FakeLan lan;

    @Before
    public void setUp() {
        // Long enough for a slow computer. The tests of the timeout set their own.
        limits.sweepTimeoutMs = 10_000;
    }

    @After
    public void tearDown() throws IOException {
        search.stopped = true;
        if (lan != null) {
            lan.close();
        }
    }

    private static Dialer dialer(LocalNetwork network) {
        return new Dialer(new Phone(network), address -> AddressRules.allows(address, network));
    }

    private void sweep(LocalNetwork network) {
        PortSweep.run(dialer(network), PORT, limits, search);
    }

    @Test(timeout = 60_000)
    public void asksEachAddressOfTheNetworkOnceOnThePort() throws IOException {
        lan = new FakeLan(address -> FakeLan.Answer.REFUSE);
        sweep(AddressRulesTest.network("10.1.2.3", 16, "10.1.2.1"));
        List<String> expected = new ArrayList<>();
        for (int host = 0; host <= 255; host++) {
            if (host != 1 && host != 3) {
                expected.add("10.1.2." + host + ":" + PORT);
            }
        }
        List<String> asked = new ArrayList<>(lan.asked);
        assertEquals(expected.size(), asked.size());
        assertEquals(new TreeSet<>(expected), new TreeSet<>(asked));
        assertTrue(search.found.isEmpty());
    }

    @Test(timeout = 60_000)
    public void reportsOnlyTheAddressesThatAnswerAndWithoutAName() throws IOException {
        Set<String> tvs = Set.of("192.168.40.5", "192.168.40.14");
        lan = new FakeLan(address -> tvs.contains(address) ? FakeLan.Answer.ACCEPT : FakeLan.Answer.REFUSE);
        sweep(HOME);
        assertEquals(HOSTS, lan.asked.size());
        assertEquals(2, search.found.size());
        assertEquals(tvs, Set.copyOf(search.found));
        assertFalse(search.named);
    }

    @Test(timeout = 60_000)
    public void closesTheConnectionToAnAddressThatAnswered() throws Exception {
        lan = new FakeLan(address -> address.equals("192.168.40.5") ? FakeLan.Answer.ACCEPT : FakeLan.Answer.REFUSE);
        sweep(HOME);
        assertEquals("192.168.40.5", lan.closed.poll(10, TimeUnit.SECONDS));
    }

    @Test(timeout = 60_000)
    public void anAddressThatNeverAnswersDoesNotHoldTheOthers() throws IOException {
        limits.sweepThreads = 1;
        limits.sweepTimeoutMs = 1_000;
        limits.sweepPasses = 1;
        lan = new FakeLan(address -> address.equals("192.168.40.3") ? FakeLan.Answer.SILENCE : FakeLan.Answer.ACCEPT);
        sweep(HOME);
        assertEquals(HOSTS, lan.asked.size());
        assertEquals(HOSTS - 1, search.found.size());
        assertFalse(search.found.contains("192.168.40.3"));
    }

    @Test(timeout = 60_000)
    public void aDeviceThatAnswersOnlyTheSecondConnectionIsFoundOnce() throws IOException {
        limits.sweepTimeoutMs = 1_000;
        AtomicInteger tries = new AtomicInteger();
        lan = new FakeLan(address -> {
            boolean late = address.equals("192.168.40.5");
            return !late ? FakeLan.Answer.REFUSE : tries.incrementAndGet() == 1 ? FakeLan.Answer.SILENCE : FakeLan.Answer.ACCEPT;
        });
        sweep(HOME);
        assertEquals(List.of("192.168.40.5"), List.copyOf(search.found));
        assertEquals(2, tries.get());
    }

    @Test(timeout = 60_000)
    public void onlyTheSilentAddressesAreAskedAgainAndAfterAllTheOthers() throws IOException {
        limits.sweepThreads = 1;
        limits.sweepTimeoutMs = 1_000;
        lan = new FakeLan(address ->
            switch (address) {
                case "192.168.40.3", "192.168.40.9" -> FakeLan.Answer.SILENCE;
                case "192.168.40.5" -> FakeLan.Answer.ACCEPT;
                default -> FakeLan.Answer.REFUSE;
            }
        );
        sweep(HOME);
        List<String> expected = new ArrayList<>();
        for (int host = 3; host <= 14; host++) {
            expected.add("192.168.40." + host + ":" + PORT);
        }
        expected.add("192.168.40.3:" + PORT);
        expected.add("192.168.40.9:" + PORT);
        assertEquals(expected, List.copyOf(lan.asked));
        assertEquals(List.of("192.168.40.5"), List.copyOf(search.found));
    }

    @Test(timeout = 60_000)
    public void aTvOfTheFirstPassIsReportedBeforeTheSecond() throws IOException {
        limits.sweepThreads = 1;
        limits.sweepTimeoutMs = 1_000;
        AtomicInteger tries = new AtomicInteger();
        List<Integer> foundBefore = new ArrayList<>();
        lan = new FakeLan(address -> {
            if (!address.equals("192.168.40.3")) {
                return FakeLan.Answer.ACCEPT;
            }
            if (tries.incrementAndGet() == 2) {
                foundBefore.add(search.found.size());
            }
            return FakeLan.Answer.SILENCE;
        });
        sweep(HOME);
        assertEquals(List.of(HOSTS - 1), foundBefore);
        assertEquals(HOSTS - 1, search.found.size());
    }

    @Test(timeout = 60_000)
    public void aSecondPassThatDoesNotFitStopsWithTheSearchAndClosesItsConnections() throws Exception {
        limits.sweepTimeoutMs = 300;
        LocalNetwork wide = AddressRulesTest.network("10.1.2.3", 16, "10.1.2.1");
        int hosts = AddressRules.searchable(wide).size();
        AtomicInteger asked = new AtomicInteger();
        lan = new FakeLan(address -> {
            if (asked.incrementAndGet() == hosts + 1) {
                search.stopped = true;
            }
            return FakeLan.Answer.SILENCE;
        });
        sweep(wide);
        assertEquals(254, hosts);
        assertTrue(asked.get() > hosts);
        // Only the connections already made when the search ended.
        assertTrue(asked.get() <= hosts + limits.sweepThreads);
        for (int i = 0; i < 100 && !lan.open.isEmpty(); i++) {
            Thread.sleep(100);
        }
        assertTrue(lan.open.isEmpty());
    }

    @Test(timeout = 60_000)
    public void theWholeNetworkSilentTwiceTakesNoLongerThanTheSearch() {
        TvLimits defaults = new TvLimits();
        int hosts = AddressRules.searchable(AddressRulesTest.network("10.1.2.3", 16, "10.1.2.1")).size();
        int asks = hosts * defaults.sweepPasses;
        long rounds = (asks + defaults.sweepThreads - 1) / defaults.sweepThreads;
        assertEquals(2, defaults.sweepPasses);
        assertTrue(rounds * defaults.sweepTimeoutMs <= defaults.searchMs);
    }

    @Test(timeout = 60_000)
    public void asksAsManyAddressesAtOnceAsThereAreThreadsAndNoMore() throws IOException {
        limits.sweepThreads = 3;
        CyclicBarrier together = new CyclicBarrier(limits.sweepThreads);
        AtomicInteger active = new AtomicInteger();
        AtomicInteger peak = new AtomicInteger();
        lan = new FakeLan(address -> {
            peak.accumulateAndGet(active.incrementAndGet(), Math::max);
            together.await(10, TimeUnit.SECONDS);
            active.decrementAndGet();
            return FakeLan.Answer.REFUSE;
        });
        sweep(HOME);
        assertFalse(together.isBroken());
        assertEquals(limits.sweepThreads, peak.get());
        assertEquals(HOSTS, lan.asked.size());
    }

    @Test(timeout = 60_000)
    public void aSearchAlreadyStoppedAsksNobody() throws IOException {
        lan = new FakeLan(address -> FakeLan.Answer.ACCEPT);
        search.stopped = true;
        sweep(HOME);
        assertTrue(lan.asked.isEmpty());
        assertTrue(search.found.isEmpty());
    }

    @Test(timeout = 60_000)
    public void stopsAskingWhenTheSearchStops() throws IOException {
        limits.sweepThreads = 1;
        lan = new FakeLan(address -> FakeLan.Answer.ACCEPT);
        search.stopAfter = 2;
        sweep(HOME);
        assertEquals(2, lan.asked.size());
        assertEquals(2, search.found.size());
    }

    @Test(timeout = 60_000)
    public void asksNobodyWithoutANetworkOrWithoutOtherHosts() throws IOException {
        lan = new FakeLan(address -> FakeLan.Answer.ACCEPT);
        sweep(null);
        sweep(AddressRulesTest.network("192.168.40.2", 32, "192.168.40.1"));
        sweep(AddressRulesTest.network("192.168.40.2", 30, "192.168.40.1"));
        sweep(AddressRulesTest.network("8.8.8.7", 24, "8.8.8.1"));
        assertTrue(lan.asked.isEmpty());
        assertTrue(search.found.isEmpty());
    }

    @Test(timeout = 60_000)
    public void theRuleIsCheckedAgainAtEachConnection() throws IOException {
        lan = new FakeLan(address -> FakeLan.Answer.ACCEPT);
        InetAddress allowed = AddressRulesTest.ip("192.168.40.5");
        PortSweep.run(new Dialer(new Phone(HOME), allowed::equals), PORT, limits, search);
        assertEquals(List.of("192.168.40.5:" + PORT), List.copyOf(lan.asked));
        assertEquals(List.of("192.168.40.5"), List.copyOf(search.found));
    }

    @Test(timeout = 60_000)
    public void aNetworkLostDuringTheSearchFindsNobody() throws IOException {
        lan = new FakeLan(address -> FakeLan.Answer.ACCEPT);
        AtomicInteger tried = new AtomicInteger();
        Phone offline = new Phone(HOME) {
            @Override
            public void bind(Socket socket) throws IOException {
                tried.incrementAndGet();
                throw new IOException("no network");
            }
        };
        PortSweep.run(new Dialer(offline, address -> true), PORT, limits, search);
        assertEquals(HOSTS, tried.get());
        assertTrue(lan.asked.isEmpty());
        assertTrue(search.found.isEmpty());
    }

    @Test(timeout = 60_000)
    public void anInterruptionEndsTheWaitAndIsKept() throws Exception {
        limits.sweepThreads = 2;
        limits.sweepTimeoutMs = 60_000;
        CountDownLatch waiting = new CountDownLatch(limits.sweepThreads);
        lan = new FakeLan(address -> {
            waiting.countDown();
            return FakeLan.Answer.SILENCE;
        });
        AtomicBoolean kept = new AtomicBoolean();
        Thread caller = new Thread(() -> {
            sweep(HOME);
            kept.set(Thread.currentThread().isInterrupted());
        });
        caller.setDaemon(true);
        caller.start();
        assertTrue(waiting.await(10, TimeUnit.SECONDS));
        caller.interrupt();
        caller.join(10_000);
        assertFalse(caller.isAlive());
        assertTrue(kept.get());
    }

    /** The phone on a network that is always the same. */
    private static class Phone implements NetworkAccess {

        private final LocalNetwork network;

        Phone(LocalNetwork network) {
            this.network = network;
        }

        @Override
        public LocalNetwork current() {
            return network;
        }

        @Override
        public void bind(Socket socket) throws IOException {}

        @Override
        public void bind(DatagramSocket socket) throws IOException {}
    }

    private static final class Search implements TvSearch {

        final Queue<String> found = new ConcurrentLinkedQueue<>();
        volatile boolean named;
        volatile boolean stopped;
        volatile int stopAfter = Integer.MAX_VALUE;

        @Override
        public boolean stopped() {
            return stopped || found.size() >= stopAfter;
        }

        @Override
        public void found(String name, InetAddress address) {
            named |= name != null;
            found.add(address.getHostAddress());
        }
    }
}
