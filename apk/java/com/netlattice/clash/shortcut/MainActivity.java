package com.netlattice.clash.shortcut;

import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;

/**
 * Single-purpose launcher for the NetLattice Clash module WebUI.
 *
 * <p>A tap writes a small request file into this app's private data directory.
 * The module's root daemon watches that file and starts the manager's WebUI
 * from root, so the launcher never needs root itself and never has to start
 * another app directly. This also avoids ROM restrictions on cross-app
 * launches (for example vivo's "open other apps" permission and manager
 * hiding).</p>
 */
public class MainActivity extends Activity {

    static final String REQUEST_FILE = "webui.open";
    private static final long WAIT_MS = 4000L;
    private static final long CHECK_MS = 150L;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private File requestFile;
    private long startedAt;

    private final Runnable check = new Runnable() {
        @Override
        public void run() {
            if (requestFile == null || !requestFile.exists()) {
                finishAndRemoveTask();
                return;
            }
            if (System.currentTimeMillis() - startedAt >= WAIT_MS) {
                Toast.makeText(getApplicationContext(), R.string.err_no_service, Toast.LENGTH_LONG).show();
                finishAndRemoveTask();
                return;
            }
            handler.postDelayed(this, CHECK_MS);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            requestFile = new File(getFilesDir(), REQUEST_FILE);
            byte[] payload = ("open " + System.currentTimeMillis() + "\n").getBytes(StandardCharsets.UTF_8);
            try (FileOutputStream out = new FileOutputStream(requestFile)) {
                out.write(payload);
            }
        } catch (Exception e) {
            Toast.makeText(getApplicationContext(), R.string.err_request_failed, Toast.LENGTH_LONG).show();
            finishAndRemoveTask();
            return;
        }
        startedAt = System.currentTimeMillis();
        handler.postDelayed(check, CHECK_MS);
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacks(check);
        super.onDestroy();
    }
}
