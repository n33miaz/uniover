package br.uniover.app.tv.androidtv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class TextEntryTest {

    private static final int FIELD = 3;

    private long now = 1000;
    private final TextEntry entry = new TextEntry(20_000, () -> now);

    private String plan(String text) {
        TextEntry.Edit edit = entry.plan(text);
        entry.done();
        return edit.erase() + ":" + edit.insert();
    }

    @Test
    public void sendsOnlyTheDifference() {
        assertEquals("0:ola", plan("ola"));
        assertEquals("0: tv", plan("ola tv"));
        assertEquals("2:i", plan("ola i"));
        assertEquals("5:", plan(""));
        assertEquals("0:\uD83D\uDE00", plan("\uD83D\uDE00"));
        assertEquals("1:x", plan("x"));
    }

    @Test
    public void itsOwnEchoesChangeNothing() {
        entry.echo("", FIELD);
        entry.plan("ola");
        for (String echo : new String[] { "o", "ol", "ola", "ol" }) {
            assertTrue(entry.echo(echo, FIELD));
        }
        entry.done();
        assertEquals("0:s", plan("olas"));
    }

    @Test
    public void keepsTheTextThatWasAlreadyThere() {
        assertTrue(entry.echo("antes ", FIELD));
        entry.plan("ola");
        assertTrue(entry.echo("antes ol", FIELD));
        entry.done();
        assertEquals("3:", plan(""));
    }

    @Test
    public void aChangeFromSomeoneElseStopsTheTypingAndStartsOver() {
        entry.echo("", FIELD);
        entry.plan("ola");
        assertFalse(entry.echo("outro", FIELD));
        assertTrue(entry.interrupted());
        entry.done();
        assertEquals("0:novo", plan("novo"));
        entry.reset();
        assertEquals("0:novo", plan("novo"));
    }

    @Test
    public void anUnrelatedTextAfterAPauseIsAnotherField() {
        plan("ola");
        now += 20_001;
        assertEquals("0:xis", plan("xis"));
    }

    // --- the echoes of a real TV: late, in order, with the counter of the field ---------------------

    @Test
    public void lateEchoesOfFastTypingAreNotSomeoneElse() {
        entry.echo("", FIELD);
        plan("o");
        plan("ol");
        entry.plan("ola");
        for (String echo : new String[] { "o", "ol", "ola" }) {
            assertTrue(echo, entry.echo(echo, FIELD));
        }
        assertFalse(entry.interrupted());
        entry.done();
        assertEquals("0:s", plan("olas"));
    }

    @Test
    public void lateEchoesOfErasingAreNotSomeoneElse() {
        entry.echo("antes ", FIELD);
        plan("ola");
        plan("");
        plan("eu");
        for (String echo : new String[] { "o", "ol", "ola", "ol", "o", "", "e", "eu" }) {
            assertTrue(echo, entry.echo("antes " + echo, FIELD));
        }
        assertEquals("0:!", plan("eu!"));
    }

    @Test
    public void aLateFirstEchoTellsWhatWasThere() {
        plan("o");
        plan("ol");
        plan("ola");
        assertTrue(entry.echo("antes o", FIELD));
        assertTrue(entry.echo("antes ola", FIELD));
        assertEquals("0:s", plan("olas"));
    }

    @Test
    public void afterTheLastEchoAnOlderTextIsSomeoneElse() {
        entry.echo("", FIELD);
        plan("o");
        plan("ol");
        plan("ola");
        for (String echo : new String[] { "o", "ol", "ola" }) {
            assertTrue(entry.echo(echo, FIELD));
        }
        assertFalse(entry.echo("", FIELD));
        assertEquals("0:nova", plan("nova"));
    }

    @Test
    public void anEchoThatNeverCameIsNotExpectedForever() {
        entry.echo("", FIELD);
        plan("o");
        plan("ol");
        plan("ola");
        now += TextEntry.LATE_MS + 1;
        assertFalse(entry.echo("o", FIELD));
    }

    @Test
    public void anotherFieldStartsOverEvenWhenItLooksLikeAStep() {
        entry.echo("", FIELD);
        plan("ola");
        assertTrue(entry.echo("ola", FIELD));
        assertFalse(entry.echo("", FIELD + 1));
        assertEquals("0:ola", plan("ola"));
    }

    @Test
    public void aNewConnectionMayCountTheSameFieldAgain() {
        entry.echo("", FIELD);
        plan("ola");
        assertTrue(entry.echo("ola", FIELD));
        entry.reconnected();
        assertTrue(entry.echo("ola", FIELD + 1));
        assertEquals("0:s", plan("olas"));
    }
}
