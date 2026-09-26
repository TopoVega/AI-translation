package com.local.ai.take.you.to.watch.videos;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(NetInfoPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
