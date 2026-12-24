package br.uniover.app.tv.roku;

import br.uniover.app.tv.core.TvError;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/** What the Roku says about itself. A field that did not come refuses nothing: older systems have fewer of them. */
final class RokuInfo {

    private static final String MODE = "ecp-setting-mode";
    private static final Set<String> BLOCKED_MODES = Set.of("limited", "disabled");
    private static final Pattern SERIAL = Pattern.compile("[\\x21-\\x7e]{1,64}");

    private final Map<String, String> fields;

    private RokuInfo(Map<String, String> fields) {
        this.fields = fields;
    }

    static RokuInfo read(RokuHttp http) throws TvError {
        RokuHttp.Answer answer = http.get("/query/device-info");
        if (answer.status() == RokuHttp.FORBIDDEN) {
            return new RokuInfo(Map.of(MODE, "limited"));
        }
        List<RokuXml.Item> items = answer.status() == RokuHttp.OK ? RokuXml.read(answer.body(), "device-info") : null;
        if (items == null) {
            throw new TvError(TvError.UNREACHABLE);
        }
        Map<String, String> fields = new HashMap<>();
        for (RokuXml.Item item : items) {
            fields.put(item.name(), item.text());
        }
        return new RokuInfo(fields);
    }

    /** The control by mobile apps is limited or disabled on the Roku. */
    boolean blocked() {
        return BLOCKED_MODES.contains(field(MODE));
    }

    /** {@code null} when it did not say one. */
    String serial() {
        String serial = fields.getOrDefault("serial-number", "");
        return SERIAL.matcher(serial).matches() ? serial : null;
    }

    /** The name the person gave it or, without one, of the model. */
    String name() {
        String own = fields.getOrDefault("user-device-name", "");
        String name = own.isEmpty() ? fields.getOrDefault("friendly-model-name", "") : own;
        return name.isEmpty() ? null : name;
    }

    /** {@code false} only for a player that says it does not change the volume of the TV, and in no field that it does. */
    boolean reachesVolume() {
        Set<String> answers = new HashSet<>();
        answers.add(field("supports-cec-audio-volume-control"));
        answers.add(field("supports-audio-volume-control"));
        return !"false".equals(field("is-tv")) || !answers.contains("false") || answers.contains("true");
    }

    private String field(String name) {
        return fields.getOrDefault(name, "").toLowerCase(Locale.ROOT);
    }
}
