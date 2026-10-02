package com.local.ai.take.you.to.watch.videos.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.local.ai.take.you.to.watch.videos.App
import com.local.ai.take.you.to.watch.videos.media.decodeQr
import kotlinx.coroutines.launch

@Composable
fun SettingsScreen(onOpenCache: () -> Unit, onOpenAiSetup: () -> Unit) {
    val app = App.get
    val conn by app.api.conn.collectAsState()
    val scope = rememberCoroutineScope()
    var addr by remember { mutableStateOf(app.prefs.serverAddr) }
    var token by remember { mutableStateOf(app.prefs.token) }
    var busy by remember { mutableStateOf(false) }
    var toast by remember { mutableStateOf("") }
    var logs by remember { mutableStateOf(app.prefs.readLog()) }
    var showLog by remember { mutableStateOf(false) }

    fun log(line: String) {
        app.prefs.addLog(line)
        logs = app.prefs.readLog()
    }

    /* 扫码配对：调系统相机拍一张照片，ZXing 本地识别，不需要相机权限申请界面 */
    val qrPicker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) {
            val payload = decodeQr(app, uri)
            if (payload != null && app.api.applyPairPayload(payload)) {
                addr = app.prefs.serverAddr
                token = app.prefs.token
                log("扫码成功：${app.prefs.serverAddr}")
                toast = "扫码成功，正在连接…"
                busy = true
                scope.launch {
                    val ok = app.api.connect { log(it) }
                    busy = false
                    toast = if (ok) "已连接电脑" else "连接失败，请看连接日志"
                }
            } else {
                toast = if (payload == null) "照片里没有识别到二维码" else "这不是本 App 的配对码"
            }
        }
    }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)
    ) {
        Text("设置", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(12.dp))

        /* ---- 电脑连接 ---- */
        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
            Column(Modifier.fillMaxWidth().padding(16.dp)) {
                Text("电脑连接", fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                Spacer(Modifier.height(10.dp))
                Box(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp))
                        .background(
                            if (conn.connected) Color(0xFFE5F5EA) else Color(0xFFFDE9E9)
                        )
                        .padding(12.dp)
                ) {
                    Text(
                        conn.status + (if (conn.connected) " · " + conn.address.replaceFirst("http://", "") else ""),
                        fontSize = 13.sp,
                        color = if (conn.connected) Color(0xFF16A34A) else Color(0xFFDC2626)
                    )
                }
                Spacer(Modifier.height(10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Button(
                        onClick = {
                            busy = true; toast = ""
                            scope.launch {
                                val ok = app.api.connect { log(it) }
                                busy = false
                                addr = app.prefs.serverAddr
                                toast = if (ok) "已连接电脑" else "未找到电脑（详见连接日志）"
                            }
                        },
                        enabled = !busy,
                        modifier = Modifier.weight(1f)
                    ) {
                        if (busy) {
                    CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary)
                        } else Text("自动寻找电脑")
                    }
                    OutlinedButton(onClick = { qrPicker.launch("image/*") }, enabled = !busy, modifier = Modifier.weight(1f)) {
                        Text("扫码配对")
                    }
                }
                Spacer(Modifier.height(12.dp))
                OutlinedTextField(
                    value = addr,
                    onValueChange = { addr = it },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("服务器地址（手动兜底）") },
                    placeholder = { Text("http://192.168.x.x:3210") },
                    singleLine = true, shape = RoundedCornerShape(12.dp)
                )
                Spacer(Modifier.height(8.dp))
                OutlinedButton(
                    onClick = {
                        busy = true; toast = ""
                        scope.launch {
                            val a = addr.trim().trimEnd('/')
                            val ok = a.startsWith("http") && app.api.testAddress(a)
                            busy = false
                            if (ok) {
                                app.prefs.serverAddr = a
                                addr = a
                                log("手动测试成功：$a")
                                app.api.quickCheck()
                                toast = "连接成功，已保存"
                            } else {
                                log("手动测试失败：$a")
                                toast = "连接失败，请检查地址与网络"
                            }
                        }
                    },
                    enabled = !busy,
                    modifier = Modifier.fillMaxWidth()
                ) { Text("测试连接并保存") }

                Spacer(Modifier.height(8.dp))
                Text(
                    if (showLog) "收起连接日志" else "连接日志",
                    fontSize = 13.sp, color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .clickable { showLog = !showLog }
                        .padding(4.dp)
                )
                if (showLog) {
                    Box(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp))
                            .background(MaterialTheme.colorScheme.surfaceVariant)
                            .padding(10.dp)
                    ) {
                        Text(
                            if (logs.isEmpty()) "（点「自动寻找电脑」后显示过程）" else logs.joinToString("\n"),
                            fontSize = 11.sp, lineHeight = 16.sp, color = MaterialTheme.colorScheme.outline
                        )
                    }
                }
            }
        }

        Spacer(Modifier.height(12.dp))

        /* ---- 访问令牌 ---- */
        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
            Column(Modifier.fillMaxWidth().padding(16.dp)) {
                Text("访问令牌", fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(
                    value = token,
                    onValueChange = { token = it; app.prefs.token = it },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("仅电脑开启公网访问时需要，一般留空") },
                    singleLine = true, shape = RoundedCornerShape(12.dp)
                )
                Text(
                    "家庭 Wi-Fi 与 Tailscale 直连无需令牌；扫码配对会自动填入。",
                    fontSize = 12.sp, color = MaterialTheme.colorScheme.outline,
                    lineHeight = 17.sp, modifier = Modifier.padding(top = 6.dp)
                )
            }
        }

        Spacer(Modifier.height(12.dp))

        /* ---- AI 能力（纪要 / 问答）：配置细节收进专门页，这里只报状态 ---- */
        var aiMode by remember { mutableStateOf<com.local.ai.take.you.to.watch.videos.net.AiMode?>(null) }
        LaunchedEffect(Unit) {
            aiMode = com.local.ai.take.you.to.watch.videos.net.AiHub.mode(app.prefs, app.api)
        }
        val am = aiMode
        Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            modifier = Modifier.fillMaxWidth().clickable(onClick = onOpenAiSetup)
        ) {
            Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("AI 能力（纪要 / 问答）", fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                    Text(
                        when {
                            am == null -> "检测中…"
                            am.src == com.local.ai.take.you.to.watch.videos.net.AiSrc.OFF -> "未就绪 · " + am.why
                            else -> (if (am.src == com.local.ai.take.you.to.watch.videos.net.AiSrc.DIRECT)
                                "手机直连大模型" else "由电脑的大模型代跑") + " · " + am.model
                        },
                        fontSize = 12.sp, maxLines = 3,
                        color = if (am != null && am.src == com.local.ai.take.you.to.watch.videos.net.AiSrc.OFF)
                            MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.outline,
                        lineHeight = 17.sp
                    )
                }
                Text("\u203a", fontSize = 20.sp, color = MaterialTheme.colorScheme.outline)
            }
        }

        Spacer(Modifier.height(12.dp))

        /* ---- 缓存入口 ---- */
        Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            modifier = Modifier.fillMaxWidth().clickable(onClick = onOpenCache)
        ) {
            Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("缓存管理", fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                    Text(
                        "占用 " + com.local.ai.take.you.to.watch.videos.data.Store.fmtSize(app.store.usageBytes()),
                        fontSize = 12.sp, color = MaterialTheme.colorScheme.outline
                    )
                }
                Text("›", fontSize = 20.sp, color = MaterialTheme.colorScheme.outline)
            }
        }

        Spacer(Modifier.height(20.dp))
        Text(
            "AI带你看视频 v3.0（原生版）\n电脑负责下载与转写，手机仅作远程客户端",
            fontSize = 11.sp, color = MaterialTheme.colorScheme.outline, lineHeight = 17.sp,
            modifier = Modifier.align(Alignment.CenterHorizontally)
        )
        Spacer(Modifier.height(24.dp))

        if (toast.isNotEmpty()) {
            AlertDialog(
                onDismissRequest = { toast = "" },
                title = { Text("提示") },
                text = { Text(toast) },
                confirmButton = { TextButton(onClick = { toast = "" }) { Text("知道了") } }
            )
        }
    }
}
