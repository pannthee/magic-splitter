package com.spidy.magicsplitter;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(SplitterPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
