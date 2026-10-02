package com.local.ai.take.you.to.watch.videos.net

import com.local.ai.take.you.to.watch.videos.data.Ai
import com.local.ai.take.you.to.watch.videos.data.AiMinutes
import com.local.ai.take.you.to.watch.videos.data.Prefs
import com.local.ai.take.you.to.watch.videos.data.Segment
import kotlinx.coroutines.delay
import org.json.JSONObject

/* 手机上的 AI 有两条路：直连大模型，或经电脑中转。
   两条路的返回形状一样，所以把选择收在这里，界面只管问"能不能用、为什么不能用"。 */
enum class AiSrc { DIRECT, PC, OFF }

data class AiMode(val src: AiSrc, val model: String, val why: String)

object AiHub {
    /* 手机上的东西容易被连点，而这条路上没有电脑侧那道日配额闸门 */
    const val DAY_LIMIT = 100

    fun cfg(prefs: Prefs): AiCfg = AiCfg(
        base = prefs.aiBase,
        key = prefs.aiKey,
        model = prefs.aiModel.ifEmpty { "glm-4-air" }
    )

    fun directReady(prefs: Prefs): Boolean = prefs.aiDirectOn && cfg(prefs).enabled

    suspend fun mode(prefs: Prefs, api: Api): AiMode {
        if (prefs.aiDirectOn) {
            val c = cfg(prefs)
            return if (c.enabled) AiMode(AiSrc.DIRECT, c.model, "")
            else AiMode(AiSrc.OFF, "", "已开启手机直连，但接口地址或 Key 还没填完整。")
        }
        val j = try { api.aiStatus() } catch (e: Exception) { null }
            ?: return AiMode(AiSrc.OFF, "", "连不上电脑端的 AI 服务。请确认电脑上的「AI带你看视频」正在运行，" +
                "并且是在本次更新之后重启过的（旧进程没有 AI 接口）。")
        return if (j.optBoolean("enabled")) AiMode(AiSrc.PC, j.optString("model"), "")
        else AiMode(AiSrc.OFF, "", "电脑端还没配置大模型：在电脑端「设置 → AI 纪要 / 问答」里填写接口地址与 Key，" +
            "或在下面开启手机直连。")
    }

    /* 设置页的"测试并保存"：真的发一次最小请求，别只看字段填没填 */
    suspend fun testDirect(cfg: AiCfg): String {
        val (text, usage) = chat(
            cfg,
            listOf("system" to "只回复四个字：连接成功", "user" to "连接测试"),
            maxTokens = 32, temperature = 0.0
        )
        val tok = usage.optInt("total_tokens")
        return text.take(24) + if (tok > 0) "（本次 $tok tokens）" else ""
    }

    private fun guardDay(prefs: Prefs) {        val n = prefs.aiCallsToday()
        if (n >= DAY_LIMIT) throw AiError("今天手机直连已调用 $n 次，达到 $DAY_LIMIT 次上限。" +
            "可在设置里关掉「手机直连」改走电脑，明天自动恢复。")
    }

    suspend fun minutes(
        prefs: Prefs, api: Api,
        transcript: String, durationSec: Long, segments: List<Segment>, force: Boolean,
        onProgress: (percent: Int, stage: String) -> Unit
    ): AiMinutes {
        if (prefs.aiDirectOn) {
            guardDay(prefs)
            val m = generateMinutes(cfg(prefs), transcript, durationSec.toInt()) { done, total, stage ->
                onProgress(if (total <= 0) 0 else done * 100 / total, stage)
            }
            prefs.aiCallUsed()
            return m
        }
        return minutesViaPc(api, transcript, durationSec, segments, force, onProgress)
    }

    private suspend fun minutesViaPc(
        api: Api, transcript: String, durationSec: Long, segments: List<Segment>, force: Boolean,
        onProgress: (percent: Int, stage: String) -> Unit
    ): AiMinutes {
        val j = api.aiMinutes(transcript, durationSec, segments, force)
        val jobId = j.optString("job")
        if (!j.optBoolean("async") || jobId.isEmpty()) return fromJson(j)
        /* 长文本在电脑上跑 map-reduce：这里轮询真实百分比，界面不需要知道是哪条路 */
        repeat(300) {
            delay(1200)
            val s = api.aiMinutesStatus(jobId) ?: return@repeat
            onProgress(s.optInt("percent"), s.optString("stage"))
            when (s.optString("status")) {
                "done" -> return fromJson(s.optJSONObject("result") ?: throw AiError("服务端没带回纪要"))
                "error" -> throw AiError(s.optString("error", "生成失败"))
            }
        }
        throw AiError("电脑上生成超时，请稍后重试")
    }

    private fun fromJson(o: JSONObject): AiMinutes =
        Ai.parseMinutes(o.toString()) ?: throw AiError("纪要数据无法解析，请重新生成")

    suspend fun ask(
        prefs: Prefs, api: Api,
        question: String, transcript: String, durationSec: Long, segments: List<Segment>,
        minutesJson: String, history: List<Pair<String, String>>
    ): AiReply {
        if (prefs.aiDirectOn) {
            guardDay(prefs)
            val r = ask(
                cfg(prefs), question, transcript, segments,
                Ai.parseMinutes(minutesJson), durationSec.toInt(), history
            )
            prefs.aiCallUsed()
            return r
        }
        val j = api.aiAsk(question, transcript, durationSec, segments, minutesJson, history)
        val cites = ArrayList<Int>()
        j.optJSONArray("cites")?.let { a ->
            for (i in 0 until a.length()) cites.add(a.optJSONObject(i)?.optInt("at") ?: 0)
        }
        return AiReply(j.optString("answer"), cites, j.optBoolean("global"), j.optString("model"))
    }
}
