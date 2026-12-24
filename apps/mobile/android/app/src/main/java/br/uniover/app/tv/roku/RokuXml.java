package br.uniover.app.tv.roku;

import java.io.IOException;
import java.io.StringReader;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import javax.xml.parsers.ParserConfigurationException;
import javax.xml.parsers.SAXParserFactory;
import org.xml.sax.Attributes;
import org.xml.sax.InputSource;
import org.xml.sax.SAXException;
import org.xml.sax.helpers.DefaultHandler;

/** The flat lists a Roku answers with. A document with a DOCTYPE is refused before the parser sees it, so there are no entities. */
final class RokuXml {

    /** One child of the root; {@code id} is {@code null} without that attribute. */
    record Item(String name, String id, String text) {}

    private RokuXml() {}

    /** The children of {@code root}, or {@code null} when this is not that document in UTF-8. */
    static List<Item> read(byte[] body, String root) {
        try {
            String text = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(body)).toString();
            if (text.contains("<!DOCTYPE")) {
                return null;
            }
            Reader reader = new Reader(root);
            // From characters, not bytes: the parser reads exactly the text checked above.
            SAXParserFactory.newInstance().newSAXParser().parse(new InputSource(new StringReader(text)), reader);
            return reader.items;
        } catch (IOException | SAXException | ParserConfigurationException e) {
            return null;
        }
    }

    private static final class Reader extends DefaultHandler {

        final List<Item> items = new ArrayList<>();
        private final String root;
        private final StringBuilder text = new StringBuilder();
        private int depth;
        private String id;

        Reader(String root) {
            this.root = root;
        }

        @Override
        public void startElement(String uri, String local, String name, Attributes attributes) throws SAXException {
            depth++;
            if (depth == 1 && !tag(local, name).equals(root)) {
                throw new SAXException("another document");
            }
            if (depth == 2) {
                id = attributes.getValue("id");
                text.setLength(0);
            }
        }

        @Override
        public void characters(char[] part, int start, int length) {
            if (depth == 2) {
                text.append(part, start, length);
            }
        }

        @Override
        public void endElement(String uri, String local, String name) {
            if (depth == 2) {
                items.add(new Item(tag(local, name), id, text.toString().trim()));
            }
            depth--;
        }

        /** Which of the two a parser fills depends on how it treats namespaces. */
        private static String tag(String local, String name) {
            return name.isEmpty() ? local : name;
        }
    }
}
