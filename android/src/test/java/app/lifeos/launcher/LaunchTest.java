package app.lifeos.launcher;

import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Bundle;
import android.os.Looper;
import androidx.browser.customtabs.CustomTabColorSchemeParams;
import androidx.browser.customtabs.CustomTabsIntent;
import androidx.browser.customtabs.CustomTabsService;
import androidx.browser.customtabs.CustomTabsSessionToken;
import java.time.Duration;
import java.util.List;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.Shadows;
import org.robolectric.annotation.Config;
import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 36)
public class LaunchTest {
    public static class Browser extends CustomTabsService {
        protected boolean warmup(long flags) { return true; }
        protected boolean newSession(CustomTabsSessionToken t) { return true; }
        protected boolean mayLaunchUrl(CustomTabsSessionToken t, Uri u, Bundle b, List<Bundle> l) { return false; }
        protected Bundle extraCommand(String c, Bundle b) { return null; }
        protected boolean updateVisuals(CustomTabsSessionToken t, Bundle b) { return false; }
        protected boolean requestPostMessageChannel(CustomTabsSessionToken t, Uri u) { return false; }
        protected int postMessage(CustomTabsSessionToken t, String m, Bundle b) { return 0; }
        protected boolean validateRelationship(CustomTabsSessionToken t, int r, Uri u, Bundle b) { return false; }
        protected boolean receiveFile(CustomTabsSessionToken t, Uri u, int p, Bundle b) { return false; }
    }

    private static final int BG = 0xff0d0f14;

    @Test public void chromeSessionOpensTrustedActivityWithDarkBars() {
        Browser browser = Robolectric.setupService(Browser.class);
        Shadows.shadowOf(RuntimeEnvironment.getApplication()).setComponentNameAndServiceForBindService(
            new ComponentName("com.android.chrome", "CustomTabsService"), browser.onBind(new Intent(CustomTabsService.ACTION_CUSTOM_TABS_CONNECTION)));
        Intent next = launch();
        assertEquals("com.android.chrome", next.getPackage());
        assertTrue(next.getBooleanExtra("android.support.customtabs.extra.LAUNCH_AS_TRUSTED_WEB_ACTIVITY", false));
        assertBars(next, CustomTabsIntent.COLOR_SCHEME_LIGHT);
        assertBars(next, CustomTabsIntent.COLOR_SCHEME_DARK);
    }

    @Test public void launcherFallsBackToBrowserWithoutService() {
        Intent next = launch();
        assertEquals(Intent.ACTION_VIEW, next.getAction());
        assertTrue(next.hasCategory(Intent.CATEGORY_BROWSABLE));
    }

    @Test public void launchUrlCarriesTheBuildAndTheHost() {
        String url = RuntimeEnvironment.getApplication().getString(R.string.launch_url);
        assertTrue(url, url.matches("https://[^/?#]+/\\?apk=[1-9][0-9]*"));
    }

    @Test public void launcherComponentIsTheAppIdPlusLauncherActivity() {
        // Renaming the MAIN/LAUNCHER component would drop the pinned home-screen icon on upgrade.
        Intent main = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            .setPackage(RuntimeEnvironment.getApplication().getPackageName());
        List<ResolveInfo> found = RuntimeEnvironment.getApplication().getPackageManager().queryIntentActivities(main, 0);
        assertEquals(1, found.size());
        assertEquals(RuntimeEnvironment.getApplication().getPackageName() + ".LauncherActivity", found.get(0).activityInfo.name);
    }

    private void assertBars(Intent intent, int scheme) {
        CustomTabColorSchemeParams colors = CustomTabsIntent.getColorSchemeParams(intent, scheme);
        assertEquals(Integer.valueOf(BG), colors.toolbarColor);
        assertEquals(Integer.valueOf(BG), colors.navigationBarColor);
        assertEquals(Integer.valueOf(BG), colors.navigationBarDividerColor);
    }

    // The generated <applicationId>.LauncherActivity, i.e. the real launcher component.
    @SuppressWarnings("unchecked")
    private static Class<? extends Activity> launcherClass() {
        try {
            return (Class<? extends Activity>) Class.forName(RuntimeEnvironment.getApplication().getPackageName() + ".LauncherActivity");
        } catch (ClassNotFoundException e) {
            throw new AssertionError(e);
        }
    }

    private Intent launch() {
        Intent intent = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);
        Activity activity = Robolectric.buildActivity(launcherClass(), intent).setup().get();
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(TwaLauncherActivity.FALLBACK_MS * 2));
        Intent next = Shadows.shadowOf(activity).getNextStartedActivity();
        assertNotNull("No browser handoff", next);
        assertEquals(activity.getString(R.string.launch_url), next.getDataString());
        assertNull("Duplicate launch", Shadows.shadowOf(activity).getNextStartedActivity());
        assertTrue(activity.isFinishing());
        return next;
    }
}
