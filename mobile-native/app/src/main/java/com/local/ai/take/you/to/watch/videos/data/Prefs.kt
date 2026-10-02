package com.local.ai.take.you.to.watch.videos.data

import android.content.Context
import com.google.gson.Gson
import com.google.gson.reflect.TypeToken

/* 轻量偏好：电脑地址、令牌、Tailscale 地址表、连接日志 */
class Prefs(ctx: Context) {
    private val sp = ctx.getSharedPreferences("native_app", Context.MODE_PRIVATE)
    private val gson = Gson()

    var serverAddr: String
        get() = (sp.getString("server_addr", "") ?: "").trim().trimEnd('/')
        set(v) { sp.edit().putString("server_addr", v.trim().trimEnd('/')).apply() }

    var token: String
        get() = sp.getString("proxy_token", "") ?: ""
        set(v) { sp.edit().putString("proxy_token", v.trim()).apply() }

    /* 出门（4G + Tailscale）时优先尝试的地址表，来自 /api/lan/info 的 tailscaleIPs */
    var tsServers: MutableList<String>
        get() = try {
            gson.fromJson(sp.getString("ts_servers", "[]"), object : TypeToken<MutableList<String>>() {}.type) ?: mutableListOf()
        } catch (e: Exception) { mutableListOf() }
        set(v) { sp.edit().putString("ts_servers", gson.toJson(v.distinct())).apply() }

    /* ---------- 手机直连大模型（可选） ----------
       Key 由用户在 App 里手输，只进 MODE_PRIVATE 的私有偏好文件：
       不写进 APK（apk 是签名 zip，谁拿到都能解出 Key），也不下发给别的设备。
       代价是这台手机丢了/被 root，Key 就有暴露风险——所以同时记一个当日调用数兜底。 */
    var aiDirectOn: Boolean
        get() = sp.getBoolean("ai_direct_on", false)
        set(v) { sp.edit().putBoolean("ai_direct_on", v).apply() }

    var aiBase: String
        get() = (sp.getString("ai_base", "") ?: "").trim().trimEnd('/')
        set(v) { sp.edit().putString("ai_base", v.trim().trimEnd('/')).apply() }

    var aiKey: String
        get() = sp.getString("ai_key", "") ?: ""
        set(v) { sp.edit().putString("ai_key", v.trim()).apply() }

    var aiModel: String
        get() = (sp.getString("ai_model", "") ?: "").trim()
        set(v) { sp.edit().putString("ai_model", v.trim()).apply() }

    /* AI 配置页只自动弹一次：每次都拦路比拦路本身更烦人 */
    var aiSetupSeen: Boolean
        get() = sp.getBoolean("ai_setup_seen", false)
        set(v) { sp.edit().putBoolean("ai_setup_seen", v).apply() }

    /* 当日调用计数：手机上的东西容易被连点，账单不该靠自觉 */
    fun aiCallsToday(): Int {
        return if (sp.getString("ai_day", null) == today()) sp.getInt("ai_calls", 0) else 0
    }

    fun aiCallUsed(): Int {
        val n = aiCallsToday() + 1
        sp.edit().putString("ai_day", today()).putInt("ai_calls", n).apply()
        return n
    }

    private fun today(): String = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(java.util.Date())

    fun addLog(line: String) {
        val logs = ArrayList(readLog())
        logs.add(line)
        sp.edit().putString("scan_log", gson.toJson(logs.takeLast(40))).apply()
    }

    fun readLog(): List<String> = try {
        gson.fromJson(sp.getString("scan_log", "[]"), object : TypeToken<List<String>>() {}.type) ?: emptyList()
    } catch (e: Exception) { emptyList() }
}
