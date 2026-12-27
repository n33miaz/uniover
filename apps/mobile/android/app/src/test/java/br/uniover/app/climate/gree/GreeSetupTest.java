package br.uniover.app.climate.gree;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.climate.ClimateCodes;
import br.uniover.app.climate.ClimateLimits;
import br.uniover.app.climate.FakeAccess;
import br.uniover.app.tv.core.AddressRules;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.TvError;
import java.net.InetAddress;
import java.util.List;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

@RunWith(RobolectricTestRunner.class)
public class GreeSetupTest {

    private static final String WIFI = "Rede de Teste";
    private static final String PASSWORD = "uma/senha\"\\de teste";

    private final InetAddress loopback = InetAddress.getLoopbackAddress();
    private final FakeAccess network = new FakeAccess(loopback);
    private final ClimateLimits limits = new ClimateLimits();
    private FakeGree gree;
    private GreeSetup setup;

    @Before
    public void setUp() throws Exception {
        limits.answerMs = 400;
        gree = new FakeGree();
        limits.greePort = gree.port();
        setup = new GreeSetup(network, InetAddress::isLoopbackAddress, limits);
    }

    @After
    public void tearDown() {
        gree.close();
    }

    /** The network is given back in every ending, and the failure says nothing of the Wi-Fi of the home. */
    private String send() {
        int before = network.releases;
        String outcome = "ok";
        try {
            setup.send(WIFI, PASSWORD);
        } catch (TvError e) {
            outcome = e.code;
            assertFalse(e.toString().contains(PASSWORD) || e.toString().contains(WIFI));
        }
        assertEquals(before + 1, network.releases);
        return outcome;
    }

    @Test
    public void tellsTheUnitTheWifiOfTheHomeOnce() throws Exception {
        assertEquals("ok", send());
        assertEquals(List.of("wlan"), gree.asked);
        assertEquals(WIFI, gree.plain.get(0).getString("ssid"));
        assertEquals(PASSWORD, gree.plain.get(0).getString("psw"));
    }

    @Test
    public void givesTheNetworkBackAfterEveryFailure() {
        gree.result = 500;
        assertEquals(TvError.FAILED, send());
        gree.silent.add("wlan");
        assertEquals(TvError.UNCERTAIN, send());
        assertEquals("one question for each time the person asked", 2, gree.plain.size());
        network.refusal = new TvError(ClimateCodes.JOIN_REFUSED);
        assertEquals(ClimateCodes.JOIN_REFUSED, send());
        assertEquals(2, gree.plain.size());
    }

    @Test
    public void talksOnlyToTheGatewayOfTheNetworkOfTheUnit() throws Exception {
        InetAddress other = InetAddress.getByName("127.0.0.9");
        for (List<InetAddress> gateways : List.of(List.<InetAddress>of(), List.of(loopback, other), List.of(other))) {
            network.network = new LocalNetwork(loopback, 32, gateways);
            assertFalse("ok".equals(send()));
        }
        network.network = null;
        assertEquals(TvError.UNREACHABLE, send());
        setup = new GreeSetup(network, GreeSetup.PRIVATE, limits);
        network.network = new LocalNetwork(loopback, 32, List.of(loopback));
        assertEquals("a public or loopback address is no unit", TvError.UNREACHABLE, send());
        assertTrue(gree.plain.isEmpty());
        assertFalse(
            "the rule of every other connection is the same",
            AddressRules.allows(
                InetAddress.getByName("192.168.1.1"),
                new LocalNetwork(InetAddress.getByName("192.168.1.2"), 24, List.of(InetAddress.getByName("192.168.1.1")))
            )
        );
    }

    @Test
    public void aSurpriseAlsoGivesTheNetworkBack() {
        setup = new GreeSetup(network, address -> { throw new IllegalStateException(); }, limits);
        assertThrows(IllegalStateException.class, () -> setup.send(WIFI, PASSWORD));
        assertEquals(1, network.releases);
    }
}
