package br.uniover.app.vacuum.tuya;

import br.uniover.app.tv.core.Deadline;
import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.TvError;
import java.io.IOException;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import java.util.Map;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * One connection with a robot of version 3.3, for one reading or one command. The late answer of a connection is never the
 * answer of the next one. Adapted from tinytuya: see {@link TuyaFrame}.
 */
final class TuyaSession implements AutoCloseable {

    private static final int COMMAND = 7;
    private static final int READ = 10;
    /** Goes before the content of a command, and not of a question. */
    private static final byte[] VERSION_HEADER = Arrays.copyOf(TuyaFamily.SPOKEN.getBytes(StandardCharsets.US_ASCII), 15);

    private final Socket socket;
    private final String device;
    private final byte[] key;
    private final int answerMs;
    private int sequence;

    TuyaSession(Socket socket, String device, String key, int answerMs) {
        this.socket = socket;
        this.device = device;
        this.key = key.getBytes(StandardCharsets.US_ASCII);
        this.answerMs = answerMs;
    }

    /** The data points, by number. {@link TvError#NOT_PAIRED}: the robot answered, and with another key. */
    JSONObject read() throws TvError {
        TuyaFrame answer;
        try {
            answer = ask(READ, TuyaCipher.seal(key, message().put("gwId", device).toString()));
        } catch (IOException e) {
            throw new TvError(TvError.UNREACHABLE);
        } catch (GeneralSecurityException | JSONException e) {
            throw new TvError(TvError.FAILED);
        }
        String text = TuyaCipher.open(key, answer.body());
        if (text == null) {
            throw new TvError(TvError.NOT_PAIRED);
        }
        JSONObject state = TuyaCipher.json(text);
        JSONObject points = state == null ? null : state.optJSONObject("dps");
        if (points == null) {
            throw new TvError(TvError.FAILED);
        }
        return points;
    }

    /** Sends it once. Without an answer that can be read nobody knows whether the robot did it. */
    void send(Map<String, Object> points) throws TvError {
        byte[] content;
        try {
            content = TuyaCipher.seal(key, message().put("dps", new JSONObject(points)).toString());
        } catch (GeneralSecurityException | JSONException e) {
            throw new TvError(TvError.FAILED);
        }
        byte[] body = ByteBuffer.allocate(VERSION_HEADER.length + content.length).put(VERSION_HEADER).put(content).array();
        TuyaFrame answer;
        try {
            answer = ask(COMMAND, body);
        } catch (IOException e) {
            throw new TvError(TvError.UNCERTAIN);
        }
        if (answer.code() != 0) {
            throw new TvError(TvError.FAILED);
        }
    }

    private JSONObject message() throws JSONException {
        String now = String.valueOf(System.currentTimeMillis() / 1000);
        return new JSONObject().put("devId", device).put("uid", device).put("t", now);
    }

    /** The robot also says by itself what changed: that is not the answer. */
    private TuyaFrame ask(int command, byte[] body) throws IOException {
        try (Deadline end = new Deadline(socket, answerMs)) {
            socket.getOutputStream().write(TuyaFrame.of(++sequence, command, body));
            TuyaFrame answer;
            do {
                answer = TuyaFrame.read(socket.getInputStream());
            } while (answer.command() != command);
            return answer;
        }
    }

    @Override
    public void close() {
        Dialer.closeQuietly(socket);
    }
}
