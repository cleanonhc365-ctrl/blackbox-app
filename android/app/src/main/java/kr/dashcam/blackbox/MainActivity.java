package kr.dashcam.blackbox;

import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import androidx.activity.EdgeToEdge;
import androidx.camera.view.PreviewView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    /** 카메라 미리보기. 웹 화면 뒤에 깔리고, 웹의 투명한 영역(주행 화면의 영상 칸)으로 보인다 */
    public static PreviewView previewView;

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
