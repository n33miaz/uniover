package br.uniover.app.tv.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

/** The examples of {@code contracts/tv-launcher}, which the agent and the launcher also read. */
@RunWith(RobolectricTestRunner.class)
public class LivreConfigTest {

    private static final File EXAMPLES = new File("../../../../contracts/tv-launcher/examples");
    /** Wrong only in what the app itself writes. */
    private static final List<String> ABOUT_THE_FILE = List.of("future-version.json", "missing-revision.json");

    private static JSONObject read(File file) throws Exception {
        return new JSONObject(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
    }

    private static File[] examples(String folder) {
        File[] files = new File(EXAMPLES, folder).listFiles();
        assertTrue(folder, files != null && files.length > 0);
        return files;
    }

    /** Every value by name, whatever the order. */
    private static Map<String, String> fields(JSONObject object) {
        Map<String, String> fields = new TreeMap<>();
        for (Iterator<String> names = object.keys(); names.hasNext(); ) {
            String name = names.next();
            Object value = object.opt(name);
            fields.put(name, value instanceof JSONObject inner ? fields(inner).toString() : value.toString());
        }
        return fields;
    }

    private static String code(String settings) {
        return assertThrows(settings, TvError.class, () -> LivreConfig.write(new JSONObject(settings), 1, false)).code;
    }

    @Test
    public void everyValidExampleIsWrittenAsItIs() throws Exception {
        for (File file : examples("valid")) {
            JSONObject example = read(file);
            JSONObject settings = read(file);
            settings.remove("schema");
            settings.remove("revision");
            JSONObject wallpaper = settings.optJSONObject("wallpaper");
            boolean photo = wallpaper != null && wallpaper.remove("photo") != null;
            JSONObject written = new JSONObject(LivreConfig.write(settings, example.getInt("revision"), photo));
            assertEquals(file.getName(), fields(example), fields(written));
        }
    }

    @Test
    public void everyInvalidExampleIsRefused() throws Exception {
        for (File file : examples("invalid")) {
            if (ABOUT_THE_FILE.contains(file.getName())) {
                continue;
            }
            JSONObject settings = read(file);
            settings.remove("schema");
            settings.remove("revision");
            assertEquals(file.getName(), TvError.INVALID, code(settings.toString()));
        }
    }

    @Test
    public void thePageNeverNamesAFileNorAnUnknownField() {
        assertEquals(TvError.INVALID, code("{\"wallpaper\":{\"type\":\"photo\",\"photo\":\"wallpaper.jpg\"}}"));
        assertEquals(TvError.INVALID, code("{\"command\":\"reboot\"}"));
        assertEquals(TvError.INVALID, code("{\"clock\":[]}"));
        assertEquals(TvError.INVALID, code("{\"clock\":{\"enabled\":1}}"));
        assertEquals(TvError.INVALID, code("{\"sleep\":{\"maxMinutes\":721}}"));
        assertEquals(TvError.INVALID, code("{\"sleep\":{\"maxMinutes\":true}}"));
        assertEquals(TvError.INVALID, code("{\"wallpaper\":{\"dim\":0.81}}"));
        assertEquals(TvError.INVALID, code("{\"apps\":{\"items\":[\"com.example.a\",\"com.example.a\"]}}"));
        assertEquals(TvError.INVALID, code("{\"apps\":{\"items\":[\"com.example.a; reboot\"]}}"));
        assertEquals(TvError.INVALID, assertThrows(TvError.class, () -> LivreConfig.write(null, 1, false)).code);
    }

    @Test
    public void thePhotoIsNamedOnlyInAPhotoBackground() throws Exception {
        JSONObject gradient = new JSONObject("{\"wallpaper\":{\"type\":\"gradient\"}}");
        assertFalse(LivreConfig.write(gradient, 1, true).contains("wallpaper.jpg"));
        JSONObject photo = new JSONObject("{\"wallpaper\":{\"type\":\"photo\"}}");
        assertTrue(LivreConfig.write(photo, 1, true).contains("wallpaper.jpg"));
        assertFalse(LivreConfig.write(photo, 1, false).contains("wallpaper.jpg"));
    }
}
