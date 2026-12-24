package br.uniover.app.tv.core;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.UnaryOperator;

/** The TVs that accepted this phone, encrypted on disk. */
public final class PairedTvs {

    private static final int FORMAT = 1;

    private final SealedFile file;
    private Map<String, PairedTv> tvs;

    public PairedTvs(File file, Vault vault) {
        this.file = new SealedFile(file, vault);
    }

    public synchronized List<PairedTv> all() throws TvError {
        return new ArrayList<>(loaded().values());
    }

    public synchronized PairedTv get(String id) throws TvError {
        return loaded().get(id);
    }

    public synchronized void put(PairedTv tv) throws TvError {
        loaded().put(tv.id(), tv);
        save();
    }

    /** Changes a TV that is still in the list. {@code false} when it left. */
    public synchronized boolean change(String id, UnaryOperator<PairedTv> change) throws TvError {
        PairedTv tv = get(id);
        if (tv == null) {
            return false;
        }
        put(change.apply(tv));
        return true;
    }

    public synchronized void remove(String id) throws TvError {
        if (loaded().remove(id) != null) {
            save();
        }
    }

    /** A list that could not be read is not an empty one: it fails, and the next call reads it again. */
    private Map<String, PairedTv> loaded() throws TvError {
        if (tvs == null) {
            try {
                byte[] plain = file.read();
                tvs = plain == null ? new LinkedHashMap<>() : decode(plain);
            } catch (IOException | GeneralSecurityException e) {
                throw new TvError(TvError.FAILED);
            }
        }
        return tvs;
    }

    private void save() throws TvError {
        try {
            file.write(encode(tvs.values()));
        } catch (IOException | GeneralSecurityException | RuntimeException e) {
            // What is on disk is unchanged: memory goes back to it.
            tvs = null;
            throw new TvError(TvError.FAILED);
        }
    }

    private static byte[] encode(Iterable<PairedTv> tvs) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(bytes);
        out.writeInt(FORMAT);
        for (PairedTv tv : tvs) {
            out.writeBoolean(true);
            for (String field : new String[] { tv.id(), tv.family(), tv.name(), tv.address(), tv.mac() }) {
                out.writeBoolean(field != null);
                out.writeUTF(field == null ? "" : field);
            }
            out.writeInt(tv.data().size());
            for (Map.Entry<String, String> entry : tv.data().entrySet()) {
                out.writeUTF(entry.getKey());
                out.writeUTF(entry.getValue());
            }
        }
        out.writeBoolean(false);
        return bytes.toByteArray();
    }

    private static Map<String, PairedTv> decode(byte[] plain) throws IOException {
        DataInputStream in = new DataInputStream(new ByteArrayInputStream(plain));
        Map<String, PairedTv> tvs = new LinkedHashMap<>();
        if (in.readInt() != FORMAT) {
            throw new IOException("another format");
        }
        while (in.readBoolean()) {
            String[] fields = new String[5];
            for (int i = 0; i < fields.length; i++) {
                boolean present = in.readBoolean();
                String value = in.readUTF();
                fields[i] = present ? value : null;
            }
            Map<String, String> data = new HashMap<>();
            for (int left = in.readInt(); left > 0; left--) {
                data.put(in.readUTF(), in.readUTF());
            }
            tvs.put(fields[0], new PairedTv(fields[0], fields[1], fields[2], fields[3], fields[4], data));
        }
        return tvs;
    }
}
