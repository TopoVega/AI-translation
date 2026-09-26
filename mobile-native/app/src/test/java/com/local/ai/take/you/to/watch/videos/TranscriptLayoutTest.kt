package com.local.ai.take.you.to.watch.videos

import com.local.ai.take.you.to.watch.videos.data.Segment
import com.local.ai.take.you.to.watch.videos.ui.TItem
import com.local.ai.take.you.to.watch.videos.ui.TRow
import com.local.ai.take.you.to.watch.videos.ui.buildRows
import com.local.ai.take.you.to.watch.videos.ui.mergeWithFrames
import com.local.ai.take.you.to.watch.videos.ui.splitChunks
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/* 转写排版规则：① 每行不超 15 字（一句话没讲完除外）、② 关键帧按时间穿插 */
class TranscriptLayoutTest {

    @Test
    fun 每行不超十五字且逐字不丢() {
        val src = "哎，什么意思啊？爸爸，怎么挂电话了？"
        val rows = splitChunks(src)
        assertEquals(src, rows.joinToString(""))
        assertTrue(rows.all { it.length <= 15 })
        /* 除最后一行外，每行都必须停在标点上——不从一句话中间剁开 */
        rows.dropLast(1).forEach { assertTrue(it.last() in "。！？!?；;，,、…") }
    }

    @Test
    fun 长句会被切成多行() {
        val src = "爸爸他现在在秋叶原，他说待会要到小惠姐姐家去，然后我们一起过去玩。"
        val rows = splitChunks(src)
        assertTrue(rows.size >= 3)
        assertTrue(rows.all { it.length <= 15 })
        assertEquals(src, rows.joinToString(""))
    }

    @Test
    fun 一句话没讲完不从中间剁开() {
        val one = "爸爸他现在在秋叶原他说待会要到小惠姐姐家去"
        assertEquals(listOf(one), splitChunks(one))
    }

    @Test
    fun 不给残句补假句号也不丢字() {
        val src = "今天天气不错。我们出去玩吧！"
        assertEquals(src, splitChunks(src).joinToString(""))
    }

    @Test
    fun 超长无标点有硬上限兜底() {
        val chunks = splitChunks("这是一个非常长的没有标点符号的句子".repeat(6))
        assertTrue(chunks.all { it.length <= 40 })
        assertEquals("这是一个非常长的没有标点符号的句子".repeat(6), chunks.joinToString(""))
    }

    @Test
    fun 时间戳按字数比例分配() {
        val rows = buildRows(listOf(Segment(0.0, 60.0, "[S01]第一句比较短。第二句也差不多长。")))
        assertEquals(2, rows.size)
        assertEquals(0.0, rows[0].t, 0.01)
        assertEquals(26.25, rows[1].t, 0.01)
    }

    @Test
    fun 关键帧按时间穿插而不是堆在末尾() {
        val rows = listOf(TRow(0.0, "a"), TRow(10.0, "b"), TRow(30.0, "c"))
        assertEquals(
            listOf(TItem.Row(rows[0], 0), TItem.Frame(5), TItem.Row(rows[1], 1),
                   TItem.Frame(25), TItem.Row(rows[2], 2)),
            mergeWithFrames(rows, listOf(25L, 5L))
        )
    }

    @Test
    fun 帧排序去重且数量守恒() {
        val rows = listOf(TRow(0.0, "a"), TRow(10.0, "b"), TRow(30.0, "c"))
        /* 2 秒与 5 秒的帧落在 0 秒行之后、10 秒行之前；重复的 5 秒只留一张 */
        assertEquals(
            listOf(TItem.Row(rows[0], 0), TItem.Frame(2), TItem.Frame(5),
                   TItem.Row(rows[1], 1), TItem.Row(rows[2], 2)),
            mergeWithFrames(rows, listOf(5L, 5L, 2L))
        )
        assertEquals(rows.size + 2, mergeWithFrames(rows, listOf(25L, 5L)).size)
        assertEquals(rows.size, mergeWithFrames(rows, emptyList()).size)
    }
}
