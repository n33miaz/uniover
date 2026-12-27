package br.uniover.app.tv.samsung;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import br.uniover.app.tv.core.TvApp;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

/** How the app list of a Samsung TV and the answer about one app are read. */
@RunWith(RobolectricTestRunner.class)
public class SamsungAppsTest {

    @Test
    public void listsTheAppsInTheOrderOfTheTv() throws Exception {
        assertEquals(
            List.of(new TvApp("3201907018807", "Netflix"), new TvApp("111299001912", "YouTube")),
            SamsungApps.listed(event(app("3201907018807", "Netflix"), app("111299001912", "YouTube")))
        );
    }

    @Test
    public void anEventWithoutAListHasNoApps() throws Exception {
        String[] events = { "{}", "{\"data\":null}", "{\"data\":\"x\"}", "{\"data\":{}}", "{\"data\":{\"data\":{}}}" };
        for (String event : events) {
            assertEquals(event, List.of(), SamsungApps.listed(new JSONObject(event)));
        }
        assertEquals(List.of(), SamsungApps.listed(event()));
    }

    @Test
    public void skipsWhatIsNotAnAppWithANameAndAnId() throws Exception {
        JSONObject event = event(
            "text",
            7,
            JSONObject.NULL,
            new JSONArray(),
            new JSONObject().put("name", "No id"),
            new JSONObject().put("appId", "noName"),
            app("", "Empty id"),
            app("emptyName", ""),
            app("kept", "Kept")
        );
        assertEquals(List.of(new TvApp("kept", "Kept")), SamsungApps.listed(event));
    }

    @Test
    public void skipsAnAppWithANullName() throws Exception {
        assertEquals(List.of(), SamsungApps.listed(event(new JSONObject("{\"appId\":\"nullName\",\"name\":null}"))));
    }

    @Test
    public void skipsAnAppWithANullId() throws Exception {
        assertEquals(List.of(), SamsungApps.listed(event(new JSONObject("{\"appId\":null,\"name\":\"Null id\"}"))));
    }

    @Test
    public void anAnswerWithANullNameMeansNotInstalled() {
        assertNull(SamsungApps.installed("111299001912", "{\"name\":null}"));
    }

    @Test
    public void acceptsIdsThatAreSafeInAPath() throws Exception {
        for (String id : new String[] { "a", "7", "org.tizen.browser", "a_b-c.d", "a".repeat(128) }) {
            assertEquals(id, List.of(new TvApp(id, "App")), SamsungApps.listed(event(app(id, "App"))));
        }
    }

    @Test
    public void refusesIdsThatCouldChangeThePath() throws Exception {
        String[] ids = {
            ".",
            "..",
            ".hidden",
            "-a",
            "_a",
            "a/b",
            "a\\b",
            "a?b",
            "a#b",
            "a%2Fb",
            "a b",
            "a\n",
            "\u00e9",
            "a".repeat(129),
        };
        for (String id : ids) {
            assertEquals(id, List.of(), SamsungApps.listed(event(app(id, "App"))));
        }
    }

    @Test
    public void anInstalledAppKeepsTheIdThatWasAsked() {
        assertEquals(
            new TvApp("3201907018807", "Netflix"),
            SamsungApps.installed("3201907018807", "{\"id\":\"other\",\"name\":\"Netflix\"}")
        );
    }

    @Test
    public void anAnswerWithoutANameMeansNotInstalled() {
        String[] bodies = { null, "", "Not Found", "<html></html>", "[]", "{", "{}", "{\"name\":\"\"}" };
        for (String body : bodies) {
            assertNull(body, SamsungApps.installed("111299001912", body));
        }
    }

    private static JSONObject app(String id, String name) throws JSONException {
        return new JSONObject().put("appId", id).put("name", name);
    }

    private static JSONObject event(Object... items) throws JSONException {
        JSONArray list = new JSONArray();
        for (Object item : items) {
            list.put(item);
        }
        return new JSONObject().put("data", new JSONObject().put("data", list));
    }
}
