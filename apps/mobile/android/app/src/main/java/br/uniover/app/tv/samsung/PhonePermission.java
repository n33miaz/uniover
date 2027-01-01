package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvError;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Pattern;
import org.json.JSONObject;

/**
 * What a Samsung TV has to hear and to show for a PC to use the "Allow" given to this phone, in the form of
 * {@code contracts/tv/content.v1.schema.json}. It has the token: it only leaves the app sealed.
 */
final class PhonePermission {

    private static final Map<String, Pattern> FIELDS = new LinkedHashMap<>();

    static {
        FIELDS.put("name", Pattern.compile(Pattern.quote(PinnedChannel.CLIENT_NAME)));
        FIELDS.put("token", Pattern.compile("(?s).{1,128}"));
        FIELDS.put("certificate", Pattern.compile("[0-9a-f]{64}"));
        FIELDS.put("device", Pattern.compile("[0-9a-z-]{8,64}"));
    }

    private PhonePermission() {}

    /** Only with what the pairing and the sessions of this TV stored: nothing is asked and nothing is made up. */
    static String of(PairedTv tv) throws TvError {
        Map<String, String> fields = new LinkedHashMap<>();
        fields.put("name", PinnedChannel.CLIENT_NAME);
        fields.put("token", tv.data().get(SamsungFamily.TOKEN));
        fields.put("device", tv.data().get(SamsungFamily.DEVICE));
        fields.put("certificate", tv.data().get(PairedTv.CERTIFICATE));
        JSONObject content = new JSONObject(fields);
        String wrong = wrong(content);
        if (wrong != null) {
            throw new TvError("device".equals(wrong) ? TvError.NO_IDENTITY : TvError.NOT_PAIRED);
        }
        return content.toString();
    }

    /** The first field that the PC would refuse, missing and unknown ones included, or {@code null}. */
    static String wrong(JSONObject content) {
        for (Map.Entry<String, Pattern> field : FIELDS.entrySet()) {
            if (!(content.opt(field.getKey()) instanceof String text) || !field.getValue().matcher(text).matches()) {
                return field.getKey();
            }
        }
        for (Iterator<String> names = content.keys(); names.hasNext(); ) {
            String name = names.next();
            if (!FIELDS.containsKey(name)) {
                return name;
            }
        }
        return null;
    }
}
