package br.uniover.app.files;

import java.io.IOException;

/** Where a file saved in pieces goes. */
public interface PieceStorage {
    /** The room left, or 0 when the system does not tell. */
    long freeBytes();

    /** Begins a file that nobody else sees until {@link Entry#publish}. Leaves nothing behind when it fails. */
    Entry create(String name, String type) throws IOException;

    /** Removes what a save left when the app was killed in the middle of it. */
    void removeLeftovers();

    /** Whether this failure means that there is no room left. */
    boolean isFull(Exception failure);

    interface Entry {
        void write(byte[] piece) throws IOException;

        /** The file is whole: hands it to the person. */
        void publish() throws IOException;

        /** Takes away whatever is there, published or not. */
        void remove();
    }
}
