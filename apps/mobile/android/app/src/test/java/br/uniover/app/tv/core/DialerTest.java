package br.uniover.app.tv.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import org.junit.Test;

/** Only a device that is on and refuses the port may have its service started again. */
public class DialerTest {

    private static final NetworkAccess NETWORK = new NetworkAccess() {
        @Override
        public LocalNetwork current() {
            return null;
        }

        @Override
        public void bind(Socket socket) {}

        @Override
        public void bind(DatagramSocket socket) {}
    };

    private static TvError failure(AddressRules.Check rule, InetAddress address, int port) {
        TvError error = assertThrows(TvError.class, () -> new Dialer(NETWORK, rule).open(address, port, 300));
        assertEquals(TvError.UNREACHABLE, error.code);
        return error;
    }

    @Test
    public void aClosedPortIsARefusal() throws Exception {
        int port;
        try (ServerSocket server = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            port = server.getLocalPort();
        }
        assertTrue(failure(InetAddress::isLoopbackAddress, InetAddress.getLoopbackAddress(), port).refused);
    }

    @Test
    public void anAddressOutsideTheRuleIsNot() {
        assertFalse(failure(address -> false, InetAddress.getLoopbackAddress(), 1).refused);
    }

    @Test
    public void aDeviceThatDoesNotAnswerIsNot() throws Exception {
        try (FakeLan lan = new FakeLan(address -> FakeLan.Answer.SILENCE)) {
            assertFalse(failure(address -> true, AddressRulesTest.ip("192.168.40.50"), 6466).refused);
        }
    }
}
