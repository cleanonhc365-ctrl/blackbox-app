package kr.dashcam.blackbox;

import android.content.Context;
import android.content.pm.ActivityInfo;
import android.media.AudioManager;
import android.os.Build;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** 화면 방향: auto(휴대폰 자동 회전 설정과 상관없이 센서대로) / landscape(가로 고정) / portrait(세로 고정) */
@CapacitorPlugin(name = "Device")
public class DevicePlugin extends Plugin {
    @PluginMethod
    public void setOrientation(PluginCall call) {
        String mode = call.getString("mode", "auto");
        int o;
        if ("landscape".equals(mode)) o = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE;
        else if ("portrait".equals(mode)) o = ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT;
        else o = ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR;
        final int fo = o;
        getActivity().runOnUiThread(() -> { getActivity().setRequestedOrientation(fo); call.resolve(); });
    }

    /**
     * 마이크를 열면 브라우저 엔진이 휴대폰을 '통화 모드'로 바꿔 차량 블루투스 음악이 끊긴다.
     * 통화 모드와 블루투스 통화 연결을 풀어 음악(A2DP)이 계속 나오게 하고, 녹음은 휴대폰 마이크로 한다.
     */
    @PluginMethod
    public void normalAudio(PluginCall call) {
        try {
            AudioManager am = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
            if (Build.VERSION.SDK_INT >= 31) am.clearCommunicationDevice();
            if (am.isBluetoothScoOn()) { am.stopBluetoothSco(); am.setBluetoothScoOn(false); }
            if (am.getMode() != AudioManager.MODE_NORMAL) am.setMode(AudioManager.MODE_NORMAL);
            call.resolve();
        } catch (Exception e) { call.reject(e.getMessage()); }
    }
}
