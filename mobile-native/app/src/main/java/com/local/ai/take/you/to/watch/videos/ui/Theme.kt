package com.local.ai.take.you.to.watch.videos.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

/* 品牌蓝固定配色：与电脑端视觉一致，不随厂商动态色漂移 */
private val LightColors = lightColorScheme(
    primary = Color(0xFF0065D6),
    onPrimary = Color.White,
    primaryContainer = Color(0xFFDCEBFF),
    onPrimaryContainer = Color(0xFF001B3F),
    secondary = Color(0xFF555F71),
    secondaryContainer = Color(0xFFDAE2F9),
    surface = Color.White,
    background = Color(0xFFF4F6FA),
    surfaceVariant = Color(0xFFEDF0F5),
    outline = Color(0xFF8A93A3)
)

@Composable
fun AppTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = LightColors, typography = Typography(), content = content)
}
