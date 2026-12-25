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

    @Test
    public void takesAnyWellFormedType() {
        assertEquals("application/pdf", FileRules.anyType("Application/PDF; version=2"));
        assertEquals("image/svg+xml", FileRules.anyType(" image/svg+xml "));
        String office = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
        assertEquals(office, FileRules.anyType(office));
    }

    @Test
    public void anyOtherTypeIsAnUnknownFile() {
        for (String type : new String[] { null, "", "pdf", "/", "a/", "/b", "a/b/c", "*/*", "image/*", "a b/c", "a/b\nc" }) {
            assertEquals(String.valueOf(type), "application/octet-stream", FileRules.anyType(type));
        }
    }

    @Test
    public void aNameThatFitsStaysAsItIs() {
        for (String name : new String[] { "a.pdf", "sem extensao", "Relatório (2).tar.gz", "a".repeat(128) }) {
            assertEquals(name, FileRules.fittingName(name));
        }
    }

    @Test
    public void aLongNameKeepsItsExtension() {
        assertEquals("a".repeat(124) + ".pdf", FileRules.fittingName("a".repeat(300) + ".pdf"));
        // Three bytes each, and the file system counts bytes.
        assertEquals("\u20ac".repeat(83) + ".pdf", FileRules.fittingName("\u20ac".repeat(200) + ".pdf"));
        // A character of two halves is not cut in the middle.
        String faces = FileRules.fittingName("a" + "\ud83d\ude00".repeat(100) + ".pdf");
        assertEquals("a" + "\ud83d\ude00".repeat(61) + ".pdf", faces);
        assertEquals("a".repeat(128), FileRules.fittingName("a".repeat(130) + "." + "b".repeat(40)));
    }

    @Test
    public void aHiddenNameBecomesVisible() {
        assertEquals("_.env", FileRules.fittingName(".env"));
    }

    @Test
    public void aNameThatIsNotAPlainOneNeverFits() {
        for (String name : new String[] { null, "", "   ", "../x.csv", "a/b.csv", "a\\b.csv", "a\nb.csv", "a\u0000b", "..\u0000" }) {
            assertNull(String.valueOf(name), FileRules.fittingName(name));
        }
    }
}
