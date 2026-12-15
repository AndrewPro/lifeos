package app.lifeos.launcher;

import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.Toast;
import androidx.browser.customtabs.CustomTabColorSchemeParams;
import androidx.browser.customtabs.CustomTabsClient;
import androidx.browser.customtabs.CustomTabsIntent;
import androidx.browser.customtabs.CustomTabsServiceConnection;
import androidx.browser.customtabs.CustomTabsSession;
import androidx.browser.trusted.TrustedWebActivityIntentBuilder;

/**
 * Opens the LifeOS site (launch_url, set at build time) as a Trusted Web Activity in Chrome; falls back to the browser
 * after a timeout. The launcher component itself is <applicationId>.LauncherActivity, a one-line subclass that
 * build.gradle generates, so the component name follows your app id.
 */
public class TwaLauncherActivity extends Activity {
    static final long FALLBACK_MS = 2500;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean bound;
    private Uri url;

    // LifeOS has no light theme, so both schemes get the dark page colour on every bar.
    private CustomTabColorSchemeParams bars() {
        int bg = getColor(R.color.background);
        return new CustomTabColorSchemeParams.Builder()
            .setToolbarColor(bg)
            .setNavigationBarColor(bg)
            .setNavigationBarDividerColor(bg)
            .build();
    }

    private final CustomTabsServiceConnection connection = new CustomTabsServiceConnection() {
        @Override public void onCustomTabsServiceConnected(ComponentName name, CustomTabsClient client) {
            if (isFinishing() || isDestroyed()) return;
            try {
                CustomTabsSession session = client.newSession(null);
                if (session != null) {
                    new TrustedWebActivityIntentBuilder(url)
                        .setDefaultColorSchemeParams(bars())
                        .setColorSchemeParams(CustomTabsIntent.COLOR_SCHEME_LIGHT, bars())
                        .setColorSchemeParams(CustomTabsIntent.COLOR_SCHEME_DARK, bars())
                        .build(session).launchTrustedWebActivity(TwaLauncherActivity.this);
                    finish();
                    return;
                }
            } catch (RuntimeException unavailable) {
                // The browser service can disappear between binding and launch.
            }
            openBrowser();
        }
        @Override public void onServiceDisconnected(ComponentName name) { openBrowser(); }
    };

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        url = Uri.parse(getString(R.string.launch_url));
        try {
            bound = CustomTabsClient.bindCustomTabsService(this, "com.android.chrome", connection);
        } catch (SecurityException denied) {
            bound = false;
        }
        if (bound) handler.postDelayed(this::openBrowser, FALLBACK_MS);
        else openBrowser();
    }

    private void openBrowser() {
        if (isFinishing() || isDestroyed()) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (android.content.ActivityNotFoundException | SecurityException e) {
            Toast.makeText(this, "Enable Chrome or another browser to open LifeOS", Toast.LENGTH_LONG).show();
        }
        finish();
    }

    @Override protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (bound) unbindService(connection);
        super.onDestroy();
    }
}
