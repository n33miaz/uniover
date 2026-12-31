package br.uniover.app.tv.core;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Function;
import org.junit.Test;

/** The packets go to a "network" of one address on the loopback interface, which only the rule of these tests accepts. */
public class LocalWakeTest {

    private static final String MAC = "02:00:5E:10:20:30";

    private final AtomicLong now = new AtomicLong(1_000_000);

    private LocalWake over(LocalNetwork network, Function<LocalNetwork, InetAddress> rule, int... ports) {
        NetworkAccess access = new NetworkAccess() {
            @Override
            public LocalNetwork current() {
                return network;
            }

            @Override
            public NetworkAccess snapshot() {
                return network == null ? null : this;
            }

            @Override
            public void bind(Socket socket) {}

            @Override
            public void bind(DatagramSocket socket) {}
        };
        return new LocalWake(access, rule, ports, LocalWake.GAP_MS, now::get);
    }

    private static String target(LocalNetwork network) {
        InetAddress target = new LocalWakeTest().over(network, AddressRules::broadcast).target();
        return target == null ? null : target.getHostAddress();
    }

    private static String refusal(LocalWake wake, String mac) {
        return assertThrows(TvError.class, () -> wake.wake(mac)).code;
    }

    private static byte[] received(DatagramSocket socket) throws Exception {
        socket.setSoTimeout(5_000);
        DatagramPacket packet = new DatagramPacket(new byte[200], 200);
        socket.receive(packet);
        return Arrays.copyOf(packet.getData(), packet.getLength());
    }

    @Test
    public void aimsAtTheBroadcastOfTheCurrentPrivateNetwork() {
        assertEquals("192.168.40.255", target(AddressRulesTest.network("192.168.40.23", 24, "192.168.40.1")));
        assertEquals("192.168.40.31", target(AddressRulesTest.network("192.168.40.23", 28, "192.168.40.17")));
        assertNull(target(AddressRulesTest.network("8.8.8.7", 24, "8.8.8.1")));
        assertNull(target(AddressRulesTest.network("127.0.0.1", 32, "127.0.0.2")));
        assertNull(target(null));
    }

    @Test
    public void usesPorts9And7() {
        assertArrayEquals(new int[] { 9, 7 }, LocalWake.PORTS);
    }

    @Test
    public void sendsOnePacketToEachPortAndRestsBeforeTheNextBurst() throws Exception {
        InetAddress loopback = InetAddress.getLoopbackAddress();
        try (DatagramSocket first = new DatagramSocket(0, loopback); DatagramSocket second = new DatagramSocket(0, loopback)) {
            LocalWake wake = over(
                new LocalNetwork(loopback, 32, List.of()),
                LocalNetwork::address,
                first.getLocalPort(),
                second.getLocalPort()
            );
            wake.wake(MAC);
            assertArrayEquals(WakePacket.of(MAC), received(first));
            assertArrayEquals(WakePacket.of(MAC), received(second));

            now.addAndGet(LocalWake.GAP_MS - 1);
            assertEquals(TvError.RATE_LIMITED, refusal(wake, MAC));
            first.setSoTimeout(200);
            assertThrows(SocketTimeoutException.class, () -> first.receive(new DatagramPacket(new byte[200], 200)));

            now.addAndGet(1);
            wake.wake(MAC);
            assertEquals(102, received(first).length);
        }
    }

    @Test
    public void refusesWhatIsNotTheAddressOfOneDevice() {
        for (String mac : new String[] {
            null, "", "02:00:5E:10:20", "02:00:5E:10:20:ZZ", "02005E102030", "00:00:00:00:00:00", "FF:FF:FF:FF:FF:FF",
            "01:00:5E:10:20:30", "33:33:00:00:00:01",
        }) {
            assertFalse(String.valueOf(mac), LocalWake.isDevice(mac));
            assertEquals(TvError.INVALID, refusal(over(null, AddressRules::broadcast), mac));
        }
        assertTrue(LocalWake.isDevice(MAC));
        assertTrue(LocalWake.isDevice("02:00:5e:10:20:3a"));
    }

    @Test
    public void withoutALocalNetworkNothingIsSentAndTheNextTryIsFree() {
        LocalWake wake = over(null, AddressRules::broadcast);
        assertFalse(wake.hasNetwork());
        assertEquals(TvError.NO_NETWORK, refusal(wake, MAC));
        assertEquals(TvError.NO_NETWORK, refusal(wake, MAC));
    }
}
