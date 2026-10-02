package com.local.ai.take.you.to.watch.videos.ui

import androidx.compose.foundation.background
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
import androidx.compose.runtime.LaunchedEffect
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
import com.local.ai.take.you.to.watch.videos.net.AiHub
import com.local.ai.take.you.to.watch.videos.net.AiMode
import com.local.ai.take.you.to.watch.videos.net.AiSrc
import kotlinx.coroutines.launch
import org.json.JSONObject

/* AI 能力的落地页。
   此前配置埋在「设置」长页的中段，手机上看到"AI 没就绪"却找不到去哪儿修，
   只能干瞪眼。这一页只回答三件事：现在走哪条路、不通是因为什么、下一步按哪个键。 */
@Composable
fun AiSetupScreen(onBack: () -> Unit) {
    val app = App.get
    val scope = rememberCoroutineScope()
    var mode by remember { mutableStateOf<AiMode?>(null) }
    var pc by remember { mutableStateOf<JSONObject?>(null) }
    var probing by remember { mutableStateOf(true) }
    var directOn by remember { mutableStateOf(app.prefs.aiDirectOn) }
    var dBase by remember { mutableStateOf(app.prefs.aiBase) }
    var dKey by remember { mutableStateOf(app.prefs.aiKey) }
    var dModel by remember { mutableStateOf(app.prefs.aiModel) }
    var dMsg by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }

    fun probe() {
        probing = true
        scope.launch {
            pc = try { app.api.aiStatus() } catch (e: Exception) { null }
            mode = AiHub.mode(app.prefs, app.api)
            probing = false
        }
    }
    LaunchedEffect(Unit) { probe() }

    val m = mode
    val ready = m != null && m.src != AiSrc.OFF
    val viaDirect = m?.src == AiSrc.DIRECT

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("AI 能力配置", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                Text(
                    "纪要与问答有两种跑法：让电脑的大模型干活，或手机自己连",
                    fontSize = 12.sp, color = MaterialTheme.colorScheme.outline, lineHeight = 17.sp
                )
            }
            TextButton(onClick = onBack) { Text("完成") }
        }
        Spacer(Modifier.height(12.dp))

        /* ---------- 当前状态 ---------- */
        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
            Column(Modifier.fillMaxWidth().padding(16.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp))
                            .background(
                                when {
                                    probing || m == null -> Color(0xFFF3F4F6)
                                    ready -> Color(0xFFE5F5EA)
                                    else -> Color(0xFFFDE9E9)
                                }
                            ).padding(12.dp)
                    ) {
                        Column {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                if (probing || m == null) {
                                    CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp)
                                    Spacer(Modifier.size(8.dp))
                                    Text("正在检测…", fontSize = 13.sp)
                                } else {
                                    Text(
                                        if (ready) "已就绪 · " + (if (viaDirect) "手机直连大模型" else "由电脑的大模型代跑")
                                        else "还没就绪",
                                        fontSize = 14.sp, fontWeight = FontWeight.SemiBold,
                                        color = if (ready) Color(0xFF16A34A) else Color(0xFFDC2626)
                                    )
                                }
                            }
                            if (m != null && !ready) {
                                Text(
                                    m.why.ifEmpty { "尚未开启 AI 能力。" },
                                    fontSize = 12.sp, lineHeight = 17.sp,
                                    color = Color(0xFFDC2626), modifier = Modifier.padding(top = 4.dp)
                                )
                            }
                            if (m != null && ready) {
                                Text(
                                    "模型：" + m.model +
                                        if (viaDirect) " · 今日已用 ${app.prefs.aiCallsToday()}/${AiHub.DAY_LIMIT} 次"
                                        else pc?.let {
                                            " · 电脑本月 ${it.optInt("monthCalls")} 次 / ${it.optInt("monthTokens")} tokens" +
                                                (if (it.opt("monthEstCny") != null && it.optDouble("monthEstCny", 0.0) > 0)
                                                    " · 约 ¥" + it.optDouble("monthEstCny") else "")
                                        } ?: "",
                                    fontSize = 12.sp, lineHeight = 17.sp,
                                    color = MaterialTheme.colorScheme.outline,
                                    modifier = Modifier.padding(top = 4.dp)
                                )
                            }
                        }
                    }
                }
                Spacer(Modifier.height(10.dp))
                OutlinedButton(enabled = !probing, onClick = { probe() }) {
                    Text(if (probing) "检测中…" else "重新检测")
                }
            }
        }

        Spacer(Modifier.height(12.dp))

        /* ---------- 路线一：电脑 ---------- */
        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
            Column(Modifier.fillMaxWidth().padding(16.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("路线一 · 让电脑的大模型干活", fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                    Spacer(Modifier.size(8.dp))
                    Text(
                        "推荐",
                        fontSize = 11.sp, color = MaterialTheme.colorScheme.onPrimary,
                        modifier = Modifier.clip(RoundedCornerShape(6.dp))
                            .background(MaterialTheme.colorScheme.primary).padding(horizontal = 6.dp, vertical = 2.dp)
                    )
                }
                Text(
                    "Key 只留在电脑，手机不碰；长视频分段归纳也在电脑 GPU 旁边的网络上跑，省手机流量。",
                    fontSize = 12.sp, color = MaterialTheme.colorScheme.outline, lineHeight = 17.sp,
                    modifier = Modifier.padding(top = 4.dp, bottom = 8.dp)
                )
                Step(1, "在电脑上打开「AI带你看视频」：双击 START.bat，或运行项目里 dist\\win-unpacked 的 exe，等它显示模型就绪。")
                Step(2, "点电脑端右上角「设置」，找到「AI 纪要 / 问答（大模型接口…）」这一栏。")
                Step(3, "填三项后点「保存 AI 配置」，再点「测试连接」：\n" +
                    "接口地址  https://open.bigmodel.cn/api/paas/v4\n" +
                    "API Key   你的 Key\n" +
                    "模型名    glm-4-air")
                Step(4, "手机和电脑连同一个 Wi-Fi（App 顶部显示已连接的地址即算通）；出门在外用 Tailscale。")
                Step(5, "回到这一页点「重新检测」，上面变成「已就绪 · 由电脑的大模型代跑」就成了。")
                Text(
                    "电脑端存好 Key 后，这里点「从电脑取 Key」可以把它取到手机上作备用（只在你要开路线二时才需要）。",
                    fontSize = 11.sp, color = MaterialTheme.colorScheme.outline, lineHeight = 16.sp,
                    modifier = Modifier.padding(top = 6.dp)
                )
            }
        }

        Spacer(Modifier.height(12.dp))

        /* ---------- 路线二：手机直连 ---------- */
        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
            Column(Modifier.fillMaxWidth().padding(16.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("路线二 · 手机自己连大模型", fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                        Text(
                            "不连电脑也能出纪要和问答；关掉则一切照旧走电脑。",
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
                        Button(enabled = !busy, onClick = {
                            dMsg = ""; busy = true
                            scope.launch {
                                dMsg = try {
                                    "✓ " + AiHub.testDirect(AiHub.cfg(app.prefs))
                                } catch (e: Exception) {
                                    "✗ " + (e.message ?: e.javaClass.simpleName)
                                }
                                busy = false
                                probe()
                            }
                        }) { Text(if (busy) "测试中…" else "测试连接") }
                        OutlinedButton(enabled = !busy, onClick = {
                            dMsg = ""; busy = true
                            scope.launch {
                                val (code, j) = app.api.aiKeyFromPc()
                                when {
                                    code == 200 && j.optString("key").isNotEmpty() -> {
                                        app.prefs.aiBase = j.optString("base")
                                        app.prefs.aiKey = j.optString("key")
                                        if (j.optString("model").isNotEmpty()) app.prefs.aiModel = j.optString("model")
                                        dBase = app.prefs.aiBase; dKey = app.prefs.aiKey; dModel = app.prefs.aiModel
                                        dMsg = "✓ 已从电脑取回地址与 Key"
                                    }
                                    code == 409 -> dMsg = "✗ 电脑端还没保存过大模型 Key，先按路线一第 3 步填好"
                                    code == 0 -> dMsg = "✗ " + j.optString("error")
                                    else -> dMsg = "✗ 电脑端拒绝（$code）"
                                }
                                busy = false
                                probe()
                            }
                        }) { Text("从电脑取 Key") }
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
                        "今日已用 ${app.prefs.aiCallsToday()} / ${AiHub.DAY_LIMIT} 次。" +
                            "Key 只写进这台手机的私有存储，不打进安装包、也不上传到任何地方。" +
                            "代价是：手机丢失或被 root 后 Key 有暴露风险，且这台设备上的调用不受电脑那份月度预算与缓存约束" +
                            "（本地兜底 ${AiHub.DAY_LIMIT} 次/天）。",
                        fontSize = 11.sp, color = MaterialTheme.colorScheme.outline,
                        lineHeight = 16.sp, modifier = Modifier.padding(top = 8.dp)
                    )
                }
            }
        }

        Spacer(Modifier.height(12.dp))

        /* ---------- 对号入座 ---------- */
        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
            Column(Modifier.fillMaxWidth().padding(16.dp)) {
                Text("还是不通时对号入座", fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                Spacer(Modifier.height(8.dp))
                Fix(
                    "连不上电脑端的 AI 服务",
                    "电脑上的 App 没在跑，或跑的是本次更新之前的旧进程——旧版没有 AI 接口。彻底退出电脑端再重开一次。"
                )
                Fix(
                    "电脑端还没配置大模型",
                    "按路线一第 3 步填写并「保存 AI 配置」。保存后即刻生效，不用重启电脑端。"
                )
                Fix(
                    "已开启手机直连，但接口地址或 Key 还没填完整",
                    "地址要带 https:// 且结尾不用写 /chat/completions；Key 粘贴时别带前后的空格。"
                )
                Fix(
                    "测试连接报 401 / 429",
                    "401 是 Key 不对或已失效（去服务商后台重新生成）；429 是账号侧限流或欠费，换模型名或稍后再试。"
                )
                Fix(
                    "纪要时间轴全挤在开头几分钟",
                    "那是更新前的旧缓存。在纪要页重新生成一次即可，新版会按全片真实时间轴输出。"
                )
            }
        }
        Spacer(Modifier.height(20.dp))
    }
}

@Composable
private fun Step(n: Int, text: String) {
    Row(
        Modifier.fillMaxWidth().padding(vertical = 4.dp),
        verticalAlignment = Alignment.Top
    ) {
        Box(
            Modifier.size(18.dp).clip(RoundedCornerShape(9.dp))
                .background(MaterialTheme.colorScheme.primaryContainer),
            contentAlignment = Alignment.Center
        ) { Text("$n", fontSize = 11.sp, color = MaterialTheme.colorScheme.onPrimaryContainer) }
        Spacer(Modifier.size(8.dp))
        Text(text, fontSize = 12.5.sp, lineHeight = 18.sp, modifier = Modifier.weight(1f))
    }
}

@Composable
private fun Fix(symptom: String, cause: String) {
    Column(Modifier.fillMaxWidth().padding(vertical = 5.dp)) {
        Text("· " + symptom, fontSize = 12.5.sp, fontWeight = FontWeight.Medium, lineHeight = 18.sp)
        Text(cause, fontSize = 11.5.sp, color = MaterialTheme.colorScheme.outline, lineHeight = 17.sp,
            modifier = Modifier.padding(start = 12.dp, top = 2.dp))
    }
}
