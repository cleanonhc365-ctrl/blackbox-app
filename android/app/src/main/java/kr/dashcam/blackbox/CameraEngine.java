package kr.dashcam.blackbox;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.PorterDuff;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.location.Address;
import android.location.Geocoder;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;
import android.util.Size;
import android.view.Surface;
import androidx.annotation.NonNull;
import androidx.camera.core.AspectRatio;
import androidx.camera.core.Camera;
import androidx.camera.core.CameraEffect;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.Preview;
import androidx.camera.core.UseCaseGroup;
import androidx.camera.effects.Frame;
import androidx.camera.effects.OverlayEffect;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.video.FallbackStrategy;
import androidx.camera.video.FileOutputOptions;
import androidx.camera.video.PendingRecording;
import androidx.camera.video.Quality;
import androidx.camera.video.QualitySelector;
import androidx.camera.video.Recorder;
import androidx.camera.video.Recording;
import androidx.camera.video.VideoCapture;
import androidx.camera.video.VideoRecordEvent;
import androidx.camera.view.PreviewView;
import androidx.core.content.ContextCompat;
import androidx.lifecycle.Lifecycle;
import androidx.lifecycle.LifecycleOwner;
import androidx.lifecycle.LifecycleRegistry;
import com.google.common.util.concurrent.ListenableFuture;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.List;
import java.util.Locale;
import org.json.JSONObject;

/**
 * 휴대폰 카메라 엔진(CameraX)으로 하는 블랙박스 녹화.
 * - 영상에 시각·속도·주소를 직접 새김(OverlayEffect) → 표준 mp4(H.264+AAC)로 바로 저장
 * - 분할 저장, 충격 감지(G센서), GPS·주소, 보관 한도 정리를 모두 앱 안쪽(네이티브)에서 처리
 * - 녹화 중에는 RecorderService(알림)로 화면을 꺼도 계속 녹화
 * 모든 메서드는 메인 스레드에서 호출한다.
 */
public class CameraEngine implements LifecycleOwner {
    private static final String TAG = "CameraEngine";
    private static CameraEngine instance;

    public static synchronized CameraEngine get(Context ctx) {
        if (instance == null) instance = new CameraEngine(ctx.getApplicationContext());
        return instance;
    }

    /** 플러그인으로 알림을 보내는 통로 */
    public interface Events { void emit(String name, JSONObject data); }

    private final Context ctx;
    private final Handler main = new Handler(Looper.getMainLooper());
    private LifecycleRegistry lifecycle;
    private Events events;

    // 설정
    public int segSec = 60;
    public String quality = "1080p";
    public boolean mic = true;
    public boolean gpsOverlay = true;
    public double shockG = 1.3;
    public long limitBytes = 30L * 1024 * 1024 * 1024;
    public boolean fifo = true;

    // 카메라
    private ProcessCameraProvider provider;
    private Camera camera;
    private Preview preview;
    private VideoCapture<Recorder> videoCapture;
    private OverlayEffect overlay;
    private HandlerThread glThread;
    private PreviewView previewView;
    private boolean opened = false, opening = false;
    private int targetRotation = Surface.ROTATION_0;
    private float wantZoom = 1f;
    private boolean hot = false;
    private int heatLevel = 0; // 0 정상, 1 한 단계 낮춤, 2 두 단계 낮춤
    public boolean heatGuard = true;
    private String boundQuality = null;

    // 녹화
    private boolean recording = false;
    private Recording current;
    private long segStart = 0;
    private String segId = null;
    private boolean segLocked = false;
    private String segTag = "주행";
    private String segAddr = "";
    private double segLat = Double.NaN, segLon = Double.NaN;
    private String prevId = null;
    private long prevEnd = 0;
    private final Runnable rollTask = this::roll;

    // 센서 · 위치
    private SensorManager sensors;
    private float lastG = 0f;
    private long lastShock = 0;
    private LocationManager locs;
    private boolean gpsOn = false;
    private volatile int kmh = -1;
    private volatile String addr = "";
    private volatile boolean gpsOk = false;
    private double lat = Double.NaN, lon = Double.NaN;
    private long geoAt = 0;
    private double geoLat = 0, geoLon = 0;

    private CameraEngine(Context ctx) { this.ctx = ctx; }

    public void setEvents(Events e) { events = e; }

    @NonNull @Override
    public Lifecycle getLifecycle() {
        if (lifecycle == null) lifecycle = new LifecycleRegistry(this);
        return lifecycle;
    }

    private void emit(String name, JSONObject data) {
        if (events != null) try { events.emit(name, data == null ? new JSONObject() : data); } catch (Exception ignore) {}
    }

    public File recDir() {
        File d = new File(ctx.getFilesDir(), "rec");
        d.mkdirs();
        return d;
    }

    private boolean has(String perm) {
        return ContextCompat.checkSelfPermission(ctx, perm) == PackageManager.PERMISSION_GRANTED;
    }

    /* ---------------- 카메라 열기 / 닫기 ---------------- */

    public boolean isOpen() { return opened; }
    public boolean isRecording() { return recording; }
    private long recStart = 0;
    public long recordingSince() { return recStart; }

    public void open() {
        if (opened || opening) return;
        if (!has(Manifest.permission.CAMERA)) { emit("error", msg("카메라 권한이 필요해요")); return; }
        opening = true;
        getLifecycle();
        lifecycle.setCurrentState(Lifecycle.State.STARTED);
        lifecycle.setCurrentState(Lifecycle.State.RESUMED);
        ListenableFuture<ProcessCameraProvider> f = ProcessCameraProvider.getInstance(ctx);
        f.addListener(() -> {
            try {
                provider = f.get();
                bind();
                opened = true;
                startSensors();
                startGps();
                emit("state", stateJson());
            } catch (Exception e) {
                Log.e(TAG, "open", e);
                emit("error", msg("카메라를 열 수 없어요: " + e.getMessage()));
            } finally { opening = false; }
        }, ContextCompat.getMainExecutor(ctx));
    }

    public void close() {
        if (recording) return; // 녹화 중에는 닫지 않는다
        if (provider != null) provider.unbindAll();
        camera = null; preview = null; videoCapture = null;
        if (overlay != null) { try { overlay.close(); } catch (Exception ignore) {} overlay = null; }
        if (glThread != null) { glThread.quitSafely(); glThread = null; }
        if (lifecycle != null && lifecycle.getCurrentState().isAtLeast(Lifecycle.State.CREATED)) lifecycle.setCurrentState(Lifecycle.State.CREATED);
        stopSensors();
        stopGps();
        opened = false;
        boundQuality = null;
    }

    // 화질 단계: 0=720p, 1=1080p, 2=4K. 과열 단계에 따라 한 단계씩 낮춘다
    private int level() {
        int l = "4K".equals(quality) ? 2 : "720p".equals(quality) || "절약".equals(quality) ? 0 : 1;
        return Math.max(0, l - heatLevel);
    }

    private int bitrate() {
        switch (level()) {
            case 2: return 40_000_000;  // 4K: 번호판이 가장 잘 보임(3분 약 0.9GB)
            case 0: return 6_000_000;   // 720p
            default: return 16_000_000; // 1080p (3분 약 360MB)
        }
    }

    private Quality camQuality() {
        switch (level()) {
            case 2: return Quality.UHD;
            case 0: return Quality.HD;
            default: return Quality.FHD;
        }
    }

    @SuppressLint("RestrictedApi")
    private void bind() {
        provider.unbindAll();
        Recorder recorder = new Recorder.Builder()
            .setQualitySelector(QualitySelector.from(camQuality(), FallbackStrategy.lowerQualityOrHigherThan(Quality.HD)))
            .setTargetVideoEncodingBitRate(bitrate())
            .setAspectRatio(AspectRatio.RATIO_4_3) // 센서 전체(4:3): 세로로 달아도 양옆이 잘리지 않음
            .build();
        videoCapture = new VideoCapture.Builder<>(recorder).setTargetRotation(targetRotation)
            .setTargetFrameRate(new android.util.Range<>(30, 30)).build();
        // 미리보기도 녹화와 같은 4:3으로 맞춘다(비율이 다르면 새긴 글자가 잘림)
        preview = new Preview.Builder().setTargetRotation(targetRotation)
            .setResolutionSelector(new androidx.camera.core.resolutionselector.ResolutionSelector.Builder()
                .setAspectRatioStrategy(androidx.camera.core.resolutionselector.AspectRatioStrategy.RATIO_4_3_FALLBACK_AUTO_STRATEGY).build())
            .build();
        if (previewView != null) preview.setSurfaceProvider(previewView.getSurfaceProvider());

        if (glThread == null) { glThread = new HandlerThread("overlay"); glThread.start(); }
        if (overlay != null) { try { overlay.close(); } catch (Exception ignore) {} }
        overlay = new OverlayEffect(CameraEffect.PREVIEW | CameraEffect.VIDEO_CAPTURE, 0, new Handler(glThread.getLooper()),
            t -> Log.e(TAG, "overlay", t));
        overlay.setOnDrawListener(this::drawOverlay);

        UseCaseGroup group = new UseCaseGroup.Builder()
            .addUseCase(preview)
            .addUseCase(videoCapture)
            .addEffect(overlay)
            .build();
        camera = provider.bindToLifecycle(this, CameraSelector.DEFAULT_BACK_CAMERA, group);
        boundQuality = quality + "-" + heatLevel;
        try { camera.getCameraControl().setZoomRatio(clampZoom(wantZoom)); } catch (Exception ignore) {}
    }

    /** 미리보기 화면(앱이 앞에 있을 때만) */
    public void setPreviewView(PreviewView v) {
        previewView = v;
        if (preview != null) preview.setSurfaceProvider(v == null ? null : v.getSurfaceProvider());
    }

    /** 휴대폰 방향이 바뀌면 미리보기·녹화 방향을 맞춘다. 녹화 중이면 새 방향으로 새 구간을 시작 */
    public void setRotation(int rotation) {
        if (rotation == targetRotation) return;
        targetRotation = rotation;
        if (preview != null) preview.setTargetRotation(rotation);
        if (videoCapture != null) videoCapture.setTargetRotation(rotation);
        if (recording && current != null && System.currentTimeMillis() - segStart > 1500) {
            main.removeCallbacks(rollTask);
            main.postDelayed(rollTask, 700); // 돌리는 동안 여러 번 바뀌는 것을 모아서 한 번만
        }
    }

    /* ---------------- 확대 · 축소 ---------------- */

    private float clampZoom(float z) {
        if (camera == null) return z;
        androidx.camera.core.ZoomState s = camera.getCameraInfo().getZoomState().getValue();
        if (s == null) return z;
        return Math.max(s.getMinZoomRatio(), Math.min(Math.min(s.getMaxZoomRatio(), 10f), z));
    }

    public float setZoom(float z) {
        wantZoom = clampZoom(z);
        if (camera != null) camera.getCameraControl().setZoomRatio(wantZoom);
        return wantZoom;
    }

    /* ---------------- 영상에 새기는 글자 ---------------- */

    private final Paint bg = new Paint();
    private final Paint text = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Matrix m = new Matrix();
    private final Matrix inv = new Matrix();
    private final Calendar cal = Calendar.getInstance();

    private boolean drawOverlay(Frame frame) {
        Canvas c = frame.getOverlayCanvas();
        c.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR);
        Rect crop = frame.getCropRect();
        // 화면 방향에 맞춘 회전값(가로로 돌려도 글자가 눕지 않게 직접 계산)
        int rot = frame.getRotationDegrees();
        Camera cam = camera;
        if (cam != null) { try { rot = cam.getCameraInfo().getSensorRotationDegrees(targetRotation); } catch (Exception ignore) {} }
        int cw = crop.width(), ch = crop.height();
        int W = (rot % 180 == 0) ? cw : ch, H = (rot % 180 == 0) ? ch : cw;
        // 화면(보이는 방향) 좌표 → 버퍼 좌표
        m.reset();
        m.postTranslate(-crop.left, -crop.top);
        m.postRotate(rot);
        if (rot == 90) m.postTranslate(ch, 0);
        else if (rot == 180) m.postTranslate(cw, ch);
        else if (rot == 270) m.postTranslate(0, cw);
        m.invert(inv);
        c.save();
        c.concat(inv);

        // 실제로 화면·영상에 보이는 칸(녹화 비율 4:3) 안에 글자를 그려야 잘리지 않는다
        float want = 4f / 3f;
        float vw = W, vh = H;
        if (W >= H) { if ((float) W / H > want) vw = H * want; else vh = W / want; }
        else { if ((float) H / W > want) vh = W * want; else vw = H / want; }
        float ox = (W - vw) / 2f, oy = (H - vh) / 2f;
        c.translate(ox, oy);
        W = Math.round(vw); H = Math.round(vh);
        float s = Math.min(W, H) / 720f; // 가로·세로 모두 같은 크기로
        cal.setTimeInMillis(System.currentTimeMillis());
        String line1 = String.format(Locale.US, "%04d-%02d-%02d %02d:%02d:%02d",
            cal.get(Calendar.YEAR), cal.get(Calendar.MONTH) + 1, cal.get(Calendar.DAY_OF_MONTH),
            cal.get(Calendar.HOUR_OF_DAY), cal.get(Calendar.MINUTE), cal.get(Calendar.SECOND));
        String line2 = "";
        if (gpsOverlay) {
            StringBuilder sb = new StringBuilder();
            if (kmh >= 0) sb.append(kmh).append(" km/h");
            if (addr != null && !addr.isEmpty()) sb.append(sb.length() > 0 ? " · " : "").append(addr);
            line2 = sb.toString();
        }
        text.setColor(Color.WHITE);
        text.setTypeface(Typeface.create(Typeface.MONOSPACE, Typeface.BOLD));
        // 글자를 크게(예전의 약 1.5배). 주소가 길어 화면을 넘으면 그만큼 줄인다
        float maxW = W - 2 * Math.max(16 * s, W * 0.03f);
        float f1 = 46 * s, f2 = 32 * s;
        text.setTextSize(f1);
        float w1 = text.measureText(line1);
        text.setTypeface(Typeface.DEFAULT);
        text.setTextSize(f2);
        float w2 = line2.isEmpty() ? 0 : text.measureText(line2);
        float k = Math.min(1f, maxW / (Math.max(w1, w2) + 36 * s));
        s *= k; f1 *= k; f2 *= k; w1 *= k; w2 *= k;
        float boxW = Math.max(w1, w2) + 36 * s;
        float boxH = (line2.isEmpty() ? 66 : 108) * s;
        float x = Math.max(16 * s, W * 0.03f), y = H - boxH - Math.max(16 * s, H * 0.03f);
        bg.setColor(Color.argb(153, 0, 0, 0));
        c.drawRect(x, y, x + boxW, y + boxH, bg);
        text.setTypeface(Typeface.create(Typeface.MONOSPACE, Typeface.BOLD));
        text.setTextSize(f1);
        c.drawText(line1, x + 18 * s, y + 50 * s, text);
        if (!line2.isEmpty()) {
            text.setTypeface(Typeface.DEFAULT);
            text.setTextSize(f2);
            c.drawText(line2, x + 18 * s, y + 92 * s, text);
        }
        c.restore();
        return true;
    }

    /* ---------------- 녹화 ---------------- */

    public void startRecording() {
        if (recording) return;
        if (!opened) { open(); main.postDelayed(this::startRecording, 800); return; }
        recording = true;
        recStart = System.currentTimeMillis();
        Intent svc = new Intent(ctx, RecorderService.class);
        if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(svc); else ctx.startService(svc);
        prevId = null;
        startSegment();
        emit("state", stateJson());
    }

    public void stopRecording() {
        if (!recording) return;
        recording = false;
        FloatBadge.hide(ctx);
        main.removeCallbacks(rollTask);
        if (current != null) current.stop();
        ctx.stopService(new Intent(ctx, RecorderService.class));
        emit("state", stateJson());
    }

    @SuppressLint("MissingPermission")
    private void startSegment() {
        if (!recording || videoCapture == null) return;
        // 과열 상태가 바뀌었거나 화질 설정이 바뀌었으면 새 설정으로 다시 연결
        // 과열: 4(위험) 이상이면 한 단계, 5 이상이면 두 단계 낮춤. 3(심함)까지는 화질 유지
        int t = heatGuard ? thermal() : 0;
        int nl = t >= 5 ? 2 : t >= 4 ? 1 : 0;
        if (nl != heatLevel) { heatLevel = nl; hot = nl > 0; emit("heat", msgBool("hot", hot)); }
        String want = quality + "-" + heatLevel;
        if (!want.equals(boundQuality)) { try { bind(); } catch (Exception e) { Log.e(TAG, "rebind", e); } }

        segStart = System.currentTimeMillis();
        segId = String.valueOf(segStart);
        segLocked = false; segTag = "주행";
        segAddr = addr; segLat = lat; segLon = lon;
        File f = new File(recDir(), segId + ".mp4");
        PendingRecording p = videoCapture.getOutput().prepareRecording(ctx, new FileOutputOptions.Builder(f).build());
        if (has(Manifest.permission.RECORD_AUDIO)) p = p.withAudioEnabled();
        final String id = segId;
        final long start = segStart;
        current = p.start(ContextCompat.getMainExecutor(ctx), ev -> onRecordEvent(ev, id, start, f));
        current.mute(!mic);
        main.postDelayed(rollTask, segSec * 1000L);
    }

    private void roll() {
        if (!recording) return;
        if (current != null) current.stop(); // 저장이 끝나면(Finalize) 다음 구간을 시작
        else startSegment();
    }

    private void onRecordEvent(VideoRecordEvent ev, String id, long start, File f) {
        if (!(ev instanceof VideoRecordEvent.Finalize)) return;
        VideoRecordEvent.Finalize fin = (VideoRecordEvent.Finalize) ev;
        boolean locked = id.equals(segId) ? segLocked : false;
        String tag = id.equals(segId) ? segTag : "주행";
        long durMs = ev.getRecordingStats().getRecordedDurationNanos() / 1_000_000;
        current = null;
        if (fin.getError() == VideoRecordEvent.Finalize.ERROR_NO_VALID_DATA || !f.exists() || f.length() < 1024) {
            f.delete();
        } else {
            JSONObject meta = new JSONObject();
            try {
                meta.put("id", id); meta.put("name", "rec/" + id + ".mp4"); meta.put("start", start);
                meta.put("dur", Math.round(durMs / 1000.0)); meta.put("size", f.length());
                meta.put("locked", locked); meta.put("tag", tag); meta.put("addr", segAddr == null || segAddr.isEmpty() ? addr : segAddr);
                if (!Double.isNaN(segLat)) { meta.put("lat", segLat); meta.put("lon", segLon); }
                meta.put("mime", "video/mp4"); meta.put("std", true); meta.put("engine", "native");
                if (fin.getError() != VideoRecordEvent.Finalize.ERROR_NONE) meta.put("recError", fin.getError());
            } catch (Exception ignore) {}
            writeMeta(id, meta);
            prevId = id; prevEnd = System.currentTimeMillis();
            emit("clip", meta);
            enforceLimit();
        }
        if (recording) startSegment();
    }

    /* ---------------- 잠금 · 메타 파일 ---------------- */

    public void writeMeta(String id, JSONObject meta) {
        try (FileOutputStream o = new FileOutputStream(new File(recDir(), id + ".json"))) {
            o.write(meta.toString().getBytes(StandardCharsets.UTF_8));
        } catch (Exception e) { Log.e(TAG, "meta", e); }
    }

    public JSONObject readMeta(String id) {
        File f = new File(recDir(), id + ".json");
        if (!f.exists()) return null;
        try { return new JSONObject(new String(java.nio.file.Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8)); }
        catch (Exception e) { return null; }
    }

    /** 충격/수동 보호: 현재 구간과 직전 구간을 잠금 */
    public JSONObject protect(String kind) {
        JSONObject r = new JSONObject();
        if (!recording) return r;
        segLocked = true;
        segTag = "shock".equals(kind) ? "충격 감지" : "mark".equals(kind) ? "위반" : "수동 보호";
        List<String> ids = new ArrayList<>();
        ids.add(segId);
        if (prevId != null && System.currentTimeMillis() - prevEnd < (segSec + 5) * 1000L) {
            JSONObject pm = readMeta(prevId);
            if (pm != null) { try { pm.put("locked", true); } catch (Exception ignore) {} writeMeta(prevId, pm); ids.add(prevId); }
        }
        try { r.put("kind", kind); r.put("ids", new org.json.JSONArray(ids)); } catch (Exception ignore) {}
        emit("locked", r);
        return r;
    }

    /** 보관 한도를 넘으면 잠금 안 된 오래된 영상부터 삭제 */
    public void enforceLimit() {
        if (!fifo) return;
        File[] files = recDir().listFiles((d, n) -> n.endsWith(".mp4") && !n.endsWith(".raw.mp4"));
        if (files == null) return;
        long total = 0;
        List<Object[]> items = new ArrayList<>(); // {file, start, locked}
        for (File f : files) {
            total += f.length();
            String id = f.getName().replace(".mp4", "");
            JSONObject meta = readMeta(id);
            boolean locked = meta != null && meta.optBoolean("locked", false);
            long start = meta != null ? meta.optLong("start", f.lastModified()) : f.lastModified();
            if (!locked && !id.equals(segId)) items.add(new Object[] { f, start, id });
        }
        if (total <= limitBytes) return;
        items.sort((a, b) -> Long.compare((long) a[1], (long) b[1]));
        org.json.JSONArray gone = new org.json.JSONArray();
        for (Object[] it : items) {
            if (total <= limitBytes) break;
            File f = (File) it[0];
            total -= f.length();
            f.delete();
            new File(recDir(), it[2] + ".json").delete();
            gone.put(it[2]);
        }
        if (gone.length() > 0) { JSONObject r = new JSONObject(); try { r.put("ids", gone); } catch (Exception ignore) {} emit("deleted", r); }
    }

    /* ---------------- 충격 감지 ---------------- */

    private final SensorEventListener sensorListener = new SensorEventListener() {
        @Override public void onSensorChanged(SensorEvent e) {
            float g;
            if (e.sensor.getType() == Sensor.TYPE_LINEAR_ACCELERATION) {
                g = (float) (Math.sqrt(e.values[0] * e.values[0] + e.values[1] * e.values[1] + e.values[2] * e.values[2]) / 9.81);
            } else {
                g = (float) Math.abs(Math.sqrt(e.values[0] * e.values[0] + e.values[1] * e.values[1] + e.values[2] * e.values[2]) / 9.81 - 1);
            }
            lastG = g;
            if (g >= shockG && recording && System.currentTimeMillis() - lastShock > 5000) {
                lastShock = System.currentTimeMillis();
                protect("shock");
            }
        }
        @Override public void onAccuracyChanged(Sensor s, int a) {}
    };

    private void startSensors() {
        if (sensors == null) sensors = (SensorManager) ctx.getSystemService(Context.SENSOR_SERVICE);
        if (sensors == null) return;
        Sensor s = sensors.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION);
        if (s == null) s = sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
        if (s != null) sensors.registerListener(sensorListener, s, SensorManager.SENSOR_DELAY_GAME);
    }
    private void stopSensors() { if (sensors != null) sensors.unregisterListener(sensorListener); }

    /* ---------------- GPS · 주소 ---------------- */

    private final LocationListener locListener = new LocationListener() {
        @Override public void onLocationChanged(@NonNull Location l) {
            gpsOk = true;
            lat = l.getLatitude(); lon = l.getLongitude();
            kmh = l.hasSpeed() ? Math.round(l.getSpeed() * 3.6f) : kmh;
            maybeGeocode();
        }
        @Override public void onProviderEnabled(@NonNull String p) {}
        @Override public void onProviderDisabled(@NonNull String p) { gpsOk = false; }
        @Override public void onStatusChanged(String p, int s, android.os.Bundle b) {}
    };

    @SuppressLint("MissingPermission")
    public void startGps() {
        if (gpsOn) return;
        if (!has(Manifest.permission.ACCESS_FINE_LOCATION) && !has(Manifest.permission.ACCESS_COARSE_LOCATION)) return;
        locs = (LocationManager) ctx.getSystemService(Context.LOCATION_SERVICE);
        if (locs == null) return;
        try {
            if (locs.isProviderEnabled(LocationManager.GPS_PROVIDER))
                locs.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000, 0, locListener, Looper.getMainLooper());
            if (locs.isProviderEnabled(LocationManager.NETWORK_PROVIDER))
                locs.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 5000, 0, locListener, Looper.getMainLooper());
            gpsOn = true;
        } catch (Exception e) { Log.e(TAG, "gps", e); }
    }
    private void stopGps() { if (locs != null) locs.removeUpdates(locListener); gpsOn = false; gpsOk = false; }

    private void maybeGeocode() {
        long now = System.currentTimeMillis();
        float[] d = new float[1];
        Location.distanceBetween(lat, lon, geoLat, geoLon, d);
        if (now - geoAt < 30_000 && d[0] < 100) return;
        geoAt = now; geoLat = lat; geoLon = lon;
        if (!Geocoder.isPresent()) return;
        final double la = lat, lo = lon;
        new Thread(() -> {
            try {
                @SuppressWarnings("deprecation")
                List<Address> list = new Geocoder(ctx, Locale.KOREA).getFromLocation(la, lo, 1);
                if (list != null && !list.isEmpty()) {
                    String a = shortAddr(list.get(0));
                    if (!a.isEmpty()) addr = a;
                }
            } catch (Exception ignore) {}
        }).start();
    }

    private static String shortAddr(Address a) {
        String city = a.getAdminArea();
        String gu = a.getSubLocality() != null ? a.getSubLocality() : a.getLocality();
        String dong = a.getThoroughfare();
        StringBuilder sb = new StringBuilder();
        if (city != null) sb.append(city.replace("특별자치시", "").replace("특별자치도", "").replace("특별시", "").replace("광역시", ""));
        if (gu != null && !gu.equals(city)) sb.append(sb.length() > 0 ? " " : "").append(gu);
        if (dong != null) sb.append(sb.length() > 0 ? " " : "").append(dong);
        return sb.toString();
    }

    /* ---------------- 상태 ---------------- */

    private int thermal() {
        if (Build.VERSION.SDK_INT < 29) return 0;
        PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
        return pm == null ? 0 : pm.getCurrentThermalStatus();
    }

    public JSONObject stateJson() {
        JSONObject o = new JSONObject();
        try {
            o.put("open", opened);
            o.put("recording", recording);
            o.put("segStart", segStart);
            o.put("segSec", segSec);
            o.put("kmh", kmh);
            o.put("addr", addr);
            o.put("gpsOk", gpsOk);
            if (!Double.isNaN(lat)) { o.put("lat", lat); o.put("lon", lon); }
            o.put("g", lastG);
            o.put("hot", hot);
            o.put("mic", mic);
            if (camera != null) {
                androidx.camera.core.ZoomState z = camera.getCameraInfo().getZoomState().getValue();
                if (z != null) { o.put("zoom", z.getZoomRatio()); o.put("zoomMin", z.getMinZoomRatio()); o.put("zoomMax", Math.min(10f, z.getMaxZoomRatio())); }
            }
        } catch (Exception ignore) {}
        return o;
    }

    public void setMic(boolean on) {
        mic = on;
        if (current != null) current.mute(!on);
    }

    private static JSONObject msg(String m) { JSONObject o = new JSONObject(); try { o.put("message", m); } catch (Exception ignore) {} return o; }
    private static JSONObject msgBool(String k, boolean v) { JSONObject o = new JSONObject(); try { o.put(k, v); } catch (Exception ignore) {} return o; }
}
