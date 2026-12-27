package br.uniover.app.climate;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;

import br.uniover.app.climate.ClimateState.Reading;
import br.uniover.app.climate.gree.FakeGree;
import br.uniover.app.climate.gree.GreeFamily;
import br.uniover.app.climate.gree.GreeSetup;
import br.uniover.app.tv.core.FoundTv;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.TvError;
import java.io.File;
import java.lang.reflect.Proxy;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CyclicBarrier;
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

@RunWith(RobolectricTestRunner.class)
public class ClimateUnitsTest {

    private static final ClimateState WANTED = new ClimateState(true, "dry", 24, null, "medium");

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final InetAddress loopback = InetAddress.getLoopbackAddress();
    private final FakeAccess network = new FakeAccess(loopback);
    private final ClimateLimits limits = new ClimateLimits();
    private final MemoryVault vault = new MemoryVault();
    private final AtomicLong now = new AtomicLong(1_000_000);
    private FakeGree gree;
    private ClimateUnits units;

    @Before
    public void setUp() throws Exception {
        limits.searchMs = 300;
        limits.answerMs = 300;
        gree = new FakeGree();
        limits.greePort = gree.port();
        units = open();
    }

    @After
    public void tearDown() {
        units.close();
        gree.close();
    }

    private ClimateUnits open() {
        return open(new GreeFamily(network, InetAddress::isLoopbackAddress, InetAddress::isLoopbackAddress, limits));
    }

    private ClimateUnits open(ClimateFamily family) {
        return new ClimateUnits(
            family,
            new GreeSetup(network, InetAddress::isLoopbackAddress, limits),
            new PairedTvs(new File(folder.getRoot(), "climate"), vault),
            network,
            limits,
            now::get
        );
    }

    private static <T> T done(CompletableFuture<T> work) throws Exception {
        return work.get(10, TimeUnit.SECONDS);
    }

    private static String refusal(CompletableFuture<?> work) throws Exception {
        try {
            work.get(10, TimeUnit.SECONDS);
            return "ok";
        } catch (ExecutionException e) {
            return ((TvError) e.getCause()).code;
        }
    }

    private String found() throws Exception {
        now.addAndGet(limits.searchGapMs);
        List<FoundTv> list = done(units.search());
        assertEquals(1, list.size());
        assertEquals("gree", list.get(0).family());
        assertEquals("Sala de Teste", list.get(0).name());
        return list.get(0).id();
    }

    private String connected() throws Exception {
        return done(units.connect(found())).id();
    }

    @Test
    public void aConnectedUnitIsKeptEncryptedAndFoundByItsId() throws Exception {
        String id = connected();
        assertEquals(id, found());
        units.close();
        units = open();
        assertEquals(1, units.list().size());
        assertEquals("cool", done(units.read(id)).state().mode());
        String onDisk = new String(Files.readAllBytes(new File(folder.getRoot(), "climate").toPath()), StandardCharsets.ISO_8859_1);
        assertFalse(onDisk.contains(FakeGree.KEY) || onDisk.contains(FakeGree.MAC));
    }

    @Test
    public void appliesAStateAndAnswersWithWhatWasRead() throws Exception {
        Reading reading = done(units.apply(connected(), WANTED));
        assertEquals(new ClimateState(true, "dry", 24, 27, "medium"), reading.state());
    }

    @Test
    public void connectingAgainKeepsTheUnitAndLearnsTheNewKey() throws Exception {
        String id = connected();
        gree.key = "Zz3dEf6hIj9lMn0p";
        assertEquals(TvError.NOT_PAIRED, refusal(units.read(id)));
        String again = found();
        assertNotEquals("it did not prove to be the one that is kept", id, again);
        assertEquals(id, done(units.connect(again)).id());
        assertEquals(1, units.list().size());
        assertEquals("cool", done(units.read(id)).state().mode());
    }

    @Test
    public void aUnitThatMovedIsFoundAgainAndTheCommandGoesOnce() throws Exception {
        String id = connected();
        int port = gree.port();
        gree.close();
        assertEquals(TvError.UNREACHABLE, refusal(units.apply(id, WANTED)));
        InetAddress next = InetAddress.getByName("127.0.0.5");
        network.network = new LocalNetwork(next, 32, List.of());
        gree = new FakeGree(false, false, next, port);
        assertEquals("dry", done(units.apply(id, WANTED)).state().mode());
        assertEquals(1, gree.commands.size());
        assertEquals("127.0.0.5", units.list().get(0).address());
    }

    @Test
    public void anUncertainCommandIsNotSentAgain() throws Exception {
        String id = connected();
        gree.silent.add("cmd");
        assertEquals(TvError.UNCERTAIN, refusal(units.apply(id, WANTED)));
        assertEquals(1, gree.commands.size());
    }

    @Test
    public void oneCommandAtATimeForEachUnitAndOneSearch() throws Exception {
        String id = connected();
        gree.delayed.add("status");
        CompletableFuture<Reading> first = units.read(id);
        assertEquals(TvError.BUSY, refusal(units.apply(id, WANTED)));
        gree.late.countDown();
        assertEquals("ok", refusal(first));
        assertEquals("ok", refusal(units.read(id)));
        now.addAndGet(limits.searchGapMs);
        CompletableFuture<List<FoundTv>> search = units.search();
        assertEquals(TvError.BUSY, refusal(units.search()));
        done(search);
        assertEquals(TvError.RATE_LIMITED, refusal(units.search()));
    }

    @Test
    public void twoConnectionsOfTheSameUnitAtOnceKeepOneUnit() throws Exception {
        GreeFamily real = new GreeFamily(network, InetAddress::isLoopbackAddress, InetAddress::isLoopbackAddress, limits);
        CyclicBarrier both = new CyclicBarrier(2);
        // Both have the key of the unit before either one is kept.
        ClimateFamily family = (ClimateFamily) Proxy.newProxyInstance(
            ClimateFamily.class.getClassLoader(),
            new Class<?>[] { ClimateFamily.class },
            (self, method, args) -> {
                Object result = method.invoke(real, args);
                if (method.getName().equals("connect")) {
                    both.await(10, TimeUnit.SECONDS);
                }
                return result;
            }
        );
        units.close();
        units = open(family);
        String first = found();
        String second = found();
        assertNotEquals(first, second);
        CompletableFuture<PairedTv> one = units.connect(first);
        CompletableFuture<PairedTv> other = units.connect(second);
        assertEquals(done(one).id(), done(other).id());
        assertEquals(1, units.list().size());
    }

    @Test
    public void anIdNamedAsASearchOrADeliveryIsOnlyUnknown() throws Exception {
        now.addAndGet(limits.searchGapMs);
        CompletableFuture<List<FoundTv>> search = units.search();
        assertEquals(TvError.NOT_FOUND, refusal(units.connect("search")));
        done(search);
        gree.delayed.add("wlan");
        CompletableFuture<Void> delivery = units.sendWifi("Rede", "senha de teste");
        assertEquals(ClimateCodes.UNKNOWN_UNIT, refusal(units.read("wifi")));
        gree.late.countDown();
        done(delivery);
    }

    @Test
    public void theIdOfASearchEndsWithItsTimeAndWithTheNetwork() throws Exception {
        String id = found();
        assertEquals(TvError.NOT_FOUND, refusal(units.connect("outro")));
        assertEquals(TvError.NOT_FOUND, refusal(units.connect(null)));
        LocalNetwork home = network.network;
        network.network = new LocalNetwork(loopback, 31, List.of());
        assertEquals(TvError.NOT_FOUND, refusal(units.connect(id)));
        network.network = home;
        now.addAndGet(limits.foundTtlMs + 1);
        assertEquals(TvError.NOT_FOUND, refusal(units.connect(id)));
        assertEquals(List.of("scan"), gree.asked);
    }

    @Test
    public void hiddenOrWithoutANetworkNothingIsSent() throws Exception {
        String id = connected();
        gree.asked.clear();
        units.setVisible(false);
        assertEquals(TvError.HIDDEN, refusal(units.read(id)));
        assertEquals(TvError.HIDDEN, refusal(units.apply(id, WANTED)));
        assertEquals(TvError.HIDDEN, refusal(units.sendWifi("Rede", "senha de teste")));
        units.setVisible(true);
        network.network = null;
        assertEquals(TvError.NO_NETWORK, refusal(units.read(id)));
        assertEquals(TvError.NO_NETWORK, refusal(units.search()));
        assertTrue(gree.asked.isEmpty());
        assertEquals(0, network.joins);
    }

    @Test
    public void theHashIsTheOneOfTheUnitInTheAccount() throws Exception {
        String id = connected();
        String hash = done(units.accountHash(id, "u-1"));
        assertTrue(hash.matches("[0-9a-f]{64}"));
        assertNotEquals(hash, done(units.accountHash(id, "u-2")));
        done(units.forget(id));
        assertEquals(ClimateCodes.UNKNOWN_UNIT, refusal(units.accountHash(id, "u-1")));
        assertEquals(hash, done(units.accountHash(connected(), "u-1")));
    }

    @Test
    public void aForgottenUnitIsUnknown() throws Exception {
        String id = connected();
        done(units.forget(id));
        assertTrue(units.list().isEmpty());
        assertEquals(ClimateCodes.UNKNOWN_UNIT, refusal(units.read(id)));
        assertEquals(ClimateCodes.UNKNOWN_UNIT, refusal(units.apply(id, WANTED)));
        assertEquals(ClimateCodes.UNKNOWN_UNIT, refusal(units.forget(id)));
        assertEquals(ClimateCodes.UNKNOWN_UNIT, refusal(units.read(null)));
    }

    @Test
    public void theAttemptsHaveALimit() throws Exception {
        limits.attempts = 2;
        units.close();
        units = open();
        String id = found();
        assertEquals("ok", refusal(units.connect(id)));
        assertEquals("ok", refusal(units.sendWifi("Rede", "senha de teste")));
        assertEquals(TvError.RATE_LIMITED, refusal(units.sendWifi("Rede", "senha de teste")));
        assertEquals(TvError.RATE_LIMITED, refusal(units.connect(id)));
        assertEquals(1, network.joins);
    }

    @Test
    public void aPageThatLeavesGivesUpTheNetworkOfTheUnit() {
        units.cancelPending();
        assertEquals(1, network.releases);
    }

    @Test
    public void aListThatCannotBeReadIsAnErrorAndTheNextTryWorks() throws Exception {
        String id = connected();
        units.close();
        units = open();
        vault.failNext(1);
        assertEquals(TvError.FAILED, refusal(units.read(id)));
        assertEquals("ok", refusal(units.read(id)));
    }

    @Test
    public void whatIsKeptSaysNothingOfTheUnitInItsText() throws Exception {
        connected();
        PairedTv unit = units.list().get(0);
        assertFalse(unit.toString().contains("127.0.0.1") || unit.toString().contains(FakeGree.MAC));
    }
}
