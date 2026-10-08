package com.local.ai.take.you.to.watch.videos.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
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
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.ClickableText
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
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.MediaItem
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import android.view.View
import com.local.ai.take.you.to.watch.videos.App
import com.local.ai.take.you.to.watch.videos.data.Ai
import com.local.ai.take.you.to.watch.videos.data.AiMinutes
import com.local.ai.take.you.to.watch.videos.data.Json
import com.local.ai.take.you.to.watch.videos.data.Record
import com.local.ai.take.you.to.watch.videos.data.St
import com.local.ai.take.you.to.watch.videos.net.AiHub
import com.local.ai.take.you.to.watch.videos.net.AiMode
import com.local.ai.take.you.to.watch.videos.net.AiSrc
import com.local.ai.take.you.to.watch.videos.media.decodeSampled
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.TextUnit
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.File

private val COL_ERR = Color(0xFFDC2626)
private val COL_LINK = Color(0xFF0089FF)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DetailScreen(id: Long, onBack: () -> Unit, onOpenAiSetup: () -> Unit) {
    val app = App.get
    val recs by app.store.records.collectAsState()
    val r = recs.firstOrNull { it.id == id } ?: return
    /* 进度轮询改的是同一个 Record 实例，records 流按 equals 合并不会发新值；
       不订阅 rev 的话，详情页要退出重进才看得到新进度（列表页同理，见 RecordCard） */
    app.store.rev.collectAsState().value
    var tab by remember { mutableStateOf(0) }
    /* 滚动位置记在顶层：切去"AI 纪要"再切回来时 TranscriptPane 会被销毁重建，
       状态留在自己身上的话列表就跳回第一行了 */
    val transcriptListState = rememberLazyListState()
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
    /* 竖版视频原先按自身比例量到满屏高，把转写整块顶出屏幕且划不上来。
       frameAspect 是播放框的宽高比：横屏跟随视频，竖屏夹到接近方形，保证列表始终有位置。
       shrink 是上划带来的连续缩放：视频等比例缩小（FIT 模式左右自动留黑边），
       画面一直在，只是腾出更多高度给转写——不是把视频藏掉。 */
    var frameAspect by remember(r.id) { mutableStateOf(16f / 9f) }
    var shrink by remember(r.id) { mutableStateOf(1f) }

    Scaffold(
        /* 顶栏整条去掉：标题与返回改画在视频画面里（见 PlayerArea 的覆盖层），
           省下的是"状态栏下面又一条 56dp"的空白。Scaffold 仍负责把状态栏高度让出来。 */
        containerColor = MaterialTheme.colorScheme.background
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            /* 标签行也能收起来：三个按钮 + 搜索占一整行，读长字幕时是纯浪费。
               开关放在缩放栏那一行，收起后仍能随时展开。 */
            var tabsOpen by remember(r.id) { mutableStateOf(true) }
            PlayerArea(
                r, src, player, frameAspect, shrink, onBack,
                tabsOpen, { tabsOpen = !tabsOpen },
                { shrink = it }
            ) { vw, vh ->
                if (vw > 0 && vh > 0) frameAspect = (vw.toFloat() / vh).coerceAtLeast(1f)
            }
            var searching by remember(r.id) { mutableStateOf(false) }
            var kw by remember(r.id) { mutableStateOf("") }
            if (tabsOpen) Row(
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
            /* weight(1f) 把剩余高度明确交给内容区：原先各面板自己 fillMaxSize，
               拿到的是整个 Column 的高度约束，播放区一高就被挤出屏幕 */
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when (tab) {
                    0 -> TranscriptPane(r, player, posSec, searching, kw, transcriptListState) { kw = it }
                    1 -> MinutesPane(r, player, onOpenAiSetup)
                    else -> QAPane(r, player, onOpenAiSetup)
                }
            }
        }
    }
}

/* ---------- 播放区 ----------
   高度 = 自然高度 × shrink。自然高度由视频真实比例算出（竖屏夹到接近方形），
   shrink 由把手上的竖向拖拽连续调节：视频等比例缩小、左右留黑边，画面不消失。 */
private const val MIN_SHRINK = 0.3f
private const val MIN_PLAYER_H = 110
/* 放大上限：屏幕高度的 78%。再大就把手、标签行和至少一行字幕全挤掉了，
   留一条尾巴——放大到极限时仍然看得见"点击还原"，不至于回不来 */
private const val MAX_SCREEN_FRACTION = 0.78f

@Composable
private fun PlayerArea(
    r: Record,
    src: String?,
    playerHolder: MutableState<ExoPlayer?>,
    frameAspect: Float,
    shrink: Float,
    onBack: () -> Unit,
    tabsOpen: Boolean,
    onToggleTabs: () -> Unit,
    onShrink: (Float) -> Unit,
    onVideoSize: (Int, Int) -> Unit
) {
    val context = LocalContext.current
    val dens = LocalDensity.current
    val screenH = LocalConfiguration.current.screenHeightDp.dp
    if (src != null) {
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val natural = maxWidth / frameAspect.coerceIn(1.15f, 2.2f)
            val natPx = with(dens) { natural.toPx() }.coerceAtLeast(1f)
            /* 缩放下限取两者更保守的：既不低于 30%，也不低于 110dp；
               上限提到接近全屏——竖版视频的"自然高度"只是正方形，
               原先按它封顶，想放大到全屏反而做不到 */
            val low = maxOf(MIN_SHRINK, with(dens) { MIN_PLAYER_H.dp.toPx() } / natPx)
            val maxH = screenH * MAX_SCREEN_FRACTION
            val high = with(dens) { maxH.toPx() } / natPx
            val curH = (natural * shrink).coerceIn(MIN_PLAYER_H.dp, maxH)
            /* BoxWithConstraints 渲染出来是个 Box，只会把子节点叠在一起，不会上下排。
               测量留给它，排布交给这个 Column：视频在上、把手在下。 */
            Column(Modifier.fillMaxWidth()) {
                var ctrlVisible by remember(r.id) { mutableStateOf(false) }
                Box(
                    Modifier.fillMaxWidth().height(curH).background(Color(0xFF0E1726)),
                    contentAlignment = Alignment.Center
                ) {
                    AndroidView(
                        modifier = Modifier.matchParentSize(),
                        factory = { ctx ->
                            PlayerView(ctx).apply {
                                useController = true
                                resizeMode = androidx.media3.ui.AspectRatioFrameLayout.RESIZE_MODE_FIT
                                setControllerVisibilityListener(
                                    androidx.media3.ui.PlayerView.ControllerVisibilityListener { v ->
                                        ctrlVisible = v == View.VISIBLE
                                    }
                                )
                            }
                        },
                        update = { pv ->
                            val cur = playerHolder.value
                            val curUri = cur?.currentMediaItem?.localConfiguration?.uri?.toString()
                            if (cur == null || curUri != src) {
                                cur?.release()
                                ExoPlayer.Builder(context).build().apply {
                                    addListener(object : androidx.media3.common.Player.Listener {
                                        override fun onVideoSizeChanged(vs: androidx.media3.common.VideoSize) {
                                            onVideoSize(vs.width, vs.height)
                                        }
                                    })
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
                    /* 返回与标题都在左上角一行，整条跟随控制层显隐，点画面即可唤出 */
                    if (ctrlVisible) {
                        Row(
                            Modifier.align(Alignment.TopStart).fillMaxWidth().height(52.dp)
                                .background(
                                    Brush.verticalGradient(
                                        listOf(Color(0xB3000000), Color(0x00000000))
                                    )
                                )
                                .padding(horizontal = 2.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            IconButton(onClick = onBack) {
                                Icon(
                                    Icons.AutoMirrored.Filled.ArrowBack,
                                    contentDescription = "返回", tint = Color.White
                                )
                            }
                            Text(
                                r.name, color = Color.White, fontSize = 14.sp,
                                maxLines = 1, overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f).padding(end = 10.dp)
                            )
                        }
                    }
                }
                val liveShrink = rememberUpdatedState(shrink)
                /* 通宽 34dp 的抓取条，比一行小字好命中；点按放在文字上，
                   不和拖拽抢同一个节点的手势 */
                Row(
                    Modifier.fillMaxWidth().height(34.dp)
                        .pointerInput(natPx, low, high) {
                            detectVerticalDragGestures(
                                /* 手指位移与边界位移 1:1：上划缩小、下划放大，
                                   换算成自然高度的比例，手感与视频大小无关。
                                   必须读 rememberUpdatedState：pointerInput 的 lambda
                                   不随重组重建，直接读 shrink 会整段拖拽基于起手旧值。 */
                                onVerticalDrag = { _, dy ->
                                    onShrink((liveShrink.value + dy / natPx).coerceIn(low, high))
                                }
                            )
                        },
                    horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Box(
                        Modifier.width(46.dp).height(5.dp)
                            .clip(RoundedCornerShape(3.dp))
                            .background(MaterialTheme.colorScheme.outlineVariant)
                    )
                    Spacer(Modifier.width(10.dp))
                    Text(
                        "视频 ${(curH / maxH * 100).toInt()}% · 点击还原",
                        fontSize = 12.sp, color = MaterialTheme.colorScheme.outline,
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { onShrink(1f) }
                            .padding(horizontal = 6.dp, vertical = 4.dp)
                    )
                    Spacer(Modifier.width(10.dp))
                    Text(
                        if (tabsOpen) "收起标签" else "展开标签",
                        fontSize = 12.sp, color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { onToggleTabs() }
                            .padding(horizontal = 6.dp, vertical = 4.dp)
                    )
                }
            }
        }
    } else {
        /* 没有画面可叠加时，返回与标题只能自己占一行 */
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            IconButton(onClick = onBack) {
                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
            }
            Text(
                r.name, maxLines = 1, overflow = TextOverflow.Ellipsis,
                fontSize = 16.sp, modifier = Modifier.weight(1f).padding(end = 8.dp)
            )
        }
        Column(
            Modifier.fillMaxWidth().height(190.dp).background(Color(0xFF0E1726)),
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
    listState: LazyListState,
    onKw: (String) -> Unit
) {
    val rows = remember(r.id, r.transcript.size, r.fullText) { buildRows(r.transcript) }
    val items = remember(rows, r.frames, kw) {
        if (kw.isEmpty()) mergeWithFrames(rows, r.frames)
        else rows.mapIndexed { i, row -> TItem.Row(row, i) }.filter { it.row.text.contains(kw) }
    }
    val cs = rememberCoroutineScope()

    val activeIdx = remember(rows, posSec) {
        var idx = -1
        for (i in rows.indices) if (rows[i].t <= posSec) idx = i
        idx
    }
    /* 播放到哪就滚到哪很吵：正在读前面的字幕时会被强行拽走。
       改成按钮——当前句仍然高亮，想看它再手动跳。 */
    val target = if (kw.isEmpty()) items.indexOfFirst { it is TItem.Row && it.idx == activeIdx } else -1
    val firstVisible = listState.firstVisibleItemIndex
    val offTrack = target >= 0 && (firstVisible < target - 2 || firstVisible > target + 2)

    Box(Modifier.fillMaxSize()) {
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
                contentPadding = PaddingValues(start = 8.dp, end = 8.dp, bottom = 64.dp)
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
        if (offTrack) {
            Box(
                Modifier.align(Alignment.BottomEnd).padding(16.dp)
                    .clip(RoundedCornerShape(50))
                    .background(MaterialTheme.colorScheme.primary)
                    .clickable {
                        val to = (target - 2).coerceAtLeast(0)
                        cs.launch { listState.animateScrollToItem(to) }
                    }
                    .padding(horizontal = 13.dp, vertical = 9.dp)
            ) {
                Text("⌖ 当前字幕", fontSize = 13.sp, color = Color.White)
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
            .padding(horizontal = 10.dp, vertical = 4.dp)
    ) {
        Text(
            fmtClock(row.t),
            fontSize = 12.sp,
            color = if (active) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline,
            /* 宽度按 sp 给：系统把字体调大时（fontScale>1）dp 宽度不会跟着长，
               "00:03" 就会被折成 "00:0" + "3" 两行。maxLines 是兜底。 */
            maxLines = 1, softWrap = false,
            modifier = Modifier.width(with(LocalDensity.current) { 40.sp.toDp() })
        )
        /* 只显示时间 + 内容：说话人标签对读转写没用，反而占一行 */
        Text(row.text, Modifier.weight(1f), fontSize = 15.sp, lineHeight = 20.sp)
    }
}

/* 关键帧默认收起：一张 16:9 的图能吃掉小半屏，而多数时候只想看字幕。
   收起时是一条细栏，展开后右上角给"收起"按钮。位图也只在展开时才解码。 */
@Composable
private fun FrameCard(recId: Long, t: Long, playerHolder: androidx.compose.runtime.MutableState<ExoPlayer?>) {
    val f = App.get.store.frameFile(recId, t)
    var open by remember(f.path) { mutableStateOf(false) }
    val label = fmtClock(t.toDouble())
    if (!open) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 2.dp)
                .clip(RoundedCornerShape(8.dp))
                .background(MaterialTheme.colorScheme.surfaceVariant)
                .clickable { open = true }
                .padding(horizontal = 10.dp, vertical = 5.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                "🖼 关键帧 $label", fontSize = 12.sp,
                color = MaterialTheme.colorScheme.outline
            )
            Text("展开 ▾", fontSize = 12.sp, color = MaterialTheme.colorScheme.primary)
        }
        return
    }
    val bmp = remember(f.path, f.lastModified()) { decodeSampled(f, 640, 360) }
    if (bmp == null) return
    Box(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 6.dp)) {
        Image(
            bmp.asImageBitmap(), contentDescription = "关键帧 " + label,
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
            "▶ " + label,
            color = Color.White, fontSize = 11.sp,
            modifier = Modifier
                .align(Alignment.BottomStart)
                .padding(8.dp)
                .clip(RoundedCornerShape(8.dp))
                .background(Color(0x99000000))
                .padding(horizontal = 8.dp, vertical = 3.dp)
        )
        Text(
            "收起 ▴",
            color = Color.White, fontSize = 11.sp,
            modifier = Modifier
                .align(Alignment.TopEnd)
                .padding(8.dp)
                .clip(RoundedCornerShape(8.dp))
                .background(Color(0x99000000))
                .clickable { open = false }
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

/* ---------- AI 引用文本 ----------
   服务端吸附不上真实段起点时会保留文字但不写进允许集合，这里就一律不给链接：
   一个点了会跳到无关内容的蓝色方块，比没有链接更坏。 */
@Composable
private fun CiteText(
    text: String,
    allowed: Set<Int>,
    onSeek: (Int) -> Unit,
    fontSize: TextUnit = 14.sp,
    lineHeight: TextUnit = 21.sp,
    color: Color = MaterialTheme.colorScheme.onSurface
) {
    val annotated = remember(text, allowed, color, fontSize, lineHeight) {
        buildAnnotatedString {
            splitCites(text, allowed).forEach { seg ->
                val sec = seg.seekSec
                if (sec == null) append(seg.text)
                else {
                    pushStringAnnotation(tag = "seek", annotation = sec.toString())
                    withStyle(SpanStyle(color = COL_LINK)) { append(seg.text) }
                    pop()
                }
            }
        }
    }
    /* 字号与行高属于段落样式（这个版本的 SpanStyle 不接 lineHeight） */
    ClickableText(
        annotated,
        style = TextStyle(fontSize = fontSize, lineHeight = lineHeight, color = color),
        onClick = { off ->
            annotated.getStringAnnotations("seek", off, off).firstOrNull()?.let { onSeek(it.item.toInt()) }
        }
    )
}

/* ---------- AI 纪要 ---------- */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun MinutesPane(r: Record, player: MutableState<ExoPlayer?>, onOpenAiSetup: () -> Unit) {
    if (r.fullText.isEmpty()) {
        EmptyBody("📋", "转写完成后，这里会生成内容纪要")
        return
    }
    val app = App.get
    val cs = rememberCoroutineScope()
    /* 为什么没有 AI 内容，必须说得出是哪一种。以前一律静默回落到本地算法摘要，
       用户看到的就只有"AI 纪要没做好"，分不清是没配置、没连上还是没生成。
       直连和走电脑两条路的差别也收在 AiHub 里，界面只看到一个 mode。 */
    var mode by remember(r.id) { mutableStateOf(AiMode(AiSrc.OFF, "", "")) }
    var busy by remember(r.id) { mutableStateOf(false) }
    var pct by remember(r.id) { mutableStateOf(0) }
    var stage by remember(r.id) { mutableStateOf("") }
    var err by remember(r.id) { mutableStateOf("") }
    val aiOn = mode.src != AiSrc.OFF
    val mins = remember(r.minutesJson) { Ai.parseMinutes(r.minutesJson) }
    val parseFailed = r.minutesJson.isNotEmpty() && mins == null
    val seekTo: (Int) -> Unit = { sec -> player.value?.seekTo(sec * 1000L) }

    LaunchedEffect(r.id, app.prefs.aiDirectOn, app.prefs.aiBase) {
        mode = AiHub.mode(app.prefs, app.api)
    }

    fun persist(m: AiMinutes) {
        app.store.update(r.id) {
            it.minutesJson = Json.gson.toJson(m)
            it.aiModel = mode.model
        }
    }

    fun generate(force: Boolean) {
        busy = true; err = ""; pct = 0; stage = ""
        cs.launch {
            try {
                persist(AiHub.minutes(
                    app.prefs, app.api, r.fullText, r.duration, r.transcript.toList(), force
                ) { p, s -> pct = p; stage = s })
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                err = e.message ?: "生成失败"
            } finally {
                busy = false
            }
        }
    }

    val sents = remember(r.fullText) { splitSents(r.fullText) }
    val kws = remember(r.fullText) { keywords(r.fullText, 10) }
    LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        if (mins != null) {
            item {
                Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                    Column(Modifier.fillMaxWidth().padding(16.dp)) {
                        if (mins.title.isNotEmpty()) {
                            Text(mins.title, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                            Spacer(Modifier.height(10.dp))
                        } else {
                            Text("✨ AI 纪要", fontWeight = FontWeight.Bold, fontSize = 16.sp)
                            Spacer(Modifier.height(10.dp))
                        }
                        if (mins.summary.isNotEmpty()) {
                            SectionLabel("摘要")
                            CiteText(mins.summary, emptySet(), seekTo, 14.sp, 22.sp)
                            Spacer(Modifier.height(10.dp))
                        }
                        if (mins.points.isNotEmpty()) {
                            SectionLabel("要点")
                            mins.points.forEach { p ->
                                Row(Modifier.padding(top = 4.dp)) {
                                    Text("· ", fontSize = 14.sp)
                                    CiteText(p, emptySet(), seekTo)
                                }
                            }
                            Spacer(Modifier.height(10.dp))
                        }
                        if (mins.sections.isNotEmpty()) {
                            SectionLabel("时间轴")
                            mins.sections.forEach { s ->
                                Row(
                                    Modifier.padding(top = 6.dp),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                                ) {
                                    Text(
                                        fmtClock(s.at.toDouble()),
                                        fontSize = 13.sp, color = COL_LINK, fontWeight = FontWeight.Medium,
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(6.dp))
                                            .background(MaterialTheme.colorScheme.surfaceVariant)
                                            .clickable { seekTo(s.at) }
                                            .padding(horizontal = 6.dp, vertical = 2.dp)
                                    )
                                    Column(Modifier.weight(1f)) {
                                        if (s.heading.isNotEmpty()) Text(s.heading, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                                        if (s.text.isNotEmpty()) Text(s.text, fontSize = 13.sp, lineHeight = 20.sp)
                                    }
                                }
                            }
                            Spacer(Modifier.height(10.dp))
                        }
                        if (mins.keywords.isNotEmpty()) {
                            FlowRow(Modifier.fillMaxWidth().padding(top = 2.dp)) {
                                mins.keywords.forEach { k ->
                                    Box(
                                        Modifier.padding(end = 6.dp, bottom = 6.dp)
                                            .clip(RoundedCornerShape(8.dp))
                                            .background(MaterialTheme.colorScheme.primaryContainer)
                                            .padding(horizontal = 10.dp, vertical = 4.dp)
                                    ) { Text("# $k", fontSize = 13.sp) }
                                }
                            }
                        }
                        Text(
                            (if (mode.src == AiSrc.DIRECT) "由本机直连 " else "由电脑端 ") +
                                "${r.aiModel.ifEmpty { mode.model }.ifEmpty { "大模型" }} 生成，" +
                                "可能不准确；点时间轴可跳到转写处核对。",
                            fontSize = 11.sp, color = MaterialTheme.colorScheme.outline,
                            modifier = Modifier.padding(top = 8.dp)
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 10.dp)) {
                            OutlinedButton(onClick = { generate(true) }, enabled = !busy) {
                                Text(if (busy) "生成中…" else "重新生成", fontSize = 13.sp)
                            }
                        }
                        if (err.isNotEmpty()) Text(err, fontSize = 12.sp, color = COL_ERR, modifier = Modifier.padding(top = 6.dp))
                    }
                }
            }
        } else {
            item {
                Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                    Column(Modifier.fillMaxWidth().padding(16.dp)) {
                        Text(
                            if (aiOn) "✨ AI 纪要" else "内容纪要（本地算法）",
                            fontWeight = FontWeight.Bold, fontSize = 16.sp
                        )
                        Spacer(Modifier.height(10.dp))
                        if (parseFailed) {
                            Text(
                                "上一次生成的纪要数据读不出来，重新生成即可。",
                                fontSize = 12.sp, color = COL_ERR
                            )
                            Spacer(Modifier.height(8.dp))
                        }
                        if (aiOn) {
                            if (busy) {
                                if (pct > 0) {
                                    LinearProgressIndicator(
                                        progress = pct / 100f,
                                        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(3.dp))
                                    )
                                } else CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                                Text(
                                    (if (mode.src == AiSrc.DIRECT) "本机正在归纳 " else "电脑上正在整篇归纳 ") + stage + "：" + pct + "%",
                                    fontSize = 13.sp, modifier = Modifier.padding(top = 8.dp)
                                )
                            } else {
                                Text("转写已完成，可以让大模型通读全文出摘要、要点和时间轴。", fontSize = 13.sp)
                                Spacer(Modifier.height(10.dp))
                                Button(onClick = { generate(false) }) { Text("生成 AI 纪要", fontSize = 14.sp) }
                            }
                            if (err.isNotEmpty()) Text(err, fontSize = 12.sp, color = COL_ERR, modifier = Modifier.padding(top = 6.dp))
                            Spacer(Modifier.height(12.dp))
                        } else {
                            Text(
                                mode.why.ifEmpty { "尚未开启 AI 能力。" } + "下面这份是本地算法摘出来的，不是大模型写的。",
                                fontSize = 12.sp, color = MaterialTheme.colorScheme.error, lineHeight = 18.sp
                            )
                            TextButton(onClick = onOpenAiSetup) {
                                Text("去配置 AI 能力 ›", fontSize = 13.sp)
                            }
                            Spacer(Modifier.height(12.dp))
                        }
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
                            "这一段由本地算法基于真实转写文本生成",
                            fontSize = 11.sp, color = MaterialTheme.colorScheme.outline
                        )
                    }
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
private data class QMsg(val role: String, val text: String, val cites: Set<Int> = emptySet(), val byAI: Boolean = false)

@Composable
private fun QAPane(r: Record, player: MutableState<ExoPlayer?>, onOpenAiSetup: () -> Unit) {
    val app = App.get
    val cs = rememberCoroutineScope()
    var mode by remember(r.id) { mutableStateOf(AiMode(AiSrc.OFF, "", "")) }
    var pending by remember(r.id) { mutableStateOf(false) }
    val qa = remember(r.id) {
        mutableStateListOf(QMsg("ai", "我是本条记录的 AI 助手，可以帮你总结要点、按原文找依据。"))
    }
    var input by remember { mutableStateOf("") }
    val seekTo: (Int) -> Unit = { sec -> player.value?.seekTo(sec * 1000L) }
    val aiOn = mode.src != AiSrc.OFF

    LaunchedEffect(r.id, app.prefs.aiDirectOn, app.prefs.aiBase) {
        mode = AiHub.mode(app.prefs, app.api)
    }

    fun answer(q: String) {
        if (q.isBlank() || pending) return
        val hist = qa.takeLast(5).map { it.role to it.text }
        qa.add(QMsg("user", q))
        val at = qa.size
        qa.add(QMsg("ai", if (aiOn) "…" else ""))
        pending = true
        cs.launch {
            fun put(m: QMsg) { if (at < qa.size) qa[at] = m }
            if (!aiOn) {
                delay(60)
                put(QMsg("ai", "（未启用大模型：${mode.why.ifEmpty { "尚未配置" }}，下面只是本地关键词检索）\n" +
                    aiAnswer(q, r.fullText)))
                pending = false
                return@launch
            }
            try {
                val a = AiHub.ask(app.prefs, app.api, q, r.fullText, r.duration,
                    r.transcript.toList(), r.minutesJson, hist)
                put(QMsg("ai", a.answer, a.cites.toSet(), true))
            } catch (e: Exception) {
                /* 大模型这条路走不通就退回本地检索，但要说清是哪条路，别把本地结果冒充 AI */
                put(QMsg("ai", "AI 问答失败：" + (e.message ?: "未知错误") + "\n（下面改用本地关键词检索）\n" + aiAnswer(q, r.fullText), emptySet(), false))
            } finally {
                pending = false
            }
        }
    }

    Column(Modifier.fillMaxSize()) {
        LazyColumn(
            Modifier.weight(1f),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            itemsIndexed(qa) { _, m ->
                val isUser = m.role == "user"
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
                        if (isUser) {
                            Text(m.text, fontSize = 14.sp, lineHeight = 21.sp, color = Color.White)
                        } else if (m.cites.isNotEmpty()) {
                            CiteText(m.text, m.cites, seekTo)
                        } else {
                            Text(
                                m.text, fontSize = 14.sp, lineHeight = 21.sp,
                                color = MaterialTheme.colorScheme.onSurface
                            )
                        }
                        if (!isUser && m.byAI) {
                            Text("依据转写原文，AI 生成", fontSize = 10.sp, color = MaterialTheme.colorScheme.outline)
                        }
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
                        .clickable(enabled = !pending) { answer(chip) }
                        .padding(horizontal = 12.dp, vertical = 7.dp)
                ) { Text(chip, fontSize = 13.sp) }
            }
        }
        if (!aiOn) {
            /* 光说"没启用"没用，得给一个能点的地方 */
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 2.dp)
                    .clickable(onClick = onOpenAiSetup),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Text(
                    "⚠ " + mode.why.ifEmpty { "尚未开启 AI 能力" },
                    fontSize = 11.5.sp, color = MaterialTheme.colorScheme.error, lineHeight = 16.sp,
                    modifier = Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis
                )
                Text("去配置 ›", fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.primary)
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
                placeholder = { Text(if (aiOn) "向 AI 提问（依据转写原文回答）" else "提问（本地关键词检索）") },
                singleLine = true,
                shape = RoundedCornerShape(14.dp)
            )
            FilledIconButton(onClick = {
                val q = input.trim()
                if (q.isNotEmpty() && !pending) {
                    input = ""
                    answer(q)
                }
            }, enabled = !pending) { Text(if (pending) "…" else "➤") }
        }
    }
}
