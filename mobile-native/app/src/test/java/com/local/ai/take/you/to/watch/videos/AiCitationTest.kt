package com.local.ai.take.you.to.watch.videos

import com.local.ai.take.you.to.watch.videos.ui.aiAnswer
import com.local.ai.take.you.to.watch.videos.ui.splitCites
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/* AI 回答里的时间戳：只有电脑端认可过的才允许点击 */
class AiCitationTest {

    @Test
    fun cites_内的秒数才可点击() {
        val segs = splitCites("死区导致失真 [00:20]，过零削顶 [13:37]", setOf(20))
        assertEquals(listOf("死区导致失真 ", "[00:20]", "，过零削顶 ", "[13:37]"), segs.map { it.text })
        assertEquals(listOf(null, 20, null, null), segs.map { it.seekSec })
    }

    @Test
    fun 切分后拼回去一字不丢() {
        val src = "开头 [00:20] 中间 [00:32] 结尾 [99:99]，还有 h 格式 [01:02:03]"
        assertEquals(src, splitCites(src, setOf(20, 32, 3723)).joinToString("") { it.text })
    }

    @Test
    fun 三种时间格式都按秒算() {
        val segs = splitCites("[00:20] [01:30] [01:02:03]", setOf(20, 90, 3723))
        assertEquals(listOf(20, 90, 3723), segs.mapNotNull { it.seekSec })
    }

    @Test
    fun 没有引用时整段是一个纯文本段() {
        val segs = splitCites("纯文本一把", emptySet())
        assertEquals(1, segs.size)
        assertEquals("纯文本一把", segs[0].text)
        assertTrue(segs.all { it.seekSec == null })
    }

    @Test
    fun 空串与紧邻引用不产生空指针() {
        assertTrue(splitCites("", setOf(20)).isEmpty())
        val segs = splitCites("[00:20][00:32]", setOf(20, 32))
        assertEquals(listOf(20, 32), segs.map { it.seekSec })
    }

    @Test
    fun 局部问题不该被当成整片总结() {
        /* "交越失真是什么"里带"什么"，早先会被误判成总结请求并倒出全篇要点 */
        val text = "交越失真的成因是门槛电压。解决办法是加偏置。作业是第三题。"
        val answer = aiAnswer("交越失真是什么", text)
        assertTrue("应走局部检索：$answer", answer.startsWith("根据转写原文"))
        assertTrue(aiAnswer("总结要点", text).startsWith("本篇要点"))
    }
}
