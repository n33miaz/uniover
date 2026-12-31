package br.uniover.app.tv.adb;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.CancelledWake;
import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvApp;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvInput;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvQuestion;
import java.io.File;
import java.io.IOException;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.locks.LockSupport;
import java.util.function.LongSupplier;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.function.ThrowingRunnable;
import org.junit.rules.TemporaryFolder;

/** Every connection goes to a fake TV on loopback, which only the rule injected here accepts. */
public class AdbTvsTest {

    private static final String LEANBACK =
        "cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.LEANBACK_LAUNCHER";
    private static final String LAUNCHER =
        "cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER";
    private static final String VOLUME = "cmd media_session volume --stream 3 --get";

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final AtomicLong now = new AtomicLong(1_000_000);
    private final TvLimits limits = new TvLimits();
    private FakeAdbd adbd;
    private PairedTvs tvs;
    private AdbTvs adb;
    private PairedTv tv;

    @Before
    public void setUp() throws Exception {
        adbd = new FakeAdbd();
        tvs = new PairedTvs(new File(folder.getRoot(), "tvs"), new MemoryVault());
        tv = new PairedTv("tv", "android", "Sala", "127.0.0.1", null, Map.of());
        tvs.put(tv);
        adb = adbd.client(new Dialer(new NoNetwork(), InetAddress::isLoopbackAddress), tvs, limits, now::get);
    }

    @After
    public void tearDown() throws Exception {
        adbd.close();
    }

    private static final class NoNetwork implements NetworkAccess {

        @Override
        public LocalNetwork current() {
            return null;
        }

        @Override
        public void bind(Socket socket) {}

        @Override
        public void bind(DatagramSocket socket) {}
    }

    private static String code(ThrowingRunnable work) {
        return assertThrows(TvError.class, work).code;
    }

    private static TvQuestion question() {
        return new TvQuestion(() -> {});
    }

    private void ask() throws TvError {
        adb.ask(tv, question(), () -> true);
    }

    private boolean allowed() throws TvError {
        return AdbTvs.allowed(tvs.get("tv"));
    }

    // --- the permission -------------------------------------------------------------------------

    @Test
    public void aKeyTheTvKnowsIsAcceptedByItsSignature() throws Exception {
        adbd.keys.add(SoftwareKey.get().publicKey().getModulus());
        ask();
        assertTrue(allowed());
        assertEquals(0, adbd.notices.get());
    }

    @Test
    public void anUnknownKeyIsAcceptedAfterThePersonAllowsIt() throws Exception {
        int[] shown = new int[1];
        adb.ask(tv, new TvQuestion(() -> shown[0]++), () -> true);
        assertEquals(1, shown[0]);
        assertEquals(1, adbd.notices.get());
        assertEquals("a new connection proves that the TV kept the key", 2, adbd.connections.get());
        assertTrue(allowed());
    }

    @Test
    public void aPermissionForOneTimeIsNotKept() {
        adbd.person = FakeAdbd.Person.ALLOWS_ONCE;
        assertEquals(TvError.ADB_UNAUTHORIZED, code(this::ask));
        assertEquals(1, adbd.notices.get());
    }

    @Test
    public void aTvThatWritesTheKeyALittleLaterIsAskedOnlyOnce() throws Exception {
        adbd.keepsAfterMs = 700;
        ask();
        assertTrue(allowed());
        assertEquals("the wait never shows the notice again", 1, adbd.notices.get());
    }

    @Test
    public void leavingThePageEndsTheWaitForTheKey() throws Exception {
        adbd.person = FakeAdbd.Person.ALLOWS_ONCE;
        TvQuestion question = question();
        CompletableFuture<String> answer = CompletableFuture.supplyAsync(() ->
            code(() -> adb.ask(tv, question, () -> true))
        );
        while (adbd.connections.get() < 2) {
            Thread.sleep(10);
        }
        question.cancel();
        assertEquals(TvError.CANCELLED, answer.get(5, TimeUnit.SECONDS));
        assertFalse(allowed());
    }

    @Test
    public void aKeyRefusedTwiceIsNotOfferedAgain() throws Exception {
        adbd.person = FakeAdbd.Person.REFUSES;
        assertEquals(TvError.ADB_UNAUTHORIZED, code(this::ask));
        assertEquals(1, adbd.notices.get());
        assertEquals(1, adbd.connections.get());
        assertFalse(allowed());
    }

    @Test
    public void nothingConnectsBeforeThePersonAsks() {
        assertEquals(TvError.ADB_UNAUTHORIZED, code(() -> adb.apps(tv)));
        assertEquals(TvError.ADB_UNAUTHORIZED, code(() -> adb.launch(tv, "com.example.app")));
        assertEquals(TvError.ADB_UNAUTHORIZED, code(() -> adb.openSettings(tv, "WIFI")));
        assertEquals(TvError.ADB_UNAUTHORIZED, code(() -> adb.inputs(tv)));
        assertEquals(0, adbd.connections.get());
    }

    @Test
    public void aTvThatForgotTheKeyIsLeftAloneUntilTheNextRequest() throws Exception {
        ask();
        adbd.keys.clear();
        assertEquals(TvError.ADB_UNAUTHORIZED, code(() -> adb.apps(tv)));
        int before = adbd.connections.get();
        assertFalse(allowed());
        assertEquals(TvError.ADB_UNAUTHORIZED, code(() -> adb.apps(tv)));
        assertEquals(before, adbd.connections.get());
        assertEquals("only the request of the person shows the notice", 1, adbd.notices.get());
    }

    @Test
    public void aNoticeNobodyAnswersEnds() {
        limits.adbAllowMs = 300;
        adbd.person = FakeAdbd.Person.IGNORES;
        assertEquals(TvError.ADB_UNAUTHORIZED, code(this::ask));
    }

    @Test
    public void leavingThePageEndsTheRequest() throws Exception {
        adbd.person = FakeAdbd.Person.IGNORES;
        CompletableFuture<Void> shown = new CompletableFuture<>();
        TvQuestion question = new TvQuestion(() -> shown.complete(null));
        CompletableFuture<String> answer = CompletableFuture.supplyAsync(() ->
            code(() -> adb.ask(tv, question, () -> true))
        );
        shown.get(5, TimeUnit.SECONDS);
        question.cancel();
        assertEquals(TvError.CANCELLED, answer.get(5, TimeUnit.SECONDS));
        assertEquals("a request given up before it starts shows nothing", TvError.CANCELLED, code(() ->
            adb.ask(tv, question, () -> true)
        ));
        assertEquals(1, adbd.connections.get());
    }

    @Test
    public void thePermissionIsTiedToTheOpenRemoteSession() throws Exception {
        assertEquals(TvError.UNREACHABLE, code(() -> adb.ask(tv, question(), () -> false)));
        assertEquals(0, adbd.connections.get());
        boolean[] open = { true };
        adbd.effects.put(FakeAdbd.SERIAL_COMMAND, () -> open[0] = false);
        assertEquals(TvError.UNREACHABLE, code(() -> adb.ask(tv, question(), () -> open[0])));
        assertFalse(allowed());
    }

    @Test
    public void aTvWithoutASerialCannotBeRecognized() throws Exception {
        adbd.answers.put(FakeAdbd.SERIAL_COMMAND, "\n");
        assertEquals(TvError.UNSUPPORTED, code(this::ask));
        assertFalse(allowed());
    }

    @Test
    public void aTvForgottenDuringTheRequestDoesNotComeBack() throws Exception {
        adbd.effects.put(FakeAdbd.SERIAL_COMMAND, () -> {
            try {
                tvs.remove("tv");
            } catch (TvError e) {
                throw new IllegalStateException(e);
            }
        });
        assertEquals(TvError.UNKNOWN_TV, code(this::ask));
        assertNull(tvs.get("tv"));
    }

    @Test
    public void learnsTheHardwareAddressOfTheInterfaceOfThisAddress() throws Exception {
        adbd.answers.put(
            "ip addr",
            """
            2: eth0: <BROADCAST> mtu 1500
                link/ether 02:00:5e:00:00:01 brd ff:ff:ff:ff:ff:ff
                inet 127.0.0.11/8 scope global eth0
            3: wlan0: <BROADCAST> mtu 1500
                link/ether 02:00:5e:00:00:02 brd ff:ff:ff:ff:ff:ff
                inet 127.0.0.1/8 brd 127.255.255.255 scope global wlan0
            """
        );
        ask();
        assertEquals("02:00:5e:00:00:02", tvs.get("tv").mac());
    }

    // --- another device ---------------------------------------------------------------------------

    @Test
    public void anotherSerialAtTheAddressRunsNothing() throws Exception {
        ask();
        adbd.answers.put(FakeAdbd.SERIAL_COMMAND, "OTHER00001\n");
        adbd.commands.clear();
        assertEquals(TvError.ADB_UNREACHABLE, code(() -> adb.apps(tv)));
        assertEquals(TvError.ADB_UNREACHABLE, code(() -> adb.launch(tv, "com.example.app")));
        assertEquals(TvError.ADB_UNREACHABLE, code(() -> adb.openSettings(tv, "WIFI")));
        assertEquals(TvError.ADB_UNREACHABLE, code(() -> adb.volume(tv)));
        assertEquals(TvError.ADB_UNREACHABLE, code(() -> adb.restartRemote(tv, TimeLeft.NO_LIMIT)));
        assertEquals(List.of(), adbd.ran());
    }

    // --- apps -------------------------------------------------------------------------------------

    @Test
    public void listsTheAppsWithTheirNamesTheOwnOnesFirst() throws Exception {
        ask();
        adbd.piece = 7;
        adbd.answers.put(
            LEANBACK,
            "Init wrapper sys mutex successful\r\n3 activities found:\r\n  priority=0\r\n" +
            "com.netflix.ninja/.MainActivity\r\ncom.example.caf\u00e9/.Main\r\ncom.tcl.factory/.Main\r\n" +
            "com.example.meu_app/com.example.Main$Inner\r\ncom.netflix.ninja/.Other\r\n"
        );
        adbd.answers.put("pm list packages -3", "package:com.example.meu_app\r\n");
        assertEquals(
            List.of(new TvApp("com.example.meu_app", "Meu App"), new TvApp("com.netflix.ninja", "Netflix")),
            adb.apps(tv)
        );
    }

    @Test
    public void aTvWithoutTvAppsListsTheOthers() throws Exception {
        ask();
        adbd.answers.put(LEANBACK, "No activities found\n");
        adbd.answers.put(LAUNCHER, "org.videolan.vlc/.Start\n");
        assertEquals(List.of(new TvApp("org.videolan.vlc", "VLC")), adb.apps(tv));
    }

    @Test
    public void opensAnAppByItsOwnActivity() throws Exception {
        ask();
        adbd.answers.put(LEANBACK, "com.example.app/.Main$Tv\n");
        adbd.answers.put("am start -n 'com.example.app/.Main$Tv'", "Starting: Intent { }\n");
        adb.launch(tv, "com.example.app");
        adbd.commands.clear();
        adb.launch(tv, "com.example.app");
        assertEquals("the activity is remembered", List.of("am start -n 'com.example.app/.Main$Tv'"), adbd.ran());
    }

    @Test
    public void opensAnAppByTheDefaultLauncherWhenItsActivityFails() throws Exception {
        ask();
        String monkey = "monkey -p 'com.example.app' -c android.intent.category.LAUNCHER 1";
        adbd.answers.put(LEANBACK, "com.example.app/.Main;reboot\ncom.example.other/.Main\n");
        adbd.answers.put(monkey, "Events injected: 1\n");
        adb.launch(tv, "com.example.app");
        assertEquals(monkey, adbd.ran().get(adbd.ran().size() - 1));
        assertFalse(adbd.ran().toString().contains("reboot"));
        adbd.answers.put(LEANBACK, "com.example.app/.Main\n");
        adbd.answers.put("am start -n 'com.example.app/.Main'", "Starting: Intent\nError type 3\n");
        adbd.answers.put(monkey, "** No activities found to run, monkey aborted.\n");
        assertEquals(TvError.FAILED, code(() -> adb.launch(tv, "com.example.app")));
    }

    @Test
    public void aNameThatIsNotAPackageIsRefusedBeforeTheConnection() throws Exception {
        ask();
        int before = adbd.connections.get();
        for (String name : new String[] {
            "", "app", "com.example.app;reboot", "com.example.$(id)", "com.example.`id`", "com.example.app'", "com.example.\"app\"",
            "com.example.app\nreboot", "com.example.app\n", "com.example app", "com.example.app/.Main", "../com.example", "com..app",
            "com.example." + "a".repeat(255),
        }) {
            assertFalse(name, AdbText.isPackage(name));
            assertEquals(name, TvError.INVALID, code(() -> adb.launch(tv, name)));
        }
        assertEquals(TvError.INVALID, code(() -> adb.launch(tv, null)));
        assertEquals(TvError.INVALID, code(() -> adb.openSettings(tv, "WIFI; reboot")));
        assertEquals(before, adbd.connections.get());
    }

    @Test
    public void opensOnlyTheSettingsOfTheList() throws Exception {
        ask();
        adbd.answers.put("am start -a android.settings.WIFI_SETTINGS", "Starting: Intent\n");
        adb.openSettings(tv, "WIFI");
        assertEquals(TvError.FAILED, code(() -> adb.openSettings(tv, "SETTINGS")));
    }

    // --- inputs -----------------------------------------------------------------------------------

    private static final String HDMI = "com.example.tvinput/.hdmi.HdmiInputService/HW";
    private static final String TUNER = "com.example.tvinput/.tuner.TunerService/HW1";
    /** In the format of {@code TvInputHardwareManager.dump}. */
    private static final String INPUTS =
        "UserState (0):\n  inputMap: inputId -> TvInputState\nTvInputHardwareManager Info:\n  mHardwareList:\n" +
        "    TvInputHardwareInfo {id=1, type=2, audio_type=0, audio_addr=, cable_connection_status=0}\n" +
        "    TvInputHardwareInfo {id=6, type=9, audio_type=0, audio_addr=, hdmi_port=2, cable_connection_status=0}\n" +
        "    TvInputHardwareInfo {id=5, type=9, audio_type=0, audio_addr=, hdmi_port=1}\n" +
        "    TvInputHardwareInfo {id=3, type=3, audio_type=0, audio_addr=}\n" +
        "    TvInputHardwareInfo {id=8, type=9, audio_type=0, audio_addr=, hdmi_port=3}\n" +
        "  mHdmiDeviceList:\n  mHardwareInputIdMap: deviceId -> inputId\n    1: " + TUNER + "\n" +
        "    3: com.example.tvinput/.av.AvInputService/HW3\n    5: " + HDMI + "5\n    6: " + HDMI + "6\n" +
        "  mHdmiInputIdMap: id -> inputId\n    8: " + HDMI + "8\n";

    @Test
    public void listsOnlyTheHardwareInputsThatHaveAnId() throws Exception {
        ask();
        assertEquals(new TvInput.Listed(List.of(), null), adb.inputs(tv));
        adbd.answers.put("dumpsys tv_input", INPUTS);
        assertEquals(
            List.of(
                new TvInput(HDMI + "5", "hdmi", 1, null),
                new TvInput(HDMI + "6", "hdmi", 2, null),
                new TvInput("com.example.tvinput/.av.AvInputService/HW3", "av", null, null),
                new TvInput(TUNER, "antenna", null, null)
            ),
            adb.inputs(tv).inputs()
        );
    }

    @Test
    public void changesOnlyToAnInputOfTheList() throws Exception {
        ask();
        adbd.answers.put("dumpsys tv_input", INPUTS);
        String open =
            "am start -a android.intent.action.VIEW -d 'content://android.media.tv/passthrough/" +
            "com.example.tvinput%2F.hdmi.HdmiInputService%2FHW6'";
        adbd.answers.put(open, "Starting: Intent\n");
        adbd.commands.clear();
        adb.selectInput(tv, HDMI + "6");
        adb.selectInput(tv, TUNER);
        assertEquals(TvError.INVALID, code(() -> adb.selectInput(tv, HDMI + "8")));
        assertEquals(TvError.INVALID, code(() -> adb.selectInput(tv, "'; reboot '")));
        assertEquals(
            List.of("dumpsys tv_input", open, "dumpsys tv_input", "input keyevent KEYCODE_TV", "dumpsys tv_input", "dumpsys tv_input"),
            adbd.ran()
        );
        assertEquals(TvError.FAILED, code(() -> adb.selectInput(tv, HDMI + "5")));
    }

    // --- volume -----------------------------------------------------------------------------------

    @Test
    public void readsTheVolumeByTheFirstCommandThatTellsIt() throws Exception {
        ask();
        adbd.answers.put(VOLUME, "[V] volume is 7 in range [0..15]\n");
        assertEquals(Integer.valueOf(47), adb.volume(tv));
        adbd.answers.put(VOLUME, "Error: unknown command\n");
        adbd.answers.put(
            "dumpsys audio",
            """
            - STREAM_VOICE_CALL:
               Min: 1
               Max: 5
               Current: 2 (speaker): 1
            - STREAM_MUSIC:
               Muted: false
               Min: 0
               Max: 100
               Current: 2 (speaker): 8, 400 (hdmi_arc): 31, 40000000 (default): 11
               Devices: hdmi_arc
            - STREAM_ALARM:
               Max: 7
            """
        );
        assertEquals(Integer.valueOf(31), adb.volume(tv));
        adbd.answers.put("dumpsys audio", "nothing here");
        assertNull(adb.volume(tv));
    }

    /** The largest output the app reads, made of what makes a pattern try again from every character. */
    @Test(timeout = 5_000)
    public void aLongVolumeOutputIsReadInTime() {
        String fields = "- STREAM_MUSIC:\nMin: 0\nMax: 10\n";
        int size = limits.adbOutputMax;
        assertNull(AdbText.musicVolume(fields + "Current: " + "0".repeat(size)));
        assertNull(AdbText.musicVolume(fields + "Current: " + "0((".repeat(size / 3)));
        assertEquals(
            Integer.valueOf(30),
            AdbText.musicVolume(fields + "Current: 2 (speaker): 3\nDevices: a" + " ".repeat(size) + "b")
        );
        assertEquals(Integer.valueOf(30), AdbText.musicVolume(fields + "Current: 2 (speaker): 3" + "\n".repeat(size)));
    }

    // --- a TV that does not behave ------------------------------------------------------------------

    @Test
    public void anOutputTooLongIsGivenUp() throws Exception {
        ask();
        limits.adbOutputMax = 1_000;
        adbd.answers.put(LEANBACK, "com.example.app/.Main\n".repeat(100));
        assertEquals(TvError.ADB_UNREACHABLE, code(() -> adb.apps(tv)));
    }

    @Test
    public void anOutputThatNeverEndsIsGivenUp() throws Exception {
        ask();
        limits.adbCommandMs = 300;
        limits.adbOutputMax = Integer.MAX_VALUE;
        adbd.answers.put(LEANBACK, "x");
        adbd.endless = LEANBACK;
        assertEquals(TvError.ADB_UNREACHABLE, code(() -> adb.apps(tv)));
    }

    @Test
    public void aCommandThatSaysNothingIsGivenUpAndIsUncertainWhenItActs() throws Exception {
        ask();
        limits.adbCommandMs = 300;
        adbd.mute = LEANBACK;
        assertEquals(TvError.ADB_UNREACHABLE, code(() -> adb.apps(tv)));
        adbd.mute = "am start -a android.settings.SETTINGS";
        assertEquals(TvError.UNCERTAIN, code(() -> adb.openSettings(tv, "SETTINGS")));
    }

    @Test
    public void aConnectionLostInTheMiddleIsAFailureAndTheNextOneWorks() throws Exception {
        ask();
        adbd.piece = 10;
        adbd.answers.put(LEANBACK, "com.example.app/.Main\n");
        adbd.cut = LEANBACK;
        assertEquals(TvError.ADB_UNREACHABLE, code(() -> adb.apps(tv)));
        assertTrue(allowed());
        adbd.cut = null;
        assertEquals(1, adb.apps(tv).size());
    }

    @Test
    public void aTvWithoutTheDebuggingPortIsUnreachable() throws Exception {
        adbd.close();
        assertEquals(TvError.ADB_UNREACHABLE, code(this::ask));
    }

    /** Without the wait, a TV that left could still take the next connection. */
    @Test
    public void aClosedFakeNoLongerWaitsForConnections() throws Exception {
        AtomicBoolean left = new AtomicBoolean();
        ServerSocket slow = new ServerSocket(0, 50, InetAddress.getLoopbackAddress()) {
            @Override
            public Socket accept() throws IOException {
                try {
                    return super.accept();
                } finally {
                    LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(200));
                    left.set(true);
                }
            }
        };
        new FakeAdbd(slow).close();
        assertTrue(left.get());
    }

    @Test
    public void anAddressOutsideTheRuleIsNeverCalled() {
        PairedTv outside = new PairedTv("tv", "android", "Sala", "192.168.40.50", null, Map.of());
        assertEquals(TvError.ADB_UNREACHABLE, code(() -> adb.ask(outside, question(), () -> true)));
    }

    // --- the remote service -------------------------------------------------------------------------

    private static final List<String> RESTART = List.of(
        "dumpsys deviceidle whitelist +com.google.android.tv.remote.service",
        "cmd appops set com.google.android.tv.remote.service RUN_ANY_IN_BACKGROUND allow",
        "am set-standby-bucket com.google.android.tv.remote.service active",
        "am start-foreground-service -a com.android.athome.START_SERVICE " +
        "-n com.google.android.tv.remote.service/.RemoteService"
    );

    @Test
    public void restartsTheServiceOnlyWithThePermission() throws Exception {
        assertFalse(adb.restartRemote(tv, TimeLeft.NO_LIMIT));
        assertEquals(0, adbd.connections.get());
        ask();
        adbd.commands.clear();
        assertTrue(adb.restartRemote(tv, TimeLeft.NO_LIMIT));
        assertEquals(RESTART, adbd.ran());
    }

    @Test
    public void restsLongerAfterEachRestartThatDidNotHelp() throws Exception {
        ask();
        for (long rest : new long[] { 60_000, 120_000, 300_000, 600_000, 600_000 }) {
            assertTrue(adb.restartRemote(tv, TimeLeft.NO_LIMIT));
            now.addAndGet(rest - 1);
            assertFalse("still resting", adb.restartRemote(tv, TimeLeft.NO_LIMIT));
            now.incrementAndGet();
        }
    }

    @Test
    public void aRestartThatWorkedRestsTheShortestTime() throws Exception {
        ask();
        assertTrue(adb.restartRemote(tv, TimeLeft.NO_LIMIT));
        now.addAndGet(60_000);
        assertTrue(adb.restartRemote(tv, TimeLeft.NO_LIMIT));
        adb.remoteOpened(tv);
        assertFalse(adb.restartRemote(tv, TimeLeft.NO_LIMIT));
        now.addAndGet(60_000);
        assertTrue(adb.restartRemote(tv, TimeLeft.NO_LIMIT));
        now.addAndGet(60_000);
        assertTrue(adb.restartRemote(tv, TimeLeft.NO_LIMIT));
    }

    private static TimeLeft real(long ms) {
        LongSupplier clock = () -> TimeUnit.NANOSECONDS.toMillis(System.nanoTime());
        return new TimeLeft(clock, clock.getAsLong() + ms);
    }

    /** Another command keeps the turn past the end: the restart gives up in time and never reaches the TV. */
    @Test(timeout = 20_000)
    public void aRestartBehindAnotherCommandEndsWithTheTime() throws Exception {
        ask();
        limits.restartMs = 100;
        adbd.commands.clear();
        CountDownLatch running = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        adbd.effects.put(VOLUME, () -> {
            running.countDown();
            try {
                release.await(4, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
        CompletableFuture<Integer> volume = CompletableFuture.supplyAsync(() -> {
            try {
                return adb.volume(tv);
            } catch (TvError e) {
                return null;
            }
        });
        assertTrue(running.await(5, TimeUnit.SECONDS));
        int connections = adbd.connections.get();
        CompletableFuture<Boolean> restart = CompletableFuture.supplyAsync(() -> {
            try {
                return adb.restartRemote(tv, real(400));
            } catch (TvError e) {
                return true;
            }
        });
        try {
            assertFalse(restart.get(2, TimeUnit.SECONDS));
        } finally {
            release.countDown();
            volume.get(10, TimeUnit.SECONDS);
        }
        assertEquals("no late connection", connections, adbd.connections.get());
        assertFalse(adbd.commands.contains(RESTART.get(0)));
    }

    @Test(timeout = 20_000)
    public void aRestartCommandWithoutAnswerEndsWithTheTime() throws Exception {
        ask();
        limits.restartMs = 100;
        adbd.commands.clear();
        adbd.mute = RESTART.get(1);
        long started = System.nanoTime();
        assertEquals(TvError.ADB_UNREACHABLE, code(() -> adb.restartRemote(tv, real(600))));
        long took = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started);
        assertTrue(took + " ms", took < 3_000);
        assertEquals(RESTART.subList(0, 2), adbd.ran());
    }

    /** The setting that keeps the permission waits for the next command when the time of this one is over. */
    @Test
    public void nothingRunsAtTheCloseOfARestartThatUsedItsTime() throws Exception {
        adbd.answers.put(FakeAdbd.KEPT_COMMAND, "null");
        ask();
        adbd.commands.clear();
        TimeLeft left = new TimeLeft(now::get, now.get() + limits.restartMs);
        adbd.effects.put(RESTART.get(3), () -> now.addAndGet(limits.restartMs));
        assertTrue(adb.restartRemote(tv, left));
        assertEquals(RESTART, adbd.ran());
        assertFalse(adbd.commands.contains(FakeAdbd.KEEP_COMMAND));
    }

    /** {@code false} when nothing was started, or the code of the error. */
    private CompletableFuture<String> restart(TimeLeft left) {
        return CompletableFuture.supplyAsync(() -> {
            try {
                return String.valueOf(adb.restartRemote(tv, left));
            } catch (TvError e) {
                return e.code;
            }
        });
    }

    /** Another command keeps the turn, and there is plenty of time: only the cancellation ends the wait. */
    @Test(timeout = 20_000)
    public void aCancelledRestartBehindAnotherCommandEndsAtOnce() throws Exception {
        ask();
        limits.restartMs = 100;
        adbd.commands.clear();
        int connections = adbd.connections.get();
        TimeLeft left = real(15_000);
        CompletableFuture<String> restart;
        adb.turn.lock();
        try {
            restart = restart(left);
            while (!adb.turn.hasQueuedThreads()) {
                Thread.sleep(1);
            }
            CancelledWake.cancel(left);
            assertEquals("false", restart.get(2, TimeUnit.SECONDS));
        } finally {
            adb.turn.unlock();
        }
        assertEquals("no late connection", connections, adbd.connections.get());
        assertEquals(List.of(), adbd.ran());
    }

    @Test(timeout = 20_000)
    public void aCancelledRestartClosesTheDebuggingConnection() throws Exception {
        ask();
        limits.adbCommandMs = 10_000;
        limits.restartMs = 100;
        adbd.commands.clear();
        adbd.mute = RESTART.get(1);
        TimeLeft left = real(15_000);
        CompletableFuture<String> restart = restart(left);
        while (!adbd.commands.contains(RESTART.get(1))) {
            Thread.sleep(1);
        }
        CancelledWake.cancel(left);
        assertEquals(TvError.ADB_UNREACHABLE, restart.get(2, TimeUnit.SECONDS));
        assertEquals("nothing more is started", RESTART.subList(0, 2), adbd.ran());
        assertFalse("the turn is free", adb.turn.isLocked());
    }
}
