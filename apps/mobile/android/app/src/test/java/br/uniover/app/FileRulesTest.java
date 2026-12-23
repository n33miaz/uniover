package br.uniover.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.Collections;
import java.util.Set;
import org.junit.Test;

public class FileRulesTest {

    private static final Set<String> CSV_ONLY = Collections.singleton("text/csv");

    @Test
    public void acceptsAPlainName() {
        assertTrue(FileRules.isSafeName("avaliacao-fisica-2026-12-23.json"));
    }

    @Test
    public void refusesNamesThatAreNotAPlainFileName() {
        String[] names = { null, "", "   ", ".", "..", "../x.csv", "a/b.csv", "a\\b.csv", ".hidden", "a\nb.csv", "a\u0000b" };
        for (String name : names) {
            assertFalse(String.valueOf(name), FileRules.isSafeName(name));
        }
    }

    @Test
    public void refusesAnOverlongName() {
        assertFalse(FileRules.isSafeName(new String(new char[129]).replace('\0', 'a')));
    }

    @Test
    public void readsTheTypeWithoutItsParameters() {
        assertEquals("text/csv", FileRules.allowedType("Text/CSV; charset=utf-8", CSV_ONLY));
    }

    @Test
    public void refusesAnEmptyOrUnknownType() {
        assertNull(FileRules.allowedType(null, CSV_ONLY));
        assertNull(FileRules.allowedType("", CSV_ONLY));
        assertNull(FileRules.allowedType("text/html", CSV_ONLY));
        assertNull(FileRules.allowedType("application/vnd.android.package-archive", CSV_ONLY));
    }
}
