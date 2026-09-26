package com.local.ai.take.you.to.watch.videos.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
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
import com.local.ai.take.you.to.watch.videos.data.Store
import com.local.ai.take.you.to.watch.videos.media.decodeSampled

@Composable
fun CacheScreen() {
    val app = App.get
    val records by app.store.records.collectAsState()
    val cached = records.filter { it.localFile.isNotEmpty() || it.caching }
    var purgeAsk by remember { mutableStateOf(false) }
    var delTarget by remember { mutableStateOf<Record?>(null) }
    var toast by remember { mutableStateOf("") }

    Column(Modifier.fillMaxSize()) {
        Text(
            "缓存管理",
            style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold,
            modifier = Modifier.padding(start = 16.dp, top = 12.dp, bottom = 4.dp)
        )
        Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)
        ) {
            Column(Modifier.padding(16.dp)) {
                Text(
                    Store.fmtSize(app.store.usageBytes()),
                    fontSize = 26.sp, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary
                )
                Spacer(Modifier.height(4.dp))
                Text(
                    "视频保存在手机本地，删除后仅影响手机回放，电脑端视频与转写结果不受影响",
                    fontSize = 12.sp, color = MaterialTheme.colorScheme.outline, lineHeight = 18.sp
                )
            }
        }
        if (cached.isNotEmpty()) {
            Button(
                onClick = { purgeAsk = true },
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp)
            ) { Text("清理全部视频缓存（${cached.size} 个）") }
        }
        if (toast.isNotEmpty()) {
            Text(
                toast, fontSize = 12.sp, color = MaterialTheme.colorScheme.primary,
                modifier = Modifier.padding(horizontal = 16.dp)
            )
        }
        LazyColumn(
            Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            if (cached.isEmpty()) {
                item {
                    Column(
                        Modifier.fillMaxWidth().padding(top = 80.dp),
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        Text("📦", fontSize = 42.sp)
                        Spacer(Modifier.height(10.dp))
                        Text("还没有视频缓存", fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                        Text(
                            "转写完成后会自动缓存到手机，这里用来查看占用和清理",
                            fontSize = 13.sp, color = MaterialTheme.colorScheme.outline
                        )
                    }
                }
            }
            items(cached, key = { it.id }) { rec ->
                Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                    Row(
                        Modifier.fillMaxWidth().clickable { delTarget = rec }.padding(10.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        val thumb = remember(rec.id, rec.frames.firstOrNull()) {
                            val f = rec.frames.firstOrNull()?.let { app.store.frameFile(rec.id, it) }
                            if (f != null && f.exists()) decodeSampled(f, 220, 128) else null
                        }
                        Box(
                            Modifier.size(width = 96.dp, height = 56.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .background(Color(0xFF152238)),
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
                                rec.name, fontSize = 14.sp, fontWeight = FontWeight.SemiBold,
                                maxLines = 2, overflow = TextOverflow.Ellipsis, lineHeight = 19.sp
                            )
                            Text(
                                if (rec.caching) "缓存中…" else Store.fmtSize(rec.localSize) + " · " + Store.fmtDur(rec.duration),
                                fontSize = 12.sp,
                                color = if (rec.caching) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline
                            )
                        }
                        if (!rec.caching) {
                            IconButton(onClick = { delTarget = rec }) {
                                Icon(Icons.Default.Delete, contentDescription = "删除缓存", tint = Color(0xFFDC2626))
                            }
                        }
                    }
                }
            }
        }
    }

    if (purgeAsk) {
        AlertDialog(
            onDismissRequest = { purgeAsk = false },
            title = { Text("清理全部缓存？") },
            text = { Text("将删除全部 ${cached.size} 个视频的手机缓存。\n转写文本保留，电脑端不受影响。") },
            confirmButton = {
                TextButton(onClick = {
                    app.store.clearAllCache()
                    purgeAsk = false
                    toast = "已清理全部缓存"
                }) { Text("清理", color = Color(0xFFDC2626)) }
            },
            dismissButton = { TextButton(onClick = { purgeAsk = false }) { Text("取消") } }
        )
    }
    delTarget?.let { rec ->
        AlertDialog(
            onDismissRequest = { delTarget = null },
            title = { Text("删除这条缓存？") },
            text = { Text("「${rec.name}」的视频将从手机删除，转写文本保留。") },
            confirmButton = {
                TextButton(onClick = {
                    app.store.deleteLocal(rec.id)
                    delTarget = null
                    toast = "已删除缓存"
                }) { Text("删除", color = Color(0xFFDC2626)) }
            },
            dismissButton = { TextButton(onClick = { delTarget = null }) { Text("取消") } }
        )
    }
}
