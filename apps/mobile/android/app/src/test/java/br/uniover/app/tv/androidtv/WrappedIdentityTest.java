package br.uniover.app.tv.androidtv;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import br.uniover.app.tv.core.MemoryVault;
import java.io.File;
import java.nio.file.Files;
import java.security.GeneralSecurityException;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class WrappedIdentityTest {

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    @Test
    public void aTemporaryKeystoreFailureNeverReplacesTheKey() throws Exception {
        MemoryVault vault = new MemoryVault();
        File file = new File(folder.getRoot(), "key");
        TlsIdentity first = new WrappedIdentity(file, vault).get();
        byte[] sealed = Files.readAllBytes(file.toPath());
        WrappedIdentity again = new WrappedIdentity(file, vault);
        vault.failNext(1);
        assertThrows(GeneralSecurityException.class, again::get);
        assertArrayEquals(sealed, Files.readAllBytes(file.toPath()));
        assertArrayEquals(new String[] { "key" }, folder.getRoot().list());
        assertEquals(first.certificate(), again.get().certificate());
    }
}
