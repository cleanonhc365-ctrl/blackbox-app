package kr.dashcam.blackbox;

import android.net.Uri;
import androidx.media3.common.Effect;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.effect.Presentation;
import androidx.media3.transformer.Composition;
import androidx.media3.transformer.DefaultEncoderFactory;
import androidx.media3.transformer.EditedMediaItem;
import androidx.media3.transformer.EditedMediaItemSequence;
import androidx.media3.transformer.ProgressHolder;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.JSArray;
import org.json.JSONObject;
import androidx.media3.transformer.Effects;
import androidx.media3.transformer.ExportException;
import androidx.media3.transformer.ExportResult;
import androidx.media3.transformer.Transformer;
import androidx.media3.transformer.VideoEncoderSettings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.util.ArrayList;
import java.util.List;

/**
 * 영상 변환: 브라우저 녹화본(조각난 mp4 + Opus 소리)을 어디서나 열리는 표준 mp4(H.264 + AAC)로 바꾼다.
 * 선택 옵션: startMs/endMs(자르기), height(해상도 낮추기), videoBitrate(압축).
 * 옵션이 없으면 영상은 다시 압축하지 않고 소리만 AAC로 바꿔서 빠르다.
 */
@CapacitorPlugin(name = "Media")
public class MediaPlugin extends Plugin {

    @PluginMethod
    public void toStandardMp4(PluginCall call) {
        String input = strip(call.getString("input"));
        String output = strip(call.getString("output"));
        if (input == null || output == null) { call.reject("input/output 필요"); return; }
        Long startMs = call.getLong("startMs");
        Long endMs = call.getLong("endMs");
        Integer height = call.getInt("height");
        Integer bitrate = call.getInt("videoBitrate");

        getActivity().runOnUiThread(() -> {
            try {
                File out = new File(output);
                if (out.getParentFile() != null) out.getParentFile().mkdirs();
                if (out.exists()) out.delete();

                MediaItem.Builder mi = new MediaItem.Builder().setUri(Uri.fromFile(new File(input)));
                if (startMs != null || endMs != null) {
                    MediaItem.ClippingConfiguration.Builder cb = new MediaItem.ClippingConfiguration.Builder();
                    if (startMs != null) cb.setStartPositionMs(startMs);
                    if (endMs != null) cb.setEndPositionMs(endMs);
                    mi.setClippingConfiguration(cb.build());
                }
                EditedMediaItem.Builder em = new EditedMediaItem.Builder(mi.build());
                if (height != null && height > 0) {
                    List<Effect> video = new ArrayList<>();
                    video.add(Presentation.createForHeight(height));
                    em.setEffects(new Effects(new ArrayList<AudioProcessor>(), video));
                }

                Transformer.Builder tb = new Transformer.Builder(getContext())
                    .setVideoMimeType(MimeTypes.VIDEO_H264)
                    .setAudioMimeType(MimeTypes.AUDIO_AAC);
                if (bitrate != null && bitrate > 0) {
                    tb.setEncoderFactory(new DefaultEncoderFactory.Builder(getContext())
                        .setRequestedVideoEncoderSettings(new VideoEncoderSettings.Builder().setBitrate(bitrate).build())
                        .build());
                }
                Transformer t = tb.addListener(new Transformer.Listener() {
                    @Override public void onCompleted(Composition composition, ExportResult result) {
                        JSObject ret = new JSObject();
                        ret.put("output", "file://" + output);
                        ret.put("size", out.length());
                        ret.put("durationMs", result.durationMs);
                        call.resolve(ret);
                    }
                    @Override public void onError(Composition composition, ExportResult result, ExportException e) {
                        call.reject("변환 실패: " + e.getMessage());
                    }
                }).build();
                t.start(em.build(), output);
            } catch (Exception e) {
                call.reject("변환 실패: " + e.getMessage());
            }
        });
    }

    /**
     * 신고용 영상 만들기: 여러 구간을 이어 붙이고(각각 자르기 가능) 표준 mp4로 저장.
     * items: [{input, startMs?, endMs?}], output, height?, videoBitrate?
     * 진행률은 "exportProgress" 이벤트({percent})로 알린다.
     */
    @PluginMethod
    public void exportClips(PluginCall call) {
        JSArray items = call.getArray("items");
        String output = strip(call.getString("output"));
        Integer height = call.getInt("height");
        Integer bitrate = call.getInt("videoBitrate");
        if (items == null || items.length() == 0 || output == null) { call.reject("items/output 필요"); return; }

        getActivity().runOnUiThread(() -> {
            try {
                File out = new File(output);
                if (out.getParentFile() != null) out.getParentFile().mkdirs();
                if (out.exists()) out.delete();

                List<EditedMediaItem> list = new ArrayList<>();
                for (int i = 0; i < items.length(); i++) {
                    JSONObject o = items.getJSONObject(i);
                    String in = strip(o.getString("input"));
                    MediaItem.Builder mi = new MediaItem.Builder().setUri(in.startsWith("content://") ? Uri.parse(in) : Uri.fromFile(new File(in)));
                    long st = o.optLong("startMs", -1), en = o.optLong("endMs", -1);
                    if (st > 0 || en > 0) {
                        MediaItem.ClippingConfiguration.Builder cb = new MediaItem.ClippingConfiguration.Builder();
                        if (st > 0) cb.setStartPositionMs(st);
                        if (en > 0) cb.setEndPositionMs(en);
                        mi.setClippingConfiguration(cb.build());
                    }
                    EditedMediaItem.Builder em = new EditedMediaItem.Builder(mi.build());
                    if (height != null && height > 0) {
                        List<Effect> video = new ArrayList<>();
                        video.add(Presentation.createForHeight(height));
                        em.setEffects(new Effects(new ArrayList<AudioProcessor>(), video));
                    }
                    list.add(em.build());
                }
                EditedMediaItemSequence seq = new EditedMediaItemSequence.Builder(list)
                    .experimentalSetForceAudioTrack(true) // 소리 없는 구간이 섞여 있어도 이어 붙일 수 있게
                    .build();
                Composition comp = new Composition.Builder(seq).build();

                Transformer.Builder tb = new Transformer.Builder(getContext())
                    .setVideoMimeType(MimeTypes.VIDEO_H264)
                    .setAudioMimeType(MimeTypes.AUDIO_AAC);
                if (bitrate != null && bitrate > 0) {
                    tb.setEncoderFactory(new DefaultEncoderFactory.Builder(getContext())
                        .setRequestedVideoEncoderSettings(new VideoEncoderSettings.Builder().setBitrate(bitrate).build())
                        .build());
                }
                Handler h = new Handler(Looper.getMainLooper());
                final boolean[] done = { false };
                final Transformer[] holder = new Transformer[1];
                Transformer t = tb.addListener(new Transformer.Listener() {
                    @Override public void onCompleted(Composition composition, ExportResult result) {
                        done[0] = true;
                        JSObject ret = new JSObject();
                        ret.put("output", "file://" + output);
                        ret.put("size", out.length());
                        ret.put("durationMs", result.durationMs);
                        call.resolve(ret);
                    }
                    @Override public void onError(Composition composition, ExportResult result, ExportException e) {
                        done[0] = true;
                        Throwable c = e.getCause();
                        call.reject("변환 실패: " + e.getErrorCodeName() + (c != null ? " / " + c.getMessage() : ""));
                    }
                }).build();
                holder[0] = t;
                ProgressHolder ph = new ProgressHolder();
                Runnable tick = new Runnable() {
                    @Override public void run() {
                        if (done[0]) return;
                        if (holder[0].getProgress(ph) == Transformer.PROGRESS_STATE_AVAILABLE) {
                            JSObject ev = new JSObject();
                            ev.put("percent", ph.progress);
                            notifyListeners("exportProgress", ev);
                        }
                        h.postDelayed(this, 500);
                    }
                };
                t.start(comp, output);
                h.postDelayed(tick, 500);
            } catch (Exception e) {
                call.reject("변환 실패: " + e.getMessage());
            }
        });
    }

    private String strip(String p) {
        if (p == null) return null;
        return p.startsWith("file://") ? Uri.parse(p).getPath() : p;
    }
}
