package com.local.ai.take.you.to.watch.videos

import com.local.ai.take.you.to.watch.videos.data.Segment
import com.local.ai.take.you.to.watch.videos.net.AiCfg
import com.local.ai.take.you.to.watch.videos.net.ask
import com.local.ai.take.you.to.watch.videos.net.generateMinutes
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import java.io.File

/* 手机直连那条路的"真打通"验证：跑的就是 App 用的同一份 Kotlin 代码，
   对真实供应商、真实 Key 发一次真请求。
   默认跳过——只有显式把配置文件路径放进环境变量 AI_TINGJI_REAL_TEST 才执行，
   否则每次构建都会悄悄花钱。Key 从那个 gitignore 的文件里读，绝不进仓库、绝不打印。
   AiLocal 是纯 JVM 实现（OkHttp + org.json，没有 android.*），所以能在单测里跑。
   用 assumeTrue 而不是 "if (cfg == null) return"：后者没配时会报成"通过"，
   和真的跑过了长得一样——这正是要防的假绿。 */
class RealApiSmokeTest {

    private var cfg: AiCfg? = null

    @Before
    fun loadRealConfig() {
        val path = System.getenv("AI_TINGJI_REAL_TEST")
        assumeTrue("未设置 AI_TINGJI_REAL_TEST，跳过真接口用例", !path.isNullOrEmpty())
        val f = File(path)
        assumeTrue("配置文件不存在：$path", f.isFile)
        val raw = f.readText()
        fun field(k: String): String =
            Regex("\"$k\"\\s*:\\s*\"([^\"]*)\"").find(raw)?.groupValues?.get(1) ?: ""
        assumeTrue("配置里没有 base/key", field("base").isNotEmpty() && field("key").isNotEmpty())
        cfg = AiCfg(
            base = field("base"), key = field("key"),
            model = field("model").ifEmpty { "glm-4-air" }, fastModel = field("fastModel")
        )
    }

    private val segs = listOf(
        Segment(0.0, 8.0, "这一段我们看功放电路的输出波形。"),
        Segment(8.0, 20.0, "注意这里，在零点附近出现了明显的失真。"),
        Segment(20.0, 32.0, "这种失真叫交越失真，原因是三极管存在导通电压，也就是死区。"),
        Segment(32.0, 44.0, "当信号幅度小于死区时，上下两个管子都不导通。"),
        Segment(44.0, 48.0, "解决办法是给基极加偏置，让管子略微导通。")
    )
    private val text get() = segs.joinToString("") { it.text }

    @Test
    fun 真机路径_问答能出答案且引用落在真实段起点() {
        val c = cfg!!
        val r = runBlocking { ask(c, "交越失真是怎么产生的？", text, segs, null, 48, emptyList()) }
        assertTrue("答案为空", r.answer.isNotBlank())
        println("[真接口] 问答 ${r.answer.take(80)}…")
        println("[真接口] 引用 ${r.cites}")
        /* 引用可以为空（模型没标时间戳），但只要有就必须是真实段起点——
           这正是 repairCites 的契约：宁可不给链接，也不能给一个跳错地方的链接 */
        val starts = segs.map { Math.round(it.start).toInt() }
        r.cites.forEach { assertTrue("引用 $it 不在真实段起点 $starts 里", it in starts) }
    }

    @Test
    fun 真机路径_转写里没有的应当明说而不是编() {
        val c = cfg!!
        val r = runBlocking { ask(c, "这个电路用的是哪一款型号的芯片？", text, segs, null, 48, emptyList()) }
        println("[真接口] 无依据问题 → ${r.answer.take(80)}…")
        /* 反幻觉：转写里根本没有型号，正确答案是"没提到"。
           只要求它别硬编一个型号出来。 */
        assertTrue("不该编造型号：${r.answer}", !Regex("[A-Z]{2,}[- ]?\\d{3,}").containsMatchIn(r.answer))
    }

    @Test
    fun 真机路径_纪要能出完整结构() {
        val c = cfg!!
        val m = runBlocking { generateMinutes(c, text, 48) { _, _, _ -> } }
        println("[真接口] 纪要 title=${m.title} points=${m.points.size} sections=${m.sections.size}")
        assertTrue("要点为空", m.points.isNotEmpty())
        assertNotNull(m)
        /* 时间轴段落的时间戳必须都在片长内——越界的应在 normalizeMinutes 就被丢掉 */
        m.sections.forEach { assertTrue("越界时间戳 ${it.at}", it.at in 0..53) }
    }
}
