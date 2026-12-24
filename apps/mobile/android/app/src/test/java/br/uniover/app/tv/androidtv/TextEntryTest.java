package br.uniover.app.tv.androidtv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class TextEntryTest {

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
        entry.echo("");
        entry.plan("ola");
        for (String echo : new String[] { "o", "ol", "ola", "ol" }) {
            assertTrue(entry.echo(echo));
        }
        entry.done();
        assertEquals("0:s", plan("olas"));
    }

    @Test
    public void keepsTheTextThatWasAlreadyThere() {
        assertTrue(entry.echo("antes "));
        entry.plan("ola");
        assertTrue(entry.echo("antes ol"));
        entry.done();
        assertEquals("3:", plan(""));
    }

    @Test
    public void aChangeFromSomeoneElseStopsTheTypingAndStartsOver() {
        entry.echo("");
        entry.plan("ola");
        assertFalse(entry.echo("outro"));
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
}
