package br.uniover.app.schedule;

import static org.junit.Assert.assertTrue;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.Test;

/** The notification and the page tell the same end with the same words. */
public class TimerNoticesTest {

    private static final Path PAGE = Path.of("../../../web/src/app/modules/tv/ui/power-sheet.ts");

    @Test
    public void usesTheWordsOfThePage() throws Exception {
        String page = new String(Files.readAllBytes(PAGE), StandardCharsets.UTF_8);
        for (String result : new String[] {
            Timer.OFF,
            Timer.ALREADY_OFF,
            Timer.UNCERTAIN,
            Timer.MISSED,
            Timer.FAILED
        }) {
            String id = ":@@tv.power.schedule.result-" + result.replace('_', '-') + ":";
            assertTrue(result, page.contains(id + TimerNotices.text(result) + "`"));
        }
    }
}
