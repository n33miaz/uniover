package br.uniover.app.climate.gree;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;

import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

/** The expected bytes were made with other tools (OpenSSL and the cryptography package of Python). */
@RunWith(RobolectricTestRunner.class)
public class GreeCipherTest {

    private static final String ECB_PACK = "VT6PQOWv+8FeevjTXFZdyQ==";
    private static final String GCM_PACK = "JtoKliwtupOy6N7K";
    private static final String GCM_TAG = "4MYECKkr8e1oNZU2kblzAw==";

    private static JSONObject scan() throws Exception {
        return new JSONObject().put("t", "scan");
    }

    @Test
    public void theFirstEncryptionIsEcbWithTheSharedKey() throws Exception {
        JSONObject sealed = GreeCipher.ECB.seal(scan(), GreeCipher.ECB.shared);
        assertEquals(ECB_PACK, sealed.getString("pack"));
        assertFalse(sealed.has("tag"));
        assertEquals("scan", GreeCipher.open(sealed, GreeCipher.ECB.shared).getString("t"));
    }

    @Test
    public void theSecondOneIsGcmWithItsOwnSharedKeyAndATag() throws Exception {
        JSONObject sealed = GreeCipher.GCM.seal(scan(), GreeCipher.GCM.shared);
        assertEquals(GCM_PACK, sealed.getString("pack"));
        assertEquals(GCM_TAG, sealed.getString("tag"));
        assertEquals("scan", GreeCipher.open(sealed, GreeCipher.GCM.shared).getString("t"));
    }

    @Test
    public void whatDoesNotOpenIsNothing() throws Exception {
        for (GreeCipher cipher : GreeCipher.values()) {
            assertNull(GreeCipher.open(cipher.seal(scan(), cipher.shared), FakeGree.KEY));
        }
        assertNull(GreeCipher.open(new JSONObject(), FakeGree.KEY));
        assertNull(GreeCipher.open(new JSONObject().put("pack", "*"), FakeGree.KEY));
        assertNull(GreeCipher.open(new JSONObject().put("pack", "AAAA"), FakeGree.KEY));
        assertNull(GreeCipher.open(new JSONObject().put("pack", GCM_PACK).put("tag", "AAAA"), GreeCipher.GCM.shared));
    }
}
