package br.uniover.app.tv.roku;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.Test;

/** The list alone, without the connection it came from. */
public class RokuXmlTest {

    private static List<RokuXml.Item> read(String body) {
        return RokuXml.read(body.getBytes(StandardCharsets.UTF_8), "apps");
    }

    @Test
    public void readsTheChildrenOfTheRootAndNothingDeeper() {
        assertEquals(
            List.of(
                new RokuXml.Item("app", "12", "Um"),
                new RokuXml.Item("app", null, "Dois"),
                new RokuXml.Item("other", "", "")
            ),
            read("<apps id=\"0\">x<app id=\"12\">\n Um<b id=\"9\">y</b> </app>z<app>Dois</app><other id=\"\"/></apps>")
        );
    }

    @Test
    public void aRootWithoutChildrenIsAnEmptyList() {
        assertEquals(List.of(), read("<apps/>"));
        assertEquals(List.of(), read("<apps> text </apps>"));
    }

    /** What was read before the mistake does not count either. */
    @Test
    public void aMalformedDocumentIsNoList() {
        String app = "<app id=\"12\">Um</app>";
        for (String body : List.of(
            " ",
            "<apps>" + app,
            "<apps>" + app + "<app id=\"13\">Do",
            "<apps>" + app + "<app></apps>",
            "<apps>" + app + "<app id=13>Dois</app></apps>",
            "<apps>" + app + "&unknown;</apps>",
            "<apps>" + app + "</apps><apps/>",
            "<apps>" + app + "</apps>text"
        )) {
            assertNull(body, read(body));
        }
    }

    @Test
    public void onlyTheRootAskedForIsTheDocument() {
        for (String body : List.of("<app/>", "<Apps/>", "<list><apps/></list>")) {
            assertNull(body, read(body));
        }
    }

    @Test
    public void bytesThatAreNotUtf8AreNoList() {
        String body = "<apps><app>\u00e9</app></apps>";
        assertEquals("\u00e9", read(body).get(0).text());
        assertNull(RokuXml.read(body.getBytes(StandardCharsets.ISO_8859_1), "apps"));
    }
}
