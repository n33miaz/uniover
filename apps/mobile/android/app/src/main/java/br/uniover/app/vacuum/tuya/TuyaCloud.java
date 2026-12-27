package br.uniover.app.vacuum.tuya;

import br.uniover.app.tv.core.TvError;
import br.uniover.app.vacuum.VacuumCodes;
import br.uniover.app.vacuum.VacuumLimits;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.math.BigInteger;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.UnaryOperator;
import java.util.regex.Pattern;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONObject;

/**
 * The cloud of the maker, asked only for the key of one device with the access of the project of the person. The access lives in
 * the call: nothing here keeps it. The calls and the signature were adapted from tinytuya: see {@link TuyaFrame}.
 */
public final class TuyaCloud {

    /** The data centers. The page only chooses one of these words. */
    private static final Map<String, String> REGIONS = Map.of(
        "us", "https://openapi.tuyaus.com",
        "us-e", "https://openapi-ueaz.tuyaus.com",
        "eu", "https://openapi.tuyaeu.com",
        "eu-w", "https://openapi-weaz.tuyaeu.com",
        "in", "https://openapi.tuyain.com",
        "sg", "https://openapi-sg.iotbing.com",
        "cn", "https://openapi.tuyacn.com"
    );
    /** What may go in a header. */
    private static final Pattern PLAIN = Pattern.compile("[\\x21-\\x7e]{1,128}");
    /** What may be one step of the path: the device says its own id. */
    private static final Pattern DEVICE = Pattern.compile("[A-Za-z0-9_-]{1,64}");
    /** The SHA-256 of a request without a body, as every one here is. */
    private static final String NO_BODY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    private static final String HMAC = "HmacSHA256";

    private final VacuumLimits limits;
    private final UnaryOperator<String> route;
    private final AtomicBoolean asking = new AtomicBoolean();

    public TuyaCloud(VacuumLimits limits) {
        this(limits, UnaryOperator.identity());
    }

    /** {@code route}: where the tests answer in the place of an origin of the list. */
    TuyaCloud(VacuumLimits limits, UnaryOperator<String> route) {
        this.limits = limits;
        this.route = route;
    }

    /** One at a time, and each request goes once. The answer is what the maker says, which may not be a key. */
    String key(String device, String region, String accessId, String accessSecret) throws TvError {
        String origin = region == null ? null : REGIONS.get(region);
        if (origin == null || !fits(PLAIN, accessId) || !fits(PLAIN, accessSecret)) {
            throw new TvError(TvError.INVALID);
        }
        if (!fits(DEVICE, device)) {
            throw new TvError(TvError.FAILED);
        }
        if (!asking.compareAndSet(false, true)) {
            throw new TvError(TvError.BUSY);
        }
        try {
            String token = ask(origin, "/v1.0/token?grant_type=1", accessId, accessSecret, "").optString("access_token");
            if (!fits(PLAIN, token)) {
                throw new TvError(TvError.FAILED);
            }
            return ask(origin, "/v1.0/devices/" + device, accessId, accessSecret, token).optString("local_key");
        } finally {
            asking.set(false);
        }
    }

    private static boolean fits(Pattern shape, String text) {
        return text != null && shape.matcher(text).matches();
    }

    /** {@code token}: empty in the request for one. */
    static String sign(String accessId, String accessSecret, String token, String time, String path) throws TvError {
        String text = accessId + token + time + "GET\n" + NO_BODY + "\n\n" + path;
        try {
            Mac mac = Mac.getInstance(HMAC);
            mac.init(new SecretKeySpec(accessSecret.getBytes(StandardCharsets.UTF_8), HMAC));
            return String.format(Locale.ROOT, "%064X", new BigInteger(1, mac.doFinal(text.getBytes(StandardCharsets.UTF_8))));
        } catch (GeneralSecurityException e) {
            throw new TvError(TvError.FAILED);
        }
    }

    private JSONObject ask(String origin, String path, String accessId, String accessSecret, String token) throws TvError {
        String time = String.valueOf(System.currentTimeMillis());
        String sign = sign(accessId, accessSecret, token, time, path);
        HttpURLConnection connection;
        try {
            connection = (HttpURLConnection) new URL(route.apply(origin) + path).openConnection();
        } catch (IOException e) {
            throw new TvError(VacuumCodes.OFFLINE);
        }
        connection.setInstanceFollowRedirects(false);
        connection.setUseCaches(false);
        connection.setConnectTimeout(limits.cloudMs);
        connection.setReadTimeout(limits.cloudMs);
        // A connection that was used before may be dead, and then the request would go again by itself.
        connection.setRequestProperty("Connection", "close");
        connection.setRequestProperty("client_id", accessId);
        connection.setRequestProperty("sign", sign);
        connection.setRequestProperty("sign_method", "HMAC-SHA256");
        connection.setRequestProperty("t", time);
        if (!token.isEmpty()) {
            connection.setRequestProperty("access_token", token);
        }
        String text = inTime(connection);
        JSONObject answer = text == null ? null : TuyaCipher.json(text);
        if (answer == null) {
            throw new TvError(TvError.FAILED);
        }
        if (!answer.optBoolean("success")) {
            throw new TvError(refusal(answer.optInt("code")));
        }
        JSONObject result = answer.optJSONObject("result");
        if (result == null) {
            throw new TvError(TvError.FAILED);
        }
        return result;
    }

    /** The timeouts of a connection start again at every byte, and do not count the search for the address of the host. */
    private String inTime(HttpURLConnection connection) throws TvError {
        FutureTask<String> reading = new FutureTask<>(() -> read(connection));
        Thread thread = new Thread(reading, "tuya-cloud");
        thread.setDaemon(true);
        thread.start();
        try {
            return reading.get(limits.cloudMs, TimeUnit.MILLISECONDS);
        } catch (ExecutionException e) {
            throw new TvError(e.getCause() instanceof IOException ? VacuumCodes.OFFLINE : TvError.FAILED);
        } catch (TimeoutException | InterruptedException e) {
            throw new TvError(VacuumCodes.OFFLINE);
        } finally {
            connection.disconnect();
        }
    }

    /** {@code null}: another status, a redirect included, or more than any answer about one device has. */
    private String read(HttpURLConnection connection) throws IOException {
        if (connection.getResponseCode() != HttpURLConnection.HTTP_OK) {
            return null;
        }
        try (InputStream in = connection.getInputStream()) {
            ByteArrayOutputStream text = new ByteArrayOutputStream();
            byte[] part = new byte[4096];
            for (int count = in.read(part); count >= 0; count = in.read(part)) {
                text.write(part, 0, count);
                if (text.size() > limits.cloudBytes) {
                    return null;
                }
            }
            // Not every version of the connection tells an answer that was cut from a whole one.
            if (text.size() < connection.getContentLengthLong()) {
                throw new IOException("a cut answer");
            }
            return new String(text.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    /** By the number alone: the text of the maker changes, and may repeat what was sent. */
    private static String refusal(int code) {
        return switch (code) {
            // The secret, the signature made with it, and the id.
            case 1001, 1004, 1005 -> VacuumCodes.PROJECT_REFUSED;
            // Another region than the one of the project, and a data center that the project did not turn on.
            case 2007, 28841107 -> VacuumCodes.WRONG_REGION;
            case 1106 -> VacuumCodes.NOT_LINKED;
            // The plan ended; the project may not call it; the project did not ask for it.
            case 28841002, 28841105, 28841106 -> VacuumCodes.PROJECT_ENDED;
            default -> TvError.FAILED;
        };
    }
}
