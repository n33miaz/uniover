package br.uniover.app.tv.core;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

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
    }

    @Test
    public void goesToTheBroadcastOfTheCurrentNetwork() {
        assertEquals("192.168.40.255", AddressRulesTest.network("192.168.40.23", 24, "192.168.40.1").broadcast().getHostAddress());
        assertEquals("10.1.255.255", AddressRulesTest.network("10.1.2.3", 16, "10.1.0.1").broadcast().getHostAddress());
    }
}
