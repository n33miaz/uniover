package br.uniover.app.wake;

import br.uniover.app.tv.core.SealedFile;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.Vault;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.util.LinkedHashMap;
import java.util.Map;

/** The hardware address of each PC this phone saw connected, encrypted on disk. */
final class KnownPcs {

    static final int MAX = 32;
    private static final int FORMAT = 1;

    private final SealedFile file;
    private final int max;

    KnownPcs(File file, Vault vault, int max) {
        this.file = new SealedFile(file, vault);
        this.max = max;
    }

    /** {@code null} for a PC this phone does not know. */
    synchronized String get(String id) throws TvError {
        return read().get(id);
    }

    /** The PC known for longest leaves when there are more than {@code max}. */
    synchronized void put(String id, String mac) throws TvError {
        Map<String, String> pcs = read();
        if (mac.equals(pcs.put(id, mac))) {
            return;
        }
        if (pcs.size() > max) {
            pcs.remove(pcs.keySet().iterator().next());
        }
        write(pcs);
    }

    private Map<String, String> read() throws TvError {
        Map<String, String> pcs = new LinkedHashMap<>();
        try {
            byte[] plain = file.read();
            if (plain != null) {
                DataInputStream in = new DataInputStream(new ByteArrayInputStream(plain));
                if (in.readInt() != FORMAT) {
                    throw new IOException("another format");
                }
                for (int left = in.readInt(); left > 0; left--) {
                    pcs.put(in.readUTF(), in.readUTF());
                }
            }
            return pcs;
        } catch (IOException | GeneralSecurityException e) {
            throw new TvError(TvError.FAILED);
        }
    }

    private void write(Map<String, String> pcs) throws TvError {
        try {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            DataOutputStream out = new DataOutputStream(bytes);
            out.writeInt(FORMAT);
            out.writeInt(pcs.size());
            for (Map.Entry<String, String> pc : pcs.entrySet()) {
                out.writeUTF(pc.getKey());
                out.writeUTF(pc.getValue());
            }
            file.write(bytes.toByteArray());
        } catch (IOException | GeneralSecurityException | RuntimeException e) {
            throw new TvError(TvError.FAILED);
        }
    }
}
