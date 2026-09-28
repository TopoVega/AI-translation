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
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.local.ai.take.you.to.watch.videos.App
import com.local.ai.take.you.to.watch.videos.media.decodeQr
import kotlinx.coroutines.launch

@Composable
fun SettingsScreen(onOpenCache: () -> Unit) {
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

        /* ---- 手机直连大模型（可选） ---- */
        val cs = rememberCoroutineScope()
        var directOn by remember { mutableStateOf(app.prefs.aiDirectOn) }
        var dBase by remember { mutableStateOf(app.prefs.aiBase) }
        var dKey by remember { mutableStateOf(app.prefs.aiKey) }
        var dModel by remember { mutableStateOf(app.prefs.aiModel) }
        var dMsg by remember { mutableStateOf("") }
        var dBusy by remember { mutableStateOf(false) }
        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
            Column(Modifier.fillMaxWidth().padding(16.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("手机直连大模型", fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                        Text(
                            "开了之后不用连电脑也能出纪要和问答；关掉则一切照旧走电脑。",
                            fontSize = 12.sp, color = MaterialTheme.colorScheme.outline, lineHeight = 17.sp
                        )
                    }
                    Switch(checked = directOn, onCheckedChange = {
                        directOn = it; app.prefs.aiDirectOn = it; dMsg = ""
                    })
                }
                if (directOn) {
                    Spacer(Modifier.height(10.dp))
                    OutlinedTextField(
                        value = dBase,
                        onValueChange = { dBase = it; app.prefs.aiBase = it },
                        modifier = Modifier.fillMaxWidth(),
                        label = { Text("接口地址（OpenAI 兼容）") },
                        placeholder = { Text("https://open.bigmodel.cn/api/paas/v4") },
                        singleLine = true, shape = RoundedCornerShape(12.dp)
                    )
                    OutlinedTextField(
                        value = dKey,
                        onValueChange = { dKey = it; app.prefs.aiKey = it },
                        modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                        label = { Text("API Key") },
                        singleLine = true, visualTransformation = PasswordVisualTransformation(),
                        shape = RoundedCornerShape(12.dp)
                    )
                    OutlinedTextField(
                        value = dModel,
                        onValueChange = { dModel = it; app.prefs.aiModel = it },
                        modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                        label = { Text("模型名（留空 = glm-4-air）") },
                        singleLine = true, shape = RoundedCornerShape(12.dp)
                    )
                    Row(
                        Modifier.fillMaxWidth().padding(top = 10.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        OutlinedButton(enabled = !dBusy, onClick = {
                            dMsg = ""; dBusy = true
                            cs.launch {
                                dMsg = try {
                                    "✓ " + com.local.ai.take.you.to.watch.videos.net.AiHub
                                        .testDirect(com.local.ai.take.you.to.watch.videos.net.AiHub.cfg(app.prefs))
                                } catch (e: Exception) {
                                    "✗ " + (e.message ?: e.javaClass.simpleName)
                                }
                                dBusy = false
                            }
                        }) { Text(if (dBusy) "测试中…" else "测试连接") }
                        OutlinedButton(enabled = !dBusy, onClick = {
                            dMsg = ""; dBusy = true
                            cs.launch {
                                val (code, j) = app.api.aiKeyFromPc()
                                when {
                                    code == 200 && j.optString("key").isNotEmpty() -> {
                                        app.prefs.aiBase = j.optString("base")
                                        app.prefs.aiKey = j.optString("key")
                                        if (j.optString("model").isNotEmpty()) app.prefs.aiModel = j.optString("model")
                                        dBase = app.prefs.aiBase; dKey = app.prefs.aiKey; dModel = app.prefs.aiModel
                                        dMsg = "✓ 已从电脑取回地址与 Key"
                                    }
                                    code == 409 -> dMsg = "✗ 电脑端还没配置大模型，先在电脑端「设置 → AI 能力」填好"
                                    code == 0 -> dMsg = "✗ " + j.optString("error")
                                    else -> dMsg = "✗ 电脑端拒绝（$code）"
                                }
                                dBusy = false
                            }
                        }) { Text("从电脑取 Key") }
                        Text(
                            "今日已用 ${app.prefs.aiCallsToday()} 次",
                            fontSize = 12.sp, color = MaterialTheme.colorScheme.outline
                        )
                    }
                    if (dMsg.isNotEmpty()) {
                        Text(
                            dMsg, fontSize = 12.sp, lineHeight = 18.sp,
                            color = if (dMsg.startsWith("✓")) MaterialTheme.colorScheme.primary
                            else MaterialTheme.colorScheme.error,
                            modifier = Modifier.padding(top = 6.dp)
                        )
                    }
                    Text(
                        "Key 只写进这台手机的私有存储，不会打进安装包、也不会上传到任何地方。" +
                            "代价是：手机丢失或被 root 后 Key 有暴露风险，且这台设备上的调用" +
                            "不再受电脑那份预算与缓存约束（本地限 ${com.local.ai.take.you.to.watch.videos.net.AiHub.DAY_LIMIT} 次/天）。",
                        fontSize = 11.sp, color = MaterialTheme.colorScheme.outline,
                        lineHeight = 16.sp, modifier = Modifier.padding(top = 8.dp)
                    )
                }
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
