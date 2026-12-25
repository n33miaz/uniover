package br.uniover.app.files;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

/** A phone whose files are in memory. */
final class FakeStorage implements PieceStorage {

    static final class NoRoom extends IOException {}

    static final class File implements Entry {

        final String name;
        final String type;
        final ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        IOException failure;
        boolean published;

        File(String name, String type) {
            this.name = name;
            this.type = type;
        }

        private FakeStorage phone;

        @Override
        public void write(byte[] piece) throws IOException {
            if (failure != null) {
                throw failure;
            }
            bytes.write(piece);
        }

        @Override
        public void publish() throws IOException {
            if (failure != null) {
                throw failure;
            }
            published = true;
        }

        @Override
        public void remove() {
            phone.files.remove(this);
        }
    }

    final List<File> files = new ArrayList<>();
    IOException refusal;
    long free;
    int cleanings;

    File only() {
        if (files.size() != 1) {
            throw new AssertionError(files.size() + " files");
        }
        return files.get(0);
    }

    @Override
    public long freeBytes() {
        return free;
    }

    @Override
    public Entry create(String name, String type) throws IOException {
        if (refusal != null) {
            throw refusal;
        }
        File file = new File(name, type);
        file.phone = this;
        files.add(file);
        return file;
    }

    @Override
    public void removeLeftovers() {
        cleanings++;
        files.removeIf(file -> !file.published);
    }

    @Override
    public boolean isFull(Exception failure) {
        return failure instanceof NoRoom;
    }
}
