package com.local.ai.take.you.to.watch.videos.ui

import com.local.ai.take.you.to.watch.videos.data.Segment

/* 转写展示行：按标点切分长段、剥离 [S01] 说话人标签（标签只剥不显示） */
data class TRow(val t: Double, val text: String)

private val SPEAKER_RE = Regex("^\\[?(S\\d{2,3})\\]?\\s*")

fun buildRows(segs: List<Segment>): List<TRow> {
    val out = ArrayList<TRow>()
    for (seg in segs) {
        val txt = seg.text.trim()
        if (txt.isEmpty()) continue
        val m = SPEAKER_RE.find(txt)
        var body = if (m != null) txt.substring(m.range.last + 1).trim() else txt
        if (body.isEmpty()) body = txt
        val chunks = splitChunks(body)
        val start = seg.start
        val span = maxOf(1.0, seg.end - seg.start)
        /* 按字数比例分配时间戳，比按行号均分更接近真实说话节奏 */
        var acc = 0
        for (ch in chunks) {
            out.add(TRow(start + span * acc / body.length, ch))
            acc += ch.length
        }
    }
    return out
}

private val PUNCT = "。！？!?；;，,、…"

/* 一行不超过 15 字，遇到逗号或句号就可以断；
   若一句话迟迟没有标点，宁可让这一行长下去也不从中间剁开——从中间剁开会读不通。
   超长又不带标点的极端情况由 MAX_HARD 兜底，避免一整段挤成一行。 */
private const val LINE_MAX = 15
private const val LINE_HARD_MAX = 40

fun splitChunks(text: String, maxLen: Int = LINE_MAX): List<String> {
    if (text.isEmpty()) return listOf(text)
    val parts = ArrayList<String>()
    val cur = StringBuilder()
    for (ch in text) {
        cur.append(ch)
        if (PUNCT.contains(ch)) { parts.add(cur.toString()); cur.setLength(0) }
    }
    if (cur.isNotEmpty()) parts.add(cur.toString())

    val chunks = ArrayList<String>()
    var buf = ""
    for (p in parts) {
        if (buf.isNotEmpty() && buf.length + p.length > maxLen) { chunks.add(buf); buf = "" }
        if (p.length > maxLen) {
            /* 一句话没讲完：保留整句，只在硬上限处才强切 */
            if (buf.isNotEmpty()) { chunks.add(buf); buf = "" }
            if (p.length > LINE_HARD_MAX) {
                var rest = p
                while (rest.length > LINE_HARD_MAX) { chunks.add(rest.substring(0, LINE_HARD_MAX)); rest = rest.substring(LINE_HARD_MAX) }
                buf = rest
            } else buf = p
        } else buf += p
    }
    if (buf.isNotEmpty()) chunks.add(buf)
    return chunks
}

fun fmtClock(sec: Double): String {
    val s = sec.toLong().coerceAtLeast(0)
    val m = s / 60; val ss = s % 60
    return "%02d:%02d".format(m, ss)
}

/* ---------- 纪要与问答（与桌面版同一套本地算法） ---------- */
private val STOP_WORDS = setOf(
    "我们", "这个", "那个", "然后", "但是", "因为", "所以", "可以", "他们", "一个",
    "什么", "就是", "还是", "已经", "现在", "其实", "可能", "大家", "如果", "一下",
    "没有", "这边", "今天", "觉得", "应该", "关于", "进行", "的话", "一些", "非常",
    "很多", "问题", "时候", "而且", "或者", "这样", "那样", "对于", "通过", "以及"
)

fun splitSents(text: String): List<String> =
    text.split(Regex("[。！？!?；;\\n]+")).map { it.trim() }.filter { it.length > 4 }

fun keywords(text: String, n: Int): List<String> {
    val freq = LinkedHashMap<String, Int>()
    Regex("[\\u4e00-\\u9fa5]{2,4}").findAll(text).forEach {
        if (it.value !in STOP_WORDS) freq[it.value] = (freq[it.value] ?: 0) + 1
    }
    return freq.entries.sortedByDescending { it.value }.take(n).map { it.key }
}

fun aiAnswer(q: String, fullText: String): String {
    if (fullText.isEmpty()) return "暂无转写内容，等电脑转写完成后再来提问。"
    val sents = splitSents(fullText)
    /* 不拿"什么"当总结信号：像"交越失真是什么"这种局部问题会被误判成整片摘要 */
    if (listOf("总结", "要点", "摘要", "讲了什么").any { q.contains(it) }) {
        return "本篇要点：\n" + sents.take(5).joinToString("\n") { "· $it" }
    }
    val keys = Regex("[\\u4e00-\\u9fa5]{2,3}").findAll(q).map { it.value }.toList().take(5)
    val hits = sents.filter { s -> keys.any { s.contains(it) } }.take(3)
    return if (hits.isNotEmpty()) "根据转写原文找到相关内容：\n" + hits.joinToString("\n") { "· $it" }
    else "未在转写原文中找到直接相关内容（当前为本地关键词检索）。"
}

/* ---------- AI 引用 ----------
   模型偶尔会编一个时间戳。电脑端吸附不上真实段起点时会保留文字但不写进 cites，
   所以这里只允许 cites 里的秒数变成可点击的跳转——点了会跳到无关内容的链接，不如不给。 */
data class CiteSeg(val text: String, val seekSec: Int?)

private val CITE_RE = Regex("\\[(\\d{1,2}):(\\d{2})(?::(\\d{2}))?]")

fun splitCites(text: String, allowed: Set<Int>): List<CiteSeg> {
    val out = ArrayList<CiteSeg>()
    var last = 0
    for (m in CITE_RE.findAll(text)) {
        if (m.range.first > last) out.add(CiteSeg(text.substring(last, m.range.first), null))
        val g = m.groupValues
        val sec = if (g[3].isNotEmpty()) g[1].toInt() * 3600 + g[2].toInt() * 60 + g[3].toInt()
        else g[1].toInt() * 60 + g[2].toInt()
        out.add(CiteSeg(g[0], if (sec in allowed) sec else null))
        last = m.range.last + 1
    }
    if (last < text.length) out.add(CiteSeg(text.substring(last), null))
    return out
}
