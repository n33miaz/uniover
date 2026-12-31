package br.uniover.app.vacuum;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;

import br.uniover.app.climate.FakeAccess;
import br.uniover.app.tv.core.HomeUnits;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.vacuum.tuya.FakeTuya;
import br.uniover.app.vacuum.tuya.FakeTuya.Fault;
import br.uniover.app.vacuum.tuya.FakeTuyaCloud;
import br.uniover.app.vacuum.tuya.TuyaFamily;
import br.uniover.app.vacuum.tuya.TuyaFamilyTest;
import java.io.File;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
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
public class VacuumUnitsTest {

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final FakeAccess network = new FakeAccess(InetAddress.getLoopbackAddress());
    private final VacuumLimits limits = new VacuumLimits();
    private final MemoryVault vault = new MemoryVault();
    private final AtomicLong now = new AtomicLong(1_000_000);
    private FakeTuya robot;
    private FakeTuyaCloud cloud;
    private VacuumUnits units;

    @Before
    public void setUp() throws Exception {
        limits.tuyaHeard = TuyaFamilyTest.freePorts();
        limits.searchMs = 300;
        limits.answerMs = 300;
        robot = new FakeTuya(limits.tuyaHeard[1]);
        limits.tuyaPort = robot.port();
        cloud = new FakeTuyaCloud();
        units = open();
    }

    @After
    public void tearDown() throws Exception {
        units.close();
        robot.close();
        cloud.close();
    }

    private VacuumUnits open() {
        return new VacuumUnits(
            new TuyaFamily(
                network,
                LocalNetwork::address,
                InetAddress::isLoopbackAddress,
                () -> () -> {},
                limits,
                cloud.cloud(limits)
            ),
            new PairedTvs(new File(folder.getRoot(), "vacuum"), vault),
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

    private FoundRobot found() throws Exception {
        now.addAndGet(limits.searchGapMs);
        List<FoundRobot> list = done(units.search());
        assertEquals(1, list.size());
        return list.get(0);
    }

    private String connected() throws Exception {
        return done(units.connect(found().id(), FakeTuya.KEY)).id();
    }

    private static Object battery(List<Control> controls) {
        return controls.stream().filter(control -> control.id().equals("battery")).findFirst().orElseThrow().value();
    }

    @Test
    public void aConnectedRobotIsKeptEncryptedAndFoundByItsId() throws Exception {
        String id = connected();
        FoundRobot again = found();
        assertEquals(new FoundRobot(id, "tuya", "Smart 700", "3.3", true), again);
        units.close();
        units = open();
        assertEquals("Smart 700", units.list().get(0).name());
        assertEquals(87, battery(done(units.read(id))));
        String onDisk = new String(Files.readAllBytes(new File(folder.getRoot(), "vacuum").toPath()), StandardCharsets.ISO_8859_1);
        assertFalse(onDisk.contains(FakeTuya.KEY) || onDisk.contains(FakeTuya.DEVICE));
    }

    @Test
    public void aKeyThatWasNotProvenIsNotKept() throws Exception {
        String id = found().id();
        assertEquals(TvError.INVALID, refusal(units.connect(id, "short")));
        assertTrue(robot.connections.isEmpty());
        assertEquals(TvError.NOT_PAIRED, refusal(units.connect(id, "Another+Key#0001")));
        assertTrue(units.list().isEmpty());
        assertFalse(new File(folder.getRoot(), "vacuum").exists());
        assertEquals(1, robot.connections.size());
    }

    private CompletableFuture<?> byProject(String id) {
        return units.connectByProject(id, "us", FakeTuyaCloud.ID, FakeTuyaCloud.SECRET);
    }

    @Test
    public void aRobotIsConnectedWithTheKeyThatItsProjectGives() throws Exception {
        assertEquals("ok", refusal(byProject(found().id())));
        assertEquals("one reading, as with the key typed", 1, robot.connections.size());
        assertEquals(List.of(FakeTuyaCloud.TOKEN_PATH, FakeTuyaCloud.DEVICE_PATH), cloud.paths);
        assertEquals(87, battery(done(units.read(units.list().get(0).id()))));
        for (var kept : new PairedTvs(new File(folder.getRoot(), "vacuum"), vault).all()) {
            assertEquals(FakeTuya.KEY, kept.data().get("key"));
            assertFalse(kept.data().containsValue(FakeTuyaCloud.ID) || kept.data().containsValue(FakeTuyaCloud.SECRET));
        }
    }

    @Test
    public void nothingIsKeptWithoutAKeyThatTheRobotTakes() throws Exception {
        String id = found().id();
        cloud.key = "Another+Key#0001";
        assertEquals(TvError.NOT_PAIRED, refusal(byProject(id)));
        assertEquals("one attempt", 1, robot.connections.size());
        cloud.key = "";
        assertEquals("a device without a key", TvError.FAILED, refusal(byProject(id)));
        cloud.answers.put(FakeTuyaCloud.DEVICE_PATH, FakeTuyaCloud.refusal(1106));
        assertEquals(VacuumCodes.NOT_LINKED, refusal(byProject(id)));
        assertEquals("only a key goes to the robot", 1, robot.connections.size());
        assertTrue(units.list().isEmpty());
        assertFalse(new File(folder.getRoot(), "vacuum").exists());
    }

    @Test
    public void theProjectIsAskedOnlyAboutAFoundRobotThatTheAppControls() throws Exception {
        assertEquals(TvError.NOT_FOUND, refusal(byProject("another")));
        assertEquals(TvError.NOT_FOUND, refusal(byProject(null)));
        robot.announceAs("3.5", FakeTuya.KNOWN);
        assertEquals(VacuumCodes.NOT_KNOWN, refusal(byProject(found().id())));
        assertTrue(cloud.paths.isEmpty() && robot.connections.isEmpty());
    }

    @Test
    public void aSecondRequestIsRefusedWhileOneIsWaiting() throws Exception {
        String id = found().id();
        String again = found().id();
        assertNotEquals("two ids of one robot", id, again);
        cloud.gate = new CountDownLatch(1);
        CompletableFuture<?> first = byProject(id);
        while (cloud.paths.isEmpty() && !first.isDone()) {
            Thread.onSpinWait();
        }
        assertEquals(TvError.BUSY, refusal(byProject(id)));
        assertEquals(TvError.BUSY, refusal(byProject(again)));
        cloud.gate.countDown();
        assertEquals("ok", refusal(first));
        assertEquals(2, cloud.paths.size());
    }

    @Test
    public void aRobotNotKnownYetIsShownAndNotConnected() throws Exception {
        for (String[] kind : new String[][] { { "3.5", FakeTuya.KNOWN }, { "3.3", "syntheticproduct" } }) {
            robot.announceAs(kind[0], kind[1]);
            FoundRobot found = found();
            assertFalse(found.known());
            assertEquals(kind[0], found.version());
            assertEquals(VacuumCodes.NOT_KNOWN, refusal(units.connect(found.id(), FakeTuya.KEY)));
            assertTrue(robot.connections.isEmpty());
        }
        assertTrue(units.list().isEmpty());
    }

    @Test
    public void aRobotThatMovedIsFoundAgainAndTheCommandGoesOnce() throws Exception {
        String id = connected();
        robot.close();
        robot = new FakeTuya(limits.tuyaHeard[1], InetAddress.getByName("127.0.0.5"), limits.tuyaPort);
        assertEquals("ok", refusal(units.command(id, "dock", null)));
        assertEquals(1, robot.commands.size());
        assertEquals("127.0.0.5", units.list().get(0).address());
    }

    @Test
    public void anotherDeviceAtItsAddressIsNotAKeyThatChanged() throws Exception {
        String id = connected();
        FakeTuya moved = new FakeTuya(limits.tuyaHeard[1], InetAddress.getByName("127.0.0.5"), limits.tuyaPort);
        robot.announceAs(null, null);
        robot.key = "Synthetic+Key#02";
        try {
            assertEquals("ok", refusal(units.command(id, "cleaning", true)));
            assertEquals(1, moved.commands.size());
            assertTrue(robot.commands.isEmpty());
        } finally {
            moved.close();
        }
    }

    @Test
    public void aKeyThatChangedIsSaidAndTheRobotIsConnectedAgain() throws Exception {
        String id = connected();
        robot.key = "Synthetic+Key#02";
        assertEquals(TvError.NOT_PAIRED, refusal(units.read(id)));
        int refused = robot.connections.size();
        assertEquals(TvError.NOT_PAIRED, refusal(units.command(id, "cleaning", true)));
        FoundRobot again = found();
        assertNotEquals("it did not prove to be the one that is kept", id, again.id());
        assertEquals("one attempt in all", refused, robot.connections.size());
        assertEquals(id, done(units.connect(again.id(), "Synthetic+Key#02")).id());
        assertEquals(1, units.list().size());
        assertEquals(87, battery(done(units.read(id))));
        assertTrue(robot.commands.isEmpty());
    }

    @Test
    public void aRobotThatIsOffIsUnreachableAndOneThatChangedItsVersionIsNotKnown() throws Exception {
        String id = connected();
        robot.close();
        assertEquals(TvError.UNREACHABLE, refusal(units.read(id)));
        robot = new FakeTuya(limits.tuyaHeard[1]);
        robot.announceAs("3.4", FakeTuya.KNOWN);
        assertEquals(VacuumCodes.NOT_KNOWN, refusal(units.read(id)));
        assertTrue(robot.connections.isEmpty());
    }

    @Test
    public void anUncertainCommandIsNotSentAgain() throws Exception {
        String id = connected();
        robot.faults.put(FakeTuya.COMMAND, Fault.SILENT);
        assertEquals(TvError.UNCERTAIN, refusal(units.command(id, "cleaning", true)));
        assertEquals(1, robot.commands.size());
    }

    @Test
    public void hiddenOrWithoutANetworkNothingIsSent() throws Exception {
        String id = connected();
        int before = robot.connections.size();
        units.setVisible(false);
        assertEquals(TvError.HIDDEN, refusal(units.command(id, "dock", null)));
        units.setVisible(true);
        network.network = null;
        assertEquals(TvError.NO_NETWORK, refusal(units.read(id)));
        assertEquals(before, robot.connections.size());
    }

    @Test
    public void aForgottenRobotIsUnknownAndItsKeyLeaves() throws Exception {
        String id = connected();
        String hash = done(units.accountHash(id, "u-1"));
        done(units.forget(id));
        assertTrue(units.list().isEmpty());
        assertEquals(HomeUnits.UNKNOWN_UNIT, refusal(units.read(id)));
        assertEquals(HomeUnits.UNKNOWN_UNIT, refusal(units.command(id, "dock", null)));
        assertTrue(new PairedTvs(new File(folder.getRoot(), "vacuum"), vault).all().isEmpty());
        assertTrue(robot.commands.isEmpty());
        assertEquals("the same robot in the same account", hash, done(units.accountHash(connected(), "u-1")));
    }

    @Test
    public void theAttemptsHaveALimit() throws Exception {
        limits.attempts = 1;
        units.close();
        units = open();
        String id = found().id();
        assertEquals(TvError.NOT_PAIRED, refusal(units.connect(id, "Another+Key#0001")));
        assertEquals(TvError.RATE_LIMITED, refusal(units.connect(id, "Another+Key#0002")));
        assertEquals(1, robot.connections.size());
    }
}
