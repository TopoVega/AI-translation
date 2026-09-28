package com.local.ai.take.you.to.watch.videos

import com.local.ai.take.you.to.watch.videos.data.Ai
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/* 用电脑端真模型跑出来的一份返回原样测解析。
   为什么要真样本：手机侧解析失败会被 UI 当成"还没生成"静默回落到本地算法摘要，
   表现就是"AI 纪要根本没生效"，看代码看不出来。 */
class MinutesParseTest {

    private val real = """
      {"ok":true,"title":"万能四段电路分析法",
       "summary":"介绍电路分析的四段法：供电、开关管、变压器和整流滤波反馈，以及故障判断要点。",
       "points":["电路分为四段：供电、开关管、变压器、整流滤波反馈","供电段包含保险丝、压敏电阻和整流桥",
                 "开关管将直流变成高频脉冲","变压器要注意同名端连接",
                 "故障判断先量300V供电，再查驱动波形，最后看光耦"],
       "keywords":["四段电路分析法","供电","开关管","变压器","整流滤波","故障判断"],
       "sections":[{"at":0,"heading":"电路四段法","text":"今天我们讲万能四段电路分析法。"},
                   {"at":10,"heading":"第一段供电","text":"第一段是供电，交流进来以后先经过保险丝。"},
                   {"at":30,"heading":"第二段开关管","text":"第二段是开关管。"}],
       "chunked":1,"model":"glm-4-air","promptVersion":"v1","generatedAt":1760000000000,"cached":false}
    """.trimIndent()

    @Test
    fun 真机返回能解析成纪要() {
        val m = Ai.parseMinutes(real)
        assertNotNull("解析返回 null —— 手机会当成没生成过", m)
        assertEquals("万能四段电路分析法", m!!.title)
        assertEquals(5, m.points.size)
        assertEquals(6, m.keywords.size)
        assertEquals(listOf(0, 10, 30), m.sections.map { it.at })
        /* sections[0] 是 at=0 那一段，第二段在 [1] */
        assertEquals("第一段供电", m.sections[1].heading)
        assertEquals("第二段开关管", m.sections[2].heading)
        assertTrue(!m.isEmpty())
    }

    @Test
    fun 多余字段不影响解析() {
        /* ok/chunked/promptVersion/generatedAt/cached 都不在 AiMinutes 里 */
        assertNotNull(Ai.parseMinutes("""{"title":"甲","zzz":{"a":[1,2]},"n":1.5,"s":"x"}"""))
    }

    @Test
    fun 脏数据返回null而不是抛出去() {
        assertEquals(null, Ai.parseMinutes(""))
        assertEquals(null, Ai.parseMinutes("   "))
        assertEquals(null, Ai.parseMinutes("not json at all"))
        assertEquals(null, Ai.parseMinutes("{}"))                       // 全空 → isEmpty
        assertEquals(null, Ai.parseMinutes("""{"title":"","points":[]}"""))
    }

    @Test
    fun 缺字段时用默认值而不是空指针() {
        /* 老版本记录或模型少吐字段：title 缺席也必须能读出 points */
        val m = Ai.parseMinutes("""{"points":["甲","乙"]}""")
        assertNotNull(m)
        assertEquals(listOf("甲", "乙"), m!!.points)
        assertEquals("", m.title)
        assertEquals(emptyList<Any>(), m.sections)
    }
}
