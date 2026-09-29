package com.local.ai.take.you.to.watch.videos.net

import com.local.ai.take.you.to.watch.videos.data.AiMinutes
import com.local.ai.take.you.to.watch.videos.data.AiSection
import com.local.ai.take.you.to.watch.videos.data.Segment
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

/* 手机端直连大模型的内核，与 web/ai.js 一一对应。
   两份实现最大的风险是 prompt 漂移，所以：
   ① 提示词常量集中放在本文件底部，并标出 JS 里的对应行；
   ② app/src/test 下的 AiKernelTest 会读 web/ai.js 比对提示词原文——
      只改一边就会测挂，而不是等到纪要长出两个样子才发现。 */

data class AiCfg(
    val base: String = "",
    val key: String = "",
    val model: String = "glm-4-air",
    val fastModel: String = "",
    val maxInChars: Int = 18000
) {
    val enabled: Boolean get() = base.isNotEmpty() && key.isNotEmpty()
    val chatModel: String get() = fastModel.ifEmpty { model }
}

class AiError(message: String) : Exception(message)

/* 与 JS 端 chat() 对应。不跟随重定向：跟随等于把请求交给别人指定的地址 */
private val http = OkHttpClient.Builder()
    .connectTimeout(15, TimeUnit.SECONDS)
    .readTimeout(180, TimeUnit.SECONDS)
    .followRedirects(false)
    .followSslRedirects(false)
    .build()

private val JSON_MT = "application/json".toMediaType()

internal suspend fun chat(
    cfg: AiCfg,
    messages: List<Pair<String, String>>,
    maxTokens: Int = 2000,
    temperature: Double = 0.2,
    wantJson: Boolean = false,
    model: String = ""
): Pair<String, JSONObject> {
    if (!cfg.enabled) throw AiError("尚未填写大模型接口地址与 Key")
    val body = JSONObject()
        .put("model", model.ifEmpty { cfg.model })
        .put("messages", JSONArray().apply {
            messages.forEach { (role, text) -> put(JSONObject().put("role", role).put("content", text)) }
        })
        .put("temperature", temperature)
        /* 预算给宽：推理模型会先吃掉一大截 reasoning token 才出正文 */
        .put("max_tokens", maxTokens)
    if (wantJson) body.put("response_format", JSONObject().put("type", "json_object"))

    val req = Request.Builder()
        .url(cfg.base.trimEnd('/') + "/chat/completions")
        .header("Authorization", "Bearer " + cfg.key)
        .post(body.toString().toRequestBody(JSON_MT))
        .build()
    val raw = withContext(Dispatchers.IO) {
        try {
            http.newCall(req).execute().use { r ->
                val txt = r.body?.string() ?: "{}"
                if (r.code in 300..399) throw AiError("接口返回重定向（${r.code}），已按安全策略拒绝")
                if (!r.isSuccessful) {
                    val j = try { JSONObject(txt) } catch (e: Exception) { JSONObject() }
                    val err = j.optJSONObject("error")
                    val msg = err?.optString("message").orEmpty().ifEmpty {
                        err?.optString("msg").orEmpty()
                    }.ifEmpty { j.optString("msg") }.ifEmpty { j.optString("message") }
                        .ifEmpty { txt.take(120) }
                    throw AiError(
                        when (r.code) {
                            401, 403 -> "Key 或模型权限不对（$msg）"
                            429 -> "触发接口限流或额度不足（$msg）"
                            else -> "接口返回错误 $r.code：$msg"
                        }
                    )
                }
                txt
            }
        } catch (e: AiError) {
            throw e
        } catch (e: IOException) {
            throw AiError("请求大模型接口失败：" + (e.message ?: e.javaClass.simpleName))
        }
    }
    val j = try { JSONObject(raw) } catch (e: Exception) { JSONObject() }
    val message = j.optJSONArray("choices")?.optJSONObject(0)?.optJSONObject("message") ?: JSONObject()
    val text = message.optString("content").trim()
    if (text.isEmpty()) {
        val rt = j.optJSONObject("usage")?.optJSONObject("completion_tokens_details")?.optInt("reasoning_tokens") ?: 0
        throw AiError(
            if (rt > 0) "模型只产出了思考内容（$rt reasoning token）没有正文。请改用非推理模型（如 glm-4-air）"
            else "模型返回了空内容，请重试或更换模型"
        )
    }
    return text to (j.optJSONObject("usage") ?: JSONObject())
}

/* ============================ 解析（对应 ai.js:232-288） ============================ */
/* 实测：即使 prompt 里写明"不要 markdown 代码块"，模型仍会回 ```json ... ``` */
internal fun extractJSON(text: String): JSONObject? {
    val s = text.trim()
    val fenced = Regex("```(?:json)?\\s*([\\s\\S]*?)```", RegexOption.IGNORE_CASE).find(s)
    val body = (fenced?.groupValues?.get(1) ?: s).trim()
    JSONObjectOrNull(body)?.let { return it }
    val a = body.indexOf('{')
    val b = body.lastIndexOf('}')
    if (a >= 0 && b > a) JSONObjectOrNull(body.substring(a, b + 1))?.let { return it }
    return null
}

private fun JSONObjectOrNull(s: String): JSONObject? = try { JSONObject(s) } catch (e: Exception) { null }

/* 实测：要求秒数，模型常回 "00:12"；也见过 "0:12" / 12 / "12"。
   与 JS 侧同理：负数不夹成 0，交给 normalizeMinutes 的 at < 0 丢掉。 */
internal fun toSeconds(v: Any?): Int? {
    if (v == null || v == JSONObject.NULL) return null
    if (v is Number) return Math.round(v.toDouble()).toInt()
    val s = v.toString().trim()
    if (s.isEmpty()) return null
    if (Regex("^\\d+(\\.\\d+)?$").matches(s)) return Math.round(s.toDouble()).toInt()
    Regex("^(\\d+):(\\d{1,2}):(\\d{1,2})$").find(s)?.let {
        return it.groupValues[1].toInt() * 3600 + it.groupValues[2].toInt() * 60 + it.groupValues[3].toInt()
    }
    Regex("^(\\d+):(\\d{1,2})$").find(s)?.let { return it.groupValues[1].toInt() * 60 + it.groupValues[2].toInt() }
    return null
}

private fun clip(x: Any?, n: Int): String {
    val s = (x?.toString() ?: "").trim()
    return if (s.length > n) s.substring(0, n) + "…" else s
}

private fun strList(v: Any?, max: Int, cap: Int): List<String> {
    val arr = v as? JSONArray ?: return emptyList()
    val out = ArrayList<String>()
    for (i in 0 until arr.length()) {
        val x = arr.opt(i)
        val s = if (x is String) x
        else clip((x as? JSONObject)?.opt("text") ?: (x as? JSONObject)?.opt("name"), cap)
        val c = clip(s, cap)
        if (c.isNotEmpty()) out.add(c)
        if (out.size >= max) break
    }
    return out
}

/* 字段白名单：模型多吐的东西一律不要，免得把任意内容当可信文本渲染出去 */
internal fun normalizeMinutes(obj: JSONObject?, durationSec: Int): AiMinutes? {
    obj ?: return null
    val title = clip(obj.opt("title"), 60)
    val summary = clip(obj.opt("summary"), 800)
    val points = strList(obj.opt("points"), 10, 300)
    val keywords = strList(obj.opt("keywords"), 16, 40)
    val sections = ArrayList<AiSection>()
    (obj.opt("sections") as? JSONArray)?.let { arr ->
        for (i in 0 until arr.length()) {
            val raw = arr.optJSONObject(i) ?: continue
            val at = toSeconds(if (raw.opt("at") != null && raw.opt("at") != JSONObject.NULL) raw.opt("at") else raw.opt("time"))
            val text = clip(raw.opt("text") ?: raw.opt("content"), 600)
            val heading = clip(raw.opt("heading") ?: raw.opt("title"), 80)
            if (text.isEmpty() && heading.isEmpty()) continue
            /* 时间戳不可信就丢掉这一段，而不是画到不存在的位置上 */
            if (at == null || at < 0 || (durationSec > 0 && at > durationSec + 5)) continue
            sections.add(AiSection(at, heading, text))
        }
    }
    sections.sortBy { it.at }
    if (title.isEmpty() && summary.isEmpty() && points.isEmpty() && sections.isEmpty()) return null
    return AiMinutes(title, summary, points, keywords, sections)
}

/* ============================ 分块（对应 ai.js:301-330） ============================ */
private const val CHUNK_OVERLAP_CHARS = 60   // 块间只回带一小截，够缝合上下文，又不会吃掉整块预算

/* 保证：返回的每一块长度都 ≤ maxChars。
   分块器一旦超限，map-reduce 就等于没做，所以这条不变量比"切得漂亮"更重要。 */
internal fun chunkTranscript(text: String, maxChars: Int): List<String> {
    val lines = ArrayList<String>()
    for (raw0 in text.split(Regex("\\r?\\n"))) {
        val raw = raw0.trim()
        if (raw.isEmpty()) continue
        if (raw.length <= maxChars) { lines.add(raw); continue }
        /* 整段没有换行时（有的上游把转写拼成一行）按标点或硬长度强拆 */
        var buf = ""
        for (ch in raw) {
            buf += ch
            if (buf.length >= maxChars || "。！？!?；;，,".contains(ch)) { lines.add(buf); buf = "" }
        }
        if (buf.isNotEmpty()) lines.add(buf)
    }
    val chunks = ArrayList<String>()
    var cur = ""
    var tail = ""
    for (line in lines) {
        if (cur.isNotEmpty() && cur.length + line.length + 1 > maxChars) {
            chunks.add(cur)
            cur = if (tail.isNotEmpty() && tail.length + line.length + 1 <= maxChars) "$tail\n$line" else line
        } else {
            cur = if (cur.isEmpty()) line else "$cur\n$line"
        }
        tail = ("$tail\n$line").takeLast(CHUNK_OVERLAP_CHARS)
    }
    if (cur.isNotEmpty()) chunks.add(cur)
    return if (chunks.isEmpty()) listOf(text.take(maxChars)) else chunks
}

/* ============================ 纪要（对应 ai.js:332-382） ============================ */
internal suspend fun generateMinutes(
    cfg: AiCfg,
    transcript: String,
    durationSec: Int,
    onProgress: (done: Int, total: Int, stage: String) -> Unit
): AiMinutes {
    val t = transcript.trim()
    if (t.length < 40) throw AiError("转写内容太短，还不足以生成纪要")
    if (t.length <= cfg.maxInChars) {
        onProgress(0, 1, "正在通读全文…")
        val (text) = chat(
            cfg,
            listOf("system" to MINUTES_SYS, "user" to ("转写文本：\n" + t)),
            maxTokens = 2200, wantJson = true
        )
        return normalizeMinutes(extractJSON(text), durationSec)
            ?: throw AiError("模型没有返回可解析的 JSON，请重试或更换模型")
    }
    val parts = chunkTranscript(t, cfg.maxInChars)
    val partials = ArrayList<AiMinutes>()
    for (i in parts.indices) {
        onProgress(i, parts.size + 1, "分段小结 ${i + 1}/${parts.size}…")
        val (text) = chat(
            cfg,
            listOf("system" to MAP_SYS, "user" to ("第 ${i + 1}/${parts.size} 段转写：\n" + parts[i])),
            maxTokens = 1200, wantJson = true
        )
        normalizeMinutes(extractJSON(text), 0)?.let { partials.add(it) }
    }
    if (partials.isEmpty()) throw AiError("分段小结全部失败，未能生成纪要")
    onProgress(parts.size, parts.size + 1, "正在合并成完整纪要…")
    /* 与 ai.js 同步：digest 必须带上各段已解析出的真实时间戳，
       否则合并阶段没有真值可抄，会把整片时间轴编成开头几分钟的均匀假象 */
    val digest = partials.joinToString("\n\n") { p ->
        "【${p.title.ifEmpty { "片段" }}】${p.summary}\n" + p.points.joinToString("\n") { "· $it" } +
            "\n本段真实时间戳：\n" + p.sections.joinToString("\n") { "[${fmtTs(it.at)}] ${it.heading} ${it.text}" }
    }
    val (r2) = chat(
        cfg,
        listOf(
            "system" to (MINUTES_SYS + "sections 的 at 只能从上面各段已给出的时间戳里选，一个字都不要新编。"),
            "user" to ("下面是一部长视频的分段小结，请合并成一份完整、不重复的纪要：\n\n" + digest)
        ),
        maxTokens = 2400, wantJson = true
    )
    val minutes = normalizeMinutes(extractJSON(r2), durationSec)
        ?: throw AiError("合并阶段没有返回可解析的 JSON")
    /* 时间轴不让合并阶段重写：各段的 at 是从原文抄来的真值且天然覆盖全片。
       实测 33 分钟视频里，各段交出 16 段真时间戳，"归纳"一次只剩 2 段。
       合并阶段的用处是 title/summary/points/keywords 这些跨段信息。 */
    return minutes.copy(sections = mergeSections(partials.flatMap { it.sections }, 10))
}

/* 各段时间轴合并：按 at 去重、升序，超上限时均匀抽样且必须保留末段。
   与 ai.js 的 mergeSections 同规则——"取前 N 段"会让 33 分钟视频的时间轴停在前 3 分钟。 */
internal fun mergeSections(list: List<AiSection>, cap: Int): List<AiSection> {
    val uniq = list.sortedBy { it.at }.distinctBy { it.at }
    if (cap <= 0 || uniq.size <= cap) return uniq
    val step = Math.ceil(uniq.size.toDouble() / cap).toInt().coerceAtLeast(1)
    val out = ArrayList<AiSection>()
    var i = 0
    while (i < uniq.size) { out.add(uniq[i]); i += step }
    if (out.lastOrNull() !== uniq.last()) out.add(uniq.last())
    return out.take(cap)
}

/* ============================ 问答（对应 ai.js:384-486） ============================ */
private val STOP_WORDS = setOf(
    "我们", "这个", "那个", "然后", "但是", "因为", "所以", "可以", "他们", "一个",
    "什么", "就是", "还是", "已经", "现在", "其实", "可能", "大家", "如果", "一下",
    "没有", "这边", "今天", "觉得", "应该", "关于", "进行", "的话", "一些", "非常",
    "很多", "问题", "时候", "而且", "或者", "这样", "那样", "对于", "通过", "以及",
    "请问", "怎么", "哪些", "有没有", "是不是"
)
private val GLOBAL_HINTS = listOf(
    "整体", "总结", "要点", "摘要", "讲了什么", "说什么", "主要内容", "中心思想", "概括", "想表达", "大概"
)

internal fun isGlobalQuestion(q: String): Boolean = GLOBAL_HINTS.any { q.contains(it) }

private fun keysOf(q: String): List<String> {
    val cn = Regex("[一-龥]{2,4}").findAll(q).map { it.value }.filter { it !in STOP_WORDS }.toList()
    val en = Regex("[A-Za-z]{2,}").findAll(q).map { it.value.lowercase() }.toList()
    return (cn + en).distinct().take(8)
}

/* 局部问题的召回：字面命中密度打分，前后各扩一段补语境。够用且零额外成本 */
internal fun recall(segments: List<Segment>, question: String, k: Int = 12): List<Segment> {
    val keys = keysOf(question)
    if (keys.isEmpty() || segments.isEmpty()) return emptyList()
    val scored = segments.mapIndexed { i, s -> i to keys.sumOf { if (s.text.contains(it)) it.length else 0 } }
    val picked = sortedSetOf<Int>()
    scored.filter { it.second > 0 }.sortedByDescending { it.second }.take(k).forEach { (i, _) ->
        for (j in intArrayOf(i - 1, i, i + 1)) if (j in segments.indices) picked.add(j)
    }
    return picked.map { segments[it] }
}

private fun fmtTs(sec: Int): String {
    val s = maxOf(0, sec)
    return "%02d:%02d".format(s / 60, s % 60)
}

/* 模型写时间戳并不老实：让它用 [mm:ss]，它会把 20 秒写成 [20:00]（解析出来是 20 分钟）。
   先按字面值吸附到 ±12 秒内的真实段起点；吸不上且秒位是 00 时，才按"秒被敲进分位"救一次。
   两条都对不上就把超链接拆掉——留个裸文本可以，绝不能编出一个点了会跳到无关内容的假时间点。 */
private const val CITE_TOL_SEC = 12

internal data class Cited(val text: String, val cites: List<Int>)

internal fun repairCites(text: String, starts: List<Int>, durationSec: Int): Cited {
    if (starts.isEmpty()) return Cited(text, emptyList())
    val nearest = { v: Int -> starts.minByOrNull { kotlin.math.abs(it - v) } ?: starts.first() }
    val inRange = { at: Int -> durationSec <= 0 || at <= durationSec + 5 }
    val cites = ArrayList<Int>()
    val fixed = Regex("\\[(\\d{1,2}):(\\d{2})(?::(\\d{2}))?]").replace(text) { m ->
        val g = m.groupValues
        val three = g[3].isNotEmpty()
        val raw = if (three) g[1].toInt() * 3600 + g[2].toInt() * 60 + g[3].toInt() else g[1].toInt() * 60 + g[2].toInt()
        val primary = nearest(raw)
        if (kotlin.math.abs(primary - raw) <= CITE_TOL_SEC && inRange(primary)) {
            if (primary !in cites) cites.add(primary)
            return@replace "[" + fmtTs(primary) + "]"
        }
        val swapped = g[1].toInt()
        if (!three && g[2] == "00" && durationSec > 0 && raw > durationSec + 5 && swapped < 60) {
            val fb = nearest(swapped)
            if (kotlin.math.abs(fb - swapped) <= CITE_TOL_SEC && inRange(fb)) {
                if (fb !in cites) cites.add(fb)
                return@replace "[" + fmtTs(fb) + "]"
            }
        }
        /* 吸附不上：保留文字，不给链接 */
        " " + m.value.trim()
    }
    return Cited(fixed, cites.sorted())
}

data class AiReply(val answer: String, val cites: List<Int>, val global: Boolean, val model: String)

internal suspend fun ask(
    cfg: AiCfg,
    question: String,
    transcript: String,
    segments: List<Segment>,
    minutes: AiMinutes?,
    durationSec: Int,
    history: List<Pair<String, String>>
): AiReply {
    val q = question.trim()
    if (q.isEmpty()) throw AiError("请输入问题")
    val global = isGlobalQuestion(q)
    val context = ArrayList<String>()
    val label: String
    if (global) {
        label = "整片纪要"
        if (minutes != null && !minutes.isEmpty()) {
            minutes.summary.let { if (it.isNotEmpty()) context.add("摘要：" + it) }
            if (minutes.points.isNotEmpty()) context.add("要点：\n" + minutes.points.joinToString("\n") { "· $it" })
            if (minutes.sections.isNotEmpty()) context.add(
                "时间轴：\n" + minutes.sections.joinToString("\n") {
                    "[${fmtTs(it.at)}] ${it.heading} ${it.text}"
                }
            )
        } else if (transcript.isNotEmpty()) {
            context.add(transcript.take(cfg.maxInChars))
        }
    } else {
        label = "相关原文片段"
        val hits = recall(segments, q)
        if (hits.isNotEmpty()) {
            context.add(hits.joinToString("\n") {
                "[${fmtTs(it.start.toInt())}] " + it.text.replace(Regex("^\\[?S\\d{2,3}\\]?"), "")
            })
        } else if (transcript.isNotEmpty()) {
            context.add(transcript.take(4000))
        }
    }
    if (context.joinToString("").trim().isEmpty()) throw AiError("还没有可回答的转写内容")
    val messages = ArrayList<Pair<String, String>>()
    messages.add("system" to askSys(label))
    history.takeLast(4).forEach { (role, text) ->
        if ((role == "user" || role == "ai") && text.isNotEmpty())
            messages.add((if (role == "user") "user" else "assistant") to text.take(600))
    }
    messages.add("user" to ("【$label】\n" + context.joinToString("\n") + "\n\n问题：$q"))
    val (text, _) = chat(messages = messages, cfg = cfg, model = cfg.chatModel, maxTokens = 900)
    val starts = segments.map { Math.round(it.start).toInt() }.filter { it >= 0 }
    val repaired = repairCites(text, starts, durationSec)
    return AiReply(repaired.text, repaired.cites, global, cfg.model)
}

/* ============================ 提示词（必须与 ai.js 逐字一致） ============================ */
/* 对应 ai.js:291-299 的 MINUTES_SYS / MAP_SYS */
internal const val MINUTES_SYS =
    "你是视频纪要助手。只依据用户给出的转写文本回答，禁止补充转写里没有的外部知识。" +
        "拿不准就留空数组，绝不编造人名、数字、结论。" +
        "严格只输出一个 JSON 对象，不要 markdown 代码块，不要任何解释文字。" +
        "JSON 结构：{\"title\":\"≤20字主题\",\"summary\":\"≤120字摘要\",\"points\":[\"要点(3-6条)\"]," +
        "\"sections\":[{\"at\":秒数,\"heading\":\"≤12字小标题\",\"text\":\"该段内容\"}],\"keywords\":[\"关键词\"]}" +
        "sections 的 at 必须取自转写里真实出现过的时间戳，按时间升序，取 4-8 段。"

internal const val MAP_SYS = MINUTES_SYS + "这是长视频的一个片段，只总结这个片段本身，title 不要加\"片段\"之类前缀。"

/* 对应 ai.js:421-425 的 askSys() */
internal fun askSys(contextLabel: String): String =
    "你是视频问答助手。只依据下面提供的「$contextLabel」回答问题，禁止编造没出现过的信息。\n" +
        "若所给内容支撑不了答案，直接回答「转写里没有提到」。不要复述问题，不要开场客套。\n" +
        "引用原文时在该句末尾标注时间戳，形如 [03:41]，时间戳必须来自所给内容。回答控制在 300 字内。"
