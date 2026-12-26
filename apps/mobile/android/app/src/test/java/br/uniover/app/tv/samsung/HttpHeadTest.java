package br.uniover.app.tv.samsung;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import org.junit.Test;

/** The first part of an answer alone, from memory. */
public class HttpHeadTest {

    private static final int MAX = 16 * 1024;
    private static final String OK = "HTTP/1.1 200 OK\r\n";

    private static InputStream stream(String text) {
        return new ByteArrayInputStream(text.getBytes(StandardCharsets.ISO_8859_1));
    }

    /** A whole head with this many bytes. */
    private static String head(int size) {
        String start = OK + "A: ";
        String end = "\r\nB: last\r\n\r\n";
        return start + "x".repeat(size - start.length() - end.length()) + end;
    }

    @Test
    public void readsNotOneByteAfterTheBlankLine() throws Exception {
        InputStream in = stream(OK + "A: 1\r\n\r\n\r\nbody");
        assertEquals(new HttpHead(200, Map.of("a", "1")), HttpHead.read(in));
        assertEquals("\r\nbody", new String(in.readAllBytes(), StandardCharsets.ISO_8859_1));
    }

    @Test
    public void aHeadCutBeforeTheBlankLineIsNoAnswer() {
        for (String cut : List.of("", "HTTP/1.1 2", OK, OK + "A: 1", OK + "A: 1\r\n", OK + "A: 1\r\n\r", OK + "A: 1\n\n")) {
            assertThrows(cut, IOException.class, () -> HttpHead.read(stream(cut)));
        }
    }

    @Test
    public void theLargestHeadIsReadAndOneByteMoreIsNot() throws Exception {
        assertEquals("last", HttpHead.read(stream(head(MAX))).header("b"));
        assertThrows(IOException.class, () -> HttpHead.read(stream(head(MAX + 1))));
    }

    @Test
    public void theReasonIsOptionalAndTheRestOfTheFirstLineIsNot() throws Exception {
        assertEquals(204, HttpHead.parse("HTTP/1.0 204").status());
        assertEquals(404, HttpHead.parse("HTTP/1.1 404 Not Found\r\n").status());
        for (String line : List.of(
            "",
            "\r\n",
            "\r\nHTTP/1.1 200 OK",
            "HTTP/1.1",
            "HTTP/1.1 OK",
            "HTTP/1.1 20 OK",
            "HTTP/1.1 2000 OK",
            "HTTP/1.1 200OK",
            "HTTP/1.2 200 OK",
            "HTTP/2 200 OK",
            "http/1.1 200 OK"
        )) {
            assertThrows(line, IOException.class, () -> HttpHead.parse(line));
        }
    }

    @Test
    public void aLineWithoutANameIsSkippedAndTheNamesAreInLowerCase() throws Exception {
        HttpHead head = HttpHead.parse(OK + "no colon\r\n: no name\r\nLOCATION : http://127.0.0.1:1/a \r\nEmpty:\r\nCu");
        assertEquals(Map.of("location", "http://127.0.0.1:1/a", "empty", ""), head.headers());
        assertEquals("", head.header("missing"));
    }
}
