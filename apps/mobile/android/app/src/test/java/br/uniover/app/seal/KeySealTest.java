package br.uniover.app.seal;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.TvError;
import java.io.File;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.spec.ECPrivateKeySpec;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

/** The seals are the ones of {@code contracts/tv} and {@code contracts/vacuum}, which the agent also opens. */
@RunWith(RobolectricTestRunner.class)
public class KeySealTest {

    private static final File CONTRACTS = new File("../../../../contracts");
    private static final KeySeal.Purpose TV = new KeySeal.Purpose("uniover-tv-access-v1", Pattern.compile("[0-9A-Za-z_-]{8,64}"));
    private static final KeySeal.Purpose VACUUM = new KeySeal.Purpose(
        "uniover-vacuum-key-v1",
        Pattern.compile("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")
    );
    private static final String PRIME = "ffffffff00000001000000000000000000000000ffffffffffffffffffffffff";

    public static JSONObject contract(String thing) throws Exception {
        File file = new File(CONTRACTS, thing + "/seal.v1.json");
        return new JSONObject(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
    }

    /** One of the TV. */
    public static JSONObject vector(int index) throws Exception {
        return contract("tv").getJSONArray("vectors").getJSONObject(index);
    }

    private static KeySeal seal(JSONArray values) throws Exception {
        KeySeal.Purpose purpose = TV.format().equals(values.getString(0)) ? TV : VACUUM;
        return new KeySeal(purpose, values.getString(1), values.getString(2), values.getString(3), values.getString(4));
    }

    private static byte[] bytes(JSONObject vector, String field) throws Exception {
        return Base64.getDecoder().decode(vector.getString(field));
    }

    private static PrivateKey privateKey(JSONObject vector, String field) throws Exception {
        BigInteger number = new BigInteger(1, bytes(vector, field));
        return KeyFactory.getInstance("EC").generatePrivate(new ECPrivateKeySpec(number, KeySeal.curve()));
    }

    /** What the PC of the vector does with a sealed text. */
    public static String open(JSONObject vector, String sealed) throws Exception {
        byte[] all = Base64.getDecoder().decode(sealed);
        List<String> values = new ArrayList<>();
        for (int i = 0; i < 5; i++) {
            values.add(vector.getJSONArray("values").getString(i));
        }
        byte[] text = String.join("\n", values).getBytes(StandardCharsets.UTF_8);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(
            Cipher.DECRYPT_MODE,
            KeySeal.secret(privateKey(vector, "agentPrivateKey"), KeySeal.point(Arrays.copyOf(all, 65)), text),
            new GCMParameterSpec(128, all, 65, 12)
        );
        cipher.updateAAD(text);
        return new String(cipher.doFinal(all, 77, all.length - 77), StandardCharsets.UTF_8);
    }

    @Test
    public void repeatsTheVectorsOfTheContract() throws Exception {
        repeats(contract("tv").getJSONArray("vectors"), 3);
        repeats(contract("vacuum").getJSONArray("vectors"), 2);
    }

    private static void repeats(JSONArray vectors, int atLeast) throws Exception {
        assertTrue(vectors.length() >= atLeast);
        for (int i = 0; i < vectors.length(); i++) {
            JSONObject vector = vectors.getJSONObject(i);
            KeySeal seal = seal(vector.getJSONArray("values"));
            KeyPair once = new KeyPair(
                KeySeal.point(bytes(vector, "ephemeralPublicKey")),
                privateKey(vector, "ephemeralPrivateKey")
            );
            assertEquals(vector.getString("sealed"), seal.seal(vector.getString("content"), once, bytes(vector, "nonce")));
            assertTrue(seal.isCode(vector.getString("code")));
        }
    }

    @Test
    public void eachSealHasANewPairAndANewNonceAndOpensOnThePc() throws Exception {
        JSONObject vector = vector(0);
        KeySeal seal = seal(vector.getJSONArray("values"));
        String first = seal.seal("{}");
        String second = seal.seal("{}");
        assertEquals("{}", open(vector, first));
        assertEquals("{}", open(vector, second));
        byte[] one = Base64.getDecoder().decode(first);
        byte[] other = Base64.getDecoder().decode(second);
        assertNotEquals(new BigInteger(Arrays.copyOf(one, 65)), new BigInteger(Arrays.copyOf(other, 65)));
        assertNotEquals(new BigInteger(Arrays.copyOfRange(one, 65, 77)), new BigInteger(Arrays.copyOfRange(other, 65, 77)));
    }

    @Test
    public void takesTheCodeAsAPersonTypesIt() throws Exception {
        JSONObject vector = vector(1);
        KeySeal seal = seal(vector.getJSONArray("values"));
        String code = vector.getString("code");
        assertTrue(seal.isCode(code.toLowerCase(Locale.ROOT)));
        assertTrue(seal.isCode(" " + code.replace("-", " ") + " "));
        assertTrue(seal.isCode(code.replace("-", "")));
        assertTrue(seal.isCode(code.replace('0', 'O').replace('1', 'I')));
        assertTrue(seal.isCode(code.replace('0', 'o').replace('1', 'l')));
        assertFalse(seal.isCode(""));
        assertFalse(seal.isCode(code.substring(1)));
        assertFalse(seal.isCode(code + "0"));
        assertFalse(seal.isCode(vector(0).getString("code")));
    }

    @Test
    public void theCodeIsOfOneKeyOneDeliveryOneTvAndOnePc() throws Exception {
        JSONObject vector = vector(0);
        for (int i = 1; i <= 4; i++) {
            JSONArray values = new JSONArray(vector.getJSONArray("values").toString());
            values.put(i, vector(1).getJSONArray("values").get(i));
            assertFalse("value " + i, seal(values).isCode(vector.getString("code")));
        }
    }

    /** The same PC, delivery and key, and an id that both purposes take: only the first line is another. */
    @Test
    public void aTextSealedForTheRobotDoesNotOpenAsOneOfATv() throws Exception {
        JSONObject tv = vector(0);
        JSONArray values = tv.getJSONArray("values");
        values.put(2, values.getString(3));
        JSONObject robot = new JSONObject(tv.toString());
        robot.getJSONArray("values").put(0, VACUUM.format());
        String sealed = seal(robot.getJSONArray("values")).seal("{}");
        assertEquals("{}", open(robot, sealed));
        assertThrows(AEADBadTagException.class, () -> open(tv, sealed));
        assertEquals("{}", open(tv, seal(values).seal("{}")));
        assertFalse(seal(values).isCode(codeOf(robot.getJSONArray("values"))));
    }

    /** The code that the PC would show. */
    private static String codeOf(JSONArray values) throws Exception {
        byte[] text = values.join("\n").replace("\"", "").replace("\\/", "/").getBytes(StandardCharsets.UTF_8);
        BigInteger bits = new BigInteger(1, Arrays.copyOf(MessageDigest.getInstance("SHA-256").digest(text), 10));
        StringBuilder code = new StringBuilder();
        for (int digit = 15; digit >= 0; digit--) {
            code.append("0123456789ABCDEFGHJKMNPQRSTVWXYZ".charAt(bits.shiftRight(digit * 5).intValue() & 31));
        }
        assertTrue("the one of its own seal", seal(values).isCode(code.toString()));
        return code.toString();
    }

    private static void refused(int index, String value) throws Exception {
        JSONArray values = vector(0).getJSONArray("values");
        values.put(index, value == null ? JSONObject.NULL : value);
        String[] now = new String[5];
        for (int i = 1; i < 5; i++) {
            now[i] = values.isNull(i) ? null : values.getString(i);
        }
        TvError error = assertThrows(value, TvError.class, () -> new KeySeal(TV, now[1], now[2], now[3], now[4]));
        assertEquals(TvError.INVALID, error.code);
    }

    private static String base64(byte[] bytes) {
        return Base64.getEncoder().encodeToString(bytes);
    }

    @Test
    public void refusesAKeyThatIsNotAPointOfTheCurve() throws Exception {
        String key = vector(0).getString("agentPublicKey");
        byte[] point = Base64.getDecoder().decode(key);
        byte[] moved = point.clone();
        moved[64] ^= 1;
        byte[] compressed = Arrays.copyOf(point, 33);
        compressed[0] = 2;
        byte[] hybrid = point.clone();
        hybrid[0] = 6;
        // The point (0, y) with p in the place of 0: only a coordinate below p is one.
        BigInteger prime = new BigInteger(PRIME, 16);
        BigInteger root = KeySeal.curve().getCurve().getB().modPow(prime.add(BigInteger.ONE).shiftRight(2), prime);
        byte[] tooLarge = new byte[65];
        tooLarge[0] = 4;
        System.arraycopy(prime.toByteArray(), 1, tooLarge, 1, 32);
        System.arraycopy(root.add(BigInteger.ONE.shiftLeft(256)).toByteArray(), 1, tooLarge, 33, 32);
        for (byte[] bytes : new byte[][] { moved, compressed, hybrid, tooLarge, new byte[65], new byte[1], new byte[0] }) {
            refused(4, base64(bytes));
        }
        refused(4, base64(Arrays.copyOf(point, 66)));
        refused(4, key.replace("=", ""));
        refused(4, key + "\n");
        refused(4, "not base64");
        refused(4, null);
    }

    /** What the thread allocates is the only sign of a copy. The bean is read by name: Android does not have its class. */
    private static long allocated() throws Exception {
        Object bean = Class.forName("java.lang.management.ManagementFactory").getMethod("getThreadMXBean").invoke(null);
        Class<?> shape = Class.forName("com.sun.management.ThreadMXBean");
        return (long) shape.getMethod("getThreadAllocatedBytes", long.class).invoke(bean, Thread.currentThread().getId());
    }

    @Test
    public void refusesAKeyOfAnotherLengthBeforeCopyingIt() throws Exception {
        JSONArray values = vector(0).getJSONArray("values");
        String[] ids = { values.getString(1), values.getString(2), values.getString(3) };
        String key = "A".repeat(4_000_000);
        long before = allocated();
        TvError error = assertThrows(TvError.class, () -> new KeySeal(TV, ids[0], ids[1], ids[2], key));
        long used = allocated() - before;
        assertEquals(TvError.INVALID, error.code);
        assertTrue(used + " bytes", used < 1_000_000);
    }

    @Test
    public void refusesAnIdInAnotherForm() throws Exception {
        for (String agent : new String[] { null, "", "agent:pc-casa", "PC-casa", "-pc", "pc\ncasa", "pc-casa\n", "a".repeat(41) }) {
            refused(1, agent);
        }
        JSONArray longest = vector(0).getJSONArray("values").put(1, "a".repeat(40));
        assertEquals(longest.getString(3), seal(longest).delivery());
        for (String tv : new String[] { null, "", "short-1", "a".repeat(65), "sala de estar", "sala\ntv-0001", "sala-tv-01\n" }) {
            refused(2, tv);
        }
        String id = vector(0).getJSONArray("values").getString(3);
        for (String other : new String[] { null, "", id.toUpperCase(Locale.ROOT), id.replace("-", ""), "{" + id + "}", id + "\n" }) {
            refused(3, other);
        }
    }
}
