package br.uniover.app.tv.samsung;

import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** The first part of an HTTP answer. The names of the headers are in lower case. */
record HttpHead(int status, Map<String, String> headers) {
    private static final Pattern STATUS = Pattern.compile("HTTP/1\\.[01] ([0-9]{3})( .*)?");
    private static final String END = "\r\n\r\n";
    private static final int MAX = 16 * 1024;

    /** Reads up to the blank line and not one byte more. */
    static HttpHead read(InputStream in) throws IOException {
        StringBuilder text = new StringBuilder();
        while (text.indexOf(END, Math.max(0, text.length() - END.length())) < 0) {
            int next = in.read();
            if (next < 0 || text.length() >= MAX) {
                throw new IOException("no answer");
            }
            text.append((char) next);
        }
        return parse(text.toString());
    }

    static HttpHead parse(String text) throws IOException {
        String[] lines = text.split("\r\n");
        Matcher first = STATUS.matcher(lines.length == 0 ? "" : lines[0]);
        if (!first.matches()) {
            throw new IOException("not http");
        }
        Map<String, String> headers = new HashMap<>();
        for (int i = 1; i < lines.length; i++) {
            int colon = lines[i].indexOf(':');
            if (colon > 0) {
                headers.put(
                    lines[i].substring(0, colon).trim().toLowerCase(Locale.ROOT),
                    lines[i].substring(colon + 1).trim()
                );
            }
        }
        return new HttpHead(Integer.parseInt(first.group(1)), headers);
    }

    String header(String name) {
        return headers.getOrDefault(name, "");
    }
}
