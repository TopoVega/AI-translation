package com.local.ai.take.you.to.watch.videos.data

import com.google.gson.Gson
import com.google.gson.reflect.TypeToken
import java.io.File

/* 转写分段（服务端 /api/jobs/status 的 result.segments） */
data class Segment(
    var start: Double = 0.0,
    var end: Double = 0.0,
    var text: String = ""
)

/* ---------- 存量记录的 fullText 修复 ----------
   旧版服务端把 180 秒一段的转写文本直接串起来，却没给每段内部的时间戳加段起点偏移，
   于是 fullText 里的时间每 180 秒回退一次：一条 33 分钟的视频回退 10 次，
   末句"我们下个视频见"标着 149 秒。服务端已修，但手机上落盘的旧记录仍是坏的，
   而 AI 纪要吃的就是这份文本。segments 是绝对时间、没被污染，所以能就地重建。 */
private val TS_RE = Regex("\\[(\\d+(?:\\.\\d+)?)\\]")

fun timestampsReset(text: String): Boolean {
    var prev = -1.0
    for (m in TS_RE.findAll(text)) {
        val v = m.groupValues[1].toDoubleOrNull() ?: continue
        if (v < prev - 1) return true
        prev = v
    }
    return false
}

fun rebuildFullText(segs: List<Segment>): String =
    segs.joinToString("\n") { "[" + it.start + "][" + it.end + "]" + it.text }

/* 一条视频记录：下载 + 转写 + 本地缓存 三段生命周期都落在它身上 */
data class Record(
    var id: Long = 0,
    var name: String = "",
    var desc: String = "",
    var time: String = "",          // 展示用导入时间
    var duration: Long = 0,         // 秒
    var sizeBytes: Long = 0,        // 电脑端文件大小（未知为 0）
    var mediaKey: String = "",      // 电脑端 /media/<key>，转写与流式播放都用它
    var localFile: String = "",     // 手机缓存绝对路径（空 = 未缓存）
    var localSize: Long = 0,
    var caching: Boolean = false,
    var cacheSkipped: Boolean = false,  // 用户主动清过缓存：自动缓存不再把它下回来
    var frames: MutableList<Long> = mutableListOf(),       // 关键帧时间戳（秒），文件在 filesDir/frames/<id>/
    var transcript: MutableList<Segment> = mutableListOf(),
    var fullText: String = "",
    var minutesJson: String = "",     // 电脑端大模型生成的纪要原文（空 = 还没生成）
    var aiModel: String = "",         // 记要是哪个模型写的，换模型后 UI 上要能看出来
    var dlJobId: String = "",       // 下载任务
    var jobId: String = "",         // 转写任务
    var state: String = St.DOWNLOADING,
    var stage: String = "",
    var dlPercent: Int = 0,         // 下载阶段进度（电脑 yt-dlp）
    var trPercent: Int = 0,         // 转写阶段进度（电脑 GPU）
    var done: Int = 0,
    var total: Int = 0,
    var error: String = ""
) {
    /* 整条流水线对外只有一个进度条：下载占前 30%、转写占后 70%。
       两个阶段各用一个 0~100 的原始值，合成后只进不退——
       若共用一个 percent，下载走满 100% 会被转写阶段的 2% 拽回去，看着像卡死。 */
    val overallPercent: Int
        get() = when {
            state == St.DONE -> 100
            state == St.DOWNLOADING -> 2 + dlPercent * 28 / 100
            else -> 30 + trPercent * 70 / 100
        }
}

object St {
    const val DOWNLOADING = "downloading"
    const val QUEUED = "queued"
    const val RUNNING = "running"
    const val DONE = "done"
    const val ERROR = "error"
    const val ABORTED = "aborted"
}

/* ---------- 电脑端大模型返回的纪要 ----------
   字段与 web/ai.js 的 normalizeMinutes 一一对应；服务端已经把不可信的时间戳段落丢掉了，
   这里只负责读，不再二次校验。 */
data class AiSection(val at: Int = 0, val heading: String = "", val text: String = "")

data class AiMinutes(
    val title: String = "",
    val summary: String = "",
    val points: List<String> = emptyList(),
    val keywords: List<String> = emptyList(),
    val sections: List<AiSection> = emptyList()
) {
    fun isEmpty() = title.isEmpty() && summary.isEmpty() && points.isEmpty() && sections.isEmpty()
}

object Ai {
    /* 老版本记录没有 minutesJson，或模型中途改了返回结构：解析不出来就当作没有，
       绝不让详情页因为一段脏 JSON 崩掉。 */
    fun parseMinutes(raw: String): AiMinutes? {
        if (raw.isBlank()) return null
        return try {
            Gson().fromJson(raw, AiMinutes::class.java)?.takeIf { !it.isEmpty() }
        } catch (e: Exception) { null }
    }
}

object Json {
    val gson = Gson()
    private val recordListType = object : TypeToken<MutableList<Record>>() {}.type

    fun loadRecords(f: File): MutableList<Record> {
        return try {
            if (!f.exists()) mutableListOf()
            else gson.fromJson<MutableList<Record>>(f.readText(), recordListType) ?: mutableListOf()
        } catch (e: Exception) {
            mutableListOf()
        }
    }

    fun saveRecords(f: File, list: List<Record>) {
        try {
            f.parentFile?.mkdirs()
            f.writeText(gson.toJson(list))
        } catch (e: Exception) {
            // 持久化失败不阻断流程，下次变更会再尝试
        }
    }
}
