package expo.modules.ringtonepicker

import android.content.Intent
import android.media.RingtoneManager
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class RingtonePickerModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("RingtonePicker")

    AsyncFunction("getSystemTones") { toneType: Int ->
      val ctx = appContext.reactContext ?: return@AsyncFunction emptyList<Map<String, String>>()
      val out = mutableListOf<Map<String, String>>()
      val seen = mutableSetOf<String>()
      try {
        val rm = RingtoneManager(ctx)
        rm.setType(toneType)
        val cursor = rm.cursor
        if (cursor != null) {
          try {
            while (cursor.moveToNext()) {
              val title = cursor.getString(RingtoneManager.TITLE_COLUMN_INDEX) ?: continue
              val uri = rm.getRingtoneUri(cursor.position)?.toString() ?: continue
              if (seen.add(uri)) out.add(mapOf("title" to title, "uri" to uri))
            }
          } finally {
            cursor.close()
          }
        }
      } catch (_: Exception) {}
      out
    }

    AsyncFunction("openChannelSoundSettings") { channelId: String ->
      val ctx = appContext.reactContext ?: return@AsyncFunction false
      val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).apply {
          putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
          putExtra(Settings.EXTRA_CHANNEL_ID, channelId)
        }
      } else {
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
          putExtra("app_package", ctx.packageName)
          putExtra("app_uid", ctx.applicationInfo.uid)
        }
      }
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      ctx.startActivity(intent)
      true
    }
  }
}
