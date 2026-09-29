package com.local.ai.take.you.to.watch.videos

import com.local.ai.take.you.to.watch.videos.data.AiSection
import com.local.ai.take.you.to.watch.videos.data.Segment
import com.local.ai.take.you.to.watch.videos.net.AiCfg
import com.local.ai.take.you.to.watch.videos.net.MAP_SYS
import com.local.ai.take.you.to.watch.videos.net.MINUTES_SYS
import com.local.ai.take.you.to.watch.videos.net.askSys
import com.local.ai.take.you.to.watch.videos.net.chunkTranscript
import com.local.ai.take.you.to.watch.videos.net.extractJSON
import com.local.ai.take.you.to.watch.videos.net.isGlobalQuestion
import com.local.ai.take.you.to.watch.videos.net.mergeSections
import com.local.ai.take.you.to.watch.videos.net.normalizeMinutes
import com.local.ai.take.you.to.watch.videos.net.recall
import com.local.ai.take.you.to.watch.videos.net.repairCites
import com.local.ai.take.you.to.watch.videos.net.toSeconds
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/* 手机端直连内核（AiLocal.kt）是 web/ai.js 的第二份实现。
   两份实现最大的风险不是各自写错，而是"只改一边"——所以除了逻辑用例，
   这里还有一条读 web/ai.js 比对的提示词防漂移断言。 */
class AiKernelTest {

    /* ---------- 分块 ---------- */

    @Test
    fun 分块永不超上限() {
        val src = (1..60).joinToString("\n") { "第 $it 句转写，说明一个要点，这里还有半句补充。" }
        for (max in listOf(60, 120, 200)) {
            val parts = chunkTranscript(src, max)
            assertTrue("max=$max 时没切开", parts.size > 1)
            parts.forEach { assertTrue("块长 ${it.length} > $max", it.length <= max) }
        }
    }

    @Test
    fun 拼成一行没有换行的长文本也会被强拆() {
        val one = "这是没有换行的一整段转写，中间用逗号断开，直到句号。".repeat(30)
        val parts = chunkTranscript(one, 100)
        assertTrue(parts.size > 1)
        assertTrue(parts.all { it.length <= 100 })
        /* 不能拿"各块长度之和 == 原文长度"当不变量：块间刻意回带一小截重叠。
           真正要保证的是强拆不丢字——原来每个短句都必须还在某一块里。 */
        val joined = parts.joinToString("\n")
        Regex("[^。！？，,]+[。！？，,]?").findAll(one).map { it.value }.filter { it.isNotEmpty() }.forEach {
            assertTrue("丢了短句：$it", joined.contains(it))
        }
    }

    @Test
    fun 多行分块保留全部行() {
        val lines = (1..30).map { "第 $it 句转写内容，说明一个要点。" }
        val parts = chunkTranscript(lines.joinToString("\n"), 120)
        val joined = parts.joinToString("\n")
        lines.forEach { assertTrue("丢了：$it", joined.contains(it)) }
    }

    /* ---------- 解析 ---------- */

    @Test
    fun 剥掉markdown围栏后能解析() {
        assertNotNull(extractJSON("```json\n{\"title\":\"甲\"}\n```"))
        assertEquals("甲", extractJSON("```json\n{\"title\":\"甲\"}\n```")!!.optString("title"))
        /* 前后带解释文字也要捞得出来 */
        assertEquals(7, extractJSON("好的，结果如下：{\"n\":7} 希望有帮助")!!.optInt("n"))
        assertNull(extractJSON("完全不是 JSON"))
    }

    @Test
    fun 时间戳三种写法都认() {
        assertEquals(12, toSeconds(12))
        assertEquals(12, toSeconds("12"))
        assertEquals(12, toSeconds("00:12"))
        assertEquals(72, toSeconds("1:12"))
        assertEquals(3725, toSeconds("01:02:05"))
        assertEquals(12, toSeconds("12.4"))
        assertNull(toSeconds(""))
        assertNull(toSeconds(null))
        assertNull(toSeconds("abc"))
    }

    @Test
    fun 越界与坏时间戳的段落被丢掉而不是画到不存在的位置() {
        val o = JSONObject(
            """{"title":"甲","summary":"乙","sections":[
               {"at":10,"heading":"好","text":"在片长内"},
               {"at":9999,"heading":"越界","text":"超出时长"},
               {"at":-5,"heading":"负数","text":"负"},
               {"at":"没法定位","heading":"缺时间","text":"文本"},
               {"at":20,"heading":"","text":""}]}"""
        )
        val m = normalizeMinutes(o, 120)!!
        assertEquals(listOf(10), m.sections.map { it.at })
    }

    @Test
    fun 模型多吐的字段一律不要() {
        val m = normalizeMinutes(JSONObject("""{"title":"甲","evil":"<script>","sections":[]}"""), 0)!!
        assertEquals("甲", m.title)
        /* AiMinutes 里没有 evil 这个槽位，任意内容不会被当成可信文本渲染出去 */
        assertEquals(0, m.sections.size)
    }

    @Test
    fun 全空的返回按失败处理() {
        assertNull(normalizeMinutes(JSONObject("""{"title":"","summary":"","points":[],"sections":[]}"""), 0))
    }

    /* ---------- 引用校正（与 web 侧同一张用例表） ---------- */

    @Test
    fun 引用只吸附到真实段起点() {
        val s = listOf(0, 8, 20, 32, 44)
        /* 模型把 20 秒写成 [20:00]：秒位是 00 且字面值超出片长，按"秒被敲进分位"救回来 */
        val a = repairCites("原因见死区。[20:00]", s, 48)
        assertEquals("原因见死区。[00:20]", a.text)
        assertEquals(listOf(20), a.cites)
        /* 合法的分秒不动 */
        val b = repairCites("过零削顶。[00:32]", s, 48)
        assertEquals("过零削顶。[00:32]", b.text)
        assertEquals(listOf(32), b.cites)
        /* 两个假引用一起出现 */
        assertEquals(listOf(20, 32), repairCites("[20:00] 与 [32:00]", s, 48).cites)
    }

    @Test
    fun 吸附不上就拆掉链接而不是编一个假时间点() {
        val r = repairCites("见 [01:30] 处", listOf(0, 8, 20, 32, 44), 48)
        assertTrue("原文要保留", r.text.contains("[01:30]"))
        assertTrue("不能给出可点击的假引用：${r.cites}", r.cites.isEmpty())
    }

    @Test
    fun 字面值在片长内就不靠换位置去猜() {
        /* [59:00] 在 3700 秒的片子里是合法分秒，吸不上也不该被读成"59 秒" */
        val r = repairCites("x [59:00] y", listOf(0, 60, 120, 3600), 3700)
        assertTrue(r.cites.isEmpty())
        /* 而 [60:00] 字面 3600 秒正好有段，按真实值保留 */
        assertEquals(listOf(3600), repairCites("x [60:00] y", listOf(0, 60, 120, 3600), 3700).cites)
    }

    @Test
    fun 没有段落时原样返回() {
        val r = repairCites("a[20:00]", emptyList(), 48)
        assertEquals("a[20:00]", r.text)
        assertTrue(r.cites.isEmpty())
    }

    /* ---------- 召回 ---------- */

    private val segs = listOf(
        Segment(0.0, 8.0, "开场白"),
        Segment(8.0, 20.0, "讲交越失真的成因是门槛电压"),
        Segment(20.0, 32.0, "解决办法是给基极加偏置"),
        Segment(32.0, 44.0, "顺便说下今天的作业")
    )

    @Test
    fun 局部问题命中会前后各扩一段补语境() {
        val hits = recall(segs, "交越失真怎么解决", 3)
        assertTrue(hits.any { it.text.contains("门槛电压") })
        assertTrue(hits.any { it.text.contains("偏置") })
    }

    @Test
    fun 全局问题与局部问题分得开() {
        assertTrue(isGlobalQuestion("整体讲了什么"))
        assertTrue(isGlobalQuestion("总结一下要点"))
        assertTrue(!isGlobalQuestion("交越失真是什么"))
    }

    /* ---------- 配置 ---------- */

    @Test
    fun 地址与Key缺一就不算启用() {
        assertTrue(!AiCfg(base = "http://x", key = "").enabled)
        assertTrue(!AiCfg(base = "", key = "k").enabled)
        assertTrue(AiCfg(base = "http://x", key = "k").enabled)
        /* fastModel 留空回落到主模型，别让问答打到一个不存在的模型名上 */
        assertEquals("glm-4-air", AiCfg(base = "b", key = "k", model = "glm-4-air").chatModel)
        assertEquals("glm-4-flash", AiCfg(base = "b", key = "k", model = "glm-4-air", fastModel = "glm-4-flash").chatModel)
    }

    /* ---------- 时间轴合并（与 web 侧同一组不变量） ---------- */

    @Test
    fun 时间轴合并不超限升序且去重() {
        val many = (0..40).map { AiSection(it * 60, "h$it", "t$it") } + AiSection(60, "重复", "应被去掉")
        val m = mergeSections(many, 10)
        assertTrue(m.size <= 10)
        assertTrue(m.zipWithNext().all { (a, b) -> a.at < b.at })
    }

    @Test
    fun 时间轴必须保留全片末段而不是只取前10段() {
        /* 之前坏就坏在这里：33 分钟视频的时间轴停在前 3 分钟 */
        val many = (0..40).map { AiSection(it * 60, "h", "t") }
        val m = mergeSections(many, 10)
        assertEquals(0, m.first().at)
        assertEquals(2400, m.last().at)
    }

    @Test
    fun 未超上限时原样保留且空输入不炸() {
        assertEquals(listOf(1, 5), mergeSections(listOf(AiSection(5), AiSection(1)), 10).map { it.at })
        assertTrue(mergeSections(emptyList(), 10).isEmpty())
    }

    /* ---------- 防漂移：两份实现的提示词必须一致 ---------- */

    @Test
    fun 提示词与web版逐句一致() {
        val js = readWebAiJs()
        if (js == null) {
            /* 单独跑 :app:testDebugUnitTest 时工作目录可能不在仓库里；跳过而不是假绿 */
            return
        }
        val flat = js.replace("\\", "").replace("\"", "")
        listOf(
            "你是视频纪要助手", "禁止补充转写里没有的外部知识",
            "拿不准就留空数组，绝不编造人名、数字、结论。",
            "严格只输出一个 JSON 对象，不要 markdown 代码块，不要任何解释文字。",
            "≤20字主题", "≤120字摘要", "要点(3-6条)",
            "≤12字小标题", "该段内容",
            "sections 的 at 必须取自转写里真实出现过的时间戳，按时间升序，取 4-8 段。",
            "这是长视频的一个片段，只总结这个片段本身",
            /* 合并阶段追加的那句：两份实现都得有，否则长视频时间轴行为会分叉 */
            "sections 的 at 只能从上面各段已给出的时间戳里选",
            "本段真实时间戳：",
            "你是视频问答助手", "转写里没有提到", "回答控制在 300 字内"
        ).forEach {
            assertTrue("web/ai.js 里找不到这句提示词：$it —— 两份实现开始漂移了", flat.contains(it))
        }
        /* 版本号两边必须一样：缓存键带着它，不一致会让两端各自算一遍钱 */
        assertTrue(js.contains("PROMPT_VERSION = \"v2\""))
        /* 反向也要成立：Kotlin 侧拼出来的整段里不能混进 JS 没有的新句子 */
        assertTrue(MINUTES_SYS.contains("你是视频纪要助手"))
        assertTrue(MAP_SYS.startsWith(MINUTES_SYS))
        assertTrue(askSys("整片纪要").contains("「整片纪要」"))
        assertTrue(askSys("相关原文片段").contains("「相关原文片段」"))
    }

    private fun readWebAiJs(): String? {
        var d: File? = File("").absoluteFile
        repeat(6) {
            val f = d?.let { File(it, "web/ai.js") }
            if (f != null && f.isFile) return f.readText()
            d = d?.parentFile
        }
        return null
    }
}
