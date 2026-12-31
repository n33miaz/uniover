package br.uniover.app.climate.gree;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.climate.ClimateCodes;
import br.uniover.app.climate.ClimateLimits;
import br.uniover.app.climate.ClimateState;
import br.uniover.app.climate.ClimateState.Reading;
import br.uniover.app.climate.FakeAccess;
import br.uniover.app.tv.core.AddressRules;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvError;
import java.net.InetAddress;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.function.ThrowingRunnable;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

/** The unit is a fake one on the loopback interface, which only the rule of these tests accepts. */
@RunWith(RobolectricTestRunner.class)
public class GreeFamilyTest {

    private static final ClimateState WANTED = new ClimateState(true, "heat", 25, null, "high");

    private final InetAddress loopback = InetAddress.getLoopbackAddress();
    private final FakeAccess network = new FakeAccess(loopback);
    private final ClimateLimits limits = new ClimateLimits();
    private FakeGree gree;
    private GreeFamily family;

    @Before
    public void setUp() throws Exception {
        limits.searchMs = 400;
        limits.answerMs = 400;
        use(new FakeGree());
    }

    @After
    public void tearDown() {
        gree.close();
    }

    private void use(FakeGree next) {
        if (gree != null) {
            gree.close();
        }
        gree = next;
        limits.greePort = gree.port();
        family = new GreeFamily(network, LocalNetwork::address, InetAddress::isLoopbackAddress, limits);
    }

    private List<String> search() throws TvError {
        List<String> found = new ArrayList<>();
        family.search((name, identity, address) -> found.add(name + " " + identity + " " + address.getHostAddress()));
        return found;
    }

    private static void refuses(String code, ThrowingRunnable work) {
        assertEquals(code, assertThrows(TvError.class, work).code);
    }

    @Test
    public void findsAUnitByABroadcastInThePresentNetwork() throws Exception {
        assertEquals(List.of("Sala de Teste " + FakeGree.MAC + " 127.0.0.1"), search());
        use(new FakeGree(true, true));
        assertEquals(List.of("Sala de Teste " + FakeGree.MAC + " 127.0.0.1"), search());
        assertEquals("the search asks once", List.of("scan"), gree.asked);
    }

    @Test
    public void aSearchIgnoresAnAddressOutsideTheRule() throws Exception {
        family = new GreeFamily(network, LocalNetwork::address, address -> !address.equals(loopback), limits);
        assertTrue(search().isEmpty());
        network.network = null;
        refuses(TvError.NO_NETWORK, this::search);
    }

    @Test
    public void aSearchOutsideAPrivateNetworkSendsNothing() throws Exception {
        family = new GreeFamily(network, AddressRules::broadcast, InetAddress::isLoopbackAddress, limits);
        refuses(TvError.NO_NETWORK, this::search);
        assertTrue(gree.asked.isEmpty());
        network.network = new LocalNetwork(InetAddress.getByName("100.64.0.2"), 24, List.of());
        refuses(TvError.NO_NETWORK, this::search);
    }

    @Test
    public void connectsWithTheKeyThatTheUnitGives() throws Exception {
        PairedTv unit = family.connect(loopback);
        assertEquals("gree", unit.family());
        assertEquals("127.0.0.1", unit.address());
        assertTrue(unit.data().containsValue(FakeGree.KEY));
        assertEquals(FakeGree.MAC, family.identity(unit));
        assertEquals(List.of("scan", "bind", "status"), gree.asked);
        assertFalse(unit.toString().contains(FakeGree.KEY));
    }

    @Test
    public void speaksTheSecondEncryptionAlsoWhenTheSearchUsedTheFirst() throws Exception {
        for (boolean gcmSearch : new boolean[] { true, false }) {
            use(new FakeGree(true, gcmSearch));
            PairedTv unit = family.connect(loopback);
            assertEquals("cool", family.read(unit).state().mode());
            assertEquals("heat", family.apply(unit, WANTED).state().mode());
        }
    }

    @Test
    public void aUnitThatAnswersOnlyToTheCloudIsSaidSo() {
        gree.silent.add("bind");
        refuses(ClimateCodes.CLOUD_ONLY, () -> family.connect(loopback));
        gree.silent.remove("bind");
        gree.silent.add("status");
        refuses(ClimateCodes.CLOUD_ONLY, () -> family.connect(loopback));
        gree.silent.add("scan");
        refuses(TvError.UNREACHABLE, () -> family.connect(loopback));
    }

    @Test
    public void aKeyThatIsNotSixteenAsciiCharactersIsNoKey() {
        for (String key : new String[] { "12345678901234é", "123456789012345é", "123456789012345" }) {
            gree.key = key;
            refuses(ClimateCodes.CLOUD_ONLY, () -> family.connect(loopback));
        }
    }

    @Test
    public void readsTheStateInTheWordsOfTheSite() throws Exception {
        PairedTv unit = family.connect(loopback);
        Reading reading = family.read(unit);
        assertEquals(new ClimateState(true, "cool", 22, 27, "low"), reading.state());
        assertEquals(new ClimateState.Can(ClimateState.MODES, ClimateState.FANS, 16, 30, 1), reading.can());
        String[] modes = { "auto", "cool", "dry", "fan", "heat" };
        for (int mode = 0; mode < modes.length; mode++) {
            gree.columns.put("Mod", mode);
            assertEquals(modes[mode], family.read(unit).state().mode());
        }
        String[] fans = { "auto", "low", "medium", "medium", "medium", "high" };
        for (int fan = 0; fan < fans.length; fan++) {
            gree.columns.put("WdSpd", fan);
            assertEquals(fans[fan], family.read(unit).state().fan());
        }
    }

    @Test
    public void whatTheUnitDoesNotTellIsMissingAndNotInvented() throws Exception {
        PairedTv unit = family.connect(loopback);
        gree.columns.put("TemSen", 0);
        gree.columns.put("SetTem", 8);
        gree.columns.put("Mod", 9);
        ClimateState state = family.read(unit).state();
        assertNull(state.current());
        assertNull(state.target());
        assertNull(state.mode());
        gree.columns.put("TemSen", 24);
        assertEquals("a sensor without the offset", Integer.valueOf(24), family.read(unit).state().current());
        gree.columns.remove("WdSpd");
        gree.columns.remove("TemSen");
        Reading without = family.read(unit);
        assertNull(without.state().fan());
        assertTrue(without.can().fan().isEmpty());
        refuses(TvError.UNSUPPORTED, () -> family.apply(unit, WANTED));
        assertEquals("heat", family.apply(unit, new ClimateState(true, "heat", 25, null, null)).state().mode());
        gree.columns.remove("Pow");
        refuses(TvError.FAILED, () -> family.read(unit));
    }

    @Test
    public void sendsTheWholeStateOnceAndReadsItBack() throws Exception {
        PairedTv unit = family.connect(loopback);
        gree.asked.clear();
        assertEquals(new ClimateState(true, "heat", 25, 27, "high"), family.apply(unit, WANTED).state());
        assertEquals(List.of("status", "cmd", "status"), gree.asked);
        JSONObject sent = gree.commands.get(0);
        assertEquals(4, sent.length());
        assertEquals(1, sent.getInt("Pow"));
        assertEquals(4, sent.getInt("Mod"));
        assertEquals(25, sent.getInt("SetTem"));
        assertEquals(5, sent.getInt("WdSpd"));
        gree.stuck = true;
        assertEquals("what is read counts", "heat", family.apply(unit, new ClimateState(false, "cool", 20, null, "low")).state().mode());
    }

    @Test
    public void aFanThatDoesNotChangeKeepsItsSpeedAndAnotherOneEndsTurboAndQuiet() throws Exception {
        PairedTv unit = family.connect(loopback);
        gree.columns.put("WdSpd", 2);
        gree.columns.put("Tur", 1);
        family.apply(unit, new ClimateState(true, "cool", 23, null, "medium"));
        assertEquals(2, gree.commands.get(0).getInt("WdSpd"));
        assertFalse(gree.commands.get(0).has("Tur"));
        family.apply(unit, new ClimateState(true, "cool", 23, null, "low"));
        assertEquals(0, gree.commands.get(1).getInt("Tur"));
        assertFalse(gree.commands.get(1).has("Quiet"));
    }

    @Test
    public void refusesAStateTheUnitDoesNotAccept() throws Exception {
        PairedTv unit = family.connect(loopback);
        refuses(TvError.INVALID, () -> family.apply(unit, new ClimateState(true, "cool", 15, null, "low")));
        refuses(TvError.INVALID, () -> family.apply(unit, new ClimateState(true, "cool", 31, null, "low")));
        refuses(TvError.INVALID, () -> family.apply(unit, new ClimateState(true, "cool", 22, null, null)));
        refuses(TvError.INVALID, () -> family.apply(unit, new ClimateState(true, null, 22, null, "low")));
        assertTrue(gree.commands.isEmpty());
        gree.result = 500;
        refuses(TvError.FAILED, () -> family.apply(unit, WANTED));
    }

    @Test
    public void aCommandWithoutAnAnswerIsUncertainAndNeverRepeated() throws Exception {
        PairedTv unit = family.connect(loopback);
        gree.silent.add("cmd");
        refuses(TvError.UNCERTAIN, () -> family.apply(unit, WANTED));
        assertEquals(1, gree.commands.size());
        gree.silent.add("status");
        refuses(TvError.UNREACHABLE, () -> family.apply(unit, WANTED));
        assertEquals("nothing was sent to a unit that does not answer", 1, gree.commands.size());
    }

    @Test
    public void aLateAnswerIsNotTheAnswerOfTheNextQuestion() throws Exception {
        PairedTv unit = family.connect(loopback);
        gree.delayed.add("cmd");
        refuses(TvError.UNCERTAIN, () -> family.apply(unit, WANTED));
        gree.columns.put("Mod", 2);
        gree.late.countDown();
        assertEquals("dry", family.read(unit).state().mode());
        assertEquals(1, gree.commands.size());
    }

    @Test
    public void anAnswerFromAnotherAddressIsIgnored() throws Exception {
        PairedTv unit = family.connect(loopback);
        gree.byAnother.add("status");
        refuses(TvError.UNREACHABLE, () -> family.read(unit));
        assertFalse(family.proves(unit, loopback));
        gree.byAnother.clear();
        gree.byAnother.add("cmd");
        refuses(TvError.UNCERTAIN, () -> family.apply(unit, WANTED));
        gree.byAnother.add("bind");
        refuses(ClimateCodes.CLOUD_ONLY, () -> family.connect(loopback));
    }

    @Test
    public void onlyTheSameUnitProvesItself() throws Exception {
        PairedTv unit = family.connect(loopback);
        assertTrue(family.proves(unit, loopback));
        gree.key = "Zz3dEf6hIj9lMn0p";
        assertFalse(family.proves(unit, loopback));
        gree.key = FakeGree.KEY;
        gree.mac = "f4911e000002";
        assertFalse(family.proves(unit, loopback));
    }

    @Test
    public void asksNothingOfAnAddressOutsideTheRule() throws Exception {
        PairedTv unit = family.connect(loopback);
        gree.asked.clear();
        family = new GreeFamily(network, LocalNetwork::address, address -> false, limits);
        refuses(TvError.UNREACHABLE, () -> family.connect(loopback));
        refuses(TvError.UNREACHABLE, () -> family.read(unit));
        refuses(TvError.UNREACHABLE, () -> family.apply(unit, WANTED));
        assertTrue(gree.asked.isEmpty());
    }
}
