package br.uniover.app.tv.androidtv;

import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** The part of protobuf the TV uses: numbers, texts and messages, each one sent with its length in front. */
final class Proto {

    private static final int NUMBER = 0;
    private static final int FIXED_64 = 1;
    private static final int BYTES = 2;
    private static final int FIXED_32 = 5;
    /** Far above any real message: a larger length is a broken stream. */
    private static final int MAX_LENGTH = 1 << 20;

    private Proto() {}

    /** As in proto3, a zero is not written. */
    static final class Builder {

        private final ByteArrayOutputStream out = new ByteArrayOutputStream();

        Builder number(int field, int value) {
            if (value != 0) {
                varint(out, field << 3 | NUMBER);
                varint(out, value);
            }
            return this;
        }

        Builder text(int field, String value) {
            return bytes(field, value.getBytes(StandardCharsets.UTF_8));
        }

        Builder message(int field, Builder value) {
            return bytes(field, value.out.toByteArray());
        }

        Builder bytes(int field, byte[] value) {
            varint(out, field << 3 | BYTES);
            varint(out, value.length);
            out.write(value, 0, value.length);
            return this;
        }

        byte[] framed() {
            ByteArrayOutputStream all = new ByteArrayOutputStream();
            varint(all, out.size());
            byte[] body = out.toByteArray();
            all.write(body, 0, body.length);
            return all.toByteArray();
        }

        private static void varint(ByteArrayOutputStream out, long value) {
            long left = value;
            while ((left & ~0x7fL) != 0) {
                out.write((int) (left & 0x7f) | 0x80);
                left >>>= 7;
            }
            out.write((int) left);
        }
    }

    private record Field(int id, long number, byte[] bytes) {}

    static final class Message {

        private final byte[] raw;
        private final List<Field> fields = new ArrayList<>();
        private int at;

        private Message(byte[] raw) throws IOException {
            this.raw = raw;
            while (at < raw.length) {
                long tag = varint();
                int id = (int) (tag >>> 3);
                switch ((int) (tag & 7)) {
                    case NUMBER -> fields.add(new Field(id, varint(), null));
                    case BYTES -> fields.add(new Field(id, 0, take(varint())));
                    case FIXED_64 -> take(8);
                    case FIXED_32 -> take(4);
                    default -> throw new IOException("unknown field type");
                }
            }
        }

        private long varint() throws IOException {
            long value = 0;
            for (int shift = 0; shift < 64; shift += 7) {
                byte part = take(1)[0];
                value |= (long) (part & 0x7f) << shift;
                if (part >= 0) {
                    return value;
                }
            }
            throw new IOException("number too long");
        }

        private byte[] take(long length) throws IOException {
            if (length < 0 || length > raw.length - at) {
                throw new EOFException();
            }
            byte[] part = Arrays.copyOfRange(raw, at, at + (int) length);
            at += (int) length;
            return part;
        }

        /** The last one wins, as the format says. */
        private Field last(int id) {
            Field found = null;
            for (Field field : fields) {
                found = field.id() == id ? field : found;
            }
            return found;
        }

        int number(int id, int missing) {
            Field field = last(id);
            return field == null || field.bytes() != null ? missing : (int) field.number();
        }

        byte[] bytes(int id) {
            Field field = last(id);
            return field == null ? null : field.bytes();
        }

        String text(int id) {
            byte[] value = bytes(id);
            return value == null ? "" : new String(value, StandardCharsets.UTF_8);
        }

        /** {@code null} when the message does not have it. */
        Message message(int id) {
            byte[] value = bytes(id);
            try {
                return value == null ? null : new Message(value);
            } catch (IOException e) {
                return null;
            }
        }

        byte[] raw() {
            return raw;
        }
    }

    /** Blocks until a whole message arrives. */
    static Message read(InputStream in) throws IOException {
        int length = 0;
        for (int shift = 0; ; shift += 7) {
            int part = in.read();
            if (part < 0) {
                throw new EOFException();
            }
            length |= (part & 0x7f) << shift;
            if (shift > 21 || length > MAX_LENGTH) {
                throw new IOException("message too long");
            }
            if (part < 0x80) {
                break;
            }
        }
        byte[] raw = new byte[length];
        new DataInputStream(in).readFully(raw);
        return new Message(raw);
    }
}
