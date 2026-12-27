package br.uniover.app.vacuum.tuya;

// The format of the messages, of the encryption and of the announcements in this package was adapted from tinytuya 1.22.0
// (https://github.com/jasonacox/tinytuya); see also assets-third-party/tinytuya. Its notice:
//
// MIT License
//
// Copyright (c) 2024 Jason Cox
//
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
// documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
// rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
// permit persons to whom the Software is furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
// Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
// WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
// COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

import java.io.DataInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.zip.CRC32;

/** One message of versions 3.1 to 3.3. {@code code}: what a device says of the message it answers; zero when it took it. */
record TuyaFrame(int command, int code, byte[] body) {

    static final int PREFIX = 0x55aa;
    private static final int SUFFIX = 0xaa55;
    private static final int HEADER_BYTES = 16;
    private static final int CODE_BYTES = 4;
    /** The checksum and the suffix. */
    private static final int END_BYTES = 8;
    /** Far above what a robot sends. A longer one is refused before there is memory for it. */
    private static final int LENGTH_MAX = 16 * 1024;

    /** What the app sends has no code. */
    static byte[] of(int sequence, int command, byte[] body) {
        int length = body.length + END_BYTES;
        ByteBuffer frame = ByteBuffer.allocate(HEADER_BYTES + length).putInt(PREFIX).putInt(sequence).putInt(command).putInt(length);
        frame.put(body);
        CRC32 sum = new CRC32();
        sum.update(frame.array(), 0, frame.position());
        return frame.putInt((int) sum.getValue()).putInt(SUFFIX).array();
    }

    /** Takes one message of a device. {@link IOException}: it ended before, or it is not one. */
    static TuyaFrame read(InputStream in) throws IOException {
        DataInputStream data = new DataInputStream(in);
        byte[] header = new byte[HEADER_BYTES];
        data.readFully(header);
        ByteBuffer fields = ByteBuffer.wrap(header);
        int prefix = fields.getInt();
        fields.getInt();
        int command = fields.getInt();
        int length = fields.getInt();
        if (prefix != PREFIX || length < CODE_BYTES + END_BYTES || length > LENGTH_MAX) {
            throw new IOException("not a message");
        }
        byte[] rest = new byte[length];
        data.readFully(rest);
        CRC32 sum = new CRC32();
        sum.update(header);
        sum.update(rest, 0, length - END_BYTES);
        ByteBuffer end = ByteBuffer.wrap(rest, length - END_BYTES, END_BYTES);
        if (end.getInt() != (int) sum.getValue() || end.getInt() != SUFFIX) {
            throw new IOException("a broken message");
        }
        return new TuyaFrame(command, ByteBuffer.wrap(rest).getInt(), Arrays.copyOfRange(rest, CODE_BYTES, length - END_BYTES));
    }
}
