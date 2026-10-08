package com.local.ai.take.you.to.watch.videos

import com.local.ai.take.you.to.watch.videos.data.Record
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
import org.junit.Test

/* 为什么进度刷新要靠 store.rev，而不是等 records 流发新值——这条用例把陷阱钉住。
   轮询是原地改同一个 Record 实例；Store.emit() 虽然换了 List，但
   MutableStateFlow 按 equals 合并，而 data class 的 equals 先比引用就直接判等，
   于是流一次回调都不给，界面停在旧进度上，非得切页面重进才刷新。 */
class StoreEmissionTest {

    private fun flowOf(rec: Record) = MutableStateFlow<List<Record>>(listOf(rec))

    @Test
    fun 原地改字段时_records_流被_equals_合并_界面收不到更新() {
        val rec = Record(id = 1, name = "正在解析链接…", stage = "排队中", trPercent = 0)
        val flow = flowOf(rec)
        val before = flow.value

        rec.stage = "AI 转写中 · 第 3/12 段"
        rec.trPercent = 42
        flow.value = listOf(rec)        // 与 Store.emit() 的 list.toList() 等价

        assertSame("同实例改字段应被合并掉（这正是手机上不刷新的原因）", before, flow.value)
    }

    @Test
    fun 换成新实例才会真的发出新值_所以保留_rev_通道而不是改数据模型() {
        val rec = Record(id = 1, name = "标题", stage = "排队中", trPercent = 0)
        val flow = flowOf(rec)
        val before = flow.value

        flow.value = listOf(rec.copy(stage = "AI 转写中 · 第 3/12 段", trPercent = 42))

        assertNotSame("换了实例才发得出新值", before, flow.value)
    }
}
