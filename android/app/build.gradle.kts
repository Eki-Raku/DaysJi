import java.net.URI
import java.security.MessageDigest
import javax.imageio.ImageIO
import org.gradle.work.DisableCachingByDefault

plugins {
    id("com.android.application")
}

android {
    namespace = "cn.daysji.android"
    compileSdk = 36
    buildFeatures.buildConfig = true
    // Compress native libraries in the universal APK. Android extracts only the active ABI.
    packaging.jniLibs.useLegacyPackaging = true

    defaultConfig {
        applicationId = "cn.daysji.android"
        minSdk = 30
        targetSdk = 36
        versionCode = 10
        versionName = "0.1.9"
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

// Only the four-ABI runtime ships with the APK. Model weights never enter the build.
val sherpaVersion = "2.0.4"
val runtimeName = "sherpa-onnx-static-link-onnxruntime-$sherpaVersion.aar"
val runtimeFile = rootProject.layout.projectDirectory.file(".gradle/daysji/$runtimeName")
val offline = gradle.startParameter.isOffline
val prepareVoiceRuntime = tasks.register("prepareVoiceRuntime") {
    val digest = "0a8a733aeec4da28f0a22375606ee1c7d8b9c7125babd707a9a0d4e3a3975087"
    inputs.property("sha256", digest)
    outputs.file(runtimeFile)
    doLast {
        val target = runtimeFile.asFile
        fun verify(file: File) {
            val sha = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val buffer = ByteArray(65536)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    sha.update(buffer, 0, count)
                }
            }
            check(sha.digest().joinToString("") { "%02x".format(it) } == digest) {
                "语音引擎校验失败，请删除 $file 后重新构建"
            }
        }
        if (target.exists()) {
            verify(target)
        } else {
            check(!offline) { "首次构建需联网获取 $runtimeName" }
            target.parentFile.mkdirs()
            val temp = File.createTempFile("voice", ".tmp", target.parentFile)
            try {
                val url = "https://github.com/k2-fsa/sherpa-onnx/releases/download/v$sherpaVersion/$runtimeName"
                val conn = URI(url).toURL().openConnection()
                conn.connectTimeout = 15000
                conn.readTimeout = 90000
                conn.getInputStream().use { input -> temp.outputStream().use { input.copyTo(it) } }
                verify(temp)
                check(temp.renameTo(target))
            } finally {
                temp.delete()
            }
        }
    }
}

dependencies {
    implementation(files(runtimeFile).builtBy(prepareVoiceRuntime))
    implementation("androidx.core:core:1.18.0")
    implementation("androidx.credentials:credentials:1.6.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.6.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.2.1")
    implementation("com.google.mlkit:text-recognition-chinese:16.0.1")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
}
