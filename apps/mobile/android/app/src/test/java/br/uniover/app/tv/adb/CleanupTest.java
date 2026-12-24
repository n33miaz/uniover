package br.uniover.app.tv.adb;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.CleanupReport;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvError;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** The expected reports are the ones the agent ({@code core/tv/cleanup.py}) gives for these same outputs. */
public class CleanupTest {

    private static final String NOISE = "Init wrapper sys mutex successful...\r\nopen mma dev failed\r\n";
    private static final String QUERY =
        "cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.";
    private static final String MEMORY = "grep MemAvailable /proc/meminfo";
    private static final String KEYBOARD = "settings get secure default_input_method";
    private static final String ACCESSIBILITY = "settings get secure enabled_accessibility_services";
    private static final String PROCESSES = "ps -A";
    private static final String HOME_KEY = "input keyevent KEYCODE_HOME";
    private static final String KILL = "am kill-all";
    private static final String YOUTUBE = "com.google.android.youtube.tv";
    private static final String CINEMA = "com.cnvs.apptv";
    private static final String MUSIC = "com.spotify.tv.android";
    private static final List<String> READS = List.of(
        MEMORY,
        QUERY + "LEANBACK_LAUNCHER",
        QUERY + "HOME",
        KEYBOARD,
        ACCESSIBILITY,
        PROCESSES
    );

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private ToolBench bench;

    @Before
    public void setUp() throws Exception {
        bench = new ToolBench(folder.getRoot());
        answer(MEMORY, "MemAvailable:     262144 kB\r\n");
        // From the last read before the first change on.
        bench.adbd.effects.put(PROCESSES, () -> answer(MEMORY, "MemAvailable:     655360 kB\r\n"));
        answer(
            QUERY + "LEANBACK_LAUNCHER",
            "7 activities found:\r\n    com.android.tv.settings/.MainSettings\r\n    com.google.android.youtube.tv/.Shell\r\n" +
            "    com.tcl.suspension/.Main\r\n    com.cnvs.apptv/.ui.LoginActivity\r\n    com.spotify.tv.android/.SpotifyTVActivity\r\n" +
            "    com.example.reader/.Main\r\n    com.example.keys/.Main\r\n    com.example.remotecast/.Main\r\n    com.netflix.ninja/.Main\r\n"
        );
        answer(QUERY + "HOME", "1 activities found:\r\n  Activity #0:\r\n    com.google.android.tvlauncher/.MainActivity\r\n");
        answer(KEYBOARD, "com.example.keys/.Ime\r\n");
        answer(ACCESSIBILITY, "com.example.reader/.Access:bad\r\n");
        answer(
            PROCESSES,
            "USER      PID  PPID     VSZ    RSS WCHAN  ADDR S NAME\r\n" +
            Stream.of(
                "init", "[kworker/0:1]", "system_server", "com.google.android.tvlauncher", CINEMA, MUSIC + ":service",
                "com.google.android.tv.remote.service", "sh", YOUTUBE, "com.android.tv.settings", "com.example.reader",
                "com.example.keys", "com.tcl.suspension", "com.example.remotecast"
            )
                .map(name -> "u0_a12   1700   312 1500000  70000 0         0 S " + name + "\r\n")
                .collect(Collectors.joining())
        );
    }

    @After
    public void tearDown() throws Exception {
        bench.close();
    }

    private void answer(String command, String text) {
        bench.adbd.answers.put(command, NOISE + text);
    }

    private CleanupReport clean(boolean closeApps) throws Exception {
        try (AdbShell shell = bench.adb.shell(bench.tv())) {
            return new Cleanup(shell, bench.limits, bench.now::get).run(closeApps);
        }
    }

    private CleanupReport ease(int belowMb, String front) throws Exception {
        try (AdbShell shell = bench.adb.shell(bench.tv())) {
            return new Cleanup(shell, bench.limits, bench.now::get).light(belowMb, front);
        }
    }

    private static String stop(String name) {
        return "am force-stop '" + name + "'";
    }

    private static String trim(String name) {
        return "am send-trim-memory '" + name + "' RUNNING_CRITICAL";
    }

    private void assertRan(String... changes) {
        List<String> expected = Stream.of(READS.stream(), Stream.of(changes), Stream.of(MEMORY))
            .flatMap(part -> part)
            .collect(Collectors.toList());
        assertEquals(expected, bench.adbd.ran());
    }

    @Test
    public void withClosingAllowedItClosesOnlyWhatRunsAndIsNotProtected() throws Exception {
        assertEquals(new CleanupReport(List.of(YOUTUBE, CINEMA, MUSIC), 256, 640, List.of()), clean(true));
        assertRan(HOME_KEY, KILL, stop(YOUTUBE), stop(CINEMA), stop(MUSIC));
    }

    @Test
    public void withoutItOnlyMemoryIsAskedBack() throws Exception {
        CleanupReport report = clean(false);
        assertEquals(new CleanupReport(List.of(), 256, 640, List.of()), report);
        assertEquals(Integer.valueOf(384), report.freedMb());
        assertRan(trim(YOUTUBE), trim(CINEMA), trim(MUSIC));
    }

    @Test
    public void theLightOneSparesTheAppInFrontAndClosesNothing() throws Exception {
        assertEquals(new CleanupReport(List.of(), 256, 640, List.of()), ease(257, YOUTUBE));
        assertRan(trim(CINEMA), trim(MUSIC));
    }

    @Test
    public void theLightOneOnlyReadsTheMemoryOfATvThatIsNotShortOfIt() throws Exception {
        assertEquals(new CleanupReport(List.of(), 256, null, List.of()), ease(256, YOUTUBE));
        assertEquals(List.of(MEMORY), bench.adbd.ran());
    }

    @Test
    public void theLightOneNeedsTheMemoryAndTheAppInFront() throws Exception {
        assertEquals(new CleanupReport(List.of(), 256, null, List.of("read-front")), ease(257, null));
        answer(MEMORY, "");
        assertEquals(new CleanupReport(List.of(), null, null, List.of()), ease(257, YOUTUBE));
        assertEquals(List.of(MEMORY, MEMORY), bench.adbd.ran());
    }

    @Test
    public void theLightOneTellsNoMemoryAfterWhenNothingWasAsked() throws Exception {
        bench.adbd.failing.add(KEYBOARD);
        assertEquals(new CleanupReport(List.of(), 256, null, List.of("read-protected")), ease(257, YOUTUBE));
        assertEquals(READS, bench.adbd.ran());
    }

    @Test
    public void theLightOneNeedsATvThatAcceptedThisPhoneAndRunsAlone() throws Exception {
        AdbTools tools = new AdbTools(bench.adb, null, null, null, bench.limits, bench.now::get);
        PairedTv stranger = new PairedTv("other", "android", "Sala", "127.0.0.1", null, Map.of());
        assertEquals(TvError.ADB_UNAUTHORIZED, assertThrows(TvError.class, () -> tools.cleanupLight(stranger, 257, YOUTUBE)).code);
        List<String> meanwhile = new CopyOnWriteArrayList<>();
        PairedTv tv = bench.tv();
        bench.adbd.effects.put(KEYBOARD, () ->
            meanwhile.add(assertThrows(TvError.class, () -> tools.cleanupLight(tv, 257, YOUTUBE)).code)
        );
        assertEquals(new CleanupReport(List.of(), 256, 640, List.of()), tools.cleanupLight(tv, 257, YOUTUBE));
        assertEquals(List.of(TvError.BUSY), meanwhile);
        assertRan(trim(CINEMA), trim(MUSIC));
    }

    @Test
    public void anAppThatDoesNotCloseIsReportedAndTheOthersClose() throws Exception {
        bench.adbd.failing.add(stop(CINEMA));
        assertEquals(new CleanupReport(List.of(YOUTUBE, MUSIC), 256, 640, List.of("force-stop:" + CINEMA)), clean(true));
    }

    @Test
    public void whatIsProtectedMustBeReadOrNothingCloses() throws Exception {
        bench.adbd.failing.add(KEYBOARD);
        assertEquals(new CleanupReport(List.of(), 256, 640, List.of("read-protected")), clean(true));
        assertRan(HOME_KEY, KILL);
    }

    @Test
    public void failedStepsKeepTheirOrder() throws Exception {
        bench.adbd.failing.addAll(List.of(HOME_KEY, PROCESSES));
        assertEquals(new CleanupReport(List.of(), 256, 640, List.of("read-running", "go-home")), clean(true));
    }

    @Test
    public void aConnectionLostInTheMiddleStopsThere() throws Exception {
        bench.limits.adbCommandMs = 400;
        bench.adbd.mute = stop(YOUTUBE) + "; never";
        bench.adbd.effects.put(KILL, () -> bench.adbd.mute = stop(YOUTUBE));
        CleanupReport report = clean(true);
        assertEquals(new CleanupReport(List.of(), 256, null, List.of("force-stop:" + YOUTUBE, "adb-lost")), report);
        assertEquals(stop(YOUTUBE), bench.adbd.ran().get(bench.adbd.ran().size() - 1));
    }

    @Test
    public void withoutTheFirstAnswerNothingIsDone() {
        bench.limits.adbCommandMs = 400;
        bench.adbd.mute = MEMORY;
        assertEquals(TvError.ADB_UNREACHABLE, assertThrows(TvError.class, () -> clean(true)).code);
        assertEquals(List.of(MEMORY), bench.adbd.ran());
    }

    @Test
    public void whatDoesNotFitTheTimeIsSkipped() throws Exception {
        bench.adbd.effects.put(stop(YOUTUBE), () -> bench.now.addAndGet(bench.limits.cleanupBudgetMs));
        assertEquals(new CleanupReport(List.of(YOUTUBE), 256, 640, List.of("deadline")), clean(true));
    }

    @Test
    public void protectedPackagesAreTheOnesOfTheAgent() {
        for (String name : List.of(
            "android", "com.android.systemui", "com.android.tv.settings", "com.android.settings", "com.google.android.gms",
            "com.google.android.gsf", "com.google.android.tvrecommendations", "com.google.android.tv.remote.service",
            "com.android.providers.media", "com.tcl.guard", "com.mediatek.fwk", "com.droidlogic.tv", "com.example.RemoteControl"
        )) {
            assertTrue(name, Cleanup.isProtected(name));
        }
        for (String name : List.of(CINEMA, MUSIC, YOUTUBE, "com.android.vending", "com.netflix.ninja")) {
            assertFalse(name, Cleanup.isProtected(name));
        }
    }
}
