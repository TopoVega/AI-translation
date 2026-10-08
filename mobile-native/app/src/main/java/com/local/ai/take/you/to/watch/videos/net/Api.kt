package com.local.ai.take.you.to.watch.videos.net

import android.net.Uri
import com.local.ai.take.you.to.watch.videos.data.Prefs
import com.local.ai.take.you.to.watch.videos.data.Segment
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.withContext
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.Inet4Address
import java.net.NetworkInterface
import java.util.concurrent.TimeUnit

/* 电脑端 HTTP API 封装：与桌面网页同一套接口。
   所有请求自动携带令牌头；媒体 URL 用查询串令牌（ExoPlayer 不便加请求头）。 */
class Api(private val prefs: Prefs) {

    data class Conn(val connected: Boolean = false, val address: String = "", val status: String = "未连接")

    val conn = MutableStateFlow(Conn())
    val scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + Dispatchers.IO)

    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .addInterceptor(Interceptor { chain ->
            val b = chain.request().newBuilder()
            if (prefs.token.isNotEmpty()) b.header("x-ai-tingji-token", prefs.token)
            chain.proceed(b.build())
        })
        .build()

    /* 探测专用短超时客户端：网段扫描时数百个地址，每个只给不到 1 秒 */
    private val probe: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(600, TimeUnit.MILLISECONDS)
        .readTimeout(900, TimeUnit.MILLISECONDS)
        .build()

    /* 大模型走公网，一次纪要生成可能几十秒；复用 client 的 20 秒读超时会把好端端的请求掐掉，
       表现为"生成失败"而电脑上其实还在跑、钱也照扣。单独给一条长连接预算。 */
    private val llm: OkHttpClient = client.newBuilder()
        .readTimeout(180, TimeUnit.SECONDS)
        .build()

    fun base(): String = prefs.serverAddr
    fun requireBase(): String = base().ifEmpty { throw IOException("尚未连接电脑，请先在设置里连接") }

    fun url(path: String): String {
        val b = requireBase()
        return b + (if (path.startsWith("/")) path else "/$path")
    }

    fun mediaUrl(key: String): String {
        var u = requireBase() + key
        if (prefs.token.isNotEmpty()) {
            u += (if (u.contains("?")) "&" else "?") + "token=" + Uri.encode(prefs.token)
        }
        return u
    }

    /* ---------- 基础请求 ---------- */
    private suspend fun getJson(http: OkHttpClient, u: String): JSONObject? = withContext(Dispatchers.IO) {
        try {
            http.newCall(Request.Builder().url(u).build()).execute().use { r ->
                if (!r.isSuccessful) return@use null
                JSONObject(r.body?.string() ?: "")
            }
        } catch (e: Exception) { null }
    }

    /* 需要区分"电脑明确回了错误"和"根本没连上"时用这个 */
    private suspend fun getJsonStatus(http: OkHttpClient, u: String): Pair<Int, JSONObject> = withContext(Dispatchers.IO) {
        try {
            http.newCall(Request.Builder().url(u).build()).execute().use { r ->
                val txt = r.body?.string() ?: "{}"
                val j = try { JSONObject(txt) } catch (e: Exception) { JSONObject() }
                r.code to j
            }
        } catch (e: Exception) {
            0 to JSONObject().put("error", e.message ?: "连不上电脑")
        }
    }

    private suspend fun postJson(u: String, body: JSONObject, http: OkHttpClient = client): Pair<Int, JSONObject> = withContext(Dispatchers.IO) {
        val req = Request.Builder().url(u)
            .post(body.toString().toRequestBody("application/json".toMediaType()))
            .build()
        http.newCall(req).execute().use { r ->
            val txt = r.body?.string() ?: "{}"
            val j = try { JSONObject(txt) } catch (e: Exception) { JSONObject().put("error", txt.take(200)) }
            r.code to j
        }
    }

    /* ---------- 连接与发现 ---------- */
    suspend fun lanInfo(baseUrl: String): JSONObject? {
        val j = getJson(probe, baseUrl.trimEnd('/') + "/api/lan/info") ?: return null
        return if (j.optString("app") == "ai-tingji-video" && j.optBoolean("lan")) j else null
    }

    fun localIps(): List<String> {
        val out = ArrayList<String>()
        try {
            val en = NetworkInterface.getNetworkInterfaces() ?: return out
            while (en.hasMoreElements()) {
                val ni = en.nextElement()
                if (!ni.isUp || ni.isLoopback) continue
                for (ia in ni.interfaceAddresses) {
                    val a = ia.address ?: continue
                    if (a is Inet4Address && a.isSiteLocalAddress) a.hostAddress?.let { out.add(it) }
                }
            }
        } catch (_: Exception) {}
        return out.filter { it.isNotEmpty() }
    }

    suspend fun discover(onLog: (String) -> Unit = {}): String? {
        val ips = localIps()
        val subnets = ips.map { it.substringBeforeLast(".") }.toMutableSet()
        if (subnets.isEmpty()) {
            listOf("192.168.1", "192.168.0", "192.168.3", "10.0.0").forEach { subnets.add(it) }
            onLog("未取到本机 IP，扫描常见网段")
        } else {
            onLog("本机 IP：${ips.joinToString("、")}")
        }
        val self = ips.toHashSet()
        val candidates = ArrayList<String>(765)
        subnets.forEach { s ->
            for (i in 1..254) {
                val ip = "$s.$i"
                if (!self.contains(ip)) candidates.add("http://$ip:3210")
            }
        }
        onLog("扫描 ${candidates.size} 个地址…")
        var probed = 0
        for (i in candidates.indices step 32) {
            val batch = candidates.subList(i, minOf(i + 32, candidates.size))
            val found = coroutineScope {
                val results = batch.map { c -> async(Dispatchers.IO) { c to lanInfo(c) } }.awaitAll()
                results.firstOrNull { it.second != null }
            }
            probed += batch.size
            onLog("已探测 $probed/${candidates.size}")
            if (found != null) {
                val first = found.second
                if (first != null) {
                    val addr = found.first
                    onLog("找到电脑：$addr")
                    prefs.serverAddr = addr
                    rememberTs(first)
                    return addr
                }
            }
        }
        onLog("扫描完成，未发现电脑")
        return null
    }

    suspend fun connect(onLog: (String) -> Unit = {}): Boolean {
        conn.value = Conn(false, base(), "正在连接…")
        val saved = base()
        if (saved.isNotEmpty()) {
            onLog("验证已保存地址 $saved …")
            lanInfo(saved)?.let {
                rememberTs(it)
                conn.value = Conn(true, saved, "已连接")
                onLog("已连接：$saved")
                return true
            }
            onLog("已保存地址无响应")
        }
        for (ts in prefs.tsServers) {
            if (ts == saved) continue
            onLog("尝试 Tailscale 地址 $ts …")
            lanInfo(ts)?.let {
                prefs.serverAddr = ts
                rememberTs(it)
                conn.value = Conn(true, ts, "已通过 Tailscale 连接")
                onLog("已通过 Tailscale 连接：$ts")
                return true
            }
        }
        val found = discover(onLog) ?: run {
            conn.value = Conn(false, base(), "未找到电脑")
            return false
        }
        conn.value = Conn(true, found, "已连接")
        return true
    }

    suspend fun quickCheck() {
        val a = base()
        if (a.isEmpty()) { conn.value = Conn(false, "", "未连接"); return }
        val j = lanInfo(a)
        conn.value = if (j != null) { rememberTs(j); Conn(true, a, "已连接") } else Conn(false, a, "地址无响应")
    }

    fun rememberTs(info: JSONObject) {
        val arr = info.optJSONArray("tailscaleIPs") ?: return
        val port = info.optInt("port", 3210)
        val list = ArrayList<String>()
        for (i in 0 until arr.length()) list.add("http://${arr.optString(i)}:$port")
        if (list.isNotEmpty()) prefs.tsServers = list
    }

    suspend fun testAddress(addr: String): Boolean {
        val j = getJson(client, addr.trimEnd('/') + "/api/watch/config")
        return j != null
    }

    /* ---------- 下载任务 ---------- */
    suspend fun startDownload(url: String, browser: String): String {
        val body = JSONObject().put("url", url).put("browser", browser)
        val (code, j) = postJson(url("/api/download"), body)
        if (code != 200) throw IOException(j.optString("error", "HTTP $code"))
        return j.getString("job")
    }

    suspend fun downloadStatus(job: String): JSONObject? =
        getJson(client, url("/api/download/status?job=") + Uri.encode(job))

    /* 轮询专用：要能分清"电脑明确回了 404（任务没了）"和"这一瞬间没问到"，
       前者该立刻报错，后者只是网络抖一下，不能判死在跑的任务 */
    suspend fun downloadStatusOnce(job: String): Pair<Int, JSONObject> =
        getJsonStatus(client, url("/api/download/status?job=") + Uri.encode(job))

    /* ---------- 转写任务 ---------- */
    suspend fun startTranscribe(mediaKey: String, title: String = ""): String {
        /* baseURL 指向电脑自己的本地模型服务（由服务端解析执行） */
        val cfg = JSONObject().put("baseURL", "http://127.0.0.1:8000/v1")
        /* 带上标题：电脑端任务条只显示 mediaKey（一串文件名哈希）等于没说 */
        val body = JSONObject().put("media", mediaKey).put("config", cfg).put("title", title)
        val (code, j) = postJson(url("/api/jobs/transcribe"), body)
        if (code != 200) throw IOException(j.optString("error", "HTTP $code"))
        return j.getString("job")
    }

    suspend fun jobStatus(job: String): JSONObject? =
        getJson(client, url("/api/jobs/status?job=") + Uri.encode(job))

    suspend fun jobStatusOnce(job: String): Pair<Int, JSONObject> =
        getJsonStatus(client, url("/api/jobs/status?job=") + Uri.encode(job))

    suspend fun cancelJob(job: String) {
        try { postJson(url("/api/jobs/cancel"), JSONObject().put("job", job)) } catch (_: Exception) {}
    }

    /* ---------- AI 纪要与问答 ----------
       Key 只驻留在电脑上，手机拿不到也不需要拿到；这里只管发问题和本地转写文本。 */
    suspend fun aiStatus(): JSONObject? = getJson(client, url("/api/ai/status"))

    /* 手机直连要填的 Key 从电脑取一次，省掉在手机上敲五十多个字符。
       走的是和转写、播放同一套令牌，不是新开一条无鉴权通道。 */
    suspend fun aiKeyFromPc(): Pair<Int, JSONObject> =
        getJsonStatus(client, url("/api/ai/key"))

    private fun segArray(segments: List<Segment>): org.json.JSONArray = org.json.JSONArray().apply {
        segments.forEach { put(JSONObject().put("start", it.start).put("end", it.end).put("text", it.text)) }
    }

    /* 返回体要么直接带纪要，要么带 job（长文本走电脑侧异步 map-reduce） */
    suspend fun aiMinutes(transcript: String, durationSec: Long, segments: List<Segment>, force: Boolean): JSONObject {
        val body = JSONObject()
            .put("transcript", transcript).put("durationSec", durationSec)
            .put("segments", segArray(segments))
        if (force) body.put("force", true)
        val (code, j) = postJson(url("/api/ai/minutes"), body, llm)
        if (code != 200) throw IOException(j.optString("error", "HTTP $code"))
        return j
    }

    suspend fun aiMinutesStatus(job: String): JSONObject? =
        getJson(client, url("/api/ai/minutes/status?job=") + Uri.encode(job))

    suspend fun aiAsk(
        question: String, transcript: String, durationSec: Long,
        segments: List<Segment>, minutesJson: String,
        history: List<Pair<String, String>>
    ): JSONObject {
        val body = JSONObject()
            .put("question", question).put("transcript", transcript).put("durationSec", durationSec)
            .put("segments", segArray(segments))
        if (minutesJson.isNotEmpty()) {
            /* 全局问题服务端优先用纪要当上下文，省一大截 token */
            try { body.put("minutes", JSONObject(minutesJson)) } catch (_: Exception) {}
        }
        if (history.isNotEmpty()) {
            body.put("history", org.json.JSONArray().apply {
                history.forEach { (role, text) -> put(JSONObject().put("role", role).put("text", text)) }
            })
        }
        val (code, j) = postJson(url("/api/ai/ask"), body, llm)
        if (code != 200) throw IOException(j.optString("error", "HTTP $code"))
        return j
    }

    /* ---------- 媒体下载到手机本地 ---------- */
    suspend fun downloadTo(dest: File, mediaKey: String): File = withContext(Dispatchers.IO) {
        val r = client.newCall(Request.Builder().url(mediaUrl(mediaKey)).build()).execute()
        r.use { resp ->
            if (!resp.isSuccessful) throw IOException("下载失败 HTTP ${resp.code}")
            val body = resp.body ?: throw IOException("空响应")
            val total = body.contentLength()
            dest.parentFile?.mkdirs()
            val tmp = File(dest.absolutePath + ".part")
            var sum = 0L
            body.byteStream().use { input ->
                tmp.outputStream().use { out ->
                    val buf = ByteArray(1 shl 16)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        sum += n
                    }
                }
            }
            if (total > 0 && sum < total) {
                tmp.delete()
                throw IOException("下载不完整（$sum/$total 字节）")
            }
            if (dest.exists()) dest.delete()
            if (!tmp.renameTo(dest)) throw IOException("写入缓存失败")
            dest
        }
    }

    /* ---------- 扫码配对（aitj://host:port?t=token） ---------- */
    fun applyPairPayload(payload: String): Boolean {
        val m = Regex("^aitj://([^?]+)\\?t=(.+)$").find(payload.trim()) ?: return false
        val addr = "http://" + m.groupValues[1]
        val token = m.groupValues[2]
        prefs.serverAddr = addr
        prefs.token = token
        return true
    }
}
