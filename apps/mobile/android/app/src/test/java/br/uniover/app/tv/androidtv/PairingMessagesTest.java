package br.uniover.app.tv.androidtv;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;

import java.io.EOFException;
import java.io.IOException;
import org.junit.Test;

/** Messages of the pairing port that are cut, oversized, empty or carry something this app does not know. */
public class PairingMessagesTest {

    /** Version 2 and status 200, which start every message. */
    private static final String ENVELOPE = "080210c801";

    private static byte[][] messages() {
        return new byte[][] {
            PairingMessages.request("UniOver Phone").framed(),
            PairingMessages.options().framed(),
            PairingMessages.configuration().framed(),
            PairingMessages.secret(new byte[32]).framed(),
        };
    }

    // --- cut ----------------------------------------------------------------------------------------

    @Test
    public void refusesAMessageCutAtAnyByte() {
        for (byte[] whole : messages()) {
            RemoteMessagesTest.refusesEveryCut(whole);
        }
    }

    @Test
    public void aBodyCutBetweenFieldsLosesTheStepAndAnyOtherCutIsRefused() throws Exception {
        int[] steps = { 10, 20, 30, 40 };
        for (int i = 0; i < steps.length; i++) {
            String body = ProtoTest.hex(messages()[i]).substring(2);
            for (int length = 1; length < body.length() / 2; length++) {
                String cut = RemoteMessagesTest.sized(body.substring(0, length * 2));
                if (length == 2 || length == 5) {
                    Proto.Message message = RemoteMessagesTest.read(cut);
                    assertEquals(cut, length == 5 ? PairingMessages.OK : 0, message.number(2, 0));
                    assertNull(cut, message.bytes(steps[i]));
                } else {
                    assertThrows(cut, EOFException.class, () -> RemoteMessagesTest.read(cut));
                }
            }
        }
    }

    // --- unknown ------------------------------------------------------------------------------------

    @Test
    public void skipsFieldsItDoesNotKnow() throws Exception {
        String unknown = RemoteMessagesTest.UNKNOWN;
        Proto.Message answer = RemoteMessagesTest.read(
            RemoteMessagesTest.sized(unknown + ENVELOPE + unknown + "ca02030a0101" + unknown)
        );
        assertEquals(PairingMessages.OK, answer.number(2, 0));
        assertArrayEquals(new byte[] { 1 }, answer.message(41).bytes(1));
    }

    @Test
    public void aStatusOrStepOfAnotherTypeIsMissing() throws Exception {
        Proto.Message answer = RemoteMessagesTest.read(RemoteMessagesTest.sized("0802" + "1202c801" + "5801"));
        assertEquals(0, answer.number(2, 0));
        assertNull(answer.bytes(11));
    }

    @Test
    public void refusesFieldTypesThatDoNotExist() {
        for (String tag : new String[] { "5b", "5c", "5e", "5f" }) {
            String answer = RemoteMessagesTest.sized(ENVELOPE + tag + "00");
            assertThrows(tag, IOException.class, () -> RemoteMessagesTest.read(answer));
        }
    }

    // --- oversized ----------------------------------------------------------------------------------

    @Test
    public void refusesAStepLongerThanItsMessage() {
        for (String length : RemoteMessagesTest.TOO_LONG) {
            String answer = RemoteMessagesTest.sized(ENVELOPE + "ca02" + length + "0a0101");
            assertThrows(length, EOFException.class, () -> RemoteMessagesTest.read(answer));
        }
    }

    @Test
    public void aLongNameIsWrittenWhole() throws Exception {
        String name = "Sala é ".repeat(3_000);
        Proto.Message request = RemoteMessagesTest.read(PairingMessages.request(name).framed()).message(10);
        assertEquals("atvremote", request.text(1));
        assertEquals(name, request.text(2));
    }

    @Test
    public void refusesASecretLargerThanAnyMessage() {
        byte[] huge = PairingMessages.secret(new byte[RemoteMessagesTest.LARGEST]).framed();
        IOException refused = assertThrows(IOException.class, () -> RemoteMessagesTest.read(huge));
        assertEquals("message too long", refused.getMessage());
    }

    // --- empty --------------------------------------------------------------------------------------

    @Test
    public void anEmptyStepIsThere() throws Exception {
        assertArrayEquals(new byte[0], RemoteMessagesTest.read("07080210c8015a00").bytes(11));
        assertArrayEquals(new byte[0], RemoteMessagesTest.read("08080210c801a20100").bytes(20));
        assertArrayEquals(new byte[0], RemoteMessagesTest.read("08080210c801fa0100").bytes(31));
    }

    @Test
    public void aRefusedCodeHasAStatusAndNoStep() throws Exception {
        Proto.Message answer = RemoteMessagesTest.read("050802109203");
        assertEquals(PairingMessages.BAD_SECRET, answer.number(2, PairingMessages.OK));
        assertNull(answer.bytes(41));
    }

    @Test
    public void writesEmptyValuesThatCanBeReadBack() throws Exception {
        assertEquals("0a080210c801c202020a00", ProtoTest.hex(PairingMessages.secret(new byte[0]).framed()));
        assertArrayEquals(
            new byte[0],
            RemoteMessagesTest.read(PairingMessages.secret(new byte[0]).framed()).message(40).bytes(1)
        );
        assertEquals("14080210c801520d0a0961747672656d6f74651200", ProtoTest.hex(PairingMessages.request("").framed()));
        assertArrayEquals(
            new byte[0],
            RemoteMessagesTest.read(PairingMessages.request("").framed()).message(10).bytes(2)
        );
    }
}
