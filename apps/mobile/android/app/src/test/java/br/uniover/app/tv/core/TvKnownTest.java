package br.uniover.app.tv.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.stream.Collectors;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** The search tells which of the TVs it found this phone already paired, and only with the proof of the TV itself. */
public class TvKnownTest {

    private static final String TV = "paired-tv";
    private static final String HERE = "192.168.40.50";
    private static final String THERE = "192.168.40.77";
    private static final String UUID = "[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}";

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final AtomicLong now = new AtomicLong(1_000_000);
    private final TvLimits limits = new TvLimits();
    private final Home family = new Home("android");
    private final Home other = new Home("roku");
    private final LocalNetwork network = AddressRulesTest.network("192.168.40.23", 24, "192.168.40.1");
    /** The TVs the page was told while the search was running. */
    private final Queue<FoundTv> told = new ConcurrentLinkedQueue<>();
    private PairedTvs tvs;
    private TvSessions sessions;

    /** The TVs of one family at home: the identity of each one, by address. */
    private static final class Home implements TvFamily {

        final Map<String, String> identities = Collections.synchronizedMap(new LinkedHashMap<>());
        final Set<String> asked = ConcurrentHashMap.newKeySet();
        /** Anything that could make a TV show something. */
        final AtomicInteger prompts = new AtomicInteger();
        /** Each proof counts down and then waits for the others. */
        volatile CountDownLatch together = new CountDownLatch(0);
        volatile boolean breaks;
        private final String id;

        Home(String id) {
            this.id = id;
        }

        @Override
        public String id() {
            return id;
        }

        @Override
        public Set<Feature> features() {
            return Set.of(Feature.KEY);
        }

        @Override
        public void discover(TvSearch search) {
            for (String address : List.copyOf(identities.keySet())) {
                search.found(null, AddressRulesTest.ip(address));
                search.found("Sala", AddressRulesTest.ip(address));
            }
        }

        @Override
        public String identity(PairedTv tv) {
            return tv.data().get(PairedTv.CERTIFICATE);
        }

        @Override
        public boolean proves(PairedTv tv, InetAddress address) {
            asked.add(tv.id() + "@" + address.getHostAddress());
            together.countDown();
            try {
                together.await(20, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                return false;
            }
            if (breaks) {
                throw new IllegalStateException("the TV answered something else");
            }
            return identities.get(address.getHostAddress()).equals(identity(tv));
        }

        @Override
        public TvPairing pair(InetAddress address) throws TvError {
            prompts.incrementAndGet();
            return new TvPairing() {
                @Override
                public Method method() {
                    return Method.CODE;
                }

                @Override
                public PairedTv finish(String code) throws TvError {
                    throw new TvError(TvError.WRONG_CODE);
                }

                @Override
                public void close() {}
            };
        }

        @Override
        public TvLink open(PairedTv tv, TvLink.Listener listener, TimeLeft left) throws TvError {
            prompts.incrementAndGet();
            throw new TvError(TvError.UNREACHABLE);
        }
    }

    @Before
    public void setUp() throws Exception {
        tvs = new PairedTvs(new File(folder.getRoot(), "tvs"), new MemoryVault());
        sessions = new TvSessions(
            new TvFamilies(List.of(family, other)),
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
            limits,
            now::get,
            new TvSessions.Events() {
                @Override
                public void state(String id, TvStatus status) {}

                @Override
                public void pairing(String id, String phase, PairedTv tv, String error) {}

                @Override
                public void found(FoundTv tv) {
                    told.add(tv);
                }
            }
        );
    }

    @After
    public void tearDown() {
        sessions.close();
    }

    private void paired(String id, String address, String identity) throws TvError {
        Map<String, String> data = identity == null ? Map.of() : Map.of(PairedTv.CERTIFICATE, identity);
        tvs.put(new PairedTv(id, family.id(), "Sala", address, null, data));
    }

    private List<FoundTv> search() throws Exception {
        return sessions.discover(null).get(10, TimeUnit.SECONDS);
    }

    private String onlyId() throws Exception {
        List<FoundTv> found = search();
        assertEquals(1, found.size());
        return found.get(0).id();
    }

    @Test
    public void aTvOfThisPhoneComesWithTheIdItHasInTheList() throws Exception {
        paired("another", THERE, "c9");
        paired(TV, HERE, "c1");
        family.identities.put(HERE, "c1");
        assertEquals(List.of(new FoundTv(TV, "android", "Sala")), search());
        assertEquals("nothing can show up on the TV", 0, family.prompts.get());
    }

    @Test
    public void aTvOfThisPhoneIsKnownAtAnotherAddressToo() throws Exception {
        paired(TV, HERE, "c1");
        family.identities.put(THERE, "c1");
        family.identities.put(HERE, "c2");
        Map<String, Long> ids = search().stream().collect(Collectors.groupingBy(FoundTv::id, Collectors.counting()));
        assertEquals(2, ids.size());
        assertEquals(Long.valueOf(1), ids.get(TV));
        // Which of the two it is: a pairing asked by that id goes to the TV that proved itself.
        assertEquals(TvPairing.Method.CODE, sessions.pairStart(TV).get(10, TimeUnit.SECONDS));
    }

    @Test
    public void theAddressAndTheNameAreNoProof() throws Exception {
        paired(TV, HERE, "c1");
        family.identities.put(HERE, "c2");
        String id = onlyId();
        assertNotEquals(TV, id);
        assertTrue(id, id.matches(UUID));
        assertEquals("it was asked who it is", Set.of(TV + "@" + HERE), family.asked);
    }

    @Test
    public void aPairedTvWithoutAnIdentityIsNotTold() throws Exception {
        paired(TV, HERE, null);
        family.identities.put(HERE, "c1");
        assertTrue(onlyId().matches(UUID));
        assertEquals(Set.of(), family.asked);
    }

    @Test
    public void aTvOfAnotherFamilyIsNotAsked() throws Exception {
        paired(TV, HERE, "c1");
        other.identities.put(HERE, "c1");
        assertTrue(onlyId().matches(UUID));
        assertEquals(Set.of(), other.asked);
        assertEquals(Set.of(), family.asked);
    }

    @Test
    public void theTvsAreAskedAtTheSameTime() throws Exception {
        paired(TV, HERE, "c1");
        for (int i = 0; i < 8; i++) {
            family.identities.put("192.168.40." + (50 + i), "c" + (i + 1));
        }
        family.together = new CountDownLatch(8);
        List<FoundTv> found = search();
        assertEquals(8, found.size());
        assertEquals(1, found.stream().filter(tv -> tv.id().equals(TV)).count());
    }

    @Test
    public void aTvThatDoesNotSayWhoItIsInTimeStaysInTheList() throws Exception {
        paired(TV, HERE, "c1");
        family.identities.put(HERE, "c1");
        family.together = new CountDownLatch(2);
        limits.searchMs = 200;
        String id = onlyId();
        family.together.countDown();
        assertEquals("the search waited for the proof until its limit", Set.of(TV + "@" + HERE), family.asked);
        assertTrue(id, id.matches(UUID));
    }

    @Test
    public void aProofThatFailsLeavesTheTvInTheList() throws Exception {
        paired(TV, HERE, "c1");
        family.identities.put(HERE, "c1");
        family.breaks = true;
        assertTrue(onlyId().matches(UUID));
        assertEquals(Set.of(TV + "@" + HERE), family.asked);
    }

    @Test
    public void aTvWithTwoAddressesIsListedOnce() throws Exception {
        paired(TV, HERE, "c1");
        family.identities.put(HERE, "c1");
        family.identities.put(THERE, "c1");
        assertEquals(TV, onlyId());
        assertEquals("told as the one it is, never as a new one", Set.of(TV), toldIds());
        // Again only when the name came after the proof.
        assertTrue(told.toString(), told.size() <= 2);
    }

    @Test
    public void aTvIsNotToldBeforeItIsKnownWhichOneItIs() throws Exception {
        paired(TV, HERE, "c1");
        family.identities.put(HERE, "c1");
        family.together = new CountDownLatch(2);
        CompletableFuture<List<FoundTv>> search = sessions.discover(null);
        for (int i = 0; i < 500 && family.asked.isEmpty(); i++) {
            Thread.sleep(10);
        }
        assertEquals(Set.of(TV + "@" + HERE), family.asked);
        assertTrue(told.isEmpty());
        family.together.countDown();
        List<FoundTv> found = search.get(10, TimeUnit.SECONDS);
        assertEquals(TV, found.get(0).id());
        assertEquals(Set.of(TV), toldIds());
    }

    private Set<String> toldIds() {
        return told.stream().map(FoundTv::id).collect(Collectors.toSet());
    }

    @Test
    public void thePageGetsNothingOfTheIdentity() throws Exception {
        paired(TV, HERE, "c1-of-the-tv");
        family.identities.put(HERE, "c1-of-the-tv");
        String told = search().toString();
        assertTrue(told, told.contains(TV));
        assertFalse(told, told.contains("c1-of-the-tv"));
        assertFalse(told, told.contains("192.168"));
    }
}
