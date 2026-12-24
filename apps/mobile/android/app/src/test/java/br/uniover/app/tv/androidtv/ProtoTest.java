package br.uniover.app.tv.androidtv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;

import br.uniover.app.tv.core.TvLink;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import org.junit.Test;

/** The expected bytes were written by the library the agent uses (androidtvremote2 0.3.2), length prefix included. */
public class ProtoTest {

    static String hex(byte[] bytes) {
        StringBuilder text = new StringBuilder();
        for (byte part : bytes) {
            text.append(String.format("%02x", part));
        }
        return text.toString();
    }

    static byte[] bytes(String hex) {
        byte[] bytes = new byte[hex.length() / 2];
        for (int i = 0; i < bytes.length; i++) {
            bytes[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        }
        return bytes;
    }

    private static Proto.Message read(String hex) throws IOException {
        return Proto.read(new ByteArrayInputStream(bytes(hex)));
    }

    private static String key(String key, TvLink.Direction direction) {
        return hex(RemoteMessages.key(RemoteKeys.code(key), direction).framed());
    }

    @Test
    public void writesTheKeysOfTheLibrary() {
        assertEquals("06520408171003", key("OK", TvLink.Direction.SHORT));
        assertEquals("06520408181003", key("VOLUME_UP", TvLink.Direction.SHORT));
        assertEquals("07520508b2011003", key("INPUT", TvLink.Direction.SHORT));
        assertEquals("06520408151001", key("LEFT", TvLink.Direction.START_LONG));
        assertEquals("06520408151002", key("LEFT", TvLink.Direction.END_LONG));
        assertEquals("065204081a1003", hex(RemoteMessages.key(RemoteKeys.POWER, TvLink.Direction.SHORT).framed()));
        assertEquals("06520408431003", hex(RemoteMessages.key(RemoteKeys.DEL, TvLink.Direction.SHORT).framed()));
        assertEquals("065204081d1003", hex(RemoteMessages.key(RemoteKeys.typing('a'), TvLink.Direction.SHORT).framed()));
    }

    @Test
    public void writesTheOtherMessagesOfTheLibrary() {
        assertEquals("17aa0114080710091a0e0801120a080210021a044f6cc3a1", hex(RemoteMessages.text("Olá", 7, 9).framed()));
        assertEquals("1ad205170a1568747470733a2f2f6578616d706c652e636f6d2f61", hex(RemoteMessages.link("https://example.com/a").framed()));
        assertEquals("1e0a1c08e704121718012201312a0961747672656d6f74653205312e302e30", hex(RemoteMessages.configure(639 & RemoteMessages.FEATURES).framed()));
        assertEquals("05120308e704", hex(RemoteMessages.active(615).framed()));
        assertEquals("054a0308ac02", hex(RemoteMessages.pong(300).framed()));
    }

    @Test
    public void writesThePairingMessagesOfTheLibrary() {
        assertEquals("21080210c801521a0a0961747672656d6f7465120d556e694f7665722050686f6e65", hex(PairingMessages.request("UniOver Phone").framed()));
        assertEquals("10080210c801a201080a04080310061801", hex(PairingMessages.options().framed()));
        assertEquals("10080210c801f201080a04080310061001", hex(PairingMessages.configuration().framed()));
        byte[] secret = new byte[32];
        for (int i = 0; i < 32; i++) {
            secret[i] = (byte) i;
        }
        assertEquals("2a080210c801c202220a20" + hex(secret), hex(PairingMessages.secret(secret).framed()));
    }

    @Test
    public void readsWhatTheTvSends() throws Exception {
        assertEquals(639, read("170a1508ff0412100a075456205465737412054d616b6572").message(1).number(1, 0));
        assertEquals(300, read("05420308ac02").message(8).number(1, 0));
        assertEquals(1, read("05c202020801").message(40).number(1, 0));
        Proto.Message volume = read("0c92030908011a015030643816").message(50);
        assertEquals(100, volume.number(6, 0));
        assertEquals(22, volume.number(7, 0));
        Proto.Message field = read("24a201210a130803620f636f6d2e6578616d706c652e617070120a080912026f6918022002").message(20);
        assertEquals("com.example.app", field.message(1).text(12));
        assertEquals("oi", field.message(2).text(2));
        assertEquals(9, field.message(2).number(1, 0));
        assertNull(field.message(3));
    }

    @Test
    public void refusesABrokenOrHugeMessage() {
        assertThrows(IOException.class, () -> read("05420308"));
        assertThrows(IOException.class, () -> read("ffffffff7f"));
        assertThrows(IOException.class, () -> read("ffffffffffffffffffffff01"));
        assertThrows(IOException.class, () -> read("03420908"));
    }
}
