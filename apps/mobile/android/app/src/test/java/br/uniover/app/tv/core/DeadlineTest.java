package br.uniover.app.tv.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.IOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.Test;

/** A deadline limits the whole of an exchange, however the other side spreads its bytes. */
public class DeadlineTest {

    private static final long SOON_MS = 50;
    private static final long LATER_MS = 60_000;
    private static final long WAIT_SECONDS = 10;

    /** Records when it is closed and on which thread. */
    private static class WatchedSocket extends Socket {

        private final CountDownLatch closing = new CountDownLatch(1);
        private volatile Thread closer;

        @Override
        public synchronized void close() throws IOException {
            closer = Thread.currentThread();
            super.close();
            closing.countDown();
        }

        void awaitClose() throws InterruptedException {
            assertTrue("the socket was not closed", closing.await(WAIT_SECONDS, TimeUnit.SECONDS));
        }
    }

    @Test
    public void theSocketStaysOpenWhileThereIsTime() {
        Socket socket = new Socket();
        try (Deadline whole = new Deadline(socket, LATER_MS)) {
            assertFalse(whole.passed());
            assertFalse(socket.isClosed());
        }
        assertFalse(socket.isClosed());
    }

    @Test
    public void theEndOfTheTimeClosesTheSocket() throws Exception {
        WatchedSocket socket = new WatchedSocket();
        try (Deadline whole = new Deadline(socket, SOON_MS)) {
            socket.awaitClose();
            assertTrue(whole.passed());
            assertTrue(socket.isClosed());
        }
    }

    @Test
    public void noTimeAtAllClosesAtOnce() throws Exception {
        for (long ms : new long[] { 0, -1, Long.MIN_VALUE }) {
            WatchedSocket socket = new WatchedSocket();
            try (Deadline whole = new Deadline(socket, ms)) {
                socket.awaitClose();
                assertTrue(whole.passed());
            }
        }
    }

    @Test
    public void workThatEndsInTimeKeepsItsSocket() throws Exception {
        WatchedSocket kept = new WatchedSocket();
        Deadline ended = new Deadline(kept, 500);
        ended.close();
        ended.close();

        // Due after the first one, on the same timer: once it fires, the first would have fired too.
        WatchedSocket other = new WatchedSocket();
        try (Deadline next = new Deadline(other, 600)) {
            other.awaitClose();
        }

        assertFalse(ended.passed());
        assertFalse(kept.isClosed());
        kept.close();
    }

    @Test
    public void closingAfterTheEndStillTellsTheTimeEnded() throws Exception {
        WatchedSocket socket = new WatchedSocket();
        Deadline whole = new Deadline(socket, SOON_MS);
        socket.awaitClose();

        whole.close();
        whole.close();

        assertTrue(whole.passed());
    }

    @Test
    public void aSocketThatFailsToCloseDoesNotStopTheTimer() throws Exception {
        AtomicBoolean fail = new AtomicBoolean(true);
        WatchedSocket broken = new WatchedSocket() {
            @Override
            public synchronized void close() throws IOException {
                super.close();
                if (fail.get()) {
                    throw new IOException("cannot close");
                }
            }
        };
        try (Deadline whole = new Deadline(broken, SOON_MS)) {
            broken.awaitClose();
            assertTrue(whole.passed());
        }
        fail.set(false);

        WatchedSocket next = new WatchedSocket();
        try (Deadline whole = new Deadline(next, SOON_MS)) {
            next.awaitClose();
        }
    }

    @Test
    public void noSocketIsNotAnError() throws Exception {
        try (Deadline none = new Deadline(null, 0)) {
            WatchedSocket next = new WatchedSocket();
            try (Deadline whole = new Deadline(next, SOON_MS)) {
                next.awaitClose();
            }
            assertTrue(none.passed());
        }
    }

    @Test
    public void theTimerDoesNotKeepTheProcessAlive() throws Exception {
        WatchedSocket socket = new WatchedSocket();
        try (Deadline whole = new Deadline(socket, SOON_MS)) {
            socket.awaitClose();
        }

        assertEquals("tv-deadline", socket.closer.getName());
        assertTrue(socket.closer.isDaemon());
    }

    @Test
    public void bytesThatKeepArrivingDoNotExtendTheTime() throws Exception {
        try (
            ServerSocket server = new ServerSocket(0, 1, InetAddress.getLoopbackAddress());
            Socket client = new Socket(server.getInetAddress(), server.getLocalPort());
            Socket peer = server.accept()
        ) {
            client.setSoTimeout((int) TimeUnit.SECONDS.toMillis(WAIT_SECONDS));
            Thread trickle = new Thread(() -> {
                try {
                    while (true) {
                        peer.getOutputStream().write(1);
                        Thread.sleep(20);
                    }
                } catch (IOException | InterruptedException e) {
                    // The connection is gone: the test is over.
                }
            });
            trickle.setDaemon(true);
            trickle.start();

            try (Deadline whole = new Deadline(client, 300)) {
                long limit = System.nanoTime() + TimeUnit.SECONDS.toNanos(WAIT_SECONDS);
                assertThrows(IOException.class, () -> {
                    while (System.nanoTime() < limit) {
                        client.getInputStream().read();
                    }
                });
                assertTrue(whole.passed());
            } finally {
                trickle.interrupt();
            }
        }
    }
}
