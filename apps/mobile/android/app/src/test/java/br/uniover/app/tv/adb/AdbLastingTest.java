package br.uniover.app.tv.adb;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvQuestion;
import java.util.List;
import java.util.Map;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** The setting that keeps the permission of a TV that is not used for some days. */
public class AdbLastingTest {

    private static final String KEEP = FakeAdbd.KEEP_COMMAND;
    private static final String KEPT = FakeAdbd.KEPT_COMMAND;
    private static final String VOLUME = "cmd media_session volume --stream 3 --get";
    private static final Integer HALF = 50;

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private ToolBench bench;
    private FakeAdbd adbd;

    @Before
    public void setUp() throws Exception {
        bench = new ToolBench(folder.getRoot());
        adbd = bench.adbd;
        adbd.answers.put(VOLUME, "volume is 5 in range [0..10]\n");
    }

    @After
    public void tearDown() throws Exception {
        bench.close();
    }

    private void ask() throws TvError {
        bench.adb.ask(bench.tv(), new TvQuestion(() -> {}), () -> true);
    }

    /** The TV as a version without this setting left it: only the serial. */
    private void acceptedBefore() throws TvError {
        String serial = bench.tv().data().get(AdbTvs.SERIAL);
        bench.tvs.put(new PairedTv("tv", "android", "Sala", "127.0.0.1", null, Map.of(AdbTvs.SERIAL, serial)));
        adbd.commands.clear();
    }

    private boolean lasting() throws TvError {
        return bench.tv().data().containsKey(AdbTvs.LASTING);
    }

    private long writes() {
        return adbd.commands.stream().filter(KEEP::equals).count();
    }

    private void readsVolume() throws TvError {
        assertEquals(HALF, bench.adb.volume(bench.tv()));
    }

    @Test
    public void theRequestWritesTheSettingAndRecordsIt() throws Exception {
        acceptedBefore();
        ask();
        List<String> commands = adbd.commands;
        assertEquals(List.of(KEEP, KEPT), commands.subList(commands.size() - 2, commands.size()));
        assertTrue(lasting());
    }

    @Test
    public void aTvAcceptedBeforeGetsItOnceAfterItsNextCommand() throws Exception {
        acceptedBefore();
        readsVolume();
        assertEquals(List.of(FakeAdbd.SERIAL_COMMAND, VOLUME, KEEP, KEPT), adbd.commands);
        assertTrue(lasting());
        readsVolume();
        assertEquals(1, writes());
    }

    @Test
    public void aTaskOfSeveralCommandsAlsoWritesIt() throws Exception {
        acceptedBefore();
        try (AdbShell shell = bench.adb.shell(bench.tv())) {
            shell.run(VOLUME);
            shell.run(VOLUME);
        }
        assertEquals(List.of(FakeAdbd.SERIAL_COMMAND, VOLUME, VOLUME, KEEP, KEPT), adbd.commands);
        assertTrue(lasting());
    }

    @Test
    public void linesOfTheTvBeforeTheValueAreSkipped() throws Exception {
        acceptedBefore();
        adbd.answers.put(KEPT, "Init wrapper sys mutex successful...\r\nopen mma dev failed\r\n0\r\n");
        readsVolume();
        assertTrue(lasting());
    }

    @Test
    public void aTvThatKeepsAnotherValueIsAskedWithinTheLimits() throws Exception {
        for (String other : new String[] { "604800000\n", "null\n", "", "10\n" }) {
            acceptedBefore();
            adbd.answers.put(KEPT, other);
            for (int command = 0; command < AdbTvs.LASTING_TRIES + 3; command++) {
                readsVolume();
            }
            assertEquals(other, AdbTvs.LASTING_TRIES, writes());
            for (int day = 1; day <= 2; day++) {
                bench.now.addAndGet(AdbTvs.LASTING_RETRY_MS - 1);
                readsVolume();
                assertEquals("still resting", AdbTvs.LASTING_TRIES + day - 1, writes());
                bench.now.incrementAndGet();
                readsVolume();
                readsVolume();
                assertEquals("once a day", AdbTvs.LASTING_TRIES + day, writes());
            }
            assertFalse(lasting());
        }
        adbd.answers.put(KEPT, "0\n");
        bench.now.addAndGet(AdbTvs.LASTING_RETRY_MS);
        readsVolume();
        assertTrue(lasting());
    }

    /** The clock of the app starts again with the phone. */
    @Test
    public void aClockThatWentBackDoesNotStopTheTries() throws Exception {
        acceptedBefore();
        adbd.answers.put(KEPT, "null\n");
        for (int command = 0; command < AdbTvs.LASTING_TRIES; command++) {
            readsVolume();
        }
        bench.now.set(0);
        readsVolume();
        readsVolume();
        assertEquals(AdbTvs.LASTING_TRIES + 1, writes());
    }

    @Test
    public void aDroppedConnectionDoesNotCount() throws Exception {
        acceptedBefore();
        adbd.answers.put(KEPT, "null\n");
        adbd.cut = KEPT;
        for (int command = 0; command < AdbTvs.LASTING_TRIES + 2; command++) {
            readsVolume();
        }
        assertEquals("every command tried", AdbTvs.LASTING_TRIES + 2, writes());
        adbd.cut = null;
        adbd.answers.put(KEPT, "0\n");
        readsVolume();
        assertTrue(lasting());
    }

    @Test
    public void aTvThatSaysNothingDoesNotCountAndTheAnswerIsKept() throws Exception {
        bench.limits.adbCommandMs = 300;
        for (String silent : new String[] { KEEP, KEPT }) {
            acceptedBefore();
            adbd.mute = silent;
            for (int command = 0; command < AdbTvs.LASTING_TRIES + 1; command++) {
                readsVolume();
            }
            assertEquals(AdbTvs.LASTING_TRIES + 1, writes());
            assertFalse(lasting());
        }
    }

    @Test
    public void aFailureOfTheSettingDoesNotUndoTheRequest() throws Exception {
        adbd.answers.put(KEPT, "null\n");
        adbd.cut = KEPT;
        acceptedBefore();
        ask();
        assertEquals(1, writes());
        assertTrue(AdbTvs.allowed(bench.tv()));
        assertFalse(lasting());
    }

    @Test
    public void aCommandThatLostTheConnectionKeepsItsFailure() throws Exception {
        acceptedBefore();
        adbd.cut = VOLUME;
        assertEquals(TvError.ADB_UNREACHABLE, assertThrows(TvError.class, this::readsVolume).code);
        assertEquals(0, writes());
        adbd.cut = null;
        readsVolume();
        assertEquals(1, writes());
    }

    @Test
    public void aRefusedKeyRemovesTheRecord() throws Exception {
        assertTrue(lasting());
        adbd.keys.clear();
        assertEquals(TvError.ADB_UNAUTHORIZED, assertThrows(TvError.class, this::readsVolume).code);
        assertEquals(Map.of(), bench.tv().data());
        adbd.commands.clear();
        ask();
        assertEquals("a new permission needs the setting again", 1, writes());
        assertTrue(lasting());
    }

    @Test
    public void aRefusedKeyRemovesTheTriesToo() throws Exception {
        acceptedBefore();
        adbd.answers.put(KEPT, "null\n");
        readsVolume();
        assertTrue(bench.tv().data().size() > 1);
        adbd.keys.clear();
        assertThrows(TvError.class, this::readsVolume);
        assertEquals(Map.of(), bench.tv().data());
    }

    @Test
    public void anotherSerialDoesNotInheritTheRecord() throws Exception {
        assertTrue(lasting());
        adbd.answers.put(FakeAdbd.SERIAL_COMMAND, "OTHER00001\n");
        adbd.answers.put(KEPT, "null\n");
        adbd.commands.clear();
        ask();
        assertEquals(1, writes());
        assertEquals("OTHER00001", bench.tv().data().get(AdbTvs.SERIAL));
        assertFalse(lasting());
    }

    @Test
    public void aTvForgottenMeanwhileDoesNotComeBack() throws Exception {
        acceptedBefore();
        adbd.effects.put(KEPT, () -> {
            try {
                bench.tvs.remove("tv");
            } catch (TvError e) {
                throw new IllegalStateException(e);
            }
        });
        readsVolume();
        assertEquals(1, writes());
        assertEquals(List.of(), bench.tvs.all());
    }
}
