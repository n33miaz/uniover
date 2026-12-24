package br.uniover.app.tv.adb;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.LivreRequest;
import br.uniover.app.tv.core.LivreState;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.TvError;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** The order of the steps is what keeps a TV with a home screen: each failure ends with the previous one in place. */
public class LivreTest {

    private static final String TEMP = "/data/local/tmp/uniover-tools.apk";
    private static final String FILES = "/sdcard/Android/data/br.uniover.launcher/files/";
    private static final String SET_FACTORY = "cmd package set-home-activity " + FakeAndroid.FACTORY;
    private static final String SET_OURS = "cmd package set-home-activity " + FakeAndroid.OURS;
    private static final String INSTALL = "pm install -r " + TEMP;
    private static final String DISABLE = "pm disable-user --user 0 " + FakeAndroid.FACTORY_PACKAGE;
    private static final String ENABLE = "pm enable --user 0 " + FakeAndroid.FACTORY_PACKAGE;

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final MemoryVault vault = new MemoryVault();
    private final ReleaseApkTest.FakeRelease release = new ReleaseApkTest.FakeRelease(ReleaseApkTest.APK);
    private ReleaseApk.Details details = ReleaseApkTest.GOOD;
    private ToolBench bench;
    private FakeAndroid tv;
    private AdbTools tools;

    @Before
    public void setUp() throws Exception {
        bench = new ToolBench(folder.getRoot());
        tv = new FakeAndroid(bench.adbd);
        tools = tools();
    }

    /** As after the app starts again: only what is on disk is known. */
    private AdbTools tools() {
        return new AdbTools(
            bench.adb,
            new LivreRecords(new File(folder.getRoot(), "livre"), vault),
            new ReleaseApk(ReleaseApkTest.BASE, release, content -> details, bench.limits),
            photo -> photo.length > 2,
            bench.limits,
            bench.now::get
        );
    }

    @After
    public void tearDown() throws Exception {
        bench.close();
        assertFalse("the TV had no home screen", tv.blackScreen);
        assertNull("the temporary file stayed", bench.adbd.files.get(TEMP));
    }

    private LivreState run(LivreRequest request) throws TvError {
        return tools.livre(bench.tv(), request);
    }

    private String code(LivreRequest request) {
        return assertThrows(TvError.class, () -> run(request)).code;
    }

    private static LivreRequest of(LivreRequest.Action action) {
        return LivreRequest.of(action);
    }

    private static LivreRequest setHome(boolean disableFactory) {
        return new LivreRequest(LivreRequest.Action.SET_HOME, null, 0, null, disableFactory, true, false, null);
    }

    private static LivreRequest apply(int revision, byte[] photo) {
        return new LivreRequest(LivreRequest.Action.APPLY, now -> "{\"revision\":" + now + "}", revision, photo, false, true, false, null);
    }

    private static LivreRequest sleep(boolean install, Integer minutes) {
        return new LivreRequest(LivreRequest.Action.SLEEP, null, 0, null, false, true, install, minutes);
    }

    // --- install --------------------------------------------------------------------------------

    @Test
    public void installingKeepsTheHomeScreenAndSaysWhatTheTvHas() throws Exception {
        release.location = "https://example.org/releases/download/v0.90.1/uniover-launcher.apk";
        LivreState state = run(of(LivreRequest.Action.INSTALL));
        assertEquals(List.of(TEMP), bench.adbd.pushes);
        assertEquals(List.of(INSTALL), tv.changes());
        assertTrue(state.supported() && state.installed());
        assertFalse(state.isHome());
        assertEquals("0.80.0", state.version());
        assertEquals("0.90.1", state.publishedVersion());
        assertEquals(FakeAndroid.FACTORY, state.factoryLauncher());
        assertEquals(Integer.valueOf(2), state.launcherLevel());
        assertEquals(
            List.of(new LivreState.App("com.netflix.ninja", false, false), new LivreState.App("com.example.bloat", true, false)),
            state.apps()
        );
    }

    @Test
    public void aFailedInstallationRestoresTheHomeScreen() {
        tv.installText = "Failure [INSTALL_FAILED_INSUFFICIENT_STORAGE]\n";
        assertEquals("install_failed", code(of(LivreRequest.Action.INSTALL)));
        assertEquals(List.of(INSTALL, SET_FACTORY), tv.changes());
        assertTrue(bench.adbd.commands.contains("am start -n " + FakeAndroid.FACTORY));
        assertEquals(FakeAndroid.FACTORY, tv.current());
    }

    @Test
    public void anInstalledAppThatDoesNotOpenRestoresTheHomeScreen() {
        tv.dead.add("br.uniover.launcher");
        assertEquals("launcher_not_running", code(of(LivreRequest.Action.INSTALL)));
        assertEquals(List.of(INSTALL, SET_FACTORY), tv.changes());
    }

    @Test
    public void anotherSignatureOnTheTvHasItsOwnReason() {
        tv.installText = "Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: x]\n";
        assertEquals("signature_mismatch", code(of(LivreRequest.Action.INSTALL)));
    }

    @Test
    public void anApkThatFailsItsCheckNeverLeavesThePhone() {
        details = new ReleaseApk.Details("br.uniover.launcher", 8_000, java.util.Set.of("0".repeat(64)));
        assertEquals("apk_signer_mismatch", code(of(LivreRequest.Action.INSTALL)));
        details = new ReleaseApk.Details("com.example.app", 8_000, java.util.Set.of(ReleaseApk.SIGNER));
        assertEquals("apk_invalid", code(of(LivreRequest.Action.INSTALL)));
        details = ReleaseApkTest.GOOD;
        tv.installed = true;
        tv.versionCode = 8_001;
        assertEquals("apk_older", code(of(LivreRequest.Action.INSTALL)));
        assertEquals(List.of(), bench.adbd.pushes);
        assertEquals(List.of(), tv.changes());
    }

    @Test
    public void aPushRefusedOrCutInstallsNothing() {
        bench.adbd.refusesPush = true;
        assertEquals("push_failed", code(of(LivreRequest.Action.INSTALL)));
        bench.adbd.refusesPush = false;
        bench.adbd.cutPushAt = 1;
        assertEquals(TvError.ADB_UNREACHABLE, code(of(LivreRequest.Action.INSTALL)));
        assertEquals(List.of(), tv.changes());
        assertEquals("rm -f " + TEMP, bench.adbd.ran().get(bench.adbd.ran().size() - 1));
    }

    @Test
    public void withoutAHomeScreenToGoBackToNothingIsInstalled() {
        tv.fail.add("query-activities");
        assertEquals("no_factory_launcher", code(of(LivreRequest.Action.INSTALL)));
        assertEquals(List.of(), bench.adbd.pushes);
    }

    @Test
    public void updatingKeepsOursAsTheHomeScreen() throws Exception {
        run(of(LivreRequest.Action.INSTALL));
        run(setHome(false));
        assertTrue(run(of(LivreRequest.Action.INSTALL)).isHome());
    }

    @Test
    public void aTclTvGetsItsLiveTvAppBack() throws Exception {
        tv.maker = "TCL";
        tv.tclInstalled = false;
        assertEquals("tcl_restored", run(of(LivreRequest.Action.INSTALL)).notice());
        assertTrue(tv.tclInstalled);
        assertNull(run(of(LivreRequest.Action.INSTALL)).notice());
        tv.tclInstalled = false;
        tv.fail.add("install-existing");
        assertEquals("tcl_missing", run(of(LivreRequest.Action.INSTALL)).notice());
    }

    // --- home screen ----------------------------------------------------------------------------

    @Test
    public void theHomeScreenChangesOnlyWithTheAppInstalled() {
        assertEquals("not_installed", code(setHome(true)));
        assertEquals(List.of(), tv.changes());
    }

    @Test
    public void theFactoryScreenIsDisabledOnlyAfterOursIsConfirmed() throws Exception {
        run(of(LivreRequest.Action.INSTALL));
        tv.needsUser = true;
        LivreState state = run(setHome(true));
        assertTrue(state.isHome());
        assertEquals(List.of(FakeAndroid.FACTORY_PACKAGE), state.disabledPackages());
        assertEquals(
            List.of(INSTALL, SET_OURS, "cmd package set-home-activity --user 0 " + FakeAndroid.OURS, DISABLE),
            tv.changes()
        );
    }

    @Test
    public void aHomeScreenThatFallsAfterTheChangeGivesTheFactoryOneBack() throws Exception {
        run(of(LivreRequest.Action.INSTALL));
        tv.dieAfterDisable = true;
        assertEquals("verify_failed", code(setHome(true)));
        assertEquals(List.of(INSTALL, SET_OURS, DISABLE, ENABLE, SET_FACTORY), tv.changes());
        assertEquals(FakeAndroid.FACTORY, tv.current());
        assertEquals(List.of(), run(of(LivreRequest.Action.STATUS)).disabledPackages());
    }

    @Test
    public void aFactoryScreenThatStaysFirstIsLeftInPlace() throws Exception {
        run(of(LivreRequest.Action.INSTALL));
        tv.factoryFirst = true;
        assertEquals("factory_priority", code(setHome(false)));
        assertEquals(FakeAndroid.FACTORY, tv.home);
        assertTrue(run(setHome(true)).isHome());
    }

    @Test
    public void aConnectionLostDuringTheChangeStillRestoresTheHomeScreen() throws Exception {
        run(of(LivreRequest.Action.INSTALL));
        bench.limits.toolCommandMs = 400;
        bench.adbd.cut = DISABLE;
        bench.adbd.piece = 8;
        assertEquals(TvError.ADB_UNREACHABLE, code(setHome(true)));
        assertEquals(FakeAndroid.FACTORY, tv.current());
        assertEquals(java.util.Set.of(), tv.disabled);
    }

    @Test
    public void whatAnInterruptedChangeLeftIsRepairedByTheNextReading() throws Exception {
        run(of(LivreRequest.Action.INSTALL));
        tv.dieAfterDisable = true;
        tv.fail.add("pm enable");
        assertEquals("verify_failed", code(setHome(true)));
        assertEquals(java.util.Set.of(FakeAndroid.FACTORY_PACKAGE), tv.disabled);
        // The TV still opens ours; the app of the phone starts again and the person goes back to the original.
        tv.fail.clear();
        tv.dead.clear();
        tools = tools();
        LivreState state = run(of(LivreRequest.Action.RESTORE));
        assertFalse(state.isHome() || state.installed());
        assertEquals(java.util.Set.of(), tv.disabled);
    }

    // --- back to the original -------------------------------------------------------------------

    @Test
    public void restoringUninstallsOnlyAfterTheOriginalIsConfirmed() throws Exception {
        run(of(LivreRequest.Action.INSTALL));
        run(setHome(true));
        tools = tools();
        LivreState state = run(of(LivreRequest.Action.RESTORE));
        assertFalse(state.installed() || state.isHome());
        assertNull(state.factoryLauncher());
        List<String> changes = tv.changes();
        assertEquals("pm uninstall br.uniover.launcher", changes.get(changes.size() - 1));
    }

    @Test
    public void anOriginalThatDoesNotOpenUninstallsNothing() throws Exception {
        run(of(LivreRequest.Action.INSTALL));
        run(setHome(false));
        tv.dead.add(FakeAndroid.FACTORY_PACKAGE);
        assertEquals("verify_failed", code(of(LivreRequest.Action.RESTORE)));
        assertTrue(tv.installed);
        assertEquals(FakeAndroid.OURS, tv.current());
    }

    // --- settings and photo ---------------------------------------------------------------------

    @Test
    public void settingsAndPhotoArriveWholeAndTheRevisionOnlyGrows() throws Exception {
        run(of(LivreRequest.Action.INSTALL));
        byte[] photo = { 1, 2, 3 };
        assertFalse(run(apply(7, photo)).applyDeferred());
        assertArrayEquals(photo, bench.adbd.files.get(FILES + "wallpaper.jpg"));
        assertEquals("{\"revision\":8}", text(FILES + "config.json"));
        tools = tools();
        run(apply(3, null));
        assertEquals("{\"revision\":9}", text(FILES + "config.json"));
        assertEquals(java.util.Set.of(TEMP), java.util.Set.copyOf(bench.adbd.pushes));
        assertEquals(java.util.Set.of(FILES + "wallpaper.jpg", FILES + "config.json"), bench.adbd.files.keySet());
    }

    private String text(String path) {
        return new String(bench.adbd.files.get(path), StandardCharsets.UTF_8);
    }

    @Test
    public void whoWatchesAnotherAppIsNotInterrupted() throws Exception {
        run(of(LivreRequest.Action.INSTALL));
        tv.foreground = "com.netflix.ninja";
        int before = bench.adbd.commands.size();
        assertTrue(run(apply(1, null)).applyDeferred());
        assertFalse(bench.adbd.commands.subList(before, bench.adbd.commands.size()).stream().anyMatch(c -> c.startsWith("am start")));
        tv.foreground = FakeAndroid.FACTORY_PACKAGE;
        assertFalse(run(apply(1, null)).applyDeferred());
    }

    @Test
    public void aPhotoThatIsNotOneIsRefusedBeforeTheTv() {
        tv.installed = true;
        assertEquals("invalid_photo", code(apply(1, new byte[] { 1 })));
        assertEquals("invalid_photo", code(apply(1, new byte[bench.limits.photoMaxBytes + 1])));
        assertEquals(List.of(), bench.adbd.pushes);
    }

    @Test
    public void withoutTheFolderOfTheAppTheSettingsGoByMessage() throws Exception {
        tv.installed = true;
        tv.fail.add("ls ");
        run(apply(1, null));
        assertTrue(bench.adbd.commands.stream().anyMatch(command -> command.contains("--es config_b64 '")));
        assertEquals("no_files_dir", code(apply(1, new byte[] { 1, 2, 3 })));
    }

    // --- sleep ----------------------------------------------------------------------------------

    @Test
    public void sleepingInstallsOnlyWhenAllowed() throws Exception {
        assertEquals("not_installed", code(sleep(false, 30)));
        assertEquals(List.of(), tv.changes());
        run(sleep(true, 30));
        String command = "am start -n br.uniover.launcher/.SleepActivity --ei br.uniover.launcher.extra.MAX_MINUTES 30";
        assertTrue(bench.adbd.commands.contains(command));
        run(sleep(false, null));
        assertTrue(bench.adbd.commands.contains("am start -n br.uniover.launcher/.SleepActivity"));
    }

    // --- all of them ----------------------------------------------------------------------------

    @Test
    public void aTvThatDoesNotFitIsRefusedAndNotChanged() throws Exception {
        tv.sdk = 27;
        assertFalse(run(of(LivreRequest.Action.STATUS)).supported());
        assertEquals("unsupported", code(of(LivreRequest.Action.INSTALL)));
        tv.sdk = 34;
        tv.leanback = false;
        assertEquals("unsupported", code(setHome(true)));
        tv.fail.add("pm list features");
        assertEquals(TvError.ADB_UNREACHABLE, code(of(LivreRequest.Action.STATUS)));
        assertEquals(List.of(), tv.changes());
    }

    @Test
    public void aTvThatDidNotAcceptThisPhoneIsNotEvenConnected() throws Exception {
        bench.tvs.change("tv", known -> known.without(AdbTvs.SERIAL));
        int before = bench.adbd.connections.get();
        assertEquals(TvError.ADB_UNAUTHORIZED, code(of(LivreRequest.Action.STATUS)));
        assertEquals(TvError.ADB_UNAUTHORIZED, assertThrows(TvError.class, () -> tools.cleanup(bench.tv(), true)).code);
        assertEquals(before, bench.adbd.connections.get());
    }

    @Test
    public void oneTaskAtATimeForEachTv() throws Exception {
        CountDownLatch started = new CountDownLatch(1);
        CountDownLatch go = new CountDownLatch(1);
        bench.adbd.effects.put("pm list features", () -> {
            started.countDown();
            try {
                go.await(5, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
        CompletableFuture<Void> first = CompletableFuture.runAsync(() -> {
            try {
                run(of(LivreRequest.Action.STATUS));
            } catch (TvError e) {
                throw new IllegalStateException(e.code);
            }
        });
        assertTrue(started.await(5, TimeUnit.SECONDS));
        assertEquals(TvError.BUSY, code(of(LivreRequest.Action.INSTALL)));
        go.countDown();
        first.get(5, TimeUnit.SECONDS);
        run(of(LivreRequest.Action.STATUS));
    }
}
