package br.uniover.app.tv.adb;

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
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The {@link LivreRecord} of each TV, encrypted on disk before each change. By the serial of the TV and not by its place in
 * the list, so a TV that is paired again can still go back to its original.
 */
final class LivreRecords {

    private static final int FORMAT = 1;

    private final SealedFile file;

    LivreRecords(File file, Vault vault) {
        this.file = new SealedFile(file, vault);
    }

    synchronized LivreRecord get(String serial) throws TvError {
        return read().getOrDefault(serial, new LivreRecord());
    }

    synchronized void put(String serial, LivreRecord record) throws TvError {
        Map<String, LivreRecord> all = read();
        if (record.isEmpty()) {
            all.remove(serial);
        } else {
            all.put(serial, record);
        }
        try {
            file.write(encode(all));
        } catch (IOException | GeneralSecurityException | RuntimeException e) {
            throw new TvError(TvError.FAILED);
        }
    }

    private Map<String, LivreRecord> read() throws TvError {
        try {
            byte[] plain = file.read();
            return plain == null ? new LinkedHashMap<>() : decode(plain);
        } catch (IOException | GeneralSecurityException e) {
            throw new TvError(TvError.FAILED);
        }
    }

    private static byte[] encode(Map<String, LivreRecord> all) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(bytes);
        out.writeInt(FORMAT);
        out.writeInt(all.size());
        for (Map.Entry<String, LivreRecord> entry : all.entrySet()) {
            LivreRecord record = entry.getValue();
            out.writeUTF(entry.getKey());
            out.writeUTF(record.factory == null ? "" : record.factory);
            out.writeInt(record.revision);
            for (List<String> names : List.of(record.candidates, record.disabled)) {
                out.writeInt(names.size());
                for (String name : names) {
                    out.writeUTF(name);
                }
            }
        }
        return bytes.toByteArray();
    }

    private static Map<String, LivreRecord> decode(byte[] plain) throws IOException {
        DataInputStream in = new DataInputStream(new ByteArrayInputStream(plain));
        if (in.readInt() != FORMAT) {
            throw new IOException("another format");
        }
        Map<String, LivreRecord> all = new LinkedHashMap<>();
        for (int left = in.readInt(); left > 0; left--) {
            LivreRecord record = new LivreRecord();
            all.put(in.readUTF(), record);
            String factory = in.readUTF();
            record.factory = factory.isEmpty() ? null : factory;
            record.revision = in.readInt();
            record.candidates = names(in);
            record.disabled = names(in);
        }
        return all;
    }

    private static List<String> names(DataInputStream in) throws IOException {
        List<String> names = new ArrayList<>();
        for (int left = in.readInt(); left > 0; left--) {
            names.add(in.readUTF());
        }
        return names;
    }
}
