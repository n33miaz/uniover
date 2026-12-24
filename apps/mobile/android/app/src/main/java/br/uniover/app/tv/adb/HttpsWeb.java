package br.uniover.app.tv.adb;

import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import javax.net.ssl.HttpsURLConnection;

/** Reads the release over HTTPS. A redirect to another protocol is not followed. */
final class HttpsWeb implements ReleaseApk.Web {

    private static final int TIMEOUT_MS = 15_000;
    /** The state of the screen waits for this one. */
    private static final int LOCATION_TIMEOUT_MS = 3_000;

    private static HttpsURLConnection connect(String address, int timeoutMs) throws IOException {
        HttpsURLConnection connection = (HttpsURLConnection) new URL(address).openConnection();
        connection.setConnectTimeout(timeoutMs);
        connection.setReadTimeout(timeoutMs);
        return connection;
    }

    @Override
    public InputStream open(String address) throws IOException {
        HttpsURLConnection connection = connect(address, TIMEOUT_MS);
        try {
            if (connection.getResponseCode() != HttpURLConnection.HTTP_OK) {
                throw new IOException("not found");
            }
            return new FilterInputStream(connection.getInputStream()) {
                @Override
                public void close() throws IOException {
                    super.close();
                    connection.disconnect();
                }
            };
        } catch (IOException e) {
            connection.disconnect();
            throw e;
        }
    }

    @Override
    public String location(String address) throws IOException {
        HttpsURLConnection connection = connect(address, LOCATION_TIMEOUT_MS);
        connection.setRequestMethod("HEAD");
        connection.setInstanceFollowRedirects(false);
        try {
            return connection.getHeaderField("Location");
        } finally {
            connection.disconnect();
        }
    }
}
