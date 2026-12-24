package br.uniover.app.phone;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/** What the page asked to share, already checked. */
final class ShareRequest {

    // The web has the same limits, in core/native/phone-functions.ts; tests/phone-rules.test.mjs compares them.
    static final int MAX_TITLE = 1_000;
    static final int MAX_TEXT = 100_000;
    static final int MAX_URL = 4_096;
    static final int MAX_FILES = 10;
    /** All the files of one share together. */
    static final int MAX_BYTES = 20 * 1024 * 1024;
    static final Set<String> TYPES = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList("application/json", "image/jpeg", "image/png", "image/webp", "text/csv", "text/plain"))
    );

    private static final Pattern WEB_ADDRESS = Pattern.compile("https?://[^\\s/][^\\s]*");

    static final class Item {

        final String name;
        final String type;
        final String base64;

        Item(String name, String type, String base64) {
            this.name = name;
            this.type = type;
            this.base64 = base64;
        }
    }

    /** {@code null} when the page gave none. */
    final String title;
    /** The text and then the link; {@code null} when there is neither. */
    final String text;
    final List<Item> files;

    private ShareRequest(String title, String text, List<Item> files) {
        this.title = title;
        this.text = text;
        this.files = files;
    }

    static ShareRequest read(JSONObject data, PhoneGuard guard) throws PhoneError {
        String title = field(data, "title", MAX_TITLE);
        String text = field(data, "text", MAX_TEXT);
        String url = field(data, "url", MAX_URL);
        if (url != null && !WEB_ADDRESS.matcher(url).matches()) {
            throw new PhoneError(PhoneError.INVALID);
        }
        List<Item> files = files(data, guard);
        if (title == null && text == null && url == null && files.isEmpty()) {
            throw new PhoneError(PhoneError.INVALID);
        }
        String body = text == null ? url : url == null ? text : text + "\n" + url;
        return new ShareRequest(title, body, files);
    }

    /** One type for everything that goes: exact, any image, or any file. */
    String type() {
        if (files.isEmpty()) {
            return "text/plain";
        }
        String first = files.get(0).type;
        boolean same = true;
        boolean images = true;
        for (Item file : files) {
            same &= file.type.equals(first);
            images &= file.type.startsWith("image/");
        }
        return same ? first : images ? "image/*" : "*/*";
    }

    /** {@code null} for a field that is absent or empty. */
    private static String field(JSONObject data, String name, int max) throws PhoneError {
        if (data.isNull(name)) {
            return null;
        }
        Object value = data.opt(name);
        if (!(value instanceof String)) {
            throw new PhoneError(PhoneError.INVALID);
        }
        String text = (String) value;
        if (text.length() > max) {
            throw new PhoneError(PhoneError.TOO_LARGE);
        }
        return text.isEmpty() ? null : text;
    }

    private static List<Item> files(JSONObject data, PhoneGuard guard) throws PhoneError {
        if (data.isNull("files")) {
            return Collections.emptyList();
        }
        JSONArray list = data.optJSONArray("files");
        if (list == null) {
            throw new PhoneError(PhoneError.INVALID);
        }
        if (list.length() > MAX_FILES) {
            throw new PhoneError(PhoneError.TOO_LARGE);
        }
        List<Item> files = new ArrayList<>();
        long bytes = 0;
        for (int i = 0; i < list.length(); i++) {
            JSONObject file = list.optJSONObject(i);
            Object name = file == null ? null : file.opt("name");
            Object mimeType = file == null ? null : file.opt("mimeType");
            Object base64 = file == null ? null : file.opt("base64");
            if (!(name instanceof String) || !(mimeType instanceof String) || !(base64 instanceof String)) {
                throw new PhoneError(PhoneError.INVALID);
            }
            String type = guard.allowedType((String) mimeType, TYPES);
            if (type == null || !guard.isSafeName((String) name)) {
                throw new PhoneError(PhoneError.INVALID);
            }
            bytes += decodedSize((String) base64);
            if (bytes > MAX_BYTES) {
                throw new PhoneError(PhoneError.TOO_LARGE);
            }
            files.add(new Item((String) name, type, (String) base64));
        }
        return files;
    }

    /** Known before decoding, so that nothing too large is decoded. */
    static long decodedSize(String base64) {
        int length = base64.length();
        int padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
        return (length * 3L) / 4 - padding;
    }
}
