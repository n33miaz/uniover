# Used only with -PdeviceTests. The shrinker sees the app without its tests: it renames, joins and removes what only they
# call. These are the classes the tests and the fake TVs name; everything else is shrunk as in the build that ships.
-keep class br.uniover.app.files.DownloadsStorage { *; }
-keep class br.uniover.app.files.FolderStorage { *; }
-keep class br.uniover.app.files.FolderStorage$Handover { *; }
-keep class br.uniover.app.files.PieceSaves { *; }
-keep class br.uniover.app.files.PieceStorage { *; }
-keep class br.uniover.app.files.SaveError { *; }
-keep class br.uniover.app.tv.adb.AdbKey { *; }
-keep class br.uniover.app.tv.adb.AdbTvs { *; }
-keep class br.uniover.app.tv.adb.KeystoreAdbKey { *; }
-keep class br.uniover.app.tv.androidtv.AndroidTvFamily { *; }
-keep class br.uniover.app.tv.androidtv.KeystoreIdentity { *; }
-keep class br.uniover.app.tv.androidtv.PairingMessages { *; }
-keep class br.uniover.app.tv.androidtv.PinnedTls { *; }
-keep class br.uniover.app.tv.androidtv.Ports { *; }
-keep class br.uniover.app.tv.androidtv.Proto { *; }
-keep class br.uniover.app.tv.androidtv.Proto$Builder { *; }
-keep class br.uniover.app.tv.androidtv.Proto$Message { *; }
-keep class br.uniover.app.tv.androidtv.RemoteKeys { *; }
-keep class br.uniover.app.tv.androidtv.RemoteMessages { *; }
-keep class br.uniover.app.tv.androidtv.SelfSigned { *; }
-keep class br.uniover.app.tv.androidtv.TlsIdentity { *; }
-keep class br.uniover.app.tv.androidtv.TlsIdentity$Source { *; }
-keep class br.uniover.app.tv.androidtv.WrappedIdentity { *; }
-keep class br.uniover.app.tv.core.AddressRules { *; }
-keep class br.uniover.app.tv.core.AddressRules$Check { *; }
-keep class br.uniover.app.tv.core.Dialer { *; }
-keep class br.uniover.app.tv.core.KeystoreVault { *; }
-keep class br.uniover.app.tv.core.LocalNetwork { *; }
-keep class br.uniover.app.tv.core.NetworkAccess { *; }
-keep class br.uniover.app.tv.core.PairedTv { *; }
-keep class br.uniover.app.tv.core.PairedTvs { *; }
-keep class br.uniover.app.tv.core.SealedFile { *; }
-keep class br.uniover.app.tv.core.ServiceBrowser { *; }
-keep class br.uniover.app.tv.core.TvError { *; }
-keep class br.uniover.app.tv.core.TvLimits { *; }
-keep class br.uniover.app.tv.core.TvLink { *; }
-keep class br.uniover.app.tv.core.TvLink$Direction { *; }
-keep class br.uniover.app.tv.core.TvLink$Listener { *; }
-keep class br.uniover.app.tv.core.TvPairing { *; }
-keep class br.uniover.app.tv.core.TvPairing$Method { *; }
-keep class br.uniover.app.tv.core.TvSearch { *; }
-keep class br.uniover.app.tv.core.TvState { *; }
-keep class br.uniover.app.tv.core.Vault { *; }
-keep class br.uniover.app.tv.roku.RokuFamily { *; }
-keep class br.uniover.app.tv.roku.RokuOptions { *; }
-keep class br.uniover.app.tv.samsung.SamsungFamily { *; }
-keep class br.uniover.app.tv.samsung.SamsungOptions { *; }

# How the tests of the activity reach the page.
-keep class com.getcapacitor.BridgeActivity { com.getcapacitor.Bridge getBridge(); }
-keep class com.getcapacitor.Bridge { android.webkit.WebView getWebView(); java.lang.String getServerUrl(); }

# Libraries that the test runner shares with the app: the test APK does not carry a second copy.
-keep class androidx.tracing.** { *; }
-keep class kotlin.** { *; }
