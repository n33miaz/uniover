package br.uniover.app.tv.adb;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;
import org.junit.Test;

public class ToolTextTest {

    private static final String NOISE = "Init wrapper sys mutex successful...\r\nopen mma dev failed\r\n";

    @Test
    public void anEmptyOutputHasNothing() {
        for (String output : List.of("", " \r\n\n", NOISE)) {
            assertEquals(List.of(), ToolText.lines(output));
            assertNull(ToolText.memoryMb(output));
            assertTrue(ToolText.componentPackages(output).isEmpty());
            assertTrue(ToolText.running(output).isEmpty());
            assertEquals(List.of(), ToolText.components(output));
        }
    }

    @Test
    public void linesEndInAnyWayAndOnlyTheOnesOfTheTvItselfAreLeftOut() {
        assertEquals(
            List.of("one", "two", "three", "the open mma dev failed"),
            ToolText.lines(NOISE + " one \rtwo\n\r\nthree\r\n" + NOISE + "the open mma dev failed")
        );
    }

    @Test
    public void theMemoryIsInWholeMegabytes() {
        assertEquals(0, (int) ToolText.memoryMb("MemAvailable: 1023 kB"));
        assertEquals(1, (int) ToolText.memoryMb("MemAvailable: 2047 kB"));
        assertEquals(2, (int) ToolText.memoryMb(NOISE + "MemTotal: 9999999 kB\nmemavailable:\t2048KB\nMemAvailable: 9999 kB"));
        assertEquals(976_562_499, (int) ToolText.memoryMb("MemAvailable: 999999999999 kB"));
    }

    @Test
    public void memoryInAnotherFormIsNotTold() {
        for (String output : List.of(
            "MemAvailable: 1000000000000 kB",
            "MemAvailable: 2048",
            "MemAvailable: 2048 MB",
            "MemAvailable: 2048 kBit",
            "MemAvailable: -2048 kB",
            "MemAvailable: kB",
            "MemAvailable:2048 kB",
            "x MemAvailable: 2048 kB",
            "grep: /proc/meminfo: Permission denied"
        )) {
            assertNull(output, ToolText.memoryMb(output));
        }
    }

    @Test
    public void aSettingListsItsPackagesOnceAndOnlyInItsFirstLine() {
        assertEquals(
            List.of("com.example.keys", "com.example.reader"),
            new ArrayList<>(
                ToolText.componentPackages(
                    NOISE + "com.example.keys/.Ime: com.example.reader/a.B/c::bad:/.X:com.example.keys/.Two\ncom.example.other/.C"
                )
            )
        );
        assertTrue(ToolText.componentPackages("null\n").isEmpty());
    }

    @Test
    public void aProcessCountsForItsPackageWhateverItsPart() {
        assertEquals(
            List.of("com.example.music", "com.example.video"),
            new ArrayList<>(
                ToolText.running(
                    "USER PID NAME\r\nroot 1 init\r\nroot 2 [kworker/0:1]\r\nu0 3 com.example.music:part:other\r\n" +
                    "u0 4 com.example.video\r\nu0 5 com.example.music\r\ncom.example.user 6 sh\r\n"
                )
            )
        );
    }

    @Test
    public void aComponentCountsOnlyAloneInItsLineAndOnce() {
        assertEquals(
            List.of("com.example.b/.Main", "com.example.a/com.example.Main$Tv"),
            ToolText.components(
                "2 activities found:\n  com.example.b/.Main\n  com.example.a/com.example.Main$Tv\ncom.example.b/.Main\n" +
                "name=com.example.c/.Main\ncom.example.c/.Main filter\n"
            )
        );
        for (String text : List.of("", "example/.Main", "com.example.a", "com.example.a/", "1com.a/.Main", "com.a/.B/.C")) {
            assertFalse(text, ToolText.isComponent(text));
        }
    }

    @Test
    public void thePackageOfAComponentIsWhatComesBeforeTheBar() {
        assertNull(ToolText.packageOf(null));
        assertEquals("com.example.a", ToolText.packageOf("com.example.a/b/c"));
        assertEquals("com.example.a", ToolText.packageOf("com.example.a"));
    }

    @Test
    public void findsTheFirstMatchOrNothing() {
        Pattern version = Pattern.compile("version=(\\d+)");
        assertEquals("1", ToolText.find(version, "x\nversion=1\nversion=2"));
        assertNull(ToolText.find(version, "version="));
        assertNull(ToolText.find(version, ""));
    }
}
