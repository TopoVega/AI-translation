package com.local.ai.take.you.to.watch.videos

import com.local.ai.take.you.to.watch.videos.net.AiCfg
import com.local.ai.take.you.to.watch.videos.net.AiError
import com.local.ai.take.you.to.watch.videos.net.chat
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket

/* 手机端直连的 HTTP 层。这一段在真机上很难验证，所以放到 JVM 里用一个假上游打穿：
   请求形状、鉴权头、返回解析、错误映射、重定向拒绝，全都在这测掉。
   用裸 ServerSocket 而不是 com.sun.net.httpserver——后者在单测的编译类路径上没有。 */
class AiHttpTest {

    private class Upstream(val body: String, val status: Int = 200, val loc: String = "") : AutoCloseable {
        private val srv = ServerSocket(0, 20, InetAddress.getByName("127.0.0.1"))
        @Volatile var seenAuth = ""
        @Volatile var seenPath = ""
        @Volatile var seenBody = ""
        @Volatile var err = ""
        @Volatile var hits = 0

        init {
            Thread {
                while (!srv.isClosed) {
                    val s = try {
                        srv.accept()
                    } catch (e: Exception) {
                        break   // close() 之后 accept 会抛，正常退出
                    }
                    /* 每条连接单独线程：串行处理时一条卡住就会让后面的请求全等死 */
                    Thread {
                        try {
                            s.use { handle(it) }
                        } catch (e: Exception) {
                            /* 单条连接出错不能带走监听线程；记下来供断言查看 */
                            err = e.javaClass.name + ": " + e.message
                        }
                    }.apply { isDaemon = true; start() }
                }
            }.apply { isDaemon = true; start() }
        }

        private fun handle(sock: Socket) {
            sock.soTimeout = 4000
            hits++
            val input = sock.getInputStream()
            /* 请求头按字节读到空行为止。不能先 BufferedReader 再按字符数读 body：
               Content-Length 是字节数，请求体里有中文，按字符读会永远等不满（Read timed out） */
            val head = java.io.ByteArrayOutputStream()
            var b = input.read()
            while (b >= 0) {
                head.write(b)
                if (head.toString("ISO-8859-1").endsWith("\r\n\r\n")) break
                b = input.read()
            }
            val lines = head.toString("ISO-8859-1").split("\r\n")
            seenPath = lines[0].split(" ").getOrNull(1) ?: ""
            var len = 0
            lines.drop(1).forEach { l ->
                if (l.startsWith("Authorization:", true)) seenAuth = l.substringAfter(':').trim()
                if (l.startsWith("Content-Length:", true)) len = l.substringAfter(':').trim().toIntOrNull() ?: 0
            }
            if (len > 0) {
                val buf = ByteArray(len)
                var rd = 0
                while (rd < len) {
                    val n = input.read(buf, rd, len - rd)
                    if (n < 0) break
                    rd += n
                }
                seenBody = String(buf, 0, rd, Charsets.UTF_8)
            }
            val reason = when (status) {
                401 -> "Unauthorized"; 429 -> "Too Many Requests"; 302 -> "Found"; else -> "OK"
            }
            val payload = body.toByteArray()
            val head2 = "HTTP/1.1 $status $reason\r\nContent-Type: application/json\r\n" +
                (if (loc.isNotEmpty()) "Location: $loc\r\n" else "") +
                "Content-Length: ${payload.size}\r\n\r\n"
            /* 不能用 use{} 包 getOutputStream()：那会连带把 socket 关掉，
               响应还没被客户端读完就断流（表现为 unexpected end of stream）。
               写完 flush，再 shutdownOutput 正常告知"响应到此为止"。 */
            val os = sock.getOutputStream()
            os.write(head2.toByteArray())
            os.write(payload)
            os.flush()
            sock.shutdownOutput()
        }

        val base get() = "http://127.0.0.1:${srv.localPort}"
        override fun close() { srv.close() }
    }

    private fun ok(content: String, extra: String = "") =
        """{"choices":[{"message":{"content":$content}}],"usage":{"total_tokens":42,$extra}}"""

    private val cfg get() = AiCfg(base = "", key = "sk-test", model = "glm-4-air")

    @Test
    fun 请求形状与鉴权头符合兼容协议() {
        Upstream(ok("\"连接成功\"")).use { u ->
            val (text, usage) = runBlocking {
                chat(cfg.copy(base = u.base), listOf("system" to "甲", "user" to "乙"), maxTokens = 120)
            }
            assertEquals(1, u.hits)
            assertEquals("连接成功", text)
            assertEquals(42, usage.optInt("total_tokens"))
            assertEquals("/chat/completions", u.seenPath)
            assertEquals("Bearer sk-test", u.seenAuth)
            assertTrue(u.seenBody.contains("\"model\":\"glm-4-air\""))
            assertTrue(u.seenBody.contains("\"max_tokens\":120"))
            assertTrue(u.seenBody.contains("\"role\":\"system\""))
        }
    }

    @Test
    fun 地址末尾多写的斜杠不会变成双斜杠() {
        Upstream(ok("\"x\"")).use { u ->
            runBlocking { chat(cfg.copy(base = u.base + "/"), listOf("user" to "甲")) }
            assertEquals("/chat/completions", u.seenPath)
        }
    }

    @Test
    fun 要求JSON时才带response_format() {
        Upstream(ok("""{"title":"甲"}""")).use { u ->
            runBlocking { chat(cfg.copy(base = u.base), listOf("user" to "甲"), wantJson = true) }
            assertTrue(u.seenBody.contains("response_format"))
        }
        Upstream(ok("\"y\"")).use { u ->
            runBlocking { chat(cfg.copy(base = u.base), listOf("user" to "甲")) }
            assertTrue(!u.seenBody.contains("response_format"))
        }
    }

    @Test
    fun 未授权被翻译成Key问题而不是笼统失败() {
        Upstream("""{"error":{"message":"invalid api key"}}""", status = 401).use { u ->
            val e = expectError { chat(cfg.copy(base = u.base), listOf("user" to "甲")) }
            assertTrue(e.message!!, e.message!!.contains("Key"))
            assertTrue(e.message!!.contains("invalid api key"))
        }
    }

    @Test
    fun 限流与额度不足单独可辨() {
        Upstream("""{"msg":"余额不足"}""", status = 429).use { u ->
            val e = expectError { chat(cfg.copy(base = u.base), listOf("user" to "甲")) }
            assertTrue(e.message!!, e.message!!.contains("限流或额度"))
        }
    }

    @Test
    fun 重定向一律拒绝() {
        /* 跟随重定向等于把请求交给别人指定的地址 */
        Upstream("{}", status = 302, loc = "http://127.0.0.1:1/steal").use { u ->
            val e = expectError { chat(cfg.copy(base = u.base), listOf("user" to "甲")) }
            assertTrue(e.message!!, e.message!!.contains("重定向"))
        }
    }

    @Test
    fun 推理模型只吐思考时说得清原因() {
        Upstream(ok("\"\"", """completion_tokens_details:{"reasoning_tokens":2000}""")).use { u ->
            val e = expectError { chat(cfg.copy(base = u.base), listOf("user" to "甲")) }
            assertTrue(e.message!!, e.message!!.contains("reasoning token"))
        }
        Upstream(ok("\"\"")).use { u ->
            val e = expectError { chat(cfg.copy(base = u.base), listOf("user" to "甲")) }
            assertTrue(e.message!!, e.message!!.contains("空内容"))
        }
    }

    @Test
    fun 没填地址或Key就直接拒() {
        val e = expectError { chat(AiCfg(base = "", key = ""), listOf("user" to "甲")) }
        assertTrue(e.message!!.contains("地址"))
    }

    private fun expectError(block: suspend () -> Unit): AiError {
        try {
            runBlocking { block() }
            throw AssertionError("期望抛错，但 chat() 正常返回了")
        } catch (e: AiError) {
            return e
        } catch (e: Throwable) {
            if (e is AssertionError) throw e
            throw AssertionError("期望 AiError，实际 ${e.javaClass.name}: ${e.message}", e)
        }
    }
}
