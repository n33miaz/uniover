package br.uniover.app.tv.adb;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Build;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.HashSet;
import java.util.Set;

/** What Android itself says about a file before it goes to a TV. */
final class AndroidFiles {

    private static final String JPEG = "image/jpeg";
    private static final int SIDE_MAX = 4096;
    /** Reads the whole photo and keeps one pixel in 64. */
    private static final int SAMPLE = 8;

    private AndroidFiles() {}

    /** Android checks the signature of the content while it reads the certificates. */
    static ReleaseApk.Details readApk(Context context, byte[] apk) {
        File file = null;
        try {
            file = File.createTempFile("launcher", ".apk", context.getCacheDir());
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(apk);
            }
            return details(context.getPackageManager().getPackageArchiveInfo(file.getPath(), flags()));
        } catch (IOException | RuntimeException e) {
            return null;
        } finally {
            if (file != null) {
                file.delete();
            }
        }
    }

    /** Android 9 fills the signers of a file only when the older flag is there too. */
    @SuppressWarnings("deprecation")
    private static int flags() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
            ? PackageManager.GET_SIGNING_CERTIFICATES | PackageManager.GET_SIGNATURES
            : PackageManager.GET_SIGNATURES;
    }

    @SuppressWarnings("deprecation")
    static ReleaseApk.Details details(PackageInfo info) {
        if (info == null) {
            return null;
        }
        boolean modern = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P;
        Signature[] signatures = modern && info.signingInfo != null ? info.signingInfo.getApkContentsSigners() : info.signatures;
        Set<String> signers = new HashSet<>();
        for (Signature signature : signatures == null ? new Signature[0] : signatures) {
            signers.add(ReleaseApk.sha256(signature.toByteArray()));
        }
        return new ReleaseApk.Details(info.packageName, modern ? info.getLongVersionCode() : info.versionCode, signers);
    }

    /** A JPEG of a reasonable size that opens to the end. */
    static boolean isPhoto(byte[] photo) {
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(photo, 0, photo.length, options);
        if (
            !JPEG.equals(options.outMimeType) ||
            options.outWidth <= 0 ||
            options.outWidth > SIDE_MAX ||
            options.outHeight <= 0 ||
            options.outHeight > SIDE_MAX
        ) {
            return false;
        }
        options.inJustDecodeBounds = false;
        options.inSampleSize = SAMPLE;
        Bitmap opened = BitmapFactory.decodeByteArray(photo, 0, photo.length, options);
        if (opened == null) {
            return false;
        }
        opened.recycle();
        return true;
    }
}
