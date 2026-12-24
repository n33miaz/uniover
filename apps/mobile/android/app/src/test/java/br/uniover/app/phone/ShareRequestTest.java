package br.uniover.app.phone;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import com.getcapacitor.Bridge;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

@RunWith(RobolectricTestRunner.class)
public class ShareRequestTest {

    private static final PhoneGuard GUARD = new PhoneGuard() {
        @Override
        public boolean isOriginBound(Bridge bridge) {
            return true;
        }

        @Override
        public boolean isSafeName(String name) {
            return !name.contains("/");
        }

        @Override
        public String allowedType(String mimeType, Set<String> allowed) {
            return allowed.contains(mimeType) ? mimeType : null;
        }
    };

    private static ShareRequest read(JSONObject data) throws PhoneError {
        return ShareRequest.read(data, GUARD);
    }

    private static void refuses(String code, JSONObject data) {
        assertEquals(code, assertThrows(PhoneError.class, () -> read(data)).code);
    }

    private static JSONObject file(String name, String type, String base64) throws Exception {
        return new JSONObject().put("name", name).put("mimeType", type).put("base64", base64);
    }

    private static JSONObject files(JSONObject... files) throws Exception {
        JSONArray list = new JSONArray();
        for (JSONObject file : files) {
            list.put(file);
        }
        return new JSONObject().put("files", list);
    }

    @Test
    public void putsTheLinkAfterTheText() throws Exception {
        JSONObject data = new JSONObject().put("title", "Title").put("text", "Text").put("url", "https://example.test/a?b#c");
        ShareRequest request = read(data);
        assertEquals("Title", request.title);
        assertEquals("Text\nhttps://example.test/a?b#c", request.text);
        assertEquals("text/plain", request.type());
        assertEquals("https://example.test/", read(new JSONObject().put("url", "https://example.test/")).text);
        assertNull(read(new JSONObject().put("title", "Title").put("text", "")).text);
    }

    @Test
    public void refusesNothingAndWhatIsNotAWebAddress() throws Exception {
        refuses(PhoneError.INVALID, new JSONObject());
        refuses(PhoneError.INVALID, new JSONObject().put("text", ""));
        refuses(PhoneError.INVALID, new JSONObject().put("text", 1));
        for (String url : new String[] { "javascript:alert(1)", "file:///etc/hosts", "content://a/b", "/tv/", "https://" }) {
            refuses(PhoneError.INVALID, new JSONObject().put("url", url));
        }
    }

    @Test
    public void refusesFilesOutsideTheRules() throws Exception {
        refuses(PhoneError.INVALID, files(file("a/b.png", "image/png", "")));
        refuses(PhoneError.INVALID, files(file("a.apk", "application/vnd.android.package-archive", "")));
        refuses(PhoneError.INVALID, files(new JSONObject().put("name", "a.png")));
        refuses(PhoneError.INVALID, new JSONObject().put("files", "a.png"));
    }

    @Test
    public void refusesWhatIsTooLarge() throws Exception {
        refuses(PhoneError.TOO_LARGE, new JSONObject().put("text", "a".repeat(ShareRequest.MAX_TEXT + 1)));
        JSONObject[] many = new JSONObject[ShareRequest.MAX_FILES + 1];
        for (int i = 0; i < many.length; i++) {
            many[i] = file("a.png", "image/png", "");
        }
        refuses(PhoneError.TOO_LARGE, files(many));
        // The limit is of all the files together.
        String half = "A".repeat((ShareRequest.MAX_BYTES / 2 / 3) * 4 + 8);
        assertTrue(ShareRequest.decodedSize(half) < ShareRequest.MAX_BYTES);
        refuses(PhoneError.TOO_LARGE, files(file("a.png", "image/png", half), file("b.png", "image/png", half)));
    }

    @Test
    public void knowsTheSizeBeforeDecoding() {
        assertEquals(0, ShareRequest.decodedSize(""));
        assertEquals(1, ShareRequest.decodedSize("YQ=="));
        assertEquals(2, ShareRequest.decodedSize("YWI="));
        assertEquals(3, ShareRequest.decodedSize("YWJj"));
    }

    @Test
    public void namesTheTypeOfEverythingTogether() throws Exception {
        JSONObject png = file("a.png", "image/png", "");
        JSONObject jpeg = file("a.jpg", "image/jpeg", "");
        JSONObject csv = file("a.csv", "text/csv", "");
        assertEquals("image/png", read(files(png, png)).type());
        assertEquals("image/*", read(files(png, jpeg)).type());
        assertEquals("*/*", read(files(png, csv)).type());
    }
}
