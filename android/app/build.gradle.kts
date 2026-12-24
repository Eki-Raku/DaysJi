import javax.imageio.ImageIO
import org.gradle.work.DisableCachingByDefault

plugins {
    id("com.android.application")
}

android {
    namespace = "cn.daysji.android"
    compileSdk = 36
    buildFeatures.buildConfig = true

    defaultConfig {
        applicationId = "cn.daysji.android"
        minSdk = 30
        targetSdk = 36
        versionCode = 3
        versionName = "0.1.2"
        val apiUrl = providers.environmentVariable("DAYSJI_API_URL").orElse("").get()
        require(apiUrl.none { it.isISOControl() }) { "DAYSJI_API_URL contains a control character" }
        val literal = apiUrl.replace("\\", "\\\\").replace("\"", "\\\"")
        buildConfigField("String", "DAYSJI_API_URL", "\"$literal\"")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

@DisableCachingByDefault(because = "Copies the local prototype artifact")
abstract class PrepareWebAssets : DefaultTask() {
    @get:InputFile
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val page: RegularFileProperty

    @get:OutputDirectory
    abstract val outputDirectory: DirectoryProperty

    @TaskAction
    fun copyPage() {
        page.get().asFile.copyTo(outputDirectory.file("index.html").get().asFile, overwrite = true)
    }
}

@DisableCachingByDefault(because = "Copies a single local launcher image")
abstract class GenerateLauncherIcon : DefaultTask() {
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val icon: ConfigurableFileCollection

    @get:OutputDirectory
    abstract val outputDirectory: DirectoryProperty

    @TaskAction
    fun generate() {
        val output = outputDirectory.get().asFile
        output.deleteRecursively()
        val source = icon.singleFile
        if (source.isFile) {
            val image = ImageIO.read(source)
            require(image != null && image.width == 1024 && image.height == 1024) {
                "mobile/icon.png must be a 1024 × 1024 PNG"
            }
            source.copyTo(output.resolve("mipmap-nodpi/daysji_launcher.png"), overwrite = true)
        } else {
            logger.warn("mobile/icon.png is unavailable. This debug build uses the system launcher icon.")
            val values = output.resolve("values").apply { mkdirs() }
            values.resolve("daysji_launcher.xml").writeText(
                """<resources><item type="mipmap" name="daysji_launcher">@android:drawable/sym_def_app_icon</item></resources>"""
            )
        }
    }
}

androidComponents.onVariants { variant ->
    val variantName = variant.name.replaceFirstChar { it.uppercaseChar() }
    val webAssets = tasks.register<PrepareWebAssets>("prepare${variantName}WebAssets") {
        page.set(rootProject.layout.projectDirectory.file("../prototype/dist/大世记.html"))
        outputDirectory.set(layout.buildDirectory.dir("generated/daysji/${variant.name}/assets"))
    }
    val launcherIcon = tasks.register<GenerateLauncherIcon>("generate${variantName}LauncherIcon") {
        icon.from(rootProject.layout.projectDirectory.file("../mobile/icon.png"))
        outputDirectory.set(layout.buildDirectory.dir("generated/daysji/${variant.name}/res"))
    }
    variant.sources.assets?.addGeneratedSourceDirectory(webAssets, PrepareWebAssets::outputDirectory)
    variant.sources.res?.addGeneratedSourceDirectory(launcherIcon, GenerateLauncherIcon::outputDirectory)
}

dependencies {
    implementation("androidx.core:core:1.18.0")
    implementation("androidx.credentials:credentials:1.6.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.6.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.2.1")
    implementation("com.google.mlkit:text-recognition-chinese:16.0.1")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
}
