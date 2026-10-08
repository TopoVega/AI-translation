package com.local.ai.take.you.to.watch.videos.data

import android.content.Context
import com.local.ai.take.you.to.watch.videos.media.extractFrames
import com.local.ai.take.you.to.watch.videos.media.probeDuration
import com.local.ai.take.you.to.watch.videos.net.Api
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.Collections
import java.util.Date
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

/* 记录仓库：JSON 文件持久化 + StateFlow 驱动 UI + 下载/转写任务轮询。
   服务端任务在电脑上执行，手机只轮询——所以 App 被杀重启后可以从这里恢复进度。 */
class Store(private val context: Context, val api: Api, val prefs: Prefs) {

    private val file = File(context.filesDir, "records.json")
    private val list = Collections.synchronizedList(mutableListOf<Record>())
    val records = MutableStateFlow<List<Record>>(emptyList())

    /* 正在进行的轮询任务（id -> Job），用于中止/删除时取消 */
    private val active = ConcurrentHashMap<Long, Job>()
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /* 轮询连续问不到状态多久才算"电脑不可达"：Wi-Fi 漫游、息屏冻结、
       服务端偶发慢响应都不该杀掉一个还在 GPU 上跑的任务 */
    private val POLL_GRACE_MS = 90_000L

    fun load() {
        val loaded = Json.loadRecords(file)
        loaded.forEach { normalize(it) }
        synchronized(list) {
            list.clear()
            list.addAll(loaded)
        }
        emit()
    }

    /* Gson 不走构造器，缺字段时引用类型会是 null——载入后统一补默认值 */
    private fun normalize(r: Record) {
        if (r.transcript == null) r.transcript = mutableListOf()
        if (r.frames == null) r.frames = mutableListOf()
        if (r.name == null) r.name = "记录"
        if (r.state == null) r.state = St.ERROR
        r.transcript = r.transcript.filter { it != null && it.text != null }.toMutableList()
        /* 旧版本存下的 fullText 时间戳是每段从 0 重来的相对值，AI 纪要会被它带偏。
           segments 一直是绝对时间，所以能就地重建，不必重跑二十几分钟转写。 */
        if (r.fullText.isNotEmpty() && r.transcript.size > 1 && timestampsReset(r.fullText)) {
            r.fullText = rebuildFullText(r.transcript)
        }
    }

    private fun saveAsync() {
        scope.launch {
            synchronized(file) {
                Json.saveRecords(file, synchronized(list) { list.toList() })
            }
        }
    }

    private fun emit() {
        records.value = synchronized(list) { list.toList() }
    }

    /* 原地改 Record 的字段不会让 records 发出新值：MutableStateFlow 按 equals 合并，
       而 emit() 交出去的是同一批实例（data class 的 equals 先比引用，直接判等）。
       结果就是手机停在旧进度上，非得切页面重进才刷新。
       所以另开一条"版本"信号：进度类更新一律 +1，界面订阅它。 */
    val rev = MutableStateFlow(0L)

    fun byId(id: Long): Record? = synchronized(list) { list.firstOrNull { it.id == id } }

    fun update(id: Long, block: (Record) -> Unit) {
        synchronized(list) { byId(id)?.let(block) }
        emit()
        rev.value += 1
        saveAsync()
    }

    fun nowStr(): String = SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(Date())

    /* ============ 导入链接：下载 → 转写 全链路 ============ */
    fun importLink(link: String, cookieSource: String): Record {
        val rec = Record(
            id = System.currentTimeMillis() + (0..999).random(),
            name = "正在解析链接…",
            time = nowStr(),
            state = St.DOWNLOADING,
            stage = "正在解析链接…"
        )
        synchronized(list) { list.add(0, rec) }
        emit()
        launchPipeline(rec.id) { runDownload(rec.id, link, cookieSource, existingJob = null) }
        return rec
    }

    private fun launchPipeline(id: Long, block: suspend () -> Unit) {
        active.remove(id)?.cancel()
        active[id] = scope.launch {
            try { block() } catch (e: CancellationException) {
                // 用户主动中止/删除：不改状态（调用方已置 ABORTED/移除）
            } catch (e: Exception) {
                update(id) { it.state = St.ERROR; it.error = e.message ?: "任务失败"; it.stage = "" }
            } finally {
                active.remove(id)
            }
        }
    }

    /* ---------- 阶段一：电脑下载 ---------- */
    private suspend fun runDownload(id: Long, link: String, cookie: String, existingJob: String?) {
        val job = existingJob ?: api.startDownload(link, cookie)
        update(id) { it.dlJobId = job; it.stage = "正在解析链接…" }
        var quietUntil = 0L
        while (true) {
            delay(700)
            val (code, j) = api.downloadStatusOnce(job)
            if (code == 404) throw IOException("电脑端已重启，这个下载任务不在了，请重新导入")
            if (code == 0 || code >= 500) {
                /* 同上：瞬时问不到就重试，满 90 秒才判不可达 */
                val now = System.currentTimeMillis()
                if (quietUntil == 0L) quietUntil = now + POLL_GRACE_MS
                else if (now > quietUntil) throw IOException("电脑服务不可达（连续 ${POLL_GRACE_MS / 1000} 秒问不到状态）")
                update(id) { it.stage = "与电脑的连接抖了一下，重试中…" }
                continue
            }
            quietUntil = 0L
            when (j.optString("status")) {
                "probing" -> update(id) { it.stage = "正在解析链接…"; it.dlPercent = 3 }
                "downloading" -> {
                    val p = j.optInt("percent", 0)
                    val title = j.optString("title")
                    update(id) {
                        it.stage = j.optString("stage").ifEmpty { "电脑下载中" }
                        it.dlPercent = p
                        if (title.isNotEmpty() && it.name == "正在解析链接…") it.name = title
                    }
                }
                "error" -> throw java.io.IOException(j.optString("error", "下载失败"))
                "done" -> {
                    val mediaKey = j.optString("file", "")
                    if (mediaKey.isEmpty()) throw java.io.IOException("下载完成但未返回文件")
                    val dur = (j.optDouble("duration", 0.0)).toLong()
                    val title = j.optString("title").ifEmpty { "在线视频" }
                    update(id) { it.mediaKey = mediaKey; it.name = title; if (dur > 0) it.duration = dur; it.dlPercent = 100 }
                    break
                }
            }
        }
        startTranscribe(id)
    }

    /* ---------- 阶段二：电脑 GPU 转写（复用电脑上已有的文件，不回传手机） ---------- */
    fun startTranscribe(id: Long) {
        launchPipeline(id) {
            val rec = byId(id) ?: return@launchPipeline
            if (rec.mediaKey.isEmpty()) return@launchPipeline
            update(id) { it.state = St.QUEUED; it.stage = "提交转写任务…" }
            val job = api.startTranscribe(rec.mediaKey, rec.name)
            update(id) { it.jobId = job; it.state = St.RUNNING }
            runJobPoll(id, job)
        }
    }

    private suspend fun runJobPoll(id: Long, job: String) {
        var quietUntil = 0L
        while (true) {
            delay(1500)
            val (code, j) = api.jobStatusOnce(job)
            if (code == 404) {
                /* 电脑重启过，内存里的任务表确实没了——这个要立刻说清楚 */
                update(id) { it.state = St.ERROR; it.error = "任务中断：电脑可能已重启，请重新导入"; it.stage = "" }
                return
            }
            if (code == 0 || code >= 500) {
                /* 一次问不到不等于电脑死了：Wi-Fi 漫游、息屏冻结、服务端 GC 都会抖一下。
                   以前这里直接判"电脑服务不可达"，把其实还在 GPU 上跑的任务杀掉了。 */
                val now = System.currentTimeMillis()
                if (quietUntil == 0L) quietUntil = now + POLL_GRACE_MS
                else if (now > quietUntil) {
                    update(id) { it.state = St.ERROR; it.error = "电脑服务不可达（连续 ${POLL_GRACE_MS / 1000} 秒问不到状态）"; it.stage = "" }
                    return
                }
                update(id) { it.stage = "与电脑的连接抖了一下，重试中…" }
                continue
            }
            quietUntil = 0L
            when (j.optString("status")) {
                "done" -> {
                    val result: JSONObject = j.optJSONObject("result") ?: JSONObject()
                    val segs = ArrayList<Segment>()
                    val arr = result.optJSONArray("segments")
                    if (arr != null) for (i in 0 until arr.length()) {
                        val s = arr.optJSONObject(i) ?: continue
                        val t = s.optString("text", "").trim()
                        if (t.isNotEmpty()) segs.add(Segment(s.optDouble("start", 0.0), s.optDouble("end", 0.0), t))
                    }
                    update(id) {
                        it.state = St.DONE; it.stage = ""; it.trPercent = 100
                        it.fullText = result.optString("text", "")
                        it.transcript = segs
                        if (it.duration <= 0) it.duration = ((segs.lastOrNull()?.end ?: 0.0)).toLong()
                        it.desc = "转写完成"
                    }
                    cacheVideo(id)
                    return
                }
                "error" -> {
                    update(id) { it.state = St.ERROR; it.error = j.optString("error", "转写失败"); it.stage = "" }
                    return
                }
                else -> update(id) {
                    it.state = if (j.optBoolean("queued")) St.QUEUED else St.RUNNING
                    it.stage = j.optString("stage")
                    it.trPercent = j.optInt("percent", 0)
                    it.done = j.optInt("done", 0)
                    it.total = j.optInt("total", 0)
                }
            }
        }
    }

    /* App 重启后：恢复未完成的下载/转写轮询 */
    fun resumeAll() {
        val snapshot = synchronized(list) { list.toList() }
        for (r in snapshot) {
            when {
                r.state == St.DOWNLOADING && r.dlJobId.isNotEmpty() ->
                    launchPipeline(r.id) { runDownload(r.id, "", "", existingJob = r.dlJobId) }
                (r.state == St.RUNNING || r.state == St.QUEUED) && r.jobId.isNotEmpty() ->
                    launchPipeline(r.id) { runJobPoll(r.id, r.jobId) }
                /* 转写完成但没缓存成（App 被杀 / 当时断网）：补上，保持「记录就在手机上」；
                   用户主动清过缓存的不再下，否则「清理缓存」会在重启后被偷偷填满 */
                r.state == St.DONE && r.localFile.isEmpty() && r.mediaKey.isNotEmpty() && !r.cacheSkipped ->
                    cacheVideo(r.id)
            }
        }
    }

    fun cancelActive(id: Long) {
        active.remove(id)?.cancel()
        val rec = byId(id) ?: return
        if (rec.jobId.isNotEmpty()) api.scope.launch { api.cancelJob(rec.jobId) }
        update(id) { it.state = St.ABORTED; it.stage = ""; it.error = "" }
    }

    fun retry(id: Long) {
        val rec = byId(id) ?: return
        when {
            rec.mediaKey.isNotEmpty() -> startTranscribe(id)
            else -> update(id) { it.state = St.ERROR; it.error = "原媒体已不在电脑上，请重新导入链接" }
        }
    }

    /* ---------- 手机本地缓存：转写一完成就自动执行，无需用户手动点 ----------
       manual=true 是用户在详情页主动点的，视为重新加入自动缓存名单 */
    fun cacheVideo(id: Long, manual: Boolean = false, onDone: (Boolean, String) -> Unit = { _, _ -> }) {
        scope.launch {
            val rec = byId(id) ?: return@launch
            if (rec.mediaKey.isEmpty()) { onDone(false, "该记录没有电脑端视频"); return@launch }
            if (manual) update(id) { it.cacheSkipped = false }
            if (rec.caching || rec.localFile.isNotEmpty()) { onDone(rec.localFile.isNotEmpty(), ""); return@launch }
            update(id) { it.caching = true; it.stage = "正在缓存到手机…" }
            try {
                val dest = videoFile(rec.id)
                api.downloadTo(dest, rec.mediaKey)
                val dur = probeDuration(dest)
                val frames = extractFrames(rec.id, dest, dur)
                update(id) {
                    it.localFile = dest.absolutePath
                    it.localSize = dest.length()
                    it.caching = false
                    it.stage = ""
                    if (dur > 0) it.duration = dur
                    it.frames = frames
                }
                onDone(true, "已缓存到手机（${fmtSize(dest.length())}）")
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                update(id) { it.caching = false; it.stage = "" }
                onDone(false, e.message ?: "缓存失败")
            }
        }
    }

    fun deleteLocal(id: Long) {
        val rec = byId(id) ?: return
        if (rec.localFile.isNotEmpty()) { try { File(rec.localFile).delete() } catch (_: Exception) {} }
        try { videoFile(id).delete() } catch (_: Exception) {}
        framesDir(rec.id).deleteRecursively()
        update(id) { it.localFile = ""; it.localSize = 0; it.frames = mutableListOf(); it.cacheSkipped = true }
    }

    fun delete(id: Long) {
        active.remove(id)?.cancel()
        val rec = byId(id) ?: return
        if (rec.jobId.isNotEmpty()) api.scope.launch { api.cancelJob(rec.jobId) }
        if (rec.localFile.isNotEmpty()) { try { File(rec.localFile).delete() } catch (_: Exception) {} }
        /* 自动缓存后随时可能有下载在飞，删记录要把半截文件也带走 */
        try { videoFile(id).delete() } catch (_: Exception) {}
        framesDir(rec.id).deleteRecursively()
        synchronized(list) { list.removeAll { it.id == id } }
        emit()
        saveAsync()
    }

    fun clearAllCache() {
        for (r in synchronized(list) { list.toList() }) deleteLocal(r.id)
        File(context.filesDir, "videos").deleteRecursively()
    }

    fun usageBytes(): Long = synchronized(list) { list.sumOf { it.localSize } }

    fun framesDir(id: Long): File = File(File(context.filesDir, "frames"), id.toString())
    fun frameFile(id: Long, t: Long): File = File(framesDir(id), "$t.jpg")
    fun videoFile(id: Long): File = File(File(context.filesDir, "videos"), "$id.mp4")

    companion object {
        fun fmtSize(b: Long): String = when {
            b >= (1L shl 30) -> "%.2f GB".format(b / 1073741824.0)
            b >= (1L shl 20) -> "%.1f MB".format(b / 1048576.0)
            b > 0 -> "%.0f KB".format(b / 1024.0)
            else -> "—"
        }

        fun fmtDur(sec: Long): String {
            val s = if (sec < 0) 0 else sec
            val h = s / 3600; val m = (s % 3600) / 60; val ss = s % 60
            return if (h > 0) "%d:%02d:%02d".format(h, m, ss) else "%02d:%02d".format(m, ss)
        }
    }
}
