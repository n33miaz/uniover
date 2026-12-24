package br.uniover.app.tv.core;

import static org.junit.Assert.assertArrayEquals;

import org.junit.Test;

public class PinnedHandshakeTest {

    /** The platform of these tests already leaves the old versions off, so the rule is checked on its own. */
    @Test
    public void onlyTls12And13AreUsed() {
        String[] supported = { "TLSv1.3", "TLSv1.2", "TLSv1.1", "TLSv1", "SSLv3", "SSLv2Hello" };

        assertArrayEquals(new String[] { "TLSv1.3", "TLSv1.2" }, PinnedHandshake.versions(supported));
    }
}
