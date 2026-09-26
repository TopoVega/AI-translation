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
