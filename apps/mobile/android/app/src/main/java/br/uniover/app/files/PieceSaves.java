package br.uniover.app.files;

import java.io.IOException;
import java.util.Base64;
import java.util.UUID;
import java.util.function.LongSupplier;

/**
 * Saves a file that the page hands over in pieces, so that it is never whole in memory. One save at a time. Whatever
 * goes wrong ends the save, and one that did not finish leaves nothing. Every refusal is a code of {@link SaveError}.
 */
public final class PieceSaves {

    /** The site sends pieces of this size; apps/mobile/tests/file-rules.test.mjs compares the limits. */
    public static final int MAX_PIECE_BYTES = 1024 * 1024;
    public static final long MAX_FILE_BYTES = 1024 * 1024 * 1024;
    /** A page that sends nothing for this long is not coming back. */
    public static final long IDLE_MS = 120_000;

    private static final int MAX_PIECE_CHARS = (MAX_PIECE_BYTES + 2) / 3 * 4;

    private static final class Save {

        final String id = UUID.randomUUID().toString();
        final PieceStorage.Entry entry;
        final long size;
        long written;
        int next;
        long lastAt;

        Save(PieceStorage.Entry entry, long size, long now) {
            this.entry = entry;
            this.size = size;
            this.lastAt = now;
        }
    }

    private final PieceStorage storage;
    private final LongSupplier clock;
    private Save active;

    /** {@code clock}: milliseconds that never go back. */
    public PieceSaves(PieceStorage storage, LongSupplier clock) {
        this.storage = storage;
        this.clock = clock;
    }

    /** The name and the type come already checked. Answers the id of the save. */
    public synchronized String begin(String name, String type, long size) throws SaveError {
        dropIdle();
        if (name == null || type == null || size < 0) {
            throw new SaveError(SaveError.INVALID);
        }
        if (size > MAX_FILE_BYTES) {
            throw new SaveError(SaveError.TOO_LARGE);
        }
        if (active != null) {
            throw new SaveError(SaveError.BUSY);
        }
        try {
            long free = storage.freeBytes();
            if (free > 0 && free < size) {
                throw new SaveError(SaveError.FULL);
            }
            active = new Save(storage.create(name, type), size, clock.getAsLong());
        } catch (IOException | RuntimeException e) {
            throw failure(e);
        }
        return active.id;
    }

    /** {@code index} counts the pieces from 0. */
    public synchronized void append(String id, int index, String base64) throws SaveError {
        Save save = current(id);
        if (base64 != null && base64.length() > MAX_PIECE_CHARS) {
            throw end(SaveError.TOO_LARGE);
        }
        byte[] piece = decode(base64);
        if (index != save.next || piece.length == 0 || piece.length > save.size - save.written) {
            throw end(SaveError.BROKEN);
        }
        try {
            save.entry.write(piece);
        } catch (IOException | RuntimeException e) {
            throw failure(e);
        }
        save.written += piece.length;
        save.next++;
        save.lastAt = clock.getAsLong();
    }

    public synchronized void finish(String id) throws SaveError {
        Save save = current(id);
        if (save.written != save.size) {
            throw end(SaveError.BROKEN);
        }
        try {
            save.entry.publish();
        } catch (IOException | RuntimeException e) {
            throw failure(e);
        }
        active = null;
    }

    /** The page gave up. A save that already ended has nothing to cancel. */
    public synchronized void cancel(String id) {
        if (active != null && active.id.equals(id)) {
            drop();
        }
    }

    /** Ends the save on the way, whichever it is. */
    public synchronized void drop() {
        Save save = active;
        active = null;
        if (save != null) {
            save.entry.remove();
        }
    }

    /** Ends a save whose page stopped sending. */
    public synchronized void dropIdle() {
        if (active != null && clock.getAsLong() - active.lastAt >= IDLE_MS) {
            drop();
        }
    }

    /** At the opening of the app, before any save. */
    public synchronized void removeLeftovers() {
        if (active == null) {
            storage.removeLeftovers();
        }
    }

    private Save current(String id) throws SaveError {
        dropIdle();
        if (active == null || !active.id.equals(id)) {
            throw end(SaveError.BROKEN);
        }
        return active;
    }

    private byte[] decode(String base64) throws SaveError {
        try {
            if (base64 != null) {
                return Base64.getDecoder().decode(base64);
            }
        } catch (IllegalArgumentException e) {
            // Not base 64.
        }
        throw end(SaveError.BROKEN);
    }

    private SaveError failure(Exception cause) {
        return end(storage.isFull(cause) ? SaveError.FULL : SaveError.FAILED);
    }

    private SaveError end(String code) {
        drop();
        return new SaveError(code);
    }
}
