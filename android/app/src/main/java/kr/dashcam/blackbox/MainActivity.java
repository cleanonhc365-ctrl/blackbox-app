package kr.dashcam.blackbox;

import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.camera.view.PreviewView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    /** 카메라 미리보기. 웹 화면 뒤에 깔리고, 웹의 투명한 영역(주행 화면의 영상 칸)으로 보인다 */
    public static PreviewView previewView;
    private String lastInsetsJs = null;

    @Override
    public void onResume() {
        super.onResume();
        if (lastInsetsJs != null) getBridge().getWebView().evaluateJavascript(lastInsetsJs, null);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(GeocoderPlugin.class);
        registerPlugin(MediaPlugin.class);
        registerPlugin(DevicePlugin.class);
        registerPlugin(RecPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        getWindow().setBackgroundDrawable(new ColorDrawable(0xFF0A0B0D));
        getBridge().getWebView().setBackgroundColor(Color.TRANSPARENT);
        View webParent = (View) getBridge().getWebView().getParent();
        if (webParent != null) webParent.setBackgroundColor(Color.TRANSPARENT);

        ViewGroup content = findViewById(android.R.id.content);
        previewView = new PreviewView(this);
        previewView.setImplementationMode(PreviewView.ImplementationMode.COMPATIBLE);
        previewView.setScaleType(PreviewView.ScaleType.FIT_CENTER);
        previewView.setBackgroundColor(0xFF1A2230);
        previewView.setVisibility(View.INVISIBLE);
        content.addView(previewView, 0, new FrameLayout.LayoutParams(1, 1));

        // 상태 표시줄·내비게이션 버튼 영역을 화면(CSS 변수)에 알려 줘서 버튼이 그 아래로 숨지 않게
        androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(getBridge().getWebView(), (v, insets) -> {
            androidx.core.graphics.Insets b = insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.systemBars() | androidx.core.view.WindowInsetsCompat.Type.displayCutout());
            float d = getResources().getDisplayMetrics().density;
            String js = String.format(java.util.Locale.US,
                "(function(){var s=document.documentElement.style;s.setProperty('--sbt','%dpx');s.setProperty('--sbr','%dpx');s.setProperty('--sbb','%dpx');s.setProperty('--sbl','%dpx');})()",
                Math.round(b.top / d), Math.round(b.right / d), Math.round(b.bottom / d), Math.round(b.left / d));
            lastInsetsJs = js;
            v.post(() -> getBridge().getWebView().evaluateJavascript(js, null));
            v.postDelayed(() -> getBridge().getWebView().evaluateJavascript(js, null), 1500); // 화면이 다 뜬 뒤 한 번 더
            return insets;
        });

        // 뒤로 가기: 화면(웹)에 먼저 물어보고, 처리할 게 없으면 앱을 끄지 않고 뒤로 보낸다(녹화 계속)
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                getBridge().getWebView().evaluateJavascript("(window.__onBack && window.__onBack()) ? 'y' : 'n'", r -> {
                    if (r == null || !r.contains("y")) moveTaskToBack(true);
                });
            }
        });

        // 휴대폰을 180도 돌리는 경우(가로→반대 가로)는 화면 설정 변경이 안 오므로 따로 감지
        android.hardware.display.DisplayManager dm = (android.hardware.display.DisplayManager) getSystemService(DISPLAY_SERVICE);
        dm.registerDisplayListener(new android.hardware.display.DisplayManager.DisplayListener() {
            @Override public void onDisplayAdded(int id) {}
            @Override public void onDisplayRemoved(int id) {}
            @Override public void onDisplayChanged(int id) { CameraEngine.get(MainActivity.this).setRotation(getWindowManager().getDefaultDisplay().getRotation()); }
        }, new android.os.Handler(android.os.Looper.getMainLooper()));
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        CameraEngine.get(this).setRotation(getWindowManager().getDefaultDisplay().getRotation());
    }

    @Override
    public void onDestroy() {
        CameraEngine.get(this).setPreviewView(null);
        previewView = null;
        super.onDestroy();
    }
}
