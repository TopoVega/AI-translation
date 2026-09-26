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

    fun addLog(line: String) {
        val logs = ArrayList(readLog())
        logs.add(line)
        sp.edit().putString("scan_log", gson.toJson(logs.takeLast(40))).apply()
    }

    fun readLog(): List<String> = try {
        gson.fromJson(sp.getString("scan_log", "[]"), object : TypeToken<List<String>>() {}.type) ?: emptyList()
    } catch (e: Exception) { emptyList() }
}
