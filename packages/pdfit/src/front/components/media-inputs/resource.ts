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
}

export const mediaIssueKey: Record<MediaIssue, RSC> = {
  https: RSC.SETTINGS_MEDIA_HTTPS_ALERT,
  unsupported: RSC.SETTINGS_MEDIA_UNSUPPORTED_ALERT,
  denied: RSC.SETTINGS_MEDIA_DENIED_ALERT,
  unavailable: RSC.SETTINGS_MEDIA_UNAVAILABLE_ALERT,
  failed: RSC.SETTINGS_MEDIA_FAILED_ALERT,
};
