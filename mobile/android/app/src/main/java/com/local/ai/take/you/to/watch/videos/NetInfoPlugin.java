package com.local.ai.take.you.to.watch.videos;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.ArrayList;
import java.util.Enumeration;

/* 手机自动发现电脑：把本机各网卡的 IPv4 暴露给 JS，
   前端据此推断所在网段并扫描 3210 端口 */
@CapacitorPlugin(name = "NetInfo")
public class NetInfoPlugin extends Plugin {
    @PluginMethod
    public void getIPs(PluginCall call) {
        ArrayList<String> ips = new ArrayList<>();
        try {
            Enumeration<NetworkInterface> nis = NetworkInterface.getNetworkInterfaces();
            while (nis.hasMoreElements()) {
                NetworkInterface ni = nis.nextElement();
                if (ni.isLoopback() || !ni.isUp()) continue;
                Enumeration<InetAddress> addrs = ni.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress a = addrs.nextElement();
                    if (a instanceof Inet4Address) {
                        String ip = a.getHostAddress();
                        if (ip != null && !ip.startsWith("169.254.")) ips.add(ip);
                    }
                }
            }
        } catch (Exception ignored) { }
        JSObject ret = new JSObject();
        ret.put("ips", ips);
        call.resolve(ret);
    }
}
