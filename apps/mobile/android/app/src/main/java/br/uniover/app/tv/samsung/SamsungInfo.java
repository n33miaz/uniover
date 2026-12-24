package br.uniover.app.tv.samsung;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * What a Samsung TV tells about itself without a pairing. {@code device}: the id the TV has for itself, or {@code null}.
 * {@code power}: {@code on}, {@code off} or {@code unknown}.
 */
record SamsungInfo(String name, String mac, String device, String power) {
    static final String PATH = "/api/v2/";
    static final String OFF = "off";
    private static final String TYPE = "Samsung SmartTV";
    private static final Pattern MAC = Pattern.compile("([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}");

    private static final Pattern DEVICE = Pattern.compile("(?:uuid:)?([0-9a-z-]{8,64})");

    /** {@code null} when it is not a Samsung TV. */
    static SamsungInfo parse(String body) {
        JSONObject device;
        try {
            device = body == null ? null : new JSONObject(body).optJSONObject("device");
        } catch (JSONException e) {
            return null;
        }
        if (device == null || !TYPE.equals(device.optString("type"))) {
            return null;
        }
        String name = device.optString("name");
        String mac = device.optString("wifiMac").trim();
        String power = switch (device.optString("PowerState").toLowerCase(Locale.ROOT)) {
            case "on" -> "on";
            case "off", "standby" -> OFF;
            default -> "unknown";
        };
        return new SamsungInfo(name.isEmpty() ? null : name, MAC.matcher(mac).matches() ? mac : null, id(device), power);
    }

    /** The same value in both fields; some versions of the system have only one of them. */
    private static String id(JSONObject device) {
        for (String field : new String[] { "duid", "id" }) {
            Matcher found = DEVICE.matcher(device.optString(field).trim().toLowerCase(Locale.ROOT));
            if (found.matches()) {
                return found.group(1);
            }
        }
        return null;
    }
}
