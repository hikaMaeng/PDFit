import type { MediaIssue } from '../../model/media-inputs/devices.js';

export enum RSC {
  SETTINGS_MEDIA_INPUTS_TEXT = 'settings.media.inputs.text',
  SETTINGS_MEDIA_CAMERA_LABEL = 'settings.media.camera.label',
  SETTINGS_MEDIA_MICROPHONE_LABEL = 'settings.media.microphone.label',
  SETTINGS_MEDIA_DEFAULT_TEXT = 'settings.media.default.text',
  SETTINGS_MEDIA_VERIFY_BUTTON = 'settings.media.verify.button',
  SETTINGS_MEDIA_CHECKING_STATUS = 'settings.media.checking.status',
  SETTINGS_MEDIA_READY_STATUS = 'settings.media.ready.status',
  SETTINGS_MEDIA_MISSING_TEXT = 'settings.media.missing.text',
  SETTINGS_MEDIA_MICROPHONE_MESSAGE = 'settings.media.microphone.message',
  SETTINGS_MEDIA_HTTPS_ALERT = 'settings.media.https.alert',
  SETTINGS_MEDIA_UNSUPPORTED_ALERT = 'settings.media.unsupported.alert',
  SETTINGS_MEDIA_DENIED_ALERT = 'settings.media.denied.alert',
  SETTINGS_MEDIA_UNAVAILABLE_ALERT = 'settings.media.unavailable.alert',
  SETTINGS_MEDIA_FAILED_ALERT = 'settings.media.failed.alert',
  SETTINGS_GESTURES_TITLE_TEXT = 'settings.gestures.title.text',
  SETTINGS_GESTURES_RESET_BUTTON = 'settings.gestures.reset.button',
  SETTINGS_GESTURES_SAVE_ALERT = 'settings.gestures.save.alert',
  SETTINGS_GESTURES_POINTING_LABEL = 'settings.gestures.pointing.label',
  SETTINGS_GESTURES_VICTORY_LABEL = 'settings.gestures.victory.label',
  SETTINGS_GESTURES_FIST_LABEL = 'settings.gestures.fist.label',
  SETTINGS_GESTURES_PALM_LABEL = 'settings.gestures.palm.label',
  SETTINGS_GESTURES_THUMBUP_LABEL = 'settings.gestures.thumbup.label',
  SETTINGS_GESTURES_THUMBDOWN_LABEL = 'settings.gestures.thumbdown.label',
  SETTINGS_GESTURES_ILOVEYOU_LABEL = 'settings.gestures.iloveyou.label',
  SETTINGS_GESTURES_NONE_TEXT = 'settings.gestures.none.text',
  SETTINGS_GESTURES_FIRST_TEXT = 'settings.gestures.first.text',
  SETTINGS_GESTURES_LAST_TEXT = 'settings.gestures.last.text',
}

export const mediaIssueKey: Record<MediaIssue, RSC> = {
  https: RSC.SETTINGS_MEDIA_HTTPS_ALERT,
  unsupported: RSC.SETTINGS_MEDIA_UNSUPPORTED_ALERT,
  denied: RSC.SETTINGS_MEDIA_DENIED_ALERT,
  unavailable: RSC.SETTINGS_MEDIA_UNAVAILABLE_ALERT,
  failed: RSC.SETTINGS_MEDIA_FAILED_ALERT,
};
