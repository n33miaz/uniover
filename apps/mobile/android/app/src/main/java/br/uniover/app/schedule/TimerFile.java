package br.uniover.app.schedule;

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
import java.util.List;

/** The timers of this phone, encrypted on disk: at most one that waits and one that ended for each TV. */
final class TimerFile {

    private static final int FORMAT = 1;

    private final SealedFile file;

    TimerFile(File file, Vault vault) {
        this.file = new SealedFile(file, vault);
    }

    List<Timer> read() throws TvError {
        List<Timer> timers = new ArrayList<>();
        try {
            byte[] plain = file.read();
            if (plain != null) {
                DataInputStream in = new DataInputStream(new ByteArrayInputStream(plain));
                if (in.readInt() != FORMAT) {
                    throw new IOException("another format");
                }
                for (int left = in.readInt(); left > 0; left--) {
                    timers.add(new Timer(in.readUTF(), in.readLong(), in.readUTF()));
                }
            }
            return timers;
        } catch (IOException | GeneralSecurityException e) {
            throw new TvError(TvError.FAILED);
        }
    }

    void write(List<Timer> timers) throws TvError {
        try {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            DataOutputStream out = new DataOutputStream(bytes);
            out.writeInt(FORMAT);
            out.writeInt(timers.size());
            for (Timer timer : timers) {
                out.writeUTF(timer.tv());
                out.writeLong(timer.dueAt());
                out.writeUTF(timer.state());
            }
            file.write(bytes.toByteArray());
        } catch (IOException | GeneralSecurityException | RuntimeException e) {
            throw new TvError(TvError.FAILED);
        }
    }
}
