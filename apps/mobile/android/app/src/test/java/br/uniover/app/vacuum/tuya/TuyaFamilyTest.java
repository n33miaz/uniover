package br.uniover.app.vacuum.tuya;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.climate.FakeAccess;
import br.uniover.app.tv.core.AddressRules;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.UnitFamily;
import br.uniover.app.vacuum.Control;
import br.uniover.app.vacuum.VacuumCodes;
import br.uniover.app.vacuum.VacuumLimits;
import br.uniover.app.vacuum.tuya.FakeTuya.Fault;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Function;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.function.ThrowingRunnable;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

/** The robot is a fake one on the loopback interface, which only the rule of these tests accepts. */
@RunWith(RobolectricTestRunner.class)
public class TuyaFamilyTest {

    private final InetAddress loopback = InetAddress.getLoopbackAddress();
    private final FakeAccess network = new FakeAccess(loopback);
    private final VacuumLimits limits = new VacuumLimits();
    private final AtomicInteger held = new AtomicInteger();
    private FakeTuya robot;
    private TuyaFamily family;

    @Before
    public void setUp() throws Exception {
        limits.tuyaHeard = freePorts();
        limits.searchMs = 400;
        limits.answerMs = 400;
        robot = new FakeTuya(limits.tuyaHeard[1]);
        limits.tuyaPort = robot.port();
        family = family(InetAddress::isLoopbackAddress);
    }

    @After
    public void tearDown() throws Exception {
        robot.close();
    }

    public static int[] freePorts() throws Exception {
        try (DatagramSocket a = new DatagramSocket(); DatagramSocket b = new DatagramSocket(); DatagramSocket c = new DatagramSocket()) {
            return new int[] { a.getLocalPort(), b.getLocalPort(), c.getLocalPort() };
        }
    }

    /** Where a search goes: the fake robots are on this computer. */
    private Function<LocalNetwork, InetAddress> home = LocalNetwork::address;

    private TuyaFamily family(AddressRules.Check rule) {
        return new TuyaFamily(network, home, rule, this::hold, limits, new TuyaCloud(limits));
    }

    private AutoCloseable hold() {
        held.incrementAndGet();
        return held::decrementAndGet;
    }

    private static PairedTv found(String address, String version, String product) {
        Map<String, String> data = Map.of("device", FakeTuya.DEVICE, "version", version, "product", product);
        return new PairedTv(null, "tuya", null, address, null, data);
    }

    private PairedTv connected() throws TvError {
        return family.connect(found("127.0.0.1", "3.3", FakeTuya.KNOWN), FakeTuya.KEY);
    }

    private static String refusal(ThrowingRunnable work) {
        TvError error = assertThrows(TvError.class, work);
        assertEquals("only the code", error.code, error.getMessage());
        return error.code;
    }

    private static Object value(List<Control> controls, String id) {
        return controls.stream().filter(control -> control.id().equals(id)).findFirst().orElseThrow().value();
    }

    private List<String> searched() throws TvError {
        List<String> heard = new ArrayList<>();
        family.search(
            new UnitFamily.Search() {
                @Override
                public boolean found(String name, String identity, InetAddress address) {
                    throw new AssertionError("without what connecting needs");
                }

                @Override
                public boolean found(String name, String identity, InetAddress address, Map<String, String> data) {
                    heard.add(name + " " + identity + " " + address.getHostAddress() + " " + data.get("version"));
                    return false;
                }
            }
        );
        return heard;
    }

    // --- search -------------------------------------------------------------------------------------

    @Test
    public void hearsARobotAndHoldsTheAnnouncementsOnlyMeanwhile() throws Exception {
        assertEquals(List.of("Smart 700 " + FakeTuya.DEVICE + " 127.0.0.1 3.3"), searched());
        assertEquals(0, held.get());
        assertTrue("a search opens no connection", robot.connections.isEmpty());
        robot.announceAs("3.5", "syntheticproduct");
        assertEquals(List.of("null " + FakeTuya.DEVICE + " 127.0.0.1 3.5"), searched());
    }

    @Test
    public void anAnnouncementFromOutsideTheHomeIsIgnored() throws Exception {
        family = family(address -> false);
        assertTrue(searched().isEmpty());
    }

    @Test
    public void aPortThatIsTakenLeavesTheOthersAndWithoutAnyItFails() throws Exception {
        try (DatagramSocket taken = new DatagramSocket(limits.tuyaHeard[0])) {
            assertEquals(1, searched().size());
            limits.tuyaHeard = new int[] { taken.getLocalPort() };
            assertEquals(TvError.FAILED, refusal(this::searched));
        }
    }

    @Test
    public void searchesOnlyInAPrivateNetwork() throws Exception {
        home = AddressRules::broadcast;
        family = family(InetAddress::isLoopbackAddress);
        network.network = new LocalNetwork(InetAddress.getByName("203.0.113.5"), 24, List.of());
        assertEquals(TvError.NO_NETWORK, refusal(this::searched));
        network.network = null;
        assertEquals(TvError.NO_NETWORK, refusal(this::searched));
        assertEquals(0, held.get());
    }

    // --- connection ---------------------------------------------------------------------------------

    @Test
    public void connectsWithTheRightKeyAfterOneReading() throws Exception {
        PairedTv unit = connected();
        assertEquals(1, robot.connections.size());
        assertTrue(robot.commands.isEmpty());
        assertEquals(FakeTuya.DEVICE, family.identity(unit));
        assertTrue(family.proves(unit, loopback));
        assertFalse(unit.toString().contains(FakeTuya.KEY));
    }

    @Test
    public void aWrongKeyIsRefusedAtTheFirstAttemptAndNotTriedAgain() throws Exception {
        PairedTv found = found("127.0.0.1", "3.3", FakeTuya.KNOWN);
        assertEquals(TvError.NOT_PAIRED, refusal(() -> family.connect(found, "Another+Key#0001")));
        assertEquals(1, robot.connections.size());
        PairedTv wrong = found.with("key", "Another+Key#0001");
        assertEquals(TvError.NOT_PAIRED, refusal(() -> family.read(wrong)));
        assertFalse(family.proves(wrong, loopback));
        assertEquals("the robot did not hear of it again", 1, robot.connections.size());
        assertEquals("the person may insist", TvError.NOT_PAIRED, refusal(() -> family.connect(found, "Another+Key#0001")));
        assertEquals(2, robot.connections.size());
    }

    @Test
    public void onlySixteenPlainCharactersAreAKey() {
        assertTrue(family.isKey(FakeTuya.KEY));
        for (String key : new String[] { null, "", "Synthetic+Key#0", "Synthetic+Key#012", "Synthetic Key#01", "Synthétic+Key#01" }) {
            assertFalse(family.isKey(key));
        }
    }

    @Test
    public void anotherVersionOrAnUnknownProductReceivesNothing() throws Exception {
        for (PairedTv found : List.of(
            found("127.0.0.1", "3.4", FakeTuya.KNOWN),
            found("127.0.0.1", "3.3", "syntheticproduct"),
            // The first edition, where the same number starts what it pauses in the other.
            found("127.0.0.1", "3.3", "pu5cpxucdrdrr21a"),
            new PairedTv(null, "tuya", null, "127.0.0.1", null, Map.of("device", FakeTuya.DEVICE))
        )) {
            PairedTv kept = found.with("key", FakeTuya.KEY);
            assertFalse(family.knows(found));
            assertEquals(VacuumCodes.NOT_KNOWN, refusal(() -> family.connect(found, FakeTuya.KEY)));
            assertEquals(VacuumCodes.NOT_KNOWN, refusal(() -> family.read(kept)));
            assertEquals(VacuumCodes.NOT_KNOWN, refusal(() -> family.command(kept, "cleaning", true)));
            assertFalse(family.proves(kept, loopback));
        }
        assertTrue(robot.connections.isEmpty());
    }

    @Test
    public void anAddressOutsideTheHomeIsNotCalled() throws Exception {
        PairedTv unit = connected();
        family = family(address -> false);
        assertEquals(TvError.UNREACHABLE, refusal(() -> family.read(unit)));
        assertEquals(TvError.UNREACHABLE, refusal(() -> family.command(unit, "dock", null)));
        assertEquals(1, robot.connections.size());
    }

    // --- state --------------------------------------------------------------------------------------

    @Test
    public void readsWhatTheProfileHasAndNothingElse() throws Exception {
        List<Control> controls = family.read(connected());
        assertEquals(
            List.of("cleaning", "dock", "state", "battery", "locate", "suction", "water", "error", "minutes", "area"),
            controls.stream().map(Control::id).toList()
        );
        assertEquals(
            List.of("switch", "action", "info", "info", "action", "choice", "choice", "info", "info", "info"),
            controls.stream().map(Control::kind).toList()
        );
        assertEquals(false, value(controls, "cleaning"));
        assertEquals("charging", value(controls, "state"));
        assertEquals(87, value(controls, "battery"));
        assertEquals("medium", value(controls, "suction"));
        assertEquals("low", value(controls, "water"));
        assertEquals("none", value(controls, "error"));
        assertEquals(42, value(controls, "minutes"));
        assertEquals(31, value(controls, "area"));
    }

    @Test
    public void saysEachStateOfTheProfileInAWord() throws Exception {
        PairedTv unit = connected();
        Map<String, String> words = Map.ofEntries(
            Map.entry("standby", "standby"),
            Map.entry("smart", "cleaning"),
            Map.entry("smart_clean", "cleaning"),
            Map.entry("zone_clean", "cleaning"),
            Map.entry("part_clean", "cleaning"),
            Map.entry("cleaning", "cleaning"),
            Map.entry("paused", "paused"),
            Map.entry("goto_pos", "going"),
            Map.entry("pos_arrived", "arrived"),
            Map.entry("pos_unarrive", "lost"),
            Map.entry("goto_charge", "returning"),
            Map.entry("charging", "charging"),
            Map.entry("charge_done", "charged"),
            Map.entry("sleep", "sleeping"),
            Map.entry("select_room", "rooms"),
            Map.entry("wall_follow", "edges"),
            Map.entry("direction_control", "manual")
        );
        for (Map.Entry<String, String> word : words.entrySet()) {
            robot.points.put("5", word.getKey());
            assertEquals(word.getKey(), word.getValue(), value(family.read(unit), "state"));
        }
    }

    @Test
    public void saysTheErrorOfEachBit() throws Exception {
        PairedTv unit = connected();
        Map<Integer, String> errors = Map.ofEntries(
            Map.entry(0, "none"),
            Map.entry(2, "leftWheelUp"),
            Map.entry(4, "mainBrush"),
            Map.entry(8, "rightWheelUp"),
            Map.entry(16, "leftWheel"),
            Map.entry(32, "rightWheel"),
            Map.entry(64, "cliff"),
            Map.entry(128, "sideBrush"),
            Map.entry(512, "bumper"),
            Map.entry(1024, "dustBox"),
            Map.entry(4096, "groundSensor"),
            Map.entry(32768, "motor"),
            Map.entry(65536, "current"),
            Map.entry(131072, "chargePort"),
            Map.entry(256, "other"),
            Map.entry(64 | 128, "cliff"),
            Map.entry(1 | 1024, "dustBox")
        );
        for (Map.Entry<Integer, String> error : errors.entrySet()) {
            robot.points.put("28", error.getKey());
            assertEquals(error.getValue(), value(family.read(unit), "error"));
        }
    }

    @Test
    public void whatIsMissingOrOfAnotherTypeIsNotTold() throws Exception {
        PairedTv unit = connected();
        robot.points.clear();
        robot.points.putAll(Map.of("1", "yes", "5", 3, "8", "87", "9", "hurricane", "28", "2", "6", -1));
        List<Control> controls = family.read(unit);
        assertTrue(controls.stream().allMatch(control -> control.value() == null));
        assertEquals(10, controls.size());
    }

    @Test
    public void aRobotOnlyCleansWhileItIsNotPaused() throws Exception {
        PairedTv unit = connected();
        robot.points.put("1", true);
        assertEquals(true, value(family.read(unit), "cleaning"));
        robot.points.put("2", true);
        assertEquals(false, value(family.read(unit), "cleaning"));
        robot.points.remove("2");
        assertEquals("a robot that does not tell its pause", true, value(family.read(unit), "cleaning"));
    }

    @Test
    public void anAnswerThatCannotBeReadIsRefused() throws Exception {
        PairedTv unit = connected();
        for (Fault fault : new Fault[] { Fault.CUT, Fault.WRONG_CHECKSUM, Fault.HUGE, Fault.NEGATIVE, Fault.SILENT }) {
            robot.faults.put(FakeTuya.READ, fault);
            assertEquals(fault.name(), TvError.UNREACHABLE, refusal(() -> family.read(unit)));
            assertEquals(fault.name(), TvError.UNREACHABLE, refusal(() -> family.command(unit, "cleaning", true)));
        }
        for (Fault fault : new Fault[] { Fault.NO_STATE, Fault.DEEP }) {
            robot.faults.put(FakeTuya.READ, fault);
            assertEquals(fault.name(), TvError.FAILED, refusal(() -> family.read(unit)));
        }
        assertTrue("without a reading no command goes", robot.commands.isEmpty());
        robot.faults.clear();
        assertEquals(87, value(family.read(unit), "battery"));
    }

    // --- commands -----------------------------------------------------------------------------------

    private void sends(PairedTv unit, String control, Object value, String points) throws Exception {
        int before = robot.commands.size();
        List<Control> after = family.command(unit, control, value);
        assertEquals("once", before + 1, robot.commands.size());
        JSONObject sent = robot.commands.get(before);
        JSONObject expected = new JSONObject(points);
        assertEquals(control, expected.length(), sent.length());
        for (var names = expected.keys(); names.hasNext(); ) {
            String name = names.next();
            assertEquals(control + " " + name, expected.get(name), sent.get(name));
        }
        if (value != null) {
            assertEquals(value, value(after, control));
        }
    }

    @Test
    public void eachCommandHasItsPointAndItsValue() throws Exception {
        PairedTv unit = connected();
        sends(unit, "cleaning", true, "{\"1\":true,\"2\":false}");
        sends(unit, "cleaning", false, "{\"1\":false,\"2\":true}");
        sends(unit, "dock", null, "{\"4\":\"chargego\"}");
        sends(unit, "locate", null, "{\"11\":true}");
        sends(unit, "suction", "off", "{\"9\":\"turnoff\"}");
        sends(unit, "suction", "low", "{\"9\":\"gentle\"}");
        sends(unit, "suction", "medium", "{\"9\":\"normal\"}");
        sends(unit, "suction", "high", "{\"9\":\"strong\"}");
        sends(unit, "water", "off", "{\"10\":\"closed\"}");
        sends(unit, "water", "low", "{\"10\":\"low\"}");
        sends(unit, "water", "medium", "{\"10\":\"middle\"}");
        sends(unit, "water", "high", "{\"10\":\"high\"}");
    }

    @Test
    public void whatIsOutsideTheListsIsRefusedBeforeCallingTheRobot() throws Exception {
        PairedTv unit = connected();
        assertEquals(TvError.INVALID, refusal(() -> family.command(unit, "cleaning", "true")));
        assertEquals(TvError.INVALID, refusal(() -> family.command(unit, "cleaning", null)));
        assertEquals(TvError.INVALID, refusal(() -> family.command(unit, "suction", "strong")));
        assertEquals(TvError.INVALID, refusal(() -> family.command(unit, "dock", true)));
        assertEquals(TvError.UNSUPPORTED, refusal(() -> family.command(unit, "battery", 100)));
        assertEquals(TvError.UNSUPPORTED, refusal(() -> family.command(unit, "13", true)));
        assertEquals(TvError.UNSUPPORTED, refusal(() -> family.command(unit, null, true)));
        assertEquals(1, robot.connections.size());
    }

    @Test
    public void aCommandWithoutAnAnswerIsUncertainAndGoesOnce() throws Exception {
        PairedTv unit = connected();
        int sent = 0;
        for (Fault fault : new Fault[] { Fault.SILENT, Fault.CUT, Fault.WRONG_CHECKSUM, Fault.HUGE, Fault.LATE }) {
            robot.faults.put(FakeTuya.COMMAND, fault);
            assertEquals(fault.name(), TvError.UNCERTAIN, refusal(() -> family.command(unit, "dock", null)));
            assertEquals(fault.name(), ++sent, robot.commands.size());
        }
        robot.late.countDown();
        robot.faults.clear();
        assertEquals("the late answer is of nobody", 87, value(family.read(unit), "battery"));
        assertEquals(sent, robot.commands.size());
    }

    @Test
    public void aCommandThatTheRobotRefusesFailed() throws Exception {
        PairedTv unit = connected();
        robot.faults.put(FakeTuya.COMMAND, Fault.REFUSED);
        assertEquals(TvError.FAILED, refusal(() -> family.command(unit, "cleaning", true)));
        assertEquals(1, robot.commands.size());
    }

    @Test
    public void aKeyThatChangedStopsTheCommandBeforeItIsSent() throws Exception {
        PairedTv unit = connected();
        robot.key = "Synthetic+Key#02";
        assertEquals(TvError.NOT_PAIRED, refusal(() -> family.command(unit, "cleaning", true)));
        assertEquals(TvError.NOT_PAIRED, refusal(() -> family.command(unit, "cleaning", true)));
        assertEquals("one to connect and one refused", 2, robot.connections.size());
        assertTrue(robot.commands.isEmpty());
    }
}
