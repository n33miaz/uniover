package br.uniover.app.tv.androidtv;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.TvLink;
import java.io.ByteArrayInputStream;
import java.io.EOFException;
import java.io.IOException;
import java.util.Arrays;
import org.junit.Test;

/** Messages of the remote port that are cut, oversized, empty or carry something this app does not know. */
public class RemoteMessagesTest {

    /** The largest message the reader accepts, without the length in front. */
    static final int LARGEST = 1 << 20;
    /** Fields 100 to 103, one of each type: a number, eight bytes, a text and four bytes. */
    static final String UNKNOWN = "a006ac02" + "a9060102030405060708" + "b20603010203" + "bd0601020304";
    /** Lengths that do not fit in three bytes; the third is 2^32 + 3, which is 3 when cut to 32 bits. */
    static final String[] TOO_LONG = {
        "04",
        "ffffffff07",
        "8380808010",
        "8080808008",
        "ffffffffffffffffff01",
        "80808080808080808001",
    };

    static Proto.Message read(byte[] bytes) throws IOException {
        return Proto.read(new ByteArrayInputStream(bytes));
    }

    static Proto.Message read(String hex) throws IOException {
        return read(ProtoTest.bytes(hex));
    }

    /** The content with its length in front, in one byte. */
    static String sized(String hex) {
        int length = hex.length() / 2;
        assertEquals("the length must fit in one byte", length, length & 0x7f);
        return String.format("%02x", length) + hex;
    }

    /** Every way the connection may end in the middle of the message. */
    static void refusesEveryCut(byte[] whole) {
        for (int length = 0; length < whole.length; length++) {
            byte[] cut = Arrays.copyOf(whole, length);
            assertThrows(ProtoTest.hex(cut), EOFException.class, () -> read(cut));
        }
    }

    private static byte[][] messages() {
        return new byte[][] {
            RemoteMessages.configure(RemoteMessages.FEATURES).framed(),
            RemoteMessages.active(RemoteMessages.FEATURES).framed(),
            RemoteMessages.pong(300).framed(),
            RemoteMessages.key(RemoteKeys.code("INPUT"), TvLink.Direction.SHORT).framed(),
            RemoteMessages.text("Olá", 7, 9).framed(),
            RemoteMessages.link("https://example.com/a").framed(),
        };
    }

    // --- cut ----------------------------------------------------------------------------------------

    @Test
    public void refusesAMessageCutAtAnyByte() {
        for (byte[] whole : messages()) {
            refusesEveryCut(whole);
        }
    }

    @Test
    public void refusesAFieldThatEndsAfterItsMessage() {
        for (byte[] whole : messages()) {
            String body = ProtoTest.hex(whole).substring(2);
            for (int length = 1; length < body.length() / 2; length++) {
                String cut = sized(body.substring(0, length * 2));
                assertThrows(cut, EOFException.class, () -> read(cut));
            }
        }
    }

    @Test
    public void aPartWithBrokenContentIsMissing() throws Exception {
        for (String broken : new String[] { "08", "08ac", "0a0201", "0d010203", "0901020304050607", "0b" }) {
            Proto.Message message = read(sized("42" + sized(broken)));
            assertNull(broken, message.message(8));
            assertEquals(broken, ProtoTest.hex(message.bytes(8)));
        }
    }

    // --- unknown ------------------------------------------------------------------------------------

    @Test
    public void skipsFieldsItDoesNotKnow() throws Exception {
        String ping = "42" + sized(UNKNOWN + "08ac02" + UNKNOWN);
        int value = read(sized(UNKNOWN + ping + UNKNOWN)).message(8).number(1, 0);
        assertEquals(300, value);
        assertEquals("054a0308ac02", ProtoTest.hex(RemoteMessages.pong(value).framed()));
    }

    @Test
    public void skipsTheLargestFieldNumber() throws Exception {
        assertEquals(300, read(sized("f8ffffff0f01" + "420308ac02")).message(8).number(1, 0));
    }

    @Test
    public void aMessageWithOnlyUnknownFieldsHasNoKnownPart() throws Exception {
        Proto.Message message = read(sized(UNKNOWN));
        for (int part : new int[] { 1, 2, 8, 20, 21, 22, 40, 50 }) {
            assertNull(message.message(part));
        }
    }

    @Test
    public void aKnownFieldOfAnotherTypeIsMissing() throws Exception {
        Proto.Message number = read(sized("4001"));
        assertNull(number.message(8));
        assertNull(number.bytes(8));
        assertEquals("", number.text(8));
        assertEquals(7, read(sized("42" + sized("0a0101"))).message(8).number(1, 7));
    }

    @Test
    public void refusesFieldTypesThatDoNotExist() {
        for (String tag : new String[] { "43", "44", "46", "47" }) {
            assertThrows(tag, IOException.class, () -> read(sized(tag + "0308ac02")));
        }
    }

    // --- oversized ----------------------------------------------------------------------------------

    @Test
    public void readsTheLargestMessageAndRefusesOneByteMore() throws Exception {
        // Field 90 and the text inside it take nine bytes of types and lengths.
        String link = "a".repeat(LARGEST - 9);
        byte[] largest = RemoteMessages.link(link).framed();
        assertEquals(LARGEST + 3, largest.length);
        assertEquals(link, read(largest).message(90).text(1));

        byte[] larger = RemoteMessages.link(link + "a").framed();
        assertEquals("message too long", assertThrows(IOException.class, () -> read(larger)).getMessage());
    }

    @Test
    public void refusesAnOversizedMessageBeforeReadingIt() {
        for (String length : new String[] { "818040", "ffffff7f", "8080808001", "ffffffff0f" }) {
            ByteArrayInputStream in = new ByteArrayInputStream(ProtoTest.bytes(length + "420308ac02"));
            IOException refused = assertThrows(length, IOException.class, () -> Proto.read(in));
            assertEquals(length, "message too long", refused.getMessage());
            assertTrue(length, in.available() >= 5);
        }
    }

    @Test
    public void refusesAFieldLongerThanItsMessage() {
        for (String length : TOO_LONG) {
            assertThrows(length, EOFException.class, () -> read(sized("42" + length + "08ac02")));
            assertThrows(length, EOFException.class, () -> read(sized("b206" + length + "010203")));
        }
    }

    @Test
    public void refusesANumberOfMoreThanTenBytes() throws Exception {
        // A reader that stopped at the tenth byte would take the last two for another field.
        String number = "08" + "ff".repeat(10) + "0801";
        IOException refused = assertThrows(IOException.class, () -> read(sized(number)));
        assertEquals("number too long", refused.getMessage());
        assertNull(read(sized("42" + sized(number))).message(8));
    }

    @Test
    public void answersANegativePingWithTheSameNumber() throws Exception {
        String minusOne = "08" + "ff".repeat(9) + "01";
        int value = read(sized("42" + sized(minusOne))).message(8).number(1, 0);
        assertEquals(-1, value);
        assertEquals(sized("4a" + sized(minusOne)), ProtoTest.hex(RemoteMessages.pong(value).framed()));
    }

    // --- empty --------------------------------------------------------------------------------------

    @Test
    public void anEmptyMessageHasNothingAndLeavesTheNextOneWhole() throws Exception {
        ByteArrayInputStream in = new ByteArrayInputStream(ProtoTest.bytes("00" + "05420308ac02"));
        Proto.Message empty = Proto.read(in);
        assertEquals(0, empty.raw().length);
        assertNull(empty.message(8));
        assertNull(empty.bytes(8));
        assertEquals("", empty.text(8));
        assertEquals(7, empty.number(8, 7));
        assertEquals(300, Proto.read(in).message(8).number(1, 0));
        assertThrows(EOFException.class, () -> Proto.read(in));
    }

    @Test
    public void anEmptyPartIsThereWithoutValues() throws Exception {
        Proto.Message ping = read("024200").message(8);
        assertNotNull(ping);
        assertEquals("024a00", ProtoTest.hex(RemoteMessages.pong(ping.number(1, 0)).framed()));
        Proto.Message power = read("03c20200").message(40);
        assertNotNull(power);
        assertEquals(0, power.number(1, 0));
    }

    @Test
    public void writesEmptyValuesThatCanBeReadBack() throws Exception {
        assertEquals("021200", ProtoTest.hex(RemoteMessages.active(0).framed()));
        assertEquals("05d205020a00", ProtoTest.hex(RemoteMessages.link("").framed()));
        assertArrayEquals(new byte[0], read(RemoteMessages.link("").framed()).message(90).bytes(1));

        Proto.Message configure = read(RemoteMessages.configure(0).framed()).message(1);
        assertEquals(7, configure.number(1, 7));
        assertEquals("atvremote", configure.message(2).text(5));

        Proto.Message text = read(RemoteMessages.text("", 0, 0).framed()).message(21);
        assertEquals(7, text.number(1, 7));
        assertEquals(7, text.number(2, 7));
        assertArrayEquals(new byte[0], text.message(3).message(2).bytes(3));
    }

    @Test
    public void aTextThatIsNotUtf8IsStillRead() throws Exception {
        String field = "12" + sized("12" + sized("6fc328"));
        assertEquals("o\uFFFD(", read(sized("a201" + sized(field))).message(20).message(2).text(2));
    }
}
