package com.local.ai.take.you.to.watch.videos.media

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaMetadataRetriever
import java.io.File

/* 时长探测（秒） */
fun probeDuration(f: File): Long {
    val r = MediaMetadataRetriever()
    return try {
        r.setDataSource(f.path)
        val ms = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0
        ms / 1000
    } catch (_: Exception) { 0 } finally {
        try { r.release() } catch (_: Exception) {}
    }
}

/* 关键帧抽取：同步帧模式（快），固定间隔采样，上限 60 张。
   输出 filesDir/frames/<id>/<t>.jpg，返回采到的时间戳列表。 */
fun extractFrames(recId: Long, video: File, durationSec: Long): MutableList<Long> {
    val out = mutableListOf<Long>()
    if (durationSec <= 0) return out
    val dir = File(video.parentFile?.parentFile, "frames/$recId")
    dir.deleteRecursively()
    dir.mkdirs()
    val step = if (durationSec > 1800) 30 else if (durationSec > 600) 20 else 10
    val r = MediaMetadataRetriever()
    try {
        r.setDataSource(video.path)
        var t = step.toLong()
        while (t < durationSec && out.size < 60) {
            val bmp = try {
                r.getFrameAtTime(t * 1000 * 1000, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
            } catch (_: Exception) { null } ?: break
            val scaled = scaleWidth(bmp, 320)
            val f = File(dir, "$t.jpg")
            f.outputStream().use { scaled.compress(Bitmap.CompressFormat.JPEG, 70, it) }
            if (scaled !== bmp) scaled.recycle()
            out.add(t)
            t += step
        }
    } catch (_: Exception) {
        // 抽帧失败不影响主流程
    } finally {
        try { r.release() } catch (_: Exception) {}
    }
    return out
}

private fun scaleWidth(src: Bitmap, w: Int): Bitmap {
    if (src.width <= w) return src
    val h = (src.height * (w.toFloat() / src.width)).toInt().coerceAtLeast(1)
    return Bitmap.createScaledBitmap(src, w, h, true)
}

/* 列表缩略图解码：按目标尺寸粗略降采样，避免长列表卡顿 */
fun decodeSampled(f: File, reqW: Int, reqH: Int): Bitmap? {
    if (!f.exists()) return null
    return try {
        val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(f.path, opts)
        var sample = 1
        while (opts.outWidth / (sample * 2) >= reqW && opts.outHeight / (sample * 2) >= reqH) sample *= 2
        BitmapFactory.decodeFile(f.path, BitmapFactory.Options().apply { inSampleSize = sample })
    } catch (_: Exception) { null }
}

/* 从相册照片识别二维码（ZXing 纯 Java 解码，不需要相机权限） */
fun decodeQr(context: Context, uri: android.net.Uri): String? {
    return try {
        var bmp = context.contentResolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it)
        } ?: return null
        val maxSide = 1600
        if (bmp.width > maxSide || bmp.height > maxSide) {
            val scale = maxSide.toFloat() / maxOf(bmp.width, bmp.height)
            bmp = Bitmap.createScaledBitmap(bmp, (bmp.width * scale).toInt(), (bmp.height * scale).toInt(), false)
        }
        val pixels = IntArray(bmp.width * bmp.height)
        bmp.getPixels(pixels, 0, bmp.width, 0, 0, bmp.width, bmp.height)
        val source = com.google.zxing.RGBLuminanceSource(bmp.width, bmp.height, pixels)
        val binary = com.google.zxing.BinaryBitmap(com.google.zxing.common.HybridBinarizer(source))
        com.google.zxing.qrcode.QRCodeReader().decode(binary).text
    } catch (_: Exception) { null }
}
