package br.uniover.app.tv.roku;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.TvError;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.util.List;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/** What is understood from the answer of a Roku on loopback about itself. */
public class RokuInfoTest {

    private static final String PATH = "/query/device-info";

    private FakeRoku roku;

    @Before
    public void setUp() throws Exception {
        roku = new FakeRoku();
    }

    @After
    public void tearDown() throws Exception {
        roku.close();
    }

    private RokuInfo read(int maxBytes) throws TvError {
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
        Dialer dialer = new Dialer(network, InetAddress::isLoopbackAddress);
        RokuOptions options = new RokuOptions(roku.port(), 2_000, 5_000, maxBytes);
        return RokuInfo.read(new RokuHttp(dialer, InetAddress.getLoopbackAddress(), options));
    }

    private RokuInfo with(String fields) throws TvError {
        roku.xml(PATH, "<device-info>" + fields + "</device-info>");
        return read(64 * 1024);
    }

    private static String serial(String text) {
        return "<serial-number>" + text + "</serial-number>";
    }

    @Test
    public void anAnswerOfTheLargestSizeIsReadAndOneByteMoreIsNot() throws Exception {
        String body = "<device-info>" + serial(FakeRoku.SERIAL) + "</device-info>";
        int size = FakeRoku.answer("200 OK", body).length;
        roku.xml(PATH, body);
        assertEquals(FakeRoku.SERIAL, read(size).serial());
        assertEquals(TvError.UNREACHABLE, assertThrows(TvError.class, () -> read(size - 1)).code);
    }

    @Test
    public void anotherStatusIsUnreachable() {
        for (String status : List.of("204 No Content", "404 Not Found", "500 Internal Server Error")) {
            roku.status(PATH, status);
            assertEquals(status, TvError.UNREACHABLE, assertThrows(TvError.class, () -> read(64 * 1024)).code);
        }
    }

    @Test
    public void withoutAnyFieldNothingIsRefused() throws Exception {
        RokuInfo info = with("");
        assertNull(info.serial());
        assertNull(info.name());
        assertFalse(info.blocked());
        assertTrue(info.reachesVolume());
    }

    @Test
    public void aSerialHasFrom1To64VisibleAsciiCharacters() throws Exception {
        for (String good : List.of("1", "!~", "X".repeat(64))) {
            assertEquals(good, with(serial(good)).serial());
        }
        for (String bad : List.of("", "X".repeat(65), "X 1", "X\n1", "X\u00e91")) {
            assertNull(bad, with(serial(bad)).serial());
        }
    }

    @Test
    public void theNameOfTheModelStandsInForAnEmptyOne() throws Exception {
        String model = "<friendly-model-name>Modelo</friendly-model-name>";
        assertEquals("Sala", with("<user-device-name>Sala</user-device-name>" + model).name());
        assertEquals("Modelo", with("<user-device-name> </user-device-name>" + model).name());
        assertEquals("Modelo", with(model).name());
        assertNull(with("<user-device-name/><friendly-model-name/>").name());
    }

    @Test
    public void onlyTheTwoModesOfTheRokuBlockInAnyCase() throws Exception {
        for (String mode : List.of("Limited", "DISABLED")) {
            assertTrue(mode, with("<ecp-setting-mode>" + mode + "</ecp-setting-mode>").blocked());
        }
        for (String mode : List.of("", "permissive", "limited mode")) {
            assertFalse(mode, with("<ecp-setting-mode>" + mode + "</ecp-setting-mode>").blocked());
        }
    }
}
