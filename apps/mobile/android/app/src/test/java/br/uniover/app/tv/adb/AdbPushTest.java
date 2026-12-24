package br.uniover.app.tv.adb;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.TvError;
import java.util.Random;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class AdbPushTest {

    private static final String PATH = "/data/local/tmp/test";

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private ToolBench bench;

    @Before
    public void setUp() throws Exception {
        bench = new ToolBench(folder.getRoot());
    }

    @After
    public void tearDown() throws Exception {
        bench.close();
    }

    private static byte[] bytes(int size) {
        byte[] bytes = new byte[size];
        new Random(7).nextBytes(bytes);
        return bytes;
    }

    @Test
    public void aFileArrivesWholeAndTheConnectionStillServes() throws Exception {
        for (int size : new int[] { 0, 1, 4_096, 65_536, 65_537, 300_000 }) {
            byte[] content = bytes(size);
            bench.adbd.answers.put("ls", "after");
            try (AdbShell shell = bench.adb.shell(bench.tv())) {
                assertTrue(shell.push(content, PATH));
                assertEquals("after", shell.run("ls").text());
            }
            assertArrayEquals("size " + size, content, bench.adbd.files.get(PATH));
        }
    }

    @Test
    public void aRefusedFileIsAnAnswerAndNotALostConnection() throws Exception {
        bench.adbd.refusesPush = true;
        int before = bench.adbd.connections.get();
        try (AdbShell shell = bench.adb.shell(bench.tv())) {
            assertFalse(shell.push(bytes(300_000), PATH));
            assertTrue(shell.run("ls").ok());
        }
        assertEquals(before + 1, bench.adbd.connections.get());
        assertTrue(bench.adbd.files.isEmpty());
    }

    @Test
    public void aFileCutInTheMiddleFailsAndTheNextCommandConnectsAgain() throws Exception {
        bench.adbd.cutPushAt = 100_000;
        try (AdbShell shell = bench.adb.shell(bench.tv())) {
            TvError error = assertThrows(TvError.class, () -> shell.push(bytes(300_000), PATH));
            assertEquals(TvError.ADB_UNREACHABLE, error.code);
            assertTrue(shell.run("ls").ok());
        }
        assertTrue(bench.adbd.files.isEmpty());
    }

    @Test
    public void aCommandTellsHowItEnded() throws Exception {
        bench.adbd.answers.put("good", "no line end");
        bench.adbd.answers.put("bad", "why\n");
        bench.adbd.failing.add("bad");
        try (AdbShell shell = bench.adb.shell(bench.tv())) {
            assertEquals(new AdbShell.Output(true, "no line end"), shell.run("good"));
            assertEquals(new AdbShell.Output(false, "why\n"), shell.run("bad"));
        }
    }
}
