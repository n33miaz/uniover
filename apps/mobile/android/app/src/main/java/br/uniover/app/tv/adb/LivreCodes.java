package br.uniover.app.tv.adb;

/** Why a step of TV Livre did not go through, beside the codes of every command. Those of the agent have the same name. */
final class LivreCodes {

    static final String UNSUPPORTED = "unsupported";
    static final String NOT_INSTALLED = "not_installed";
    static final String NO_FACTORY_LAUNCHER = "no_factory_launcher";
    static final String SIGNATURE_MISMATCH = "signature_mismatch";
    static final String INSTALL_FAILED = "install_failed";
    static final String UNINSTALL_FAILED = "uninstall_failed";
    static final String LAUNCHER_NOT_RUNNING = "launcher_not_running";
    static final String SET_HOME_FAILED = "set_home_failed";
    static final String VERIFY_FAILED = "verify_failed";
    static final String FACTORY_PRIORITY = "factory_priority";
    static final String DISABLE_FAILED = "disable_failed";
    static final String INVALID_PHOTO = "invalid_photo";
    static final String NO_FILES_DIR = "no_files_dir";
    static final String PUSH_FAILED = "push_failed";
    static final String SLEEP_FAILED = "sleep_failed";
    static final String APK_DOWNLOAD = "apk_download";
    static final String APK_INVALID = "apk_invalid";
    static final String APK_HASH_MISMATCH = "apk_hash_mismatch";
    static final String APK_SIGNER_MISMATCH = "apk_signer_mismatch";
    /** The TV has a newer one. */
    static final String APK_OLDER = "apk_older";

    /** Not failures: what the person has to know about a TV of this maker, whose power key depends on an app. */
    static final String NOTICE_TCL_RESTORED = "tcl_restored";
    static final String NOTICE_TCL_MISSING = "tcl_missing";

    private LivreCodes() {}
}
