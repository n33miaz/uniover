package br.uniover.app.tv.androidtv;

import br.uniover.app.tv.core.SealedFile;
import br.uniover.app.tv.core.Vault;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.cert.X509Certificate;
import java.security.spec.PKCS8EncodedKeySpec;

/** A software key, encrypted on disk by the vault. For phones whose keystore key the TV does not accept. */
final class WrappedIdentity implements TlsIdentity.Source {

    private final SealedFile file;
    private TlsIdentity identity;

    WrappedIdentity(File file, Vault vault) {
        this.file = new SealedFile(file, vault);
    }

    @Override
    public synchronized TlsIdentity get() throws GeneralSecurityException {
        if (identity == null) {
            byte[] stored;
            try {
                stored = file.read();
            } catch (IOException e) {
                throw new GeneralSecurityException("not read");
            }
            identity = stored == null ? create() : decode(stored);
        }
        return identity;
    }

    private TlsIdentity create() throws GeneralSecurityException {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
        generator.initialize(AndroidTvFamily.KEY_BITS);
        KeyPair pair = generator.generateKeyPair();
        X509Certificate certificate = SelfSigned.create(pair, AndroidTvFamily.CLIENT_NAME, System.currentTimeMillis());
        try {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            DataOutputStream out = new DataOutputStream(bytes);
            for (byte[] part : new byte[][] { pair.getPrivate().getEncoded(), certificate.getEncoded() }) {
                out.writeInt(part.length);
                out.write(part);
            }
            file.write(bytes.toByteArray());
        } catch (IOException e) {
            throw new GeneralSecurityException("not stored");
        }
        return new TlsIdentity(pair.getPrivate(), certificate);
    }

    private static TlsIdentity decode(byte[] stored) throws GeneralSecurityException {
        try {
            DataInputStream in = new DataInputStream(new ByteArrayInputStream(stored));
            byte[] key = new byte[in.readInt()];
            in.readFully(key);
            byte[] certificate = new byte[in.readInt()];
            in.readFully(certificate);
            return new TlsIdentity(
                KeyFactory.getInstance("RSA").generatePrivate(new PKCS8EncodedKeySpec(key)),
                SelfSigned.parse(certificate)
            );
        } catch (IOException e) {
            throw new GeneralSecurityException("not readable");
        }
    }
}
