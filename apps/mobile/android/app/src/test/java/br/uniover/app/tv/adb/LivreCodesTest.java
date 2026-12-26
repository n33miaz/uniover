package br.uniover.app.tv.adb;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.lang.reflect.Field;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.Set;
import org.junit.Test;

/** The site turns each code into a sentence: one that it does not know would show nothing. */
public class LivreCodesTest {

    private static final Path SITE = Path.of("../../../web/src/app/modules/tv/livre/data");

    private static String site(String file) throws Exception {
        return new String(Files.readAllBytes(SITE.resolve(file)), StandardCharsets.UTF_8);
    }

    @Test
    public void theSiteHasASentenceForEveryCodeAndNoTwoAreTheSame() throws Exception {
        String errors = site("livre-errors.ts");
        String notices = site("livre-phone.ts");
        Set<String> seen = new HashSet<>();
        for (Field field : LivreCodes.class.getDeclaredFields()) {
            if (field.isSynthetic() || field.getType() != String.class) {
                continue;
            }
            String code = (String) field.get(null);
            assertTrue(field.getName(), seen.add(code));
            String sentences = field.getName().startsWith("NOTICE_") ? notices : errors;
            assertTrue(field.getName(), sentences.contains("case '" + code + "':"));
        }
        assertFalse(seen.isEmpty());
    }

    /** The codes that no test of the tasks reads by their text. */
    @Test
    public void theCodesKeepTheNamesOfTheAgent() {
        assertEquals("unsupported", LivreCodes.UNSUPPORTED);
        assertEquals("set_home_failed", LivreCodes.SET_HOME_FAILED);
        assertEquals("disable_failed", LivreCodes.DISABLE_FAILED);
        assertEquals("uninstall_failed", LivreCodes.UNINSTALL_FAILED);
        assertEquals("sleep_failed", LivreCodes.SLEEP_FAILED);
    }
}
