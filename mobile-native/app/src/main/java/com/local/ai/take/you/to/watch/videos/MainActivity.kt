package com.local.ai.take.you.to.watch.videos

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.List
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.local.ai.take.you.to.watch.videos.ui.AiSetupScreen
import com.local.ai.take.you.to.watch.videos.ui.AppTheme
import com.local.ai.take.you.to.watch.videos.ui.CacheScreen
import com.local.ai.take.you.to.watch.videos.ui.DetailScreen
import com.local.ai.take.you.to.watch.videos.ui.HomeScreen
import com.local.ai.take.you.to.watch.videos.ui.ImportSheet
import com.local.ai.take.you.to.watch.videos.ui.SettingsScreen
import com.local.ai.take.you.to.watch.videos.net.AiHub
import com.local.ai.take.you.to.watch.videos.net.AiSrc
import kotlinx.coroutines.flow.MutableStateFlow

/* 系统分享（抖音 → 本 App）落到这里，导入弹层监听它 */
object ShareBus {
    val pending = MutableStateFlow<String?>(null)
}

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        handleSend(intent)
        setContent { AppTheme { AppRoot() } }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleSend(intent)
    }

    private fun handleSend(i: Intent?) {
        if (i?.action == Intent.ACTION_SEND && i.type == "text/plain") {
            val txt = i.getStringExtra(Intent.EXTRA_TEXT) ?: return
            val m = Regex("https?://\\S+").find(txt) ?: return
            ShareBus.pending.value = m.value
        }
    }
}

sealed class Dest {
    object Home : Dest()
    object Cache : Dest()
    object Settings : Dest()
    object AiSetup : Dest()
    data class Detail(val id: Long) : Dest()
}

@Composable
fun AppRoot() {
    val app = App.get
    val nav = remember { mutableStateListOf<Dest>(Dest.Home) }
    val current = nav.last()
    var showImport by remember { mutableStateOf(false) }
    var importPreset by remember { mutableStateOf("") }

    LaunchedEffect(Unit) {
        ShareBus.pending.collect { link ->
            if (link != null) { importPreset = link; showImport = true; ShareBus.pending.value = null }
        }
    }

    /* 启动即连接：没配过地址就自动扫网段，配过就快速验证 */
    LaunchedEffect(Unit) {
        if (app.prefs.serverAddr.isEmpty()) app.api.connect { }
        else app.api.quickCheck()
        /* 一开机就发现 AI 用不了，而这台设备从没看过配置页——直接把人带到配置页，
           比让他在详情页一条条撞"还没就绪"要省事。只拦这一次。 */
        if (!app.prefs.aiSetupSeen && AiHub.mode(app.prefs, app.api).src == AiSrc.OFF) {
            app.prefs.aiSetupSeen = true
            nav.add(Dest.AiSetup)
        }
    }

    BackHandler(enabled = nav.size > 1) { nav.removeAt(nav.size - 1) }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        bottomBar = {
            if (current !is Dest.Detail) {
                NavigationBar {
                    NavigationBarItem(
                        selected = current == Dest.Home,
                        onClick = { nav.clear(); nav.add(Dest.Home) },
                        icon = { Icon(Icons.Default.Home, contentDescription = null) },
                        label = { Text("记录") }
                    )
                    NavigationBarItem(
                        selected = current == Dest.Cache,
                        onClick = { nav.clear(); nav.add(Dest.Cache) },
                        icon = { Icon(Icons.Default.List, contentDescription = null) },
                        label = { Text("缓存") }
                    )
                    NavigationBarItem(
                        selected = current == Dest.Settings,
                        onClick = { nav.clear(); nav.add(Dest.Settings) },
                        icon = { Icon(Icons.Default.Settings, contentDescription = null) },
                        label = { Text("设置") }
                    )
                }
            }
        }
    ) { pad ->
        /* DetailScreen 自带 Scaffold + TopAppBar，状态栏和导航条它自己会处理；
           外层再垫一次 pad，标题下面就会多出一条双倍状态栏高度的空白 */
        val outer = if (current is Dest.Detail) Modifier.fillMaxSize()
                    else Modifier.fillMaxSize().padding(pad)
        Box(outer) {
            when (val c = current) {
                is Dest.Home -> HomeScreen(
                    onOpen = { nav.add(Dest.Detail(it)) },
                    onImport = { importPreset = ""; showImport = true },
                    onSettings = { nav.clear(); nav.add(Dest.Settings) },
                    onOpenAiSetup = { nav.add(Dest.AiSetup) }
                )
                is Dest.Cache -> CacheScreen()
                is Dest.Settings -> SettingsScreen(
                    onOpenCache = { nav.clear(); nav.add(Dest.Cache) },
                    onOpenAiSetup = { nav.add(Dest.AiSetup) }
                )
                is Dest.AiSetup -> AiSetupScreen(onBack = { nav.removeAt(nav.size - 1) })
                is Dest.Detail -> DetailScreen(
                    c.id,
                    onBack = { nav.removeAt(nav.size - 1) },
                    onOpenAiSetup = { nav.add(Dest.AiSetup) }
                )
            }
        }
    }

    if (showImport) ImportSheet(preset = importPreset, onDismiss = { showImport = false })
}
