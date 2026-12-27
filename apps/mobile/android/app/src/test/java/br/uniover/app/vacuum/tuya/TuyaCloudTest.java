package br.uniover.app.vacuum.tuya;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.TvError;
import br.uniover.app.vacuum.VacuumCodes;
import br.uniover.app.vacuum.VacuumLimits;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

/** The cloud is a fake one on the loopback interface, which only these tests can put in the place of the real one. */
@RunWith(RobolectricTestRunner.class)
public class TuyaCloudTest {

    private static final Map<String, String> HOSTS = Map.of(
        "us", "https://openapi.tuyaus.com",
        "us-e", "https://openapi-ueaz.tuyaus.com",
        "eu", "https://openapi.tuyaeu.com",
        "eu-w", "https://openapi-weaz.tuyaeu.com",
        "in", "https://openapi.tuyain.com",
        "sg", "https://openapi-sg.iotbing.com",
        "cn", "https://openapi.tuyacn.com"
    );

    private final VacuumLimits limits = new VacuumLimits();
    private FakeTuyaCloud server;
    private TuyaCloud cloud;

    @Before
    public void setUp() throws Exception {
        limits.cloudMs = 5_000;
        server = new FakeTuyaCloud();
        cloud = server.cloud(limits);
    }

    @After
    public void tearDown() throws Exception {
        server.close();
    }

    private String key() throws TvError {
        return cloud.key(FakeTuya.DEVICE, "us", FakeTuyaCloud.ID, FakeTuyaCloud.SECRET);
    }

    private String refusal(String device, String region, String accessId, String accessSecret) {
        TvError error = assertThrows(TvError.class, () -> cloud.key(device, region, accessId, accessSecret));
        assertEquals("only the code", error.code, error.getMessage());
        assertNull("nor what caused it", error.getCause());
        return error.code;
    }

    private String refusal() {
        return refusal(FakeTuya.DEVICE, "us", FakeTuyaCloud.ID, FakeTuyaCloud.SECRET);
    }

    /** The values came from {@code openssl dgst -sha256 -hmac}, over the text that the published rule describes. */
    @Test
    public void signsByThePublishedRule() throws Exception {
        String id = "syntheticaccessid01";
        String secret = "syntheticaccesssecret01";
        assertEquals(
            "169074DA6443317F9DA2F7FDC11A66A1A96B0DE585AE745FF2F953D65EBFFA70",
            TuyaCloud.sign(id, secret, "", "1700000000000", "/v1.0/token?grant_type=1")
        );
        assertEquals(
            "101F65430D2AA169230B1E5F4DFA67698D19E0EC74588A26C536817F69B5F59D",
            TuyaCloud.sign(id, secret, "synthetictoken01", "1700000000000", "/v1.0/devices/synthetic0device0a1b2")
        );
    }

    @Test
    public void theRightAccessGivesTheKeyInTwoRequests() throws Exception {
        assertEquals(FakeTuya.KEY, key());
        assertEquals(List.of(FakeTuyaCloud.TOKEN_PATH, FakeTuyaCloud.DEVICE_PATH), server.paths);
        assertFalse("the secret only signs", server.requests.toString().contains(FakeTuyaCloud.SECRET));
    }

    @Test
    public void eachRegionIsOneFixedHost() throws Exception {
        for (Map.Entry<String, String> host : HOSTS.entrySet()) {
            server.origins.clear();
            cloud.key(FakeTuya.DEVICE, host.getKey(), FakeTuyaCloud.ID, FakeTuyaCloud.SECRET);
            assertEquals(host.getKey(), List.of(host.getValue(), host.getValue()), server.origins);
        }
    }

    @Test
    public void whatIsNotAnAccessOrARegionOfTheListIsNotSent() {
        for (String region : new String[] { null, "", "US", "br", "openapi.tuyaus.com", "https://openapi.tuyaus.com" }) {
            assertEquals(TvError.INVALID, refusal(FakeTuya.DEVICE, region, FakeTuyaCloud.ID, FakeTuyaCloud.SECRET));
        }
        for (String text : new String[] { null, "", "two words", "line\r\nX-Other: 1", "acentuação", "a".repeat(129) }) {
            assertEquals(TvError.INVALID, refusal(FakeTuya.DEVICE, "us", text, FakeTuyaCloud.SECRET));
            assertEquals(TvError.INVALID, refusal(FakeTuya.DEVICE, "us", FakeTuyaCloud.ID, text));
        }
        for (String device : new String[] { null, "", "..", "a/b", "a?b" }) {
            String code = refusal(device, "us", FakeTuyaCloud.ID, FakeTuyaCloud.SECRET);
            assertEquals("an id is one step of the path", TvError.FAILED, code);
        }
        assertTrue(server.paths.isEmpty());
    }

    @Test
    public void aWrongAccessOrAnotherDeviceIsRefusedByTheMaker() {
        assertEquals(VacuumCodes.PROJECT_REFUSED, refusal(FakeTuya.DEVICE, "us", "anotherid", FakeTuyaCloud.SECRET));
        assertEquals(VacuumCodes.PROJECT_REFUSED, refusal(FakeTuya.DEVICE, "us", FakeTuyaCloud.ID, "anothersecret"));
        assertEquals("nothing is asked twice", 2, server.paths.size());
        assertEquals(VacuumCodes.NOT_LINKED, refusal("another0device", "us", FakeTuyaCloud.ID, FakeTuyaCloud.SECRET));
    }

    /** The text of every refusal is the same one: only the number decides. */
    @Test
    public void eachNumberOfTheMakerIsACode() {
        Map<Integer, String> codes = Map.ofEntries(
            Map.entry(1001, VacuumCodes.PROJECT_REFUSED),
            Map.entry(1004, VacuumCodes.PROJECT_REFUSED),
            Map.entry(1005, VacuumCodes.PROJECT_REFUSED),
            Map.entry(2007, VacuumCodes.WRONG_REGION),
            Map.entry(28841107, VacuumCodes.WRONG_REGION),
            Map.entry(1106, VacuumCodes.NOT_LINKED),
            Map.entry(28841002, VacuumCodes.PROJECT_ENDED),
            Map.entry(28841105, VacuumCodes.PROJECT_ENDED),
            Map.entry(28841106, VacuumCodes.PROJECT_ENDED),
            Map.entry(500, TvError.FAILED),
            Map.entry(0, TvError.FAILED)
        );
        for (String path : new String[] { FakeTuyaCloud.TOKEN_PATH, FakeTuyaCloud.DEVICE_PATH }) {
            for (Map.Entry<Integer, String> code : codes.entrySet()) {
                server.answers.clear();
                server.answers.put(path, FakeTuyaCloud.refusal(code.getKey()));
                assertEquals(path + " " + code.getKey(), code.getValue(), refusal());
            }
        }
    }

    @Test
    public void anAnswerThatCannotBeUsedIsRefused() {
        String much = "a".repeat(limits.cloudBytes);
        String large = "{\"success\":true,\"result\":{\"access_token\":\"a\",\"local_key\":\"" + much + "\"}}";
        String[] answers = {
            FakeTuyaCloud.http("200 OK", large),
            FakeTuyaCloud.http("200 OK", "<html>"),
            FakeTuyaCloud.http("200 OK", ""),
            FakeTuyaCloud.http("200 OK", "[".repeat(12_000)),
            FakeTuyaCloud.http("200 OK", "{\"success\":true}"),
            FakeTuyaCloud.http("500 Internal Server Error", "{\"success\":true,\"result\":{}}"),
        };
        for (String path : new String[] { FakeTuyaCloud.TOKEN_PATH, FakeTuyaCloud.DEVICE_PATH }) {
            for (int i = 0; i < answers.length; i++) {
                server.answers.clear();
                server.answers.put(path, answers[i]);
                assertEquals(path + " " + i, TvError.FAILED, refusal());
            }
        }
    }

    @Test
    public void aTokenThatIsNotOneIsNotSentBack() {
        server.answers.put(
            FakeTuyaCloud.TOKEN_PATH,
            FakeTuyaCloud.http("200 OK", "{\"success\":true,\"result\":{\"access_token\":\"a\\r\\nX-Other: 1\"}}")
        );
        assertEquals(TvError.FAILED, refusal());
        assertEquals(1, server.paths.size());
    }

    @Test
    public void aRedirectIsNotFollowed() {
        for (String status : new String[] { "301 Moved Permanently", "302 Found", "307 Temporary Redirect" }) {
            server.paths.clear();
            server.answers.put(
                FakeTuyaCloud.TOKEN_PATH,
                "HTTP/1.1 " + status + "\r\nLocation: /elsewhere\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            );
            assertEquals(status, TvError.FAILED, refusal());
            assertEquals(status, List.of(FakeTuyaCloud.TOKEN_PATH), server.paths);
        }
    }

    @Test
    public void anAnswerThatIsCutIsOfflineAndNotAskedAgain() {
        String whole = FakeTuyaCloud.http("200 OK", "{\"success\":true,\"result\":{\"access_token\":\"a\"}}");
        server.answers.put(FakeTuyaCloud.TOKEN_PATH, whole.substring(0, whole.length() - 5));
        assertEquals(VacuumCodes.OFFLINE, refusal());
        assertEquals(1, server.paths.size());
    }

    @Test
    public void aSlowAnswerEndsAtTheLimitEvenIfBytesKeepArriving() {
        limits.cloudMs = 300;
        server.endless = FakeTuyaCloud.TOKEN_PATH;
        long start = System.nanoTime();
        assertEquals(VacuumCodes.OFFLINE, refusal());
        long waited = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);
        assertTrue("waited " + waited, waited >= 300 && waited < 5_000);
    }

    @Test
    public void withoutTheCloudItIsOfflineAndTheNextOneMayTry() throws Exception {
        server.close();
        assertEquals(VacuumCodes.OFFLINE, refusal());
        server = new FakeTuyaCloud();
        cloud = server.cloud(limits);
        server.answers.put(FakeTuyaCloud.TOKEN_PATH, FakeTuyaCloud.refusal(1004));
        assertEquals(VacuumCodes.PROJECT_REFUSED, refusal());
        server.answers.clear();
        assertEquals("a refusal leaves nothing behind", FakeTuya.KEY, key());
    }
}
