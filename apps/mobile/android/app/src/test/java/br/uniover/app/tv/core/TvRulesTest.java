package br.uniover.app.tv.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class TvRulesTest {

    @Test
    public void opensOnlyTheLinksTheAgentOpens() {
        for (String link : new String[] { "https://example.com/a?b=c", "http://example.com", "market://launch?id=com.example.app", "vnd.youtube:abc", "HTTPS://example.com" }) {
            assertTrue(link, TvRules.isLink(link));
        }
        for (String link : new String[] { null, "", "intent://x#Intent;end", "file:///sdcard/a", "javascript:alert(1)", "content://a/b", "example.com", "https://a b", "https:", "https://a\nb" }) {
            assertFalse(link, TvRules.isLink(link));
        }
        assertFalse(TvRules.isLink("https://example.com/" + "a".repeat(2048)));
    }

    @Test
    public void takesACodeOfSixHexadecimalCharacters() {
        assertTrue(TvRules.isCode("A3F09C"));
        for (String code : new String[] { null, "", "A3F09", "A3F09CC", "a3f09c", "A3F09G", "A3F09C\n" }) {
            assertFalse(TvRules.isCode(code));
        }
    }

    @Test
    public void takesTheTextTheApiTakes() {
        assertTrue(TvRules.isText("", 200));
        assertTrue(TvRules.isText("Olá, \uD83D\uDE00", 200));
        assertTrue(TvRules.isText("\uD83D\uDE00".repeat(200), 200));
        assertFalse(TvRules.isText("a".repeat(201), 200));
        assertFalse(TvRules.isText("a\nb", 200));
        assertFalse(TvRules.isText(null, 200));
    }

    @Test
    public void turningOffIsNotAKey() {
        assertFalse(TvRules.KEYS.contains("POWER"));
        assertEquals(27, TvRules.KEYS.size());
    }

    @Test
    public void anErrorOnlyCarriesItsCode() {
        assertEquals("unreachable", new TvError(TvError.UNREACHABLE).getMessage());
        assertEquals(0, new TvError(TvError.UNREACHABLE).getStackTrace().length);
    }
}
