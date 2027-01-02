package br.uniover.app.tv.androidtv;

import br.uniover.app.tv.core.PairedTv;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.security.interfaces.RSAPublicKey;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.atomic.AtomicInteger;
import javax.net.ssl.KeyManager;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/** An Android TV on loopback: the pairing port and the remote port, with a certificate made for the test. */
final class FakeAndroidTv implements AutoCloseable {

    private static final long REFUSAL_MS = 150;

    final TlsIdentity identity;
    final Set<String> paired = Collections.synchronizedSet(new HashSet<>());
    final BlockingQueue<String> received = new LinkedBlockingQueue<>();
    final BlockingQueue<String> codes = new LinkedBlockingQueue<>();
    final List<SSLSocket> sessions = new CopyOnWriteArrayList<>();
    volatile boolean on = true;
    volatile boolean silent;
    /** How many times the remote port still refuses a paired phone, as a TV that is starting does. */
    final AtomicInteger refusals = new AtomicInteger();
    /** The button closes the session and nothing tells that the TV went off. */
    volatile boolean cutsOnPower;
    /** How long the pairing port waits before its side of the handshake. */
    volatile long handshakeDelayMs;
    /** The pause after each byte of a pairing answer; 0 sends it whole. */
    volatile long byteGapMs;
    private final SSLServerSocket pairing;
    private SSLServerSocket remote;
    private Socket reserved = new Socket();

    FakeAndroidTv() throws Exception {
        this("atvremote/test/test/TV de Teste/02:00:5E:10:20:30");
    }

    FakeAndroidTv(String commonName) throws Exception {
        this(newIdentity(commonName));
    }

    /** A TV that was there before: the phone knows its certificate. */
    FakeAndroidTv(TlsIdentity identity) throws Exception {
        this.identity = identity;
        pairing = listen(false, 0);
        remote = listen(true, 0);
        serve(pairing, this::pair);
        serve(remote, this::remote);
    }

    static TlsIdentity newIdentity(String commonName) throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
        generator.initialize(2048);
        KeyPair pair = generator.generateKeyPair();
        return new TlsIdentity(pair.getPrivate(), SelfSigned.create(pair, commonName, System.currentTimeMillis()));
    }

    Ports ports() {
        return new Ports(remote.getLocalPort(), pairing.getLocalPort());
    }

    private SSLServerSocket listen(boolean onlyPaired, int port) throws Exception {
        SSLContext context = SSLContext.getInstance("TLS");
        context.init(
            new KeyManager[] { identity.keyManager() },
            new TrustManager[] {
                new X509TrustManager() {
                    @Override
                    public void checkClientTrusted(X509Certificate[] chain, String type) throws CertificateException {
                        if (onlyPaired && (!paired.contains(PinnedTls.fingerprint(chain[0])) || refusals.getAndUpdate(left -> Math.max(0, left - 1)) > 0)) {
                            // Java writes its last handshake messages one by one: let them all arrive before refusing.
                            pause(REFUSAL_MS);
                            throw new CertificateException("not paired");
                        }
                    }

                    @Override
                    public void checkServerTrusted(X509Certificate[] chain, String type) {}

                    @Override
                    public X509Certificate[] getAcceptedIssuers() {
                        return new X509Certificate[0];
                    }
                },
            },
            null
        );
        SSLServerSocket server = (SSLServerSocket) context
            .getServerSocketFactory()
            .createServerSocket(port, 10, InetAddress.getLoopbackAddress());
        server.setNeedClientAuth(true);
        return server;
    }

    private static void pause(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private interface Handler {
        void handle(SSLSocket socket) throws Exception;
    }

    private static void serve(SSLServerSocket server, Handler handler) {
        thread(() -> {
            while (!server.isClosed()) {
                SSLSocket socket = (SSLSocket) server.accept();
                thread(() -> {
                    try (Socket closing = socket) {
                        handler.handle(socket);
                    }
                });
            }
        });
    }

    private interface Risky {
        void run() throws Exception;
    }

    private static void thread(Risky work) {
        Thread thread = new Thread(() -> {
            try {
                work.run();
            } catch (Exception e) {
                // The other side left or the test ended.
            }
        });
        thread.setDaemon(true);
        thread.start();
    }

    private void answer(OutputStream out, String hex) throws IOException {
        byte[] bytes = ProtoTest.bytes(hex);
        if (byteGapMs == 0) {
            out.write(bytes);
            return;
        }
        for (byte part : bytes) {
            out.write(part);
            pause(byteGapMs);
        }
    }

    private void pair(SSLSocket socket) throws Exception {
        pause(handshakeDelayMs);
        socket.startHandshake();
        InputStream in = socket.getInputStream();
        OutputStream out = socket.getOutputStream();
        X509Certificate client = (X509Certificate) socket.getSession().getPeerCertificates()[0];
        received.add("pair:" + Proto.read(in).message(10).text(2));
        answer(out, "07080210c8015a00");
        Proto.read(in);
        answer(out, "08080210c801a20100");
        Proto.read(in);
        byte[] nonce = new byte[2];
        new SecureRandom().nextBytes(nonce);
        byte[] expected = secret(client, identity.certificate(), nonce);
        answer(out, "08080210c801fa0100");
        codes.add(ProtoTest.hex(new byte[] { expected[0], nonce[0], nonce[1] }).toUpperCase());
        byte[] answer = Proto.read(in).message(40).bytes(1);
        if (MessageDigest.isEqual(expected, answer)) {
            paired.add(PinnedTls.fingerprint(client));
            answer(out, "0b080210c801ca02030a0101");
        } else {
            out.write(ProtoTest.bytes("050802109203"));
        }
    }

    static byte[] secret(X509Certificate client, X509Certificate server, byte[] nonce) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        for (X509Certificate certificate : new X509Certificate[] { client, server }) {
            RSAPublicKey key = (RSAPublicKey) certificate.getPublicKey();
            String modulus = key.getModulus().toString(16);
            digest.update(ProtoTest.bytes(modulus));
            digest.update(ProtoTest.bytes("0" + key.getPublicExponent().toString(16)));
        }
        digest.update(nonce);
        return digest.digest();
    }

    private void remote(SSLSocket socket) throws Exception {
        socket.startHandshake();
        if (silent) {
            Thread.sleep(60_000);
        }
        InputStream in = socket.getInputStream();
        OutputStream out = socket.getOutputStream();
        out.write(ProtoTest.bytes("170a1508ff0412100a075456205465737412054d616b6572"));
        received.add("configure:" + Proto.read(in).message(1).number(1, 0));
        out.write(ProtoTest.bytes("05120308ff04"));
        received.add("active:" + Proto.read(in).message(2).number(1, 0));
        out.write(ProtoTest.bytes(on ? "05c202020801" : "05c202020800"));
        sessions.add(socket);
        while (true) {
            Proto.Message message = Proto.read(in);
            if (message.message(9) != null) {
                received.add("pong:" + message.message(9).number(1, 0));
            } else {
                received.add(ProtoTest.hex(message.raw()));
            }
            if (message.message(10) != null && message.message(10).number(1, 0) == RemoteKeys.POWER) {
                if (cutsOnPower) {
                    return;
                }
                on = !on;
                out.write(ProtoTest.bytes(on ? "05c202020801" : "05c202020800"));
            }
        }
    }

    /** The TV goes on and its remote service stops: the remote port refuses connections. */
    void stopService() throws IOException {
        reserved = new Socket();
        remote.close();
        for (SSLSocket session : sessions) {
            session.close();
        }
        sessions.clear();
        // Java closes the port only after the thread that waits for a connection leaves it.
        for (int i = 0; i < 200; i++) {
            try (Socket probe = new Socket(InetAddress.getLoopbackAddress(), remote.getLocalPort())) {
                pause(10);
            } catch (IOException e) {
                // Bound and not listening, the port stays closed and no other program takes it.
                reserved.setReuseAddress(true);
                reserved.bind(new InetSocketAddress(InetAddress.getLoopbackAddress(), remote.getLocalPort()));
                return;
            }
        }
        throw new IOException("the port is still open");
    }

    void startService() {
        try {
            reserved.close();
            remote = listen(true, remote.getLocalPort());
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
        serve(remote, this::remote);
    }

    /** Pushes raw bytes to the newest session. */
    void push(String hex) throws IOException {
        newest().getOutputStream().write(ProtoTest.bytes(hex));
    }

    void cut() throws IOException {
        newest().close();
    }

    /** The phone may know the session started before the thread of the TV lists it. */
    private SSLSocket newest() {
        for (int i = 0; i < 100 && sessions.isEmpty(); i++) {
            pause(10);
        }
        return sessions.get(sessions.size() - 1);
    }

    PairedTv as(String id) throws CertificateException {
        Map<String, String> data = Map.of(PairedTv.CERTIFICATE, PinnedTls.fingerprint(identity.certificate()));
        return new PairedTv(id, "android", "TV", InetAddress.getLoopbackAddress().getHostAddress(), null, data);
    }

    @Override
    public void close() throws IOException {
        pairing.close();
        remote.close();
        reserved.close();
        for (SSLSocket socket : sessions) {
            socket.close();
        }
    }
}
