package br.uniover.app.tv.core;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import java.net.InetAddress;
import java.util.Arrays;
import org.junit.Test;

public class WakePacketTest {

    @Test
    public void repeatsTheAddressSixteenTimesAfterSixFullBytes() {
        byte[] packet = WakePacket.of("02:00:5E:10:20:30");
        assertEquals(102, packet.length);
        byte[] full = new byte[6];
        Arrays.fill(full, (byte) 0xff);
        assertArrayEquals(full, Arrays.copyOf(packet, 6));
        for (int at = 6; at < 102; at += 6) {
            assertArrayEquals(new byte[] { 2, 0, 0x5e, 0x10, 0x20, 0x30 }, Arrays.copyOfRange(packet, at, at + 6));
        }
    }

    @Test
    public void refusesWhatIsNotAnAddress() {
        assertNull(WakePacket.of(null));
        assertNull(WakePacket.of("02:00:5E:10:20"));
        assertNull(WakePacket.of("02:00:5E:10:20:ZZ"));
        assertNull(WakePacket.of("00:00:00:00:00:00"));
        assertNull("multicast", WakePacket.of("01:00:5E:10:20:30"));
        assertNull("multicast", WakePacket.of("33:33:00:00:00:01"));
        assertNull("broadcast", WakePacket.of("FF:FF:FF:FF:FF:FF"));
    }

    private static String broadcast(String own, int prefix) {
        InetAddress all = AddressRules.broadcast(AddressRulesTest.network(own, prefix, "192.168.40.1"));
        return all == null ? null : all.getHostAddress();
    }

    @Test
    public void aNetworkWithoutAPrivateBroadcastHasNowhereToSend() {
        for (String own : new String[] { "203.0.113.5", "100.64.0.5", "169.254.3.4", "127.0.0.1", "fe80::1" }) {
            assertNull(own, broadcast(own, 24));
        }
        for (int prefix : new int[] { 0, 8, 31, 32 }) {
            assertNull(String.valueOf(prefix), broadcast("192.168.40.23", prefix));
        }
        assertEquals("192.168.40.23", broadcast("192.168.40.21", 30));
        assertNull(AddressRules.broadcast(null));
    }

    @Test
    public void goesToTheBroadcastOfTheCurrentNetwork() {
        assertEquals("192.168.40.255", broadcast("192.168.40.23", 24));
        assertEquals("10.1.255.255", broadcast("10.1.2.3", 16));
    }
}
