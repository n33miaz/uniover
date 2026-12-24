package br.uniover.app.tv.samsung;

import java.util.Locale;
import java.util.regex.Pattern;
import org.json.JSONException;
import org.json.JSONObject;

/** What a Samsung TV tells about itself without a pairing. {@code power}: {@code on}, {@code off} or {@code unknown}. */
record SamsungInfo(String name, String mac, String power) {
    static final String PATH = "/api/v2/";
    static final String OFF = "off";
    private static final String TYPE = "Samsung SmartTV";
    private static final Pattern MAC = Pattern.compile("([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}");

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
        return new SamsungInfo(name.isEmpty() ? null : name, MAC.matcher(mac).matches() ? mac : null, power);
    }
}
