package kr.dashcam.blackbox;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.WindowManager;
import android.widget.TextView;

/** 앱을 닫아도 녹화 중임을 보여 주는 작은 'REC' 표시(다른 앱 위에 표시 권한 필요). 누르면 앱이 열린다 */
public class FloatBadge {
    private static TextView view;
    private static WindowManager.LayoutParams lp;
    private static final Handler h = new Handler(Looper.getMainLooper());
    private static long since;
    public static boolean enabled = true;

    public static boolean allowed(Context c) { return Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(c); }

    private static final Runnable tick = new Runnable() {
        @Override public void run() {
            if (view == null) return;
            long s = (SystemClock.elapsedRealtime() - since) / 1000;
            view.setText(String.format(java.util.Locale.US, "● REC %02d:%02d", s / 60 % 60, s % 60));
            h.postDelayed(this, 1000);
        }
    };

    @SuppressLint("ClickableViewAccessibility")
    public static void show(Context ctx, long segStart) {
        if (!enabled || view != null || !allowed(ctx)) return;
        Context c = ctx.getApplicationContext();
        WindowManager wm = (WindowManager) c.getSystemService(Context.WINDOW_SERVICE);
        TextView t = new TextView(c);
        float d = c.getResources().getDisplayMetrics().density;
        t.setTextColor(Color.WHITE);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        t.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        int p = Math.round(10 * d);
        t.setPadding(p, Math.round(6 * d), p, Math.round(6 * d));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0xE6D32F2F);
        bg.setCornerRadius(40 * d);
        t.setBackground(bg);
        lp = new WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
            Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP | Gravity.END;
        lp.x = Math.round(12 * d);
        lp.y = Math.round(90 * d);
        // 끌어서 옮기기, 살짝 누르면 앱 열기
        t.setOnTouchListener(new android.view.View.OnTouchListener() {
            float sy; int oy; boolean moved;
            @Override public boolean onTouch(android.view.View v, MotionEvent e) {
                switch (e.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN: sy = e.getRawY(); oy = lp.y; moved = false; return true;
                    case MotionEvent.ACTION_MOVE:
                        if (Math.abs(e.getRawY() - sy) > 10 * d) moved = true;
                        lp.y = Math.max(0, oy + Math.round(e.getRawY() - sy));
                        try { wm.updateViewLayout(v, lp); } catch (Exception ignore) {}
                        return true;
                    case MotionEvent.ACTION_UP:
                        if (!moved) c.startActivity(new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT));
                        return true;
                }
                return false;
            }
        });
        try { wm.addView(t, lp); view = t; } catch (Exception e) { return; }
        since = SystemClock.elapsedRealtime() - Math.max(0, System.currentTimeMillis() - segStart);
        h.post(tick);
    }

    public static void hide(Context ctx) {
        h.removeCallbacks(tick);
        if (view == null) return;
        try { ((WindowManager) ctx.getApplicationContext().getSystemService(Context.WINDOW_SERVICE)).removeView(view); } catch (Exception ignore) {}
        view = null;
    }
}
