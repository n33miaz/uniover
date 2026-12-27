package br.uniover.app.tv.roku;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvLook;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.util.List;
import java.util.Map;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/** What a Roku tells of its power. */
public class RokuLookTest {

    private static final InetAddress HERE = InetAddress.getLoopbackAddress();

    private FakeRoku roku;
    private RokuFamily family;

    @Before
    public void setUp() throws Exception {
        roku = new FakeRoku();
        NetworkAccess network = new NetworkAccess() {
            @Override
            public LocalNetwork current() {
                return null;
            }

            @Override
            public void bind(Socket socket) {}

            @Override
            public void bind(DatagramSocket socket) {}
        };
        family = new RokuFamily(
            new Dialer(network, HERE::equals),
            new TvLimits(),
            new RokuOptions(roku.port(), 2_000, 5_000, 16 * 1024),
            () -> {
                throw new AssertionError("a question explains nothing");
            }
        );
    }

    @After
    public void tearDown() throws Exception {
        roku.close();
    }

    private TvLook look(String address) {
        return family.look(new PairedTv("tv", "roku", "Sala", address, null, Map.of(PairedTv.CERTIFICATE, FakeRoku.SERIAL)));
    }

    private TvLook with(String fields) {
        roku.info(FakeRoku.SERIAL, fields);
        return look(HERE.getHostAddress());
    }

    @Test
    public void aRokuTvTellsItsPower() {
        assertTrue(family.asksPower());
        assertEquals(TvLook.ON, with("<is-tv>true</is-tv><power-mode>PowerOn</power-mode>"));
        for (String mode : List.of("Ready", "DisplayOff", "PowerOff")) {
            assertEquals(mode, TvLook.STANDBY, with("<is-tv>true</is-tv><power-mode>" + mode + "</power-mode>"));
        }
        assertTrue(roku.posts.isEmpty());
    }

    @Test
    public void aModeNobodyKnowsAndOneThatDidNotComeOnlyAnswer() {
        assertEquals(TvLook.ANSWERS, with("<is-tv>true</is-tv><power-mode>Other</power-mode>"));
        assertEquals(TvLook.ANSWERS, with("<is-tv>true</is-tv>"));
    }

    @Test
    public void aPlayerDoesNotSpeakForTheTvItIsConnectedTo() {
        assertEquals(TvLook.ANSWERS, with("<is-tv>false</is-tv><power-mode>PowerOn</power-mode>"));
    }

    @Test
    public void aRefusalIsAnAnswerAndAnotherRokuIsNot() {
        roku.status("/query/device-info", "403 Forbidden");
        assertEquals(TvLook.ANSWERS, look(HERE.getHostAddress()));
        roku.status("/query/device-info", "500 Error");
        assertEquals(TvLook.ANSWERS, look(HERE.getHostAddress()));
        roku.info("X000000TEST2", "<is-tv>true</is-tv><power-mode>PowerOn</power-mode>");
        assertEquals(TvLook.NOTHING, look(HERE.getHostAddress()));
    }

    @Test
    public void nobodyAtTheAddressIsSilence() {
        // The rule of these tests refuses it, so a connection to it ends as one that nobody answered.
        assertEquals(TvLook.SILENT, look("127.0.0.9"));
    }
}
