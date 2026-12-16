package kr.dashcam.blackbox;

import android.app.Activity;
import android.database.Cursor;
import android.media.MediaMetadataRetriever;
import android.provider.OpenableColumns;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.annotation.ActivityCallback;
import java.io.FileInputStream;
import java.io.InputStream;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.media.MediaScannerConnection;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import com.getcapacitor.JSObject;
import java.io.FileOutputStream;
import java.io.OutputStream;
import android.content.Intent;
import android.net.Uri;
import androidx.core.content.FileProvider;
import java.io.File;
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

    /** 휴대폰 기본 동영상 플레이어(삼성 갤러리 등)로 열기 */
    @PluginMethod
    public void openVideo(PluginCall call) {
        try {
            String p = call.getString("path");
            if (p == null) { call.reject("path 필요"); return; }
            if (p.startsWith("file://")) p = Uri.parse(p).getPath();
            Uri u = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", new File(p));
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(u, "video/mp4");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(Intent.createChooser(i, "영상 재생").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
            call.resolve();
        } catch (Exception e) { call.reject(e.getMessage()); }
    }

    /** 확대 장면 사진(JPEG, base64)을 갤러리의 '블랙박스' 앨범(Pictures/블랙박스)에 저장 */
    @PluginMethod
    public void saveImage(PluginCall call) {
        try {
            String data = call.getString("data");
            String name = call.getString("name", "blackbox_" + System.currentTimeMillis() + ".jpg");
            if (data == null) { call.reject("data 필요"); return; }
            byte[] bytes = Base64.decode(data, Base64.DEFAULT);
            JSObject ret = new JSObject();
            if (Build.VERSION.SDK_INT >= 29) {
                ContentResolver r = getContext().getContentResolver();
                ContentValues v = new ContentValues();
                v.put(MediaStore.Images.Media.DISPLAY_NAME, name);
                v.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                v.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/블랙박스");
                v.put(MediaStore.Images.Media.IS_PENDING, 1);
                Uri u = r.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v);
                if (u == null) { call.reject("갤러리에 파일을 만들 수 없어요"); return; }
                try (OutputStream o = r.openOutputStream(u)) { o.write(bytes); }
                v.clear();
                v.put(MediaStore.Images.Media.IS_PENDING, 0);
                r.update(u, v, null, null);
                ret.put("uri", u.toString());
            } else {
                File dir = new File(getContext().getExternalFilesDir(Environment.DIRECTORY_PICTURES), "블랙박스");
                dir.mkdirs();
                File f = new File(dir, name);
                try (FileOutputStream o = new FileOutputStream(f)) { o.write(bytes); }
                MediaScannerConnection.scanFile(getContext(), new String[] { f.getAbsolutePath() }, new String[] { "image/jpeg" }, null);
                ret.put("uri", Uri.fromFile(f).toString());
            }
            call.resolve(ret);
        } catch (Exception e) { call.reject(e.getMessage()); }
    }

    /** 휴대폰 갤러리에서 영상 하나를 골라 앱 임시 폴더로 복사(편집기용) */
    @PluginMethod
    public void pickVideo(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_GET_CONTENT);
        i.setType("video/*");
        i.addCategory(Intent.CATEGORY_OPENABLE);
        startActivityForResult(call, Intent.createChooser(i, "신고할 영상 선택"), "onVideoPicked");
    }

    @ActivityCallback
    private void onVideoPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) { call.reject("cancel"); return; }
        Uri u = data.getData();
        new Thread(() -> {
            try {
                String name = "video.mp4";
                try (Cursor c = getContext().getContentResolver().query(u, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
                    if (c != null && c.moveToFirst()) name = c.getString(0);
                } catch (Exception ignore) {}
                File dir = new File(getContext().getCacheDir(), "edit");
                dir.mkdirs();
                File[] old = dir.listFiles();
                if (old != null) for (File f : old) if (f.getName().startsWith("src_")) f.delete();
                File out = new File(dir, "src_" + System.currentTimeMillis() + ".mp4");
                try (InputStream in = getContext().getContentResolver().openInputStream(u); OutputStream o = new FileOutputStream(out)) {
                    byte[] b = new byte[1 << 16];
                    int n;
                    while ((n = in.read(b)) > 0) o.write(b, 0, n);
                }
                JSObject ret = new JSObject();
                MediaMetadataRetriever mr = new MediaMetadataRetriever();
                try {
                    mr.setDataSource(out.getAbsolutePath());
                    String d = mr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
                    ret.put("durationMs", d != null ? Long.parseLong(d) : 0);
                    ret.put("date", mr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DATE));
                } finally { mr.release(); }
                ret.put("path", "file://" + out.getAbsolutePath());
                ret.put("name", name);
                ret.put("size", out.length());
                call.resolve(ret);
            } catch (Exception e) { call.reject("불러오기 실패: " + e.getMessage()); }
        }).start();
    }

    /** 만든 신고용 영상을 갤러리의 '블랙박스' 앨범(Movies/블랙박스)에 저장 */
    @PluginMethod
    public void saveVideo(PluginCall call) {
        String p = call.getString("path");
        String name = call.getString("name", "blackbox_" + System.currentTimeMillis() + ".mp4");
        if (p == null) { call.reject("path 필요"); return; }
        if (p.startsWith("file://")) p = Uri.parse(p).getPath();
        final File src = new File(p);
        new Thread(() -> {
            try {
                JSObject ret = new JSObject();
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentResolver r = getContext().getContentResolver();
                    ContentValues v = new ContentValues();
                    v.put(MediaStore.Video.Media.DISPLAY_NAME, name);
                    v.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4");
                    v.put(MediaStore.Video.Media.RELATIVE_PATH, Environment.DIRECTORY_MOVIES + "/블랙박스");
                    v.put(MediaStore.Video.Media.IS_PENDING, 1);
                    Uri u = r.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, v);
                    if (u == null) { call.reject("갤러리에 파일을 만들 수 없어요"); return; }
                    try (InputStream in = new FileInputStream(src); OutputStream o = r.openOutputStream(u)) {
                        byte[] b = new byte[1 << 16];
                        int n;
                        while ((n = in.read(b)) > 0) o.write(b, 0, n);
                    }
                    v.clear();
                    v.put(MediaStore.Video.Media.IS_PENDING, 0);
                    r.update(u, v, null, null);
                    ret.put("uri", u.toString());
                } else {
                    File dir = new File(getContext().getExternalFilesDir(Environment.DIRECTORY_MOVIES), "블랙박스");
                    dir.mkdirs();
                    File f = new File(dir, name);
                    try (InputStream in = new FileInputStream(src); OutputStream o = new FileOutputStream(f)) {
                        byte[] b = new byte[1 << 16];
                        int n;
                        while ((n = in.read(b)) > 0) o.write(b, 0, n);
                    }
                    MediaScannerConnection.scanFile(getContext(), new String[] { f.getAbsolutePath() }, new String[] { "video/mp4" }, null);
                    ret.put("uri", Uri.fromFile(f).toString());
                }
                call.resolve(ret);
            } catch (Exception e) { call.reject("저장 실패: " + e.getMessage()); }
        }).start();
    }
}
