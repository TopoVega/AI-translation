package com.local.ai.take.you.to.watch.videos

import android.app.Application
import com.local.ai.take.you.to.watch.videos.data.Prefs
import com.local.ai.take.you.to.watch.videos.data.Store
import com.local.ai.take.you.to.watch.videos.net.Api

class App : Application() {
    lateinit var prefs: Prefs
    lateinit var api: Api
    lateinit var store: Store

    override fun onCreate() {
        super.onCreate()
        get = this
        prefs = Prefs(this)
        api = Api(prefs)
        store = Store(this, api, prefs)
        store.load()
        store.resumeAll()   // 恢复上次未完成的下载/转写轮询（任务本体在电脑上继续跑）
    }

    companion object {
        lateinit var get: App
    }
}
