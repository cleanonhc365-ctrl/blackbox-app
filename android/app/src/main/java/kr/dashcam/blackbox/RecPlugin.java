package kr.dashcam.blackbox;

import android.Manifest;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import org.json.JSONObject;

/** 화면(웹)과 네이티브 녹화 엔진(CameraEngine)을 잇는 다리 */
@CapacitorPlugin(
    name = "Rec",
    permissions = {
        @Permission(alias = "camera", strings = { Manifest.permission.CAMERA }),
        @Permission(alias = "mic", strings = { Manifest.permission.RECORD_AUDIO }),
        @Permission(alias = "location", strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }),
        @Permission(alias = "notify", strings = { "android.permission.POST_NOTIFICATIONS" }),
    }
)
public class RecPlugin extends Plugin {
    private CameraEngine engine;
    private boolean previewWanted = false;

    @Override
    public void load() {
        engine = CameraEngine.get(getContext());
        engine.setEvents((name, data) -> {
            notifyListeners(name, js(data));
        });
    }

    private static JSObject js(JSONObject o) {
        try { return JSObject.fromJSONObject(o); } catch (Exception e) { return new JSObject(); }
    }

    private void applyOptions(PluginCall call) {
        if (call.getInt("seg") != null) engine.segSec = call.getInt("seg");
        if (call.getString("quality") != null) engine.quality = call.getString("quality");
        if (call.getBoolean("gps") != null) engine.gpsOverlay = call.getBoolean("gps");
        if (call.getDouble("shockG") != null) engine.shockG = call.getDouble("shockG");
        if (call.getDouble("limitMB") != null) engine.limitBytes = (long) (call.getDouble("limitMB") * 1024 * 1024);
        if (call.getBoolean("fifo") != null) engine.fifo = call.getBoolean("fifo");
        if (call.getBoolean("mic") != null) engine.setMic(call.getBoolean("mic"));
        if (call.getBoolean("heatGuard") != null) engine.heatGuard = call.getBoolean("heatGuard");
        if (call.getBoolean("floatBadge") != null) FloatBadge.enabled = call.getBoolean("floatBadge");
    }

    /** 권한 확인(없으면 한 번에 요청) */
    @PluginMethod
    public void ensurePermissions(PluginCall call) {
        if (getPermissionState("camera") == PermissionState.GRANTED && getPermissionState("location") != PermissionState.PROMPT
            && getPermissionState("mic") != PermissionState.PROMPT) { call.resolve(perms()); return; }
        requestPermissionForAliases(new String[] { "camera", "mic", "location", "notify" }, call, "permsDone");
    }

    @PermissionCallback
    private void permsDone(PluginCall call) {
        engine.startGps();
        call.resolve(perms());
    }

    private JSObject perms() {
        JSObject o = new JSObject();
        o.put("camera", getPermissionState("camera") == PermissionState.GRANTED);
        o.put("mic", getPermissionState("mic") == PermissionState.GRANTED);
        o.put("location", getPermissionState("location") == PermissionState.GRANTED);
        return o;
    }

    @PluginMethod
    public void setOptions(PluginCall call) {
        applyOptions(call);
        call.resolve(js(engine.stateJson()) );
    }

    /** 미리보기 위치(CSS 픽셀)와 표시 여부 */
    @PluginMethod
    public void preview(PluginCall call) {
        boolean visible = call.getBoolean("visible", false);
        float d = getContext().getResources().getDisplayMetrics().density;
        int x = Math.round(call.getFloat("x", 0f) * d), y = Math.round(call.getFloat("y", 0f) * d);
        int w = Math.round(call.getFloat("w", 0f) * d), h = Math.round(call.getFloat("h", 0f) * d);
        previewWanted = visible;
        getActivity().runOnUiThread(() -> {
            View pv = MainActivity.previewView;
            if (pv != null) {
                ViewGroup.LayoutParams lp0 = pv.getLayoutParams();
                FrameLayout.LayoutParams lp = lp0 instanceof FrameLayout.LayoutParams ? (FrameLayout.LayoutParams) lp0 : new FrameLayout.LayoutParams(w, h);
                int[] web = new int[2], root = new int[2];
                getBridge().getWebView().getLocationInWindow(web);
                ((View) pv.getParent()).getLocationInWindow(root);
                lp.width = Math.max(1, w); lp.height = Math.max(1, h);
                lp.leftMargin = x + web[0] - root[0]; lp.topMargin = y + web[1] - root[1];
                pv.setLayoutParams(lp);
                pv.setVisibility(visible ? View.VISIBLE : View.INVISIBLE);
            }
            if (visible) {
                engine.setPreviewView(MainActivity.previewView);
                engine.open();
            }
            call.resolve(js(engine.stateJson()));
        });
    }

    @PluginMethod
    public void start(PluginCall call) {
        applyOptions(call);
        getActivity().runOnUiThread(() -> { engine.setRotation(getActivity().getWindowManager().getDefaultDisplay().getRotation()); engine.startRecording(); call.resolve(js(engine.stateJson())); });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getActivity().runOnUiThread(() -> { engine.stopRecording(); call.resolve(js(engine.stateJson())); });
    }

    @PluginMethod
    public void protect(PluginCall call) {
        String kind = call.getString("kind", "manual");
        getActivity().runOnUiThread(() -> call.resolve(js(engine.protect(kind))));
    }

    @PluginMethod
    public void setZoom(PluginCall call) {
        float z = call.getFloat("ratio", 1f);
        getActivity().runOnUiThread(() -> { JSObject o = new JSObject(); o.put("zoom", engine.setZoom(z)); call.resolve(o); });
    }

    @PluginMethod
    public void status(PluginCall call) {
        getActivity().runOnUiThread(() -> call.resolve(js(engine.stateJson())));
    }

    /** 잠금 상태를 메타 파일에도 기록(보관 한도 정리가 잠금 영상을 지우지 않게) */
    @PluginMethod
    public void writeMeta(PluginCall call) {
        String id = call.getString("id");
        JSObject meta = call.getObject("meta");
        if (id == null || meta == null) { call.reject("id/meta 필요"); return; }
        engine.writeMeta(id, meta);
        call.resolve();
    }

    @PluginMethod
    public void enforceLimit(PluginCall call) {
        applyOptions(call);
        getActivity().runOnUiThread(() -> { engine.enforceLimit(); call.resolve(); });
    }

    /** 다른 앱 위에 표시 권한 */
    @PluginMethod
    public void overlayAllowed(PluginCall call) { JSObject o = new JSObject(); o.put("allowed", FloatBadge.allowed(getContext())); call.resolve(o); }

    @PluginMethod
    public void requestOverlay(PluginCall call) {
        try {
            android.content.Intent i = new android.content.Intent(android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                android.net.Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(i);
        } catch (Exception e) { call.reject(e.getMessage()); return; }
        call.resolve();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        FloatBadge.hide(getContext());
        if (previewWanted && engine != null) {
            engine.setRotation(getActivity().getWindowManager().getDefaultDisplay().getRotation());
            engine.setPreviewView(MainActivity.previewView);
            engine.open();
        }
    }

    @Override
    protected void handleOnStop() {
        super.handleOnStop();
        if (engine == null) return;
        engine.setPreviewView(null);
        if (!engine.isRecording()) engine.close(); // 녹화 중이 아니면 카메라를 놓아 준다
        else FloatBadge.show(getContext(), engine.recordingSince()); // 앱을 닫아도 녹화 중임을 보이게
    }
}
