package br.uniover.app.climate;

import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.TvError;
import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;

/**
 * One question over UDP, sent once, and what comes back within a time. Each one has its own socket, so the late answer of a
 * question is never the answer of the next one.
 */
public final class UdpQuestion {

    public interface Answers {
        /** {@code true}: this is what was waited for. */
        boolean take(InetAddress from, String text);
    }

    private static final int ANSWER_MAX = 8192;

    private UdpQuestion() {}

    /** {@code false} when the time ended first. {@link TvError#UNREACHABLE}: the question did not leave. */
    public static boolean ask(NetworkAccess network, InetAddress to, int port, String question, int waitMs, Answers answers)
        throws TvError {
        try (DatagramSocket socket = new DatagramSocket()) {
            byte[] bytes = question.getBytes(StandardCharsets.UTF_8);
            try {
                network.bind(socket);
                socket.setBroadcast(true);
                socket.send(new DatagramPacket(bytes, bytes.length, to, port));
            } catch (IOException | RuntimeException e) {
                throw new TvError(TvError.UNREACHABLE);
            }
            return listen(socket, waitMs, answers);
        } catch (IOException e) {
            throw new TvError(TvError.UNREACHABLE);
        }
    }

    private static boolean listen(DatagramSocket socket, int waitMs, Answers answers) {
        long until = System.nanoTime() + waitMs * 1_000_000L;
        for (long left = waitMs; left > 0; left = (until - System.nanoTime()) / 1_000_000) {
            DatagramPacket answer = new DatagramPacket(new byte[ANSWER_MAX], ANSWER_MAX);
            try {
                socket.setSoTimeout((int) left);
                socket.receive(answer);
            } catch (IOException e) {
                // The time ended, or the network did: either way nothing else comes.
                return false;
            }
            String text = new String(answer.getData(), 0, answer.getLength(), StandardCharsets.UTF_8);
            if (answers.take(answer.getAddress(), text)) {
                return true;
            }
        }
        return false;
    }
}
