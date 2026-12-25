package br.uniover.app.files;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.IOException;
import java.util.Base64;
import org.junit.Test;
import org.junit.function.ThrowingRunnable;

public class PieceSavesTest {

    private final FakeStorage phone = new FakeStorage();
    private long now = 5_000;
    private final PieceSaves saves = new PieceSaves(phone, () -> now);

    @Test
    public void putsThePiecesTogetherInOrder() throws Exception {
        String id = saves.begin("a.pdf", "application/pdf", 5);
        saves.append(id, 0, piece(1, 2, 3));
        saves.append(id, 1, piece(4, 5));
        assertTrue("not whole yet", !phone.only().published);
        saves.finish(id);

        assertTrue(phone.only().published);
        assertEquals("a.pdf", phone.only().name);
        assertEquals("application/pdf", phone.only().type);
        assertArrayEquals(new byte[] { 1, 2, 3, 4, 5 }, phone.only().bytes.toByteArray());
    }

    @Test
    public void savesAnEmptyFile() throws Exception {
        saves.finish(saves.begin("a", "text/plain", 0));
        assertTrue(phone.only().published);
    }

    @Test
    public void refusesAFileItCannotName() {
        refused(SaveError.INVALID, () -> saves.begin(null, "text/plain", 1));
        refused(SaveError.INVALID, () -> saves.begin("a", "text/plain", -1));
        assertNothingLeft();
    }

    @Test
    public void refusesAFileAboveTheLimit() throws Exception {
        refused(SaveError.TOO_LARGE, () -> saves.begin("a", "text/plain", PieceSaves.MAX_FILE_BYTES + 1));
        assertNothingLeft();
        saves.begin("a", "text/plain", PieceSaves.MAX_FILE_BYTES);
    }

    @Test
    public void aPieceAboveTheLimitEndsTheSave() throws Exception {
        String id = saves.begin("a", "text/plain", PieceSaves.MAX_FILE_BYTES);
        saves.append(id, 0, Base64.getEncoder().encodeToString(new byte[PieceSaves.MAX_PIECE_BYTES]));
        String large = Base64.getEncoder().encodeToString(new byte[PieceSaves.MAX_PIECE_BYTES + 3]);
        refused(SaveError.TOO_LARGE, () -> saves.append(id, 1, large));
        assertNothingLeft();
    }

    @Test
    public void oneSaveAtATime() throws Exception {
        String id = saves.begin("a", "text/plain", 1);
        refused(SaveError.BUSY, () -> saves.begin("b", "text/plain", 1));
        saves.append(id, 0, piece(1));
        saves.finish(id);
        assertNotEquals(id, saves.begin("b", "text/plain", 1));
    }

    @Test
    public void aPieceOutOfOrderEndsTheSave() throws Exception {
        for (int index : new int[] { -1, 0, 2 }) {
            String id = saves.begin("a", "text/plain", 9);
            saves.append(id, 0, piece(1));
            refused(SaveError.BROKEN, () -> saves.append(id, index, piece(2)));
            assertNothingLeft();
        }
    }

    @Test
    public void moreBytesThanDeclaredEndTheSave() throws Exception {
        String id = saves.begin("a", "text/plain", 2);
        saves.append(id, 0, piece(1));
        refused(SaveError.BROKEN, () -> saves.append(id, 1, piece(2, 3)));
        assertNothingLeft();
    }

    @Test
    public void fewerBytesAtTheEndEndTheSave() throws Exception {
        String id = saves.begin("a", "text/plain", 2);
        saves.append(id, 0, piece(1));
        refused(SaveError.BROKEN, () -> saves.finish(id));
        assertNothingLeft();
    }

    @Test
    public void anUnknownSaveEndsTheOneOnTheWay() throws Exception {
        refused(SaveError.BROKEN, () -> saves.append("none", 0, piece(1)));
        refused(SaveError.BROKEN, () -> saves.finish(null));
        String id = saves.begin("a", "text/plain", 1);
        refused(SaveError.BROKEN, () -> saves.append("other", 0, piece(1)));
        assertNothingLeft();
        refused(SaveError.BROKEN, () -> saves.finish(id));
    }

    @Test
    public void whatIsNotBase64EndsTheSave() throws Exception {
        for (String wrong : new String[] { null, "", "*", "YQ" + "\n" }) {
            String id = saves.begin("a", "text/plain", 1);
            refused(SaveError.BROKEN, () -> saves.append(id, 0, wrong));
            assertNothingLeft();
        }
    }

    @Test
    public void cancelLeavesNothing() throws Exception {
        String id = saves.begin("a", "text/plain", 2);
        saves.append(id, 0, piece(1));
        saves.cancel("other");
        saves.append(id, 1, piece(1));
        saves.cancel(id);
        assertNothingLeft();
        saves.cancel(id);
    }

    @Test
    public void cancelAfterTheEndKeepsTheFile() throws Exception {
        String id = saves.begin("a", "text/plain", 0);
        saves.finish(id);
        saves.cancel(id);
        saves.drop();
        assertTrue(phone.only().published);
    }

    @Test
    public void aSaveWithoutAPieceForSomeTimeIsDropped() throws Exception {
        String id = saves.begin("a", "text/plain", 2);
        now += PieceSaves.IDLE_MS - 1;
        saves.append(id, 0, piece(1));
        now += PieceSaves.IDLE_MS - 1;
        saves.dropIdle();
        assertEquals("each piece starts the wait again", 1, phone.files.size());
        now += 1;
        saves.dropIdle();
        assertNothingLeft();
        refused(SaveError.BROKEN, () -> saves.append(id, 1, piece(1)));
    }

    @Test
    public void aDroppedSaveMakesRoomForTheNext() throws Exception {
        saves.begin("a", "text/plain", 1);
        now += PieceSaves.IDLE_MS;
        saves.begin("b", "text/plain", 1);
        assertEquals("b", phone.only().name);
    }

    @Test
    public void saysThatThePhoneIsFullBeforeTheFirstPiece() throws Exception {
        phone.free = 9;
        refused(SaveError.FULL, () -> saves.begin("a", "text/plain", 10));
        assertNothingLeft();
        saves.begin("a", "text/plain", 9);
    }

    @Test
    public void saysThatThePhoneIsFullInTheMiddle() throws Exception {
        String id = saves.begin("a", "text/plain", 1);
        phone.only().failure = new FakeStorage.NoRoom();
        refused(SaveError.FULL, () -> saves.append(id, 0, piece(1)));
        assertNothingLeft();
    }

    @Test
    public void aFailureOfThePhoneLeavesNothing() throws Exception {
        phone.refusal = new IOException();
        refused(SaveError.FAILED, () -> saves.begin("a", "text/plain", 1));
        phone.refusal = null;

        String unwritten = saves.begin("a", "text/plain", 1);
        phone.only().failure = new IOException();
        refused(SaveError.FAILED, () -> saves.append(unwritten, 0, piece(1)));
        assertNothingLeft();

        String unpublished = saves.begin("a", "text/plain", 0);
        phone.only().failure = new IOException();
        refused(SaveError.FAILED, () -> saves.finish(unpublished));
        assertNothingLeft();
    }

    @Test
    public void saysThatThePhoneIsFullAtTheFirstAndAtTheLastStep() throws Exception {
        phone.refusal = new FakeStorage.NoRoom();
        refused(SaveError.FULL, () -> saves.begin("a", "text/plain", 1));
        phone.refusal = null;

        String id = saves.begin("a", "text/plain", 0);
        phone.only().failure = new FakeStorage.NoRoom();
        refused(SaveError.FULL, () -> saves.finish(id));
        assertNothingLeft();
    }

    @Test
    public void removesWhatAKilledAppLeft() throws Exception {
        saves.begin("a", "text/plain", 1);
        PieceSaves next = new PieceSaves(phone, () -> now);
        next.removeLeftovers();
        assertNothingLeft();
        // Never the save on the way.
        next.begin("b", "text/plain", 1);
        next.removeLeftovers();
        assertEquals("b", phone.only().name);
    }

    private void assertNothingLeft() {
        assertEquals(0, phone.files.size());
    }

    private static void refused(String code, ThrowingRunnable step) {
        assertEquals(code, assertThrows(SaveError.class, step).code);
    }

    private static String piece(int... values) {
        byte[] bytes = new byte[values.length];
        for (int i = 0; i < values.length; i++) {
            bytes[i] = (byte) values[i];
        }
        return Base64.getEncoder().encodeToString(bytes);
    }
}
