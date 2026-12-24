package br.uniover.app.tv.core;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The settings of the TV Livre launcher, with the strict rules of the agent ({@code livre_config.py}): an unknown field, a
 * wrong type or a value out of range refuses the whole of it. The launcher reads the result as a file.
 */
final class LivreConfig {

    private static final String PHOTO_NAME = "wallpaper.jpg";
    private static final int ITEMS_MAX = 64;
    private static final int HIDDEN_MAX = 256;
    private static final int PACKAGE_MAX = 255;
    private static final int COLORS_MAX = 3;
    private static final int ANGLE_MAX = 315;
    private static final int ANGLE_STEP = 45;
    private static final double DIM_MAX = 0.8;
    private static final Pattern COLOR = Pattern.compile("#[0-9A-Fa-f]{6}");
    private static final Pattern PACKAGE = Pattern.compile("[A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z][A-Za-z0-9_]*)++");

    private interface Rule {
        boolean accepts(Object value);
    }

    private static final Rule FLAG = value -> value instanceof Boolean;
    private static final Map<String, Map<String, Rule>> SECTIONS = Map.of(
        "clock",
        Map.of(
            "enabled", FLAG, "seconds", FLAG, "date", FLAG,
            "size", oneOf("small", "medium", "large"),
            "format", oneOf("24h", "12h", "auto")
        ),
        "wallpaper",
        Map.of(
            "type", oneOf("gradient", "solid", "photo"),
            "colors", LivreConfig::isColors,
            "angle", value -> isInt(value, ANGLE_MAX) && (Integer) value % ANGLE_STEP == 0,
            "dim", value -> value instanceof Number dim && dim.doubleValue() >= 0 && dim.doubleValue() <= DIM_MAX
        ),
        "apps",
        Map.of(
            "mode", oneOf("listed", "all"),
            "showFactory", FLAG,
            "items", value -> isPackages(value, ITEMS_MAX),
            "hidden", value -> isPackages(value, HIDDEN_MAX)
        ),
        "icons",
        Map.of(
            "shape", oneOf("circle"),
            "size", oneOf("small", "medium", "large"),
            "labels", oneOf("always", "focus", "never")
        ),
        "builtin",
        Map.of("settings", FLAG, "sleep", FLAG, "network", FLAG, "inputs", FLAG, "brand", FLAG),
        "sleep",
        Map.of("maxMinutes", value -> isInt(value, LivreRequest.SLEEP_MAX_MINUTES))
    );

    private LivreConfig() {}

    private static Rule oneOf(String... options) {
        Set<String> all = Set.of(options);
        return value -> value instanceof String && all.contains(value);
    }

    private static boolean isInt(Object value, int max) {
        return value instanceof Integer number && number >= 0 && number <= max;
    }

    private static List<Object> items(Object value) {
        if (!(value instanceof JSONArray array)) {
            return null;
        }
        List<Object> items = new ArrayList<>();
        for (int at = 0; at < array.length(); at++) {
            items.add(array.opt(at));
        }
        return items;
    }

    private static boolean isColors(Object value) {
        List<Object> colors = items(value);
        return (
            colors != null &&
            !colors.isEmpty() &&
            colors.size() <= COLORS_MAX &&
            colors.stream().allMatch(color -> color instanceof String text && COLOR.matcher(text).matches())
        );
    }

    private static boolean isPackages(Object value, int max) {
        List<Object> names = items(value);
        return (
            names != null &&
            names.size() <= max &&
            new HashSet<>(names).size() == names.size() &&
            names
                .stream()
                .allMatch(name -> name instanceof String text && text.length() <= PACKAGE_MAX && PACKAGE.matcher(text).matches())
        );
    }

    /**
     * The file of the launcher for these settings. The page never names a file: {@code photo} says that one goes with them.
     */
    static String write(JSONObject settings, int revision, boolean photo) throws TvError {
        if (settings == null) {
            throw new TvError(TvError.INVALID);
        }
        try {
            JSONObject file = new JSONObject().put("schema", 1).put("revision", revision);
            for (Iterator<String> names = settings.keys(); names.hasNext(); ) {
                String name = names.next();
                file.put(name, section(SECTIONS.get(name), settings.opt(name)));
            }
            JSONObject wallpaper = file.optJSONObject("wallpaper");
            if (photo && wallpaper != null && "photo".equals(wallpaper.opt("type"))) {
                wallpaper.put("photo", PHOTO_NAME);
            }
            return file.toString();
        } catch (JSONException e) {
            throw new TvError(TvError.INVALID);
        }
    }

    private static JSONObject section(Map<String, Rule> rules, Object raw) throws TvError, JSONException {
        if (rules == null || !(raw instanceof JSONObject from)) {
            throw new TvError(TvError.INVALID);
        }
        JSONObject clean = new JSONObject();
        for (Iterator<String> fields = from.keys(); fields.hasNext(); ) {
            String field = fields.next();
            Rule rule = rules.get(field);
            if (rule == null || !rule.accepts(from.opt(field))) {
                throw new TvError(TvError.INVALID);
            }
            clean.put(field, from.opt(field));
        }
        return clean;
    }
}
