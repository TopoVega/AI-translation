package com.local.ai.take.you.to.watch.videos.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.MediaItem
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import com.local.ai.take.you.to.watch.videos.App
import com.local.ai.take.you.to.watch.videos.data.Record
import com.local.ai.take.you.to.watch.videos.data.St
import com.local.ai.take.you.to.watch.videos.media.decodeSampled
import java.io.File

private val COL_ERR = Color(0xFFDC2626)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DetailScreen(id: Long, onBack: () -> Unit) {
    val app = App.get
    val recs by app.store.records.collectAsState()
    val r = recs.firstOrNull { it.id == id } ?: return
    var tab by remember { mutableStateOf(0) }
    val context = LocalContext.current

    /* 播放器在详情页顶层创建，播放区与转写区共享同一实例 */
    val src: String? = remember(r.id, r.localFile, r.mediaKey) {
        when {
            r.localFile.isNotEmpty() && File(r.localFile).exists() -> File(r.localFile).toURI().toString()
            r.mediaKey.isNotEmpty() && app.api.conn.value.connected -> app.api.mediaUrl(r.mediaKey)
            else -> null
        }
    }
    val player = remember(r.id) { mutableStateOf<ExoPlayer?>(null) }
    DisposableEffect(r.id, src) {
        onDispose { player.value?.release(); player.value = null }
    }
    var posSec by remember { mutableStateOf(0.0) }
    LaunchedEffect(r.id) {
        while (true) {
            player.value?.let { p -> if (p.isPlaying) posSec = p.currentPosition / 1000.0 }
            kotlinx.coroutines.delay(500)
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(r.name, maxLines = 1, overflow = TextOverflow.Ellipsis, fontSize = 17.sp) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.surface)
            )
        },
        containerColor = MaterialTheme.colorScheme.background
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            PlayerArea(r, src, player)
            var searching by remember(r.id) { mutableStateOf(false) }
            var kw by remember(r.id) { mutableStateOf("") }
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                SingleChoiceSegmentedButtonRow(Modifier.weight(1f)) {
                    listOf("转写", "AI纪要", "AI问答").forEachIndexed { i, label ->
                        SegmentedButton(
                            selected = tab == i,
                            onClick = { tab = i },
                            shape = SegmentedButtonDefaults.itemShape(index = i, count = 3)
                        ) { Text(label, fontSize = 13.sp) }
                    }
                }
                if (tab == 0) {
                    IconButton(onClick = {
                        searching = !searching
                        if (!searching) kw = ""
                    }) {
                        Icon(
                            if (searching) Icons.Default.Close else Icons.Default.Search,
                            contentDescription = if (searching) "关闭搜索" else "搜索转写内容"
                        )
                    }
                }
            }
            when (tab) {
                0 -> TranscriptPane(r, player, posSec, searching, kw) { kw = it }
                1 -> MinutesPane(r)
                else -> QAPane(r)
            }
        }
    }
}

/* ---------- 播放区 ---------- */
@Composable
private fun PlayerArea(r: Record, src: String?, playerHolder: androidx.compose.runtime.MutableState<ExoPlayer?>) {
    val context = LocalContext.current
    Box(
        Modifier.fillMaxWidth().background(Color(0xFF0E1726)),
        contentAlignment = Alignment.Center
    ) {
        if (src != null) {
            AndroidView(
                factory = { ctx ->
                    PlayerView(ctx).apply {
                        useController = true
                        resizeMode = androidx.media3.ui.AspectRatioFrameLayout.RESIZE_MODE_FIT
                    }
                },
                update = { pv ->
                    val cur = playerHolder.value
                    val curUri = cur?.currentMediaItem?.localConfiguration?.uri?.toString()
                    if (cur == null || curUri != src) {
                        cur?.release()
                        ExoPlayer.Builder(context).build().apply {
                            setMediaItem(MediaItem.fromUri(src))
                            prepare()
                            playWhenReady = false
                            pv.player = this
                            playerHolder.value = this
                        }
                    } else if (pv.player !== cur) {
                        pv.player = cur
                    }
                }
            )
            Box(Modifier.fillMaxWidth().aspectRatio(16f / 9f)) // 约束播放器高度
        } else {
            Column(
                Modifier.fillMaxWidth().height(190.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center
            ) {
                Text("🎬", fontSize = 34.sp)
                Spacer(Modifier.height(6.dp))
                Text(
                    when {
                        r.caching -> "正在缓存到手机…\n完成后可离线观看"
                        r.mediaKey.isEmpty() -> "视频还未下载完成"
                        r.cacheSkipped -> "已按你的清理从手机移除\n电脑在线时可直接流式播放"
                        else -> "电脑在线，可直接流式播放\n手机缓存尚未完成"
                    },
                    color = Color(0xFF8FA3C2), fontSize = 13.sp, lineHeight = 19.sp,
                    modifier = Modifier.padding(horizontal = 30.dp)
                )
                /* 自动缓存失败（当时断网/空间不足）或被用户清过，留一次手动重试 */
                if (!r.caching && r.mediaKey.isNotEmpty() && r.localFile.isEmpty()) {
                    Spacer(Modifier.height(10.dp))
                    OutlinedButton(onClick = { App.get.store.cacheVideo(r.id, manual = true) }) {
                        Text(if (r.cacheSkipped) "重新缓存到手机" else "重试缓存到手机",
                            fontSize = 13.sp, color = Color.White)
                    }
                }
            }
        }
    }
}

/* ---------- 转写 ---------- */
/* 转写列表里的一个条目：一行字幕，或一张按时间穿插进来的关键帧 */
internal sealed class TItem {
    data class Row(val row: TRow, val idx: Int) : TItem()
    data class Frame(val t: Long) : TItem()
}

/* 关键帧按时间戳插进字幕行之间（桌面版就是这么排的），而不是全堆在列表末尾。
   internal 是为了能被 JVM 单元测试直接调用。 */
internal fun mergeWithFrames(rows: List<TRow>, frames: List<Long>): List<TItem> {
    val out = ArrayList<TItem>(rows.size + frames.size)
    val fs = frames.sorted().distinct()
    var fi = 0
    rows.forEachIndexed { i, row ->
        while (fi < fs.size && fs[fi] <= row.t) { out.add(TItem.Frame(fs[fi])); fi++ }
        out.add(TItem.Row(row, i))
    }
    while (fi < fs.size) { out.add(TItem.Frame(fs[fi])); fi++ }
    return out
}

@Composable
private fun TranscriptPane(
    r: Record,
    playerHolder: androidx.compose.runtime.MutableState<ExoPlayer?>,
    posSec: Double,
    searching: Boolean,
    kw: String,
    onKw: (String) -> Unit
) {
    val rows = remember(r.id, r.transcript.size, r.fullText) { buildRows(r.transcript) }
    val items = remember(rows, r.frames, kw) {
        if (kw.isEmpty()) mergeWithFrames(rows, r.frames)
        else rows.mapIndexed { i, row -> TItem.Row(row, i) }.filter { it.row.text.contains(kw) }
    }
    val listState = rememberLazyListState()

    val activeIdx = remember(rows, posSec) {
        var idx = -1
        for (i in rows.indices) if (rows[i].t <= posSec) idx = i
        idx
    }
    LaunchedEffect(activeIdx, items.size) {
        if (activeIdx >= 0 && !listState.isScrollInProgress && kw.isEmpty()) {
            val target = items.indexOfFirst { it is TItem.Row && it.idx == activeIdx }
            if (target >= 0) listState.animateScrollToItem((target - 2).coerceAtLeast(0))
        }
    }

    Column(Modifier.fillMaxSize()) {
        if (searching) {
            OutlinedTextField(
                value = kw,
                onValueChange = onKw,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
                placeholder = { Text("搜索转写内容") },
                leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
                singleLine = true,
                shape = RoundedCornerShape(14.dp)
            )
        }
        when {
            rows.isEmpty() && r.state != St.DONE -> ProcessingBody(r)
            rows.isEmpty() -> EmptyBody("📝", "暂无转写内容")
            else -> LazyColumn(
                state = listState,
                modifier = Modifier.weight(1f),
                contentPadding = PaddingValues(start = 8.dp, end = 8.dp, bottom = 24.dp)
            ) {
                itemsIndexed(items, key = { _, it ->
                    when (it) { is TItem.Row -> "r${it.idx}"; is TItem.Frame -> "f${it.t}" }
                }) { _, item ->
                    when (item) {
                        is TItem.Row -> {
                            val row = item.row
                            TranscriptRow(row, item.idx == activeIdx && kw.isEmpty()) {
                                playerHolder.value?.let { p ->
                                    p.seekTo((row.t * 1000).toLong())
                                    p.play()
                                }
                            }
                        }
                        is TItem.Frame -> FrameCard(r.id, item.t, playerHolder)
                    }
                }
            }
        }
    }
}

@Composable
private fun TranscriptRow(row: TRow, active: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(if (active) MaterialTheme.colorScheme.primaryContainer else Color.Transparent)
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 9.dp)
    ) {
        Text(
            fmtClock(row.t),
            fontSize = 12.sp,
            color = if (active) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline,
            modifier = Modifier.width(46.dp)
        )
        /* 只显示时间 + 内容：说话人标签对读转写没用，反而占一行 */
        Text(row.text, Modifier.weight(1f), fontSize = 15.sp, lineHeight = 23.sp)
    }
}

@Composable
private fun FrameCard(recId: Long, t: Long, playerHolder: androidx.compose.runtime.MutableState<ExoPlayer?>) {
    val f = App.get.store.frameFile(recId, t)
    val bmp = remember(f.path, f.lastModified()) { decodeSampled(f, 640, 360) }
    if (bmp == null) return
    Box(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 6.dp)) {
        Image(
            bmp.asImageBitmap(), contentDescription = "关键帧 " + fmtClock(t.toDouble()),
            contentScale = ContentScale.Crop,
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(16f / 9f)
                .clip(RoundedCornerShape(12.dp))
                .clickable {
                    playerHolder.value?.let { p ->
                        p.seekTo(t * 1000)
                        p.play()
                    }
                }
        )
        Text(
            "▶ " + fmtClock(t.toDouble()),
            color = Color.White, fontSize = 11.sp,
            modifier = Modifier
                .align(Alignment.BottomStart)
                .padding(8.dp)
                .clip(RoundedCornerShape(8.dp))
                .background(Color(0x99000000))
                .padding(horizontal = 8.dp, vertical = 3.dp)
        )
    }
}

/* ---------- 处理中 / 失败 ---------- */
@Composable
private fun ProcessingBody(r: Record) {
    val app = App.get
    Column(
        Modifier.fillMaxSize().padding(top = 50.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        CircularProgressIndicator(Modifier.size(42.dp), strokeWidth = 3.dp)
        Spacer(Modifier.height(14.dp))
        Text(r.stage.ifEmpty { "处理中…" }, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
        if (r.total > 0) {
            Spacer(Modifier.height(10.dp))
            Text("已完成 ${r.done}/${r.total} 段", fontSize = 13.sp, color = MaterialTheme.colorScheme.outline)
            Spacer(Modifier.height(8.dp))
            LinearProgressIndicator(
                progress = r.done.toFloat() / r.total.coerceAtLeast(1),
                modifier = Modifier.width(180.dp)
            )
        }
        Spacer(Modifier.height(10.dp))
        Text("任务在电脑 GPU 上执行 · 锁屏不影响", fontSize = 12.sp, color = MaterialTheme.colorScheme.outline)
        Spacer(Modifier.height(16.dp))
        when (r.state) {
            St.DOWNLOADING, St.RUNNING, St.QUEUED ->
                OutlinedButton(onClick = { app.store.cancelActive(r.id) }) { Text("中止") }
            else -> {
                if (r.mediaKey.isNotEmpty()) Button(onClick = { app.store.retry(r.id) }) { Text("重试") }
                Spacer(Modifier.height(8.dp))
                Text(r.error, fontSize = 12.sp, color = COL_ERR, modifier = Modifier.padding(horizontal = 40.dp))
            }
        }
    }
}

@Composable
private fun EmptyBody(icon: String, text: String) {
    Column(
        Modifier.fillMaxSize().padding(top = 80.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text(icon, fontSize = 40.sp)
        Spacer(Modifier.height(10.dp))
        Text(text, fontSize = 14.sp, color = MaterialTheme.colorScheme.outline)
    }
}

/* ---------- AI 纪要 ---------- */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun MinutesPane(r: Record) {
    if (r.fullText.isEmpty()) {
        EmptyBody("📋", "转写完成后，这里会生成内容纪要")
        return
    }
    val sents = remember(r.fullText) { splitSents(r.fullText) }
    val kws = remember(r.fullText) { keywords(r.fullText, 10) }
    LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                Column(Modifier.fillMaxWidth().padding(16.dp)) {
                    Text("📋 内容纪要", fontWeight = FontWeight.Bold, fontSize = 16.sp)
                    Spacer(Modifier.height(10.dp))
                    SectionLabel("摘要")
                    Text(
                        (sents.take(4).joinToString("。").ifEmpty { "（内容过短）" }) + "。",
                        fontSize = 14.sp, lineHeight = 22.sp, modifier = Modifier.padding(top = 4.dp)
                    )
                    Spacer(Modifier.height(10.dp))
                    SectionLabel("全文概览")
                    Text("共 ${sents.size} 个句子 · ${r.fullText.length} 字 · ${r.transcript.size} 段转写", fontSize = 14.sp)
                    if (kws.isNotEmpty()) {
                        Spacer(Modifier.height(10.dp))
                        SectionLabel("关键词")
                        FlowRow(Modifier.fillMaxWidth().padding(top = 6.dp)) {
                            kws.forEach { k ->
                                Box(
                                    Modifier.padding(end = 6.dp, bottom = 6.dp)
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(MaterialTheme.colorScheme.primaryContainer)
                                        .padding(horizontal = 10.dp, vertical = 4.dp)
                                ) { Text("# $k", fontSize = 13.sp) }
                            }
                        }
                    }
                    Spacer(Modifier.height(10.dp))
                    Text(
                        "纪要由本地算法基于真实转写文本生成",
                        fontSize = 11.sp, color = MaterialTheme.colorScheme.outline
                    )
                }
            }
        }
    }
}

@Composable
private fun SectionLabel(t: String) {
    Text(t, fontSize = 13.sp, color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.SemiBold)
}

/* ---------- AI 问答 ---------- */
@Composable
private fun QAPane(r: Record) {
    val qa = remember { mutableStateListOf("ai" to "我是本条记录的 AI 助手，可以帮你总结要点、查找原文（基于转写文本本地检索）。") }
    var input by remember { mutableStateOf("") }

    Column(Modifier.fillMaxSize()) {
        LazyColumn(
            Modifier.weight(1f),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            itemsIndexed(qa) { _, (role, text) ->
                val isUser = role == "user"
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = if (isUser) Arrangement.End else Arrangement.Start
                ) {
                    Box(
                        Modifier
                            .widthIn(max = 300.dp)
                            .clip(RoundedCornerShape(14.dp))
                            .background(
                                if (isUser) MaterialTheme.colorScheme.primary
                                else MaterialTheme.colorScheme.surface
                            )
                            .padding(horizontal = 13.dp, vertical = 9.dp)
                    ) {
                        Text(
                            text, fontSize = 14.sp, lineHeight = 21.sp,
                            color = if (isUser) Color.White else MaterialTheme.colorScheme.onSurface
                        )
                    }
                }
            }
        }
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            listOf("总结要点", "讲了什么").forEach { chip ->
                Box(
                    Modifier
                        .clip(RoundedCornerShape(50))
                        .background(MaterialTheme.colorScheme.surfaceVariant)
                        .clickable {
                            qa.add("user" to chip)
                            qa.add("ai" to aiAnswer(chip, r.fullText))
                        }
                        .padding(horizontal = 12.dp, vertical = 7.dp)
                ) { Text(chip, fontSize = 13.sp) }
            }
        }
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            OutlinedTextField(
                value = input,
                onValueChange = { input = it },
                modifier = Modifier.weight(1f),
                placeholder = { Text("向 AI 提问（基于转写原文检索）") },
                singleLine = true,
                shape = RoundedCornerShape(14.dp)
            )
            FilledIconButton(onClick = {
                if (input.isNotBlank()) {
                    qa.add("user" to input.trim())
                    qa.add("ai" to aiAnswer(input.trim(), r.fullText))
                    input = ""
                }
            }) { Text("➤") }
        }
    }
}
