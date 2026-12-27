package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.TvApp;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** The apps of the TV: its own list or, when it gives none, the known ones it says are installed. */
final class SamsungApps {

    static final String PATH = "/api/v2/applications/";
    /** Shown only after the TV confirms each one. */
    static final List<String> KNOWN = List.of(
        "111299001912", // YouTube
        "3201907018807", // Netflix
        "3201910019365", // Prime Video
        "3201901017640", // Disney+
        "3201606009684", // Spotify
        "3201908019022", // Globoplay
        "3201908019041", // Apple Music
        "3202301029760", // Max
        "3201601007230", // HBO Max
        "3201611010983", // YouTube Kids
        "3201807016597", // Apple TV
        "3201808016802", // Pluto TV
        "3201710014981", // Paramount+
        "3201608010191", // Deezer
        "3202203026841", // Twitch
        "3202010022079" // Internet
    );
    private static final Pattern ID = Pattern.compile("[A-Za-z0-9][A-Za-z0-9._-]{0,127}");

    private SamsungApps() {}

    static List<TvApp> listed(JSONObject event) {
        List<TvApp> apps = new ArrayList<>();
        JSONObject data = event.optJSONObject("data");
        JSONArray items = data == null ? null : data.optJSONArray("data");
        for (int i = 0; items != null && i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item == null) {
                continue;
            }
            String id = text(item, "appId");
            String name = text(item, "name");
            // The id becomes part of a path.
            if (ID.matcher(id).matches() && !name.isEmpty()) {
                apps.add(new TvApp(id, name));
            }
        }
        return apps;
    }

    /** The app of an answer of {@link #PATH}, or {@code null} when it is not installed. */
    static TvApp installed(String id, String body) {
        try {
            String name = body == null ? "" : text(new JSONObject(body), "name");
            return name.isEmpty() ? null : new TvApp(id, name);
        } catch (JSONException e) {
            return null;
        }
    }

    /** Empty for a JSON null, which {@code optString} of Android reads as the text "null". */
    private static String text(JSONObject item, String key) {
        return item.isNull(key) ? "" : item.optString(key);
    }
}
