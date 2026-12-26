package br.uniover.launcher.apps

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.graphics.drawable.ColorDrawable
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf

/**
 * A leitura crua dos apps. Quem tira o próprio launcher, os de fábrica e os ocultos e põe em ordem alfabética é o
 * AppSelector (AppSelectorTest e LauncherUiTest): aqui a ordem é a do sistema, com os apps de TV primeiro.
 */
@RunWith(RobolectricTestRunner::class)
class AppRepositoryTest {
    private val context: Context get() = RuntimeEnvironment.getApplication()
    private val pm: PackageManager get() = context.packageManager
    private val repo get() = AppRepository(context)

    private val tv = Intent.CATEGORY_LEANBACK_LAUNCHER
    private val phone = Intent.CATEGORY_LAUNCHER

    /** Instala o pacote com uma tela de abertura, com o seu nome, por categoria; sem nenhuma, ele não pode ser aberto. */
    private fun install(pkg: String, vararg screens: Pair<String, String>, icon: Int = 0, screenIcon: Int = 0, flags: Int = 0) {
        val appInfo = ApplicationInfo().apply {
            packageName = pkg
            this.flags = flags
            this.icon = icon
        }
        val activities = screens.map { (category, label) ->
            ActivityInfo().apply {
                packageName = pkg
                name = screenOf(pkg, category)
                applicationInfo = appInfo
                nonLocalizedLabel = label
                this.icon = screenIcon
            }
        }
        shadowOf(pm).installPackage(
            PackageInfo().apply {
                packageName = pkg
                applicationInfo = appInfo
                this.activities = activities.toTypedArray()
            },
        )
        for ((category, _) in screens) {
            shadowOf(pm).addIntentFilterForActivity(
                ComponentName(pkg, screenOf(pkg, category)),
                IntentFilter(Intent.ACTION_MAIN).apply { addCategory(category) },
            )
        }
    }

    private fun screenOf(pkg: String, category: String) = if (category == tv) "$pkg.Tv" else "$pkg.Phone"

    /** Os apps do teste: o próprio launcher também tem ícone de TV e vem na leitura. */
    private fun installed() = repo.installed().filter { it.packageName != context.packageName }

    private fun listed() = installed().map { it.packageName }

    @Test
    fun `apps of the TV come first, then the ones of the phone, each group in the order of the system`() {
        install("com.example.b", phone to "B")
        install("com.example.d", tv to "D")
        install("com.example.a", phone to "A")
        install("com.example.c", tv to "C")
        fun system(category: String) =
            pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(category), 0)
                .map { it.activityInfo.packageName }
                .filter { it != context.packageName }
        assertEquals(setOf("com.example.c", "com.example.d"), system(tv).toSet())
        assertEquals(setOf("com.example.a", "com.example.b"), system(phone).toSet())
        assertEquals(system(tv) + system(phone), listed())
    }

    @Test
    fun `an app with both icons is listed once, as an app of the TV`() {
        install("com.example.both", phone to "No celular", tv to "Na TV")
        assertEquals(listOf("com.example.both" to "Na TV"), installed().map { it.packageName to it.label })
    }

    @Test
    fun `a package that cannot be opened is left out`() {
        install("com.example.service")
        assertTrue(listed().isEmpty())
        assertNull(repo.launchIntent("com.example.service"))
    }

    @Test
    fun `an app without a name shows its package`() {
        install("com.example.blank", tv to "  ")
        assertEquals("com.example.blank", installed().single().label)
    }

    @Test
    fun `only a system app that was never updated is of the factory`() {
        val system = ApplicationInfo.FLAG_SYSTEM
        install("com.example.own", tv to "Comum")
        install("com.example.factory", tv to "De fábrica", flags = system)
        install("com.example.updated", tv to "Atualizado", flags = system or ApplicationInfo.FLAG_UPDATED_SYSTEM_APP)
        assertEquals(3, installed().size)
        assertEquals(listOf("com.example.factory"), installed().filter { it.isFactory }.map { it.packageName })
    }

    @Test
    fun `opening prefers the screen of the TV`() {
        install("com.example.both", phone to "No celular", tv to "Na TV")
        install("com.example.phone", phone to "Só no celular")
        assertEquals("com.example.both.Tv", repo.launchIntent("com.example.both")?.component?.className)
        assertEquals("com.example.phone.Phone", repo.launchIntent("com.example.phone")?.component?.className)
    }

    @Test
    fun `an app that declares no icon has none, whether it opens or not`() {
        install("com.example.app", tv to "App")
        install("com.example.service")
        // O sistema daria um ícone genérico para os dois.
        assertNull(repo.icon("com.example.app"))
        assertNull(repo.icon("com.example.service"))
    }

    @Test
    fun `a package that is gone has no icon`() {
        assertNull(repo.icon("com.example.gone"))
    }

    @Test
    fun `the icon is the one of the screen, or the one of a package without a screen`() {
        val ofScreen = ColorDrawable(0xFF112233.toInt())
        val ofPackage = ColorDrawable(0xFF445566.toInt())
        install("com.example.app", tv to "App", icon = 1, screenIcon = 2)
        install("com.example.service", icon = 1)
        shadowOf(pm).addDrawableResolution("com.example.app", 2, ofScreen)
        for (pkg in listOf("com.example.app", "com.example.service")) shadowOf(pm).setApplicationIcon(pkg, ofPackage)
        assertSame(ofScreen, repo.icon("com.example.app"))
        assertSame(ofPackage, repo.icon("com.example.service"))
    }
}
