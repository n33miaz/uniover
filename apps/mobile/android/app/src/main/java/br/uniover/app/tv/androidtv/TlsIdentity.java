package br.uniover.app.tv.androidtv;

import java.net.Socket;
import java.security.GeneralSecurityException;
import java.security.Principal;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import javax.net.ssl.KeyManager;
import javax.net.ssl.SSLEngine;
import javax.net.ssl.X509ExtendedKeyManager;

/** Who this phone is for the TV: a key and its certificate. */
record TlsIdentity(PrivateKey key, X509Certificate certificate) {

    /** Where the identity is kept. The same one comes back in every run, until the app is removed. */
    interface Source {
        TlsIdentity get() throws GeneralSecurityException;

        /** A handshake failed: whatever is kept in memory is read again by the next {@link #get}. */
        default void reread() {}
    }

    /** Always presents this identity. */
    KeyManager keyManager() {
        return new X509ExtendedKeyManager() {
            private static final String ALIAS = "uniover";

            @Override
            public String[] getClientAliases(String type, Principal[] issuers) {
                return new String[] { ALIAS };
            }

            @Override
            public String chooseClientAlias(String[] types, Principal[] issuers, Socket socket) {
                return ALIAS;
            }

            @Override
            public String chooseEngineClientAlias(String[] types, Principal[] issuers, SSLEngine engine) {
                return ALIAS;
            }

            @Override
            public String[] getServerAliases(String type, Principal[] issuers) {
                return new String[] { ALIAS };
            }

            @Override
            public String chooseServerAlias(String type, Principal[] issuers, Socket socket) {
                return "RSA".equals(type) ? ALIAS : null;
            }

            @Override
            public X509Certificate[] getCertificateChain(String alias) {
                return new X509Certificate[] { certificate };
            }

            @Override
            public PrivateKey getPrivateKey(String alias) {
                return key;
            }
        };
    }

    @Override
    public String toString() {
        return "TlsIdentity";
    }
}
