package br.uniover.app.climate.gree;

import org.json.JSONException;
import org.json.JSONObject;

/** The JSON of the protocol. */
final class GreeText {

    private GreeText() {}

    /** Android writes a slash as {@code \/}, which a small reader of JSON may not know. */
    static String of(JSONObject json) {
        return json.toString().replace("\\/", "/");
    }

    /** {@code null} when it is not an object. */
    static JSONObject read(String text) {
        try {
            return new JSONObject(text);
        } catch (JSONException e) {
            return null;
        }
    }
}
