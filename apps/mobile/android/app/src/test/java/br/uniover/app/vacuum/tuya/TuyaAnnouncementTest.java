package br.uniover.app.vacuum.tuya;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import java.net.InetAddress;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.Map;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

/** The messages made by hand of the probe of the agent, in the same shapes. */
@RunWith(RobolectricTestRunner.class)
public class TuyaAnnouncementTest {

    private static final String PRODUCT = "syntheticproduct";

    private static byte[] announcement(String version) throws Exception {
        return FakeTuya.announcement(version, FakeTuya.DEVICE, PRODUCT);
    }

    private static byte[] plain(String text) {
        return FakeTuya.frame(0, 0x13, 0, FakeTuya.bytes(text));
    }

    @Test
    public void readsTheAnnouncementOfEachVersion() throws Exception {
        for (String version : new String[] { "3.1", "3.2", "3.3", "3.4", "3.5" }) {
            assertEquals(
                Map.of("device", FakeTuya.DEVICE, "version", version, "product", PRODUCT),
                TuyaAnnouncement.read(announcement(version))
            );
        }
    }

    @Test
    public void readsTheOtherShapesOfAMessage() throws Exception {
        byte[] body = FakeTuya.body("3.5", FakeTuya.DEVICE, PRODUCT);
        byte[] withCode = ByteBuffer.allocate(body.length + 4).putInt(0).put(body).array();
        for (byte[] message : new byte[][] {
            FakeTuya.frame6699(withCode),
            FakeTuya.frame6699(Arrays.copyOf(body, body.length + 2)),
            FakeTuya.ecb(Cipher.ENCRYPT_MODE, FakeTuya.shared(), body),
        }) {
            assertEquals(FakeTuya.DEVICE, TuyaAnnouncement.read(message).get("device"));
        }
    }

    @Test
    public void aMessageCutAnywhereOrWithAChangedByteIsIgnored() throws Exception {
        for (String version : new String[] { "3.1", "3.3", "3.5" }) {
            byte[] message = announcement(version);
            for (int size = 0; size < message.length; size++) {
                assertNull(version + " " + size, TuyaAnnouncement.read(Arrays.copyOf(message, size)));
            }
            message[40] ^= 1;
            assertNull(version, TuyaAnnouncement.read(message));
        }
    }

    @Test
    public void whatIsNoAnnouncementIsIgnored() throws Exception {
        for (byte[] message : new byte[][] {
            new byte[0],
            FakeTuya.bytes("not of this protocol"),
            FakeTuya.frame(0, 0x13, 0, new byte[0]),
            ByteBuffer.allocate(32).putInt(0x55aa).putInt(0).putInt(0x13).putInt(0).array(),
            ByteBuffer.allocate(32).putInt(0x55aa).putInt(0).putInt(0x13).putInt(-1).array(),
            ByteBuffer.allocate(27).putInt(0x6699).putShort((short) 0).putInt(0).putInt(0x13).putInt(3).array(),
            ByteBuffer.allocate(27).putInt(0x6699).putShort((short) 0).putInt(0).putInt(0x13).putInt(Integer.MAX_VALUE).array(),
            plain("{not json}"),
            plain("{\"a\":".repeat(2_000)),
            FakeTuya.frame(0, 0x13, 0, FakeTuya.ecb(Cipher.ENCRYPT_MODE, FakeTuya.shared(), FakeTuya.bytes("[1]"))),
            plain("{\"from\":\"app\",\"ip\":\"192.168.0.5\"}"),
            plain("{\"gwId\":7}"),
            plain("{\"gwId\":\"synthetic\\u001b[2J\"}"),
        }) {
            assertNull(TuyaAnnouncement.read(message));
        }
    }

    @Test
    public void aFieldThatIsNotPlainTextIsNotTold() {
        byte[] message = plain("{\"gwId\":\"" + FakeTuya.DEVICE + "\",\"productKey\":\"a\\u001b[2J\",\"version\":3.3}");
        assertEquals(Map.of("device", FakeTuya.DEVICE), TuyaAnnouncement.read(message));
    }

    @Test
    public void asksWithAMessageThatDevicesRead() throws Exception {
        byte[] message = TuyaAnnouncement.question(InetAddress.getByName("192.168.0.10"));
        ByteBuffer fields = ByteBuffer.wrap(message);
        assertEquals(0x6699, fields.getInt());
        assertEquals(0, fields.getShort());
        assertEquals(0, fields.getInt());
        assertEquals(0x25, fields.getInt());
        assertEquals(message.length - 22, fields.getInt());
        assertArrayEquals(new byte[] { 0, 0, (byte) 0x99, 0x66 }, Arrays.copyOfRange(message, message.length - 4, message.length));
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        GCMParameterSpec nonce = new GCMParameterSpec(128, message, 18, 12);
        cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(FakeTuya.shared(), "AES"), nonce);
        cipher.updateAAD(message, 4, 14);
        JSONObject question = new JSONObject(new String(cipher.doFinal(message, 30, message.length - 34)));
        assertEquals("app", question.getString("from"));
        assertEquals("192.168.0.10", question.getString("ip"));
    }
}
