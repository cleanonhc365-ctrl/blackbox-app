package kr.dashcam.blackbox;

import android.location.Address;
import android.location.Geocoder;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.List;
import java.util.Locale;

/** 위도/경도를 휴대폰 내장 Geocoder로 짧은 한국어 주소로 바꿔 준다. API 키 불필요. */
@CapacitorPlugin(name = "Geocoder")
public class GeocoderPlugin extends Plugin {

    @PluginMethod
    public void reverse(PluginCall call) {
        Double lat = call.getDouble("lat");
        Double lon = call.getDouble("lon");
        if (lat == null || lon == null) { call.reject("lat/lon 필요"); return; }
        if (!Geocoder.isPresent()) { call.reject("이 기기에서 주소 변환을 쓸 수 없어요"); return; }
        Geocoder geocoder = new Geocoder(getContext(), Locale.KOREA);
        if (Build.VERSION.SDK_INT >= 33) {
            geocoder.getFromLocation(lat, lon, 1, new Geocoder.GeocodeListener() {
                @Override public void onGeocode(List<Address> list) { resolve(call, list); }
                @Override public void onError(String msg) { call.reject(msg == null ? "주소 변환 실패" : msg); }
            });
        } else {
            new Thread(() -> {
                try {
                    @SuppressWarnings("deprecation")
                    List<Address> list = geocoder.getFromLocation(lat, lon, 1);
                    resolve(call, list);
                } catch (Exception e) { call.reject(e.getMessage()); }
            }).start();
        }
    }

    private void resolve(PluginCall call, List<Address> list) {
        JSObject ret = new JSObject();
        if (list == null || list.isEmpty()) { ret.put("short", ""); ret.put("full", ""); call.resolve(ret); return; }
        Address a = list.get(0);
        String city = a.getAdminArea();          // 서울특별시
        String gu = a.getSubLocality() != null ? a.getSubLocality() : a.getLocality(); // 강남구
        String dong = a.getThoroughfare();       // 역삼동 or 테헤란로
        StringBuilder sb = new StringBuilder();
        if (city != null) sb.append(shortCity(city));
        if (gu != null && !gu.equals(city)) sb.append(sb.length() > 0 ? " " : "").append(gu);
        if (dong != null) sb.append(sb.length() > 0 ? " " : "").append(dong);
        ret.put("short", sb.toString());
        ret.put("full", a.getAddressLine(0) == null ? "" : a.getAddressLine(0).replace("대한민국 ", ""));
        call.resolve(ret);
    }

    private String shortCity(String c) {
        return c.replace("특별자치시", "").replace("특별자치도", "").replace("특별시", "").replace("광역시", "");
    }
}
