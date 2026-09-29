package com.local.ai.take.you.to.watch.videos

import com.local.ai.take.you.to.watch.videos.data.Segment
import com.local.ai.take.you.to.watch.videos.data.rebuildFullText
import com.local.ai.take.you.to.watch.videos.data.timestampsReset
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/* 存量记录 fullText 的坏时间戳识别与重建。
   样本取自真实跑出来的 33 分钟视频：11 段拼接、时间戳回退 10 次。 */
class FullTextRepairTest {

    @Test
    fun 能认出分段拼接造成的时间戳回退() {
        val broken = buildString {
            for (seg in 0 until 11) {
                append("[0.15][0.20][S01]第${seg}段开头")
                append("[178.21][179.98][S01]第${seg}段结尾")
            }
        }
        assertTrue("每段都从 0 重来，必须判为坏", timestampsReset(broken))
    }

    @Test
    fun 正常绝对时间文本不误判() {
        val good = "[0.15][2.1][S01]开场\n[180.3][182.5][S01]第二段\n[1949.46][1951.3][S01]我们下个视频见"
        assertFalse(timestampsReset(good))
    }

    @Test
    fun 没有内嵌时间戳也不算坏() {
        assertFalse(timestampsReset("整段没有任何方括号数字的文本"))
        assertFalse(timestampsReset(""))
    }

    @Test
    fun 重建出的文本时间戳单调且带上绝对值() {
        val segs = listOf(
            Segment(0.15, 2.1, "[S01]开场"),
            Segment(180.3, 182.5, "[S01]中间"),
            Segment(1949.46, 1951.3, "[S01]我们下个视频见")
        )
        val t = rebuildFullText(segs)
        assertFalse("重建后不该再有回退", timestampsReset(t))
        assertTrue(t.contains("[1949.46]"))
        assertTrue(t.contains("我们下个视频见"))
    }
}
