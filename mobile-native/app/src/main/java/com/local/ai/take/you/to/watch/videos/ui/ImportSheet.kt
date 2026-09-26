package com.local.ai.take.you.to.watch.videos.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.ui.Alignment
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.local.ai.take.you.to.watch.videos.App
import kotlinx.coroutines.launch

/* 从链接导入：粘贴分享文案自动抠链接；由电脑 yt-dlp 下载，手机锁屏不影响 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ImportSheet(preset: String, onDismiss: () -> Unit) {
    val app = App.get
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    var text by remember { mutableStateOf(preset) }
    var cookie by remember { mutableStateOf("") }
    var cookieExpanded by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var err by remember { mutableStateOf("") }

    LaunchedEffect(preset) { if (preset.isNotEmpty()) text = preset }

    fun submit() {
        val link = Regex("https?://\\S+").find(text)?.value ?: text.trim()
        if (!link.startsWith("http")) { err = "请输入视频链接（可直接粘贴整段分享文案）"; return }
        if (!app.api.conn.value.connected && app.prefs.serverAddr.isEmpty()) {
            busy = true
            scope.launch {
                val ok = app.api.connect { }
                busy = false
                if (ok) { busy = true; app.store.importLink(link, cookie); onDismiss() }
                else err = "未找到电脑：请确认手机与电脑同一 Wi-Fi 且电脑已打开程序"
            }
            return
        }
        busy = true
        app.store.importLink(link, cookie)
        onDismiss()
    }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp)) {
            Text("从链接导入视频", style = MaterialTheme.typography.titleLarge, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold)
            Spacer(Modifier.height(12.dp))
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                OutlinedTextField(
                    value = text,
                    onValueChange = { text = it; err = "" },
                    modifier = Modifier.weight(1f),
                    placeholder = { Text("粘贴链接或整段分享文案") },
                    singleLine = true,
                    shape = RoundedCornerShape(12.dp)
                )
                /* 显式点击才读剪贴板：Android 13 起读剪贴板会有系统提示，不宜打开即读 */
                TextButton(onClick = {
                    val clip = clipboard.getText()?.text.orEmpty()
                    val link = Regex("https?://\\S+").find(clip)?.value
                    if (link == null) err = "剪贴板里没有链接：请先在抖音点「分享 → 复制链接」"
                    else { text = clip; err = "" }
                }) { Text("粘贴", fontSize = 15.sp) }
            }
            Spacer(Modifier.height(10.dp))
            CookieDropdown(cookie, cookieExpanded, { cookieExpanded = it }, { cookie = it; cookieExpanded = false })
            if (err.isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                Text(err, color = MaterialTheme.colorScheme.error, fontSize = 13.sp, lineHeight = 18.sp)
            }
            Spacer(Modifier.height(14.dp))
            Button(onClick = { submit() }, enabled = !busy, modifier = Modifier.fillMaxWidth().height(52.dp)) {
                if (busy) {
                    LinearProgressIndicator(Modifier.width(24.dp).height(20.dp), color = MaterialTheme.colorScheme.onPrimary)
                    Spacer(Modifier.width(10.dp))
                }
                Text(if (busy) "请稍候…" else "交给电脑下载并转写", fontSize = 16.sp)
            }
            Spacer(Modifier.height(10.dp))
            Text(
                "由电脑上的 yt-dlp 下载完整视频并自动转写，手机可锁屏，完成后自动出现在记录里。需要登录的内容请让电脑先登录，或把 cookies.txt 放到电脑项目目录。",
                fontSize = 12.sp, color = MaterialTheme.colorScheme.outline, lineHeight = 18.sp
            )
            Spacer(Modifier.height(28.dp))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun CookieDropdown(value: String, expanded: Boolean, onExpand: (Boolean) -> Unit, onPick: (String) -> Unit) {
    val label = when (value) {
        "edge" -> "电脑 Edge 浏览器 Cookie"
        "chrome" -> "电脑 Chrome 浏览器 Cookie"
        else -> "自动（cookies.txt / 无需登录站点）"
    }
    ExposedDropdownMenuBox(expanded = expanded, onExpandedChange = onExpand) {
        OutlinedTextField(
            value = label,
            onValueChange = {},
            readOnly = true,
            modifier = Modifier.fillMaxWidth().menuAnchor(),
            label = { Text("Cookie 来源（需登录的站点才用得上）") },
            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = expanded) },
            shape = RoundedCornerShape(12.dp)
        )
        ExposedDropdownMenu(expanded = expanded, onDismissRequest = { onExpand(false) }) {
            DropdownMenuItem(text = { Text("自动（cookies.txt / 无需登录站点）") }, onClick = { onPick("") })
            DropdownMenuItem(text = { Text("电脑 Edge 浏览器 Cookie") }, onClick = { onPick("edge") })
            DropdownMenuItem(text = { Text("电脑 Chrome 浏览器 Cookie") }, onClick = { onPick("chrome") })
        }
    }
}
