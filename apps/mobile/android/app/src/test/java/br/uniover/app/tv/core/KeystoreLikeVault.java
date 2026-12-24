package br.uniover.app.tv.core;

import java.security.AlgorithmParameters;
import java.security.GeneralSecurityException;
import java.security.InvalidKeyException;
import java.security.Key;
import java.security.Provider;
import java.security.SecureRandom;
import java.security.Security;
import java.security.spec.AlgorithmParameterSpec;
import java.util.List;
import java.util.Map;
import javax.crypto.BadPaddingException;
import javax.crypto.Cipher;
import javax.crypto.CipherSpi;
import javax.crypto.IllegalBlockSizeException;
import javax.crypto.SecretKey;
import javax.crypto.spec.SecretKeySpec;

/**
 * A vault whose cipher answers as the Android Keystore does. The key does not leave it, so Java gives the work to the
 * provider that knows the key. There, content without room for the tag ends in {@link IllegalBlockSizeException}, and so
 * does a failure that passes.
 */
final class KeystoreLikeVault extends Vault implements AutoCloseable {

    private static final String CIPHER = "AES/GCM/NoPadding";
    private static final int TAG_BYTES = 16;

    private final StoredKey key = new StoredKey();
    private final Provider provider = new KeystoreProvider();

    KeystoreLikeVault() {
        Security.insertProviderAt(provider, 1);
    }

    /** The next use of the cipher fails, as when the Android Keystore is busy; after it the cipher works again. */
    void failNext() {
        key.busy = true;
    }

    @Override
    protected SecretKey key() {
        return key;
    }

    @Override
    public void close() {
        Security.removeProvider(provider.getName());
    }

    private static final class StoredKey implements SecretKey {

        private final transient SecretKey secret;
        private transient boolean busy;

        StoredKey() {
            byte[] bytes = new byte[32];
            new SecureRandom().nextBytes(bytes);
            secret = new SecretKeySpec(bytes, "AES");
        }

        @Override
        public String getAlgorithm() {
            return "AES";
        }

        @Override
        public String getFormat() {
            return null;
        }

        @Override
        public byte[] getEncoded() {
            return null;
        }
    }

    private static final class KeystoreProvider extends Provider {

        KeystoreProvider() {
            super("KeystoreLike", 1.0, "answers as the Android Keystore");
            Map<String, String> keys = Map.of("SupportedKeyClasses", StoredKey.class.getName());
            putService(
                new Service(this, "Cipher", CIPHER, KeystoreCipher.class.getName(), List.of(), keys) {
                    @Override
                    public Object newInstance(Object parameter) {
                        return new KeystoreCipher();
                    }

                    @Override
                    public boolean supportsParameter(Object parameter) {
                        return parameter instanceof StoredKey;
                    }
                }
            );
        }
    }

    private static final class KeystoreCipher extends CipherSpi {

        private StoredKey key;
        private Cipher cipher;
        private boolean decrypting;

        @Override
        protected void engineInit(int mode, Key given, SecureRandom random) throws InvalidKeyException {
            init(mode, given, () -> cipher.init(mode, key.secret, random));
        }

        @Override
        protected void engineInit(int mode, Key given, AlgorithmParameterSpec spec, SecureRandom random) throws InvalidKeyException {
            init(mode, given, () -> cipher.init(mode, key.secret, spec, random));
        }

        @Override
        protected void engineInit(int mode, Key given, AlgorithmParameters params, SecureRandom random) throws InvalidKeyException {
            init(mode, given, () -> cipher.init(mode, key.secret, params, random));
        }

        private void init(int mode, Key given, Start start) throws InvalidKeyException {
            if (!(given instanceof StoredKey stored)) {
                throw new InvalidKeyException("not a key of this store");
            }
            key = stored;
            decrypting = mode == Cipher.DECRYPT_MODE;
            try {
                cipher = Cipher.getInstance(CIPHER);
                start.run();
            } catch (GeneralSecurityException e) {
                throw new InvalidKeyException(e);
            }
        }

        @Override
        protected byte[] engineDoFinal(byte[] input, int offset, int length) throws IllegalBlockSizeException, BadPaddingException {
            if (key.busy) {
                key.busy = false;
                throw blockSize("keystore busy");
            }
            if (decrypting && length < TAG_BYTES) {
                throw blockSize("invalid input length");
            }
            return cipher.doFinal(input, offset, length);
        }

        private static IllegalBlockSizeException blockSize(String cause) {
            IllegalBlockSizeException failure = new IllegalBlockSizeException();
            failure.initCause(new GeneralSecurityException(cause));
            return failure;
        }

        @Override
        protected int engineDoFinal(byte[] input, int offset, int length, byte[] output, int at) {
            throw new UnsupportedOperationException();
        }

        @Override
        protected byte[] engineUpdate(byte[] input, int offset, int length) {
            throw new UnsupportedOperationException();
        }

        @Override
        protected int engineUpdate(byte[] input, int offset, int length, byte[] output, int at) {
            throw new UnsupportedOperationException();
        }

        @Override
        protected byte[] engineGetIV() {
            return cipher.getIV();
        }

        @Override
        protected int engineGetOutputSize(int length) {
            return cipher.getOutputSize(length);
        }

        @Override
        protected int engineGetBlockSize() {
            return cipher.getBlockSize();
        }

        @Override
        protected AlgorithmParameters engineGetParameters() {
            return cipher.getParameters();
        }

        @Override
        protected void engineSetMode(String mode) {}

        @Override
        protected void engineSetPadding(String padding) {}
    }

    private interface Start {
        void run() throws GeneralSecurityException;
    }
}
