package br.uniover.app.vacuum.tuya;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import br.uniover.app.vacuum.Control;
import br.uniover.app.vacuum.tuya.TuyaProfile.Entry;
import br.uniover.app.vacuum.tuya.TuyaProfile.Word;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

/** The table of the phone is {@code contracts/vacuum/products.json}, which the agent also reads. */
@RunWith(RobolectricTestRunner.class)
public class TuyaProfileTest {

    private static final File CONTRACT = new File("../../../../contracts/vacuum/products.json");

    private interface Reader<T> {
        T read(JSONObject line) throws JSONException;
    }

    /** Empty when the contract does not have the list. */
    private static <T> List<T> each(JSONArray lines, Reader<T> reader) throws JSONException {
        List<T> list = new ArrayList<>();
        for (int i = 0; lines != null && i < lines.length(); i++) {
            list.add(reader.read(lines.getJSONObject(i)));
        }
        return list;
    }

    /** {@code null} when the contract does not have it. */
    private static String text(JSONObject line, String field) throws JSONException {
        return line.has(field) ? line.getString(field) : null;
    }

    private static Map<String, Object> points(JSONObject line) throws JSONException {
        Map<String, Object> points = new HashMap<>();
        for (Iterator<String> numbers = line.keys(); numbers.hasNext(); ) {
            String number = numbers.next();
            points.put(number, line.get(number));
        }
        return points;
    }

    private static Entry entry(JSONObject line) throws JSONException {
        Map<Object, Map<String, Object>> sends = new HashMap<>();
        for (JSONObject sent : each(line.optJSONArray("sends"), sent -> sent)) {
            sends.put(sent.has("value") ? sent.get("value") : TuyaProfile.DONE, points(sent.getJSONObject("points")));
        }
        // `flags` are bits, several at once, and `words` are whole values: the class knows the first by the last word.
        List<Word> words = each(line.optJSONArray(line.has("flags") ? "flags" : "words"), word ->
            new Word(word.opt("raw"), word.getString("id"), word.getString("label"))
        );
        assertEquals(line.getString("id"), line.has("flags"), words.stream().anyMatch(word -> word.raw() == null));
        return new Entry(
            line.getString("id"),
            line.getString("kind"),
            line.getString("place"),
            line.getString("label"),
            text(line, "unit"),
            text(line, "point"),
            words,
            sends
        );
    }

    /** Records compare every field, and a value of the robot only equals one of the same type. */
    @Test
    public void theTableIsTheOneOfTheContract() throws Exception {
        JSONObject contract = new JSONObject(new String(Files.readAllBytes(CONTRACT.toPath()), StandardCharsets.UTF_8));
        Map<String, TuyaProfile> products = new HashMap<>();
        for (JSONObject product : each(contract.getJSONArray("products"), product -> product)) {
            List<Entry> entries = each(product.getJSONArray("controls"), TuyaProfileTest::entry);
            products.put(product.getString("product"), new TuyaProfile(product.getString("name"), entries));
        }
        assertEquals(products, TuyaProfile.BY_PRODUCT);
    }

    @Test
    public void theOptionsOfAControlAreListedOnceAndCannotBeChanged() {
        Word low = new Word(1, "low", "Low");
        Entry entry = new Entry("fan", Control.CHOICE, "comfort", "Fan", null, "4", List.of(low, low), Map.of());

        List<Control.Option> options = new TuyaProfile("robot", List.of(entry)).controls(new JSONObject()).get(0).options();

        assertEquals(List.of(new Control.Option("low", "Low")), options);
        assertThrows(UnsupportedOperationException.class, () -> options.add(new Control.Option("high", "High")));
    }
}
