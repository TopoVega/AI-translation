package com.local.ai.take.you.to.watch.videos.ui

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.local.ai.take.you.to.watch.videos.App
import com.local.ai.take.you.to.watch.videos.data.Record
import com.local.ai.take.you.to.watch.videos.data.St
import com.local.ai.take.you.to.watch.videos.data.Store
import com.local.ai.take.you.to.watch.videos.media.decodeSampled
import androidx.compose.runtime.collectAsState

private val COL_OK = Color(0xFF16A34A)
private val COL_RUN = Color(0xFF0065D6)
private val COL_GRAY = Color(0xFF8A93A3)
private val COL_WARN = Color(0xFFD97706)
private val COL_ERR = Color(0xFFDC2626)

@Composable
fun HomeScreen(onOpen: (Long) -> Unit, onImport: () -> Unit, onSettings: () -> Unit, onOpenAiSetup: () -> Unit) {
    val app = App.get
    val records by app.store.records.collectAsState()
    val conn by app.api.conn.collectAsState()
    var kw by remember { mutableStateOf("") }
    var delTarget by remember { mutableStateOf<Record?>(null) }
    /* AI 不可用的提示只在"电脑明明连着、AI 却没配好"时出现：
       电脑没开机时右上角的连接球已经在说了，别重复 nag。 */
    var aiWhy by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(conn.connected, records.size) {
        if (conn.connected && records.isNotEmpty()) {
            val m = com.local.ai.take.you.to.watch.videos.net.AiHub.mode(app.prefs, app.api)
            aiWhy = if (m.src == com.local.ai.take.you.to.watch.videos.net.AiSrc.OFF) m.why else null
        } else aiWhy = null
    }

    val filtered = remember(records, kw) {
        if (kw.isEmpty()) records
        else records.filter { (it.name + it.desc + it.fullText).contains(kw) }
    }

    Box(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize()) {
            Row(
                Modifier.fillMaxWidth().padding(start = 16.dp, end = 10.dp, top = 10.dp, bottom = 2.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(Modifier.weight(1f)) {
                    Text("AI带你看视频", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                    Text("电脑下载 · GPU 转写 · 手机观看", fontSize = 12.sp, color = MaterialTheme.colorScheme.outline)
                }
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(50))
                        .background(if (conn.connected) Color(0xFFE5F5EA) else Color(0xFFFDE9E9))
                        .clickable(onClick = onSettings)
                        .padding(horizontal = 12.dp, vertical = 7.dp)
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp)
                    ) {
                        Box(Modifier.size(7.dp).clip(CircleShape).background(if (conn.connected) COL_OK else COL_ERR))
                        Text(
                            conn.status,
                            fontSize = 12.sp,
                            color = if (conn.connected) COL_OK else COL_ERR,
                            maxLines = 1, overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }

            OutlinedTextField(
                value = kw,
                onValueChange = { kw = it },
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
                placeholder = { Text("搜索标题或转写内容") },
                leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
                singleLine = true,
                shape = RoundedCornerShape(22.dp)
            )

            val why = aiWhy
            if (!why.isNullOrEmpty()) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp)
                        .clip(RoundedCornerShape(12.dp)).background(Color(0xFFFFF4E5))
                        .clickable(onClick = onOpenAiSetup).padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(Modifier.weight(1f)) {
                        Text("AI 纪要与问答还没就绪", fontSize = 13.sp, fontWeight = FontWeight.Medium, color = COL_WARN)
                        Text(
                            why, fontSize = 11.5.sp, lineHeight = 16.sp, color = COL_WARN,
                            maxLines = 2, overflow = TextOverflow.Ellipsis
                        )
                    }
                    Text("去配置 ›", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = COL_WARN)
                }
            }

            LazyColumn(
                modifier = Modifier.weight(1f),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 96.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                if (filtered.isEmpty()) {
                    item {
                        Column(
                            Modifier.fillMaxWidth().padding(top = 90.dp),
                            horizontalAlignment = Alignment.CenterHorizontally
                        ) {
                            Text("📺", fontSize = 46.sp)
                            Spacer(Modifier.height(10.dp))
                            Text(
                                if (kw.isEmpty()) "还没有记录" else "没有与「$kw」相关的记录",
                                fontWeight = FontWeight.SemiBold, fontSize = 15.sp
                            )
                            Text(
                                if (kw.isEmpty()) "点右下角 ＋ 粘贴视频链接\n电脑下载转写完成后在这里播放"
                                else "换个关键词试试",
                                fontSize = 13.sp, color = MaterialTheme.colorScheme.outline,
                                lineHeight = 20.sp
                            )
                        }
                    }
                }
                items(filtered, key = { it.id }) { rec ->
                    RecordCard(rec, onClick = { onOpen(rec.id) }, onLongClick = { delTarget = rec })
                }
            }
        }

        ExtendedFloatingActionButton(
            onClick = onImport,
            modifier = Modifier.align(Alignment.BottomEnd).padding(16.dp),
            icon = { Icon(Icons.Default.Add, contentDescription = null) },
            text = { Text("导入链接") }
        )
    }

    /* 长按卡片 = 整条删除：视频 + 关键帧 + 转写文本一起走，所以要写清楚删了什么 */
    delTarget?.let { rec ->
        AlertDialog(
            onDismissRequest = { delTarget = null },
            title = { Text("删除这条记录？") },
            text = {
                Text(
                    "「${rec.name}」将从手机删除，且不可恢复：\n" +
                        "· 视频缓存 " + Store.fmtSize(rec.localSize) + "\n" +
                        "· 关键帧 " + rec.frames.size + " 张\n" +
                        "· 转写文本与纪要" +
                        if (rec.state == St.RUNNING || rec.state == St.DOWNLOADING || rec.state == St.QUEUED)
                            "\n\n进行中的任务会一并中止。" else ""
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    app.store.delete(rec.id)
                    delTarget = null
                }) { Text("删除", color = COL_ERR, fontWeight = FontWeight.SemiBold) }
            },
            dismissButton = { TextButton(onClick = { delTarget = null }) { Text("取消") } }
        )
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun RecordCard(rec: Record, onClick: () -> Unit, onLongClick: () -> Unit) {
    val app = App.get
    /* 整张卡订阅 store.rev：Record 的字段是普通 var，进度轮询改的是同一个实例，
       records 流按 equals 合并不会发新值——不订阅这条信号，卡片就会停在旧状态，
       非得切页面重进才刷新（标题也是下载中途才拿到的，同样会漏）。 */
    app.store.rev.collectAsState().value
    val thumb = remember(rec.id, rec.frames.firstOrNull()) {
        val f = rec.frames.firstOrNull()?.let { app.store.frameFile(rec.id, it) }
        if (f != null && f.exists()) decodeSampled(f, 220, 128) else null
    }
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 1.dp)
    ) {
        Row(
            Modifier.fillMaxWidth().combinedClickable(onClick = onClick, onLongClick = onLongClick).padding(10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                Modifier.size(width = 116.dp, height = 66.dp).clip(RoundedCornerShape(10.dp)).background(Color(0xFF152238)),
                contentAlignment = Alignment.Center
            ) {
                if (thumb != null) {
                    Image(
                        thumb.asImageBitmap(), contentDescription = null,
                        contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize()
                    )
                } else {
                    Icon(Icons.Default.PlayArrow, contentDescription = null, tint = Color(0xFF5D78A3))
                }
            }
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    rec.name,
                    fontSize = 15.sp, fontWeight = FontWeight.SemiBold, lineHeight = 20.sp,
                    maxLines = 2, overflow = TextOverflow.Ellipsis
                )
                Spacer(Modifier.height(3.dp))
                StatusLine(rec)
                Spacer(Modifier.height(2.dp))
                Text(
                    rec.time + " · " + Store.fmtDur(rec.duration) +
                        (if (rec.localFile.isNotEmpty()) " · 已缓存" else ""),
                    fontSize = 12.sp, color = MaterialTheme.colorScheme.outline,
                    maxLines = 1, overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}

@Composable
private fun StatusLine(rec: Record) {
    val (color, label) = when (rec.state) {
        St.DONE -> COL_OK to "转写完成"
        St.RUNNING -> COL_RUN to rec.stage.ifEmpty { "转写中" } +
            (if (rec.total > 0) " ${rec.done}/${rec.total}" else "")
        St.QUEUED -> COL_GRAY to rec.stage.ifEmpty { "排队中" }
        St.DOWNLOADING -> COL_RUN to rec.stage.ifEmpty { "电脑下载中" }
        St.ABORTED -> COL_WARN to "已中止"
        else -> COL_ERR to rec.error.ifEmpty { "转写失败" }.let { if (it.length > 18) it.take(18) + "…" else it }
    }
    val live = rec.state == St.RUNNING || rec.state == St.QUEUED || rec.state == St.DOWNLOADING
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            (label.ifEmpty { "…" } + if (live) " · ${rec.overallPercent}%" else ""),
            fontSize = 12.sp, color = color,
            maxLines = 1, overflow = TextOverflow.Ellipsis
        )
        if (live || rec.caching) {
            LinearProgressIndicator(
                progress = rec.overallPercent.coerceIn(0, 100) / 100f,
                modifier = Modifier.width(72.dp).height(4.dp)
            )
        }
    }
}
